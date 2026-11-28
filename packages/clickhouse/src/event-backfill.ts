import type { ClickHouseClient } from '@clickhouse/client-web';

const EVENT_PAYLOAD_FIELDS = [
  'userId',
  'sessionId',
  'contextId',
  'deviceId',
  'name',
  'isPageView',
  'countryCode',
  'city',
  'latitude',
  'longitude',
  'osName',
  'osVersion',
  'clientName',
  'clientVersion',
  'clientType',
  'deviceType',
  'userIdentifier',
  'userDisplayName',
  'userAgent',
  'referrer',
  'referrerUrl',
  'referrerType',
  'origin',
  'pathname',
  'queryParams',
  'urlHash',
  'utmSource',
  'utmMedium',
  'utmCampaign',
  'utmContent',
  'utmTerm',
  'requestHeaders',
  'customData',
  'importSource',
] as const;

const EVENT_MUTABLE_FIELDS = ['userId', 'sessionId', 'deviceId', 'userIdentifier', 'userDisplayName'] as const;

const TARGET_COLUMNS = ['projectId', 'createdAt', 'id', ...EVENT_PAYLOAD_FIELDS, 'revision'] as const;

const IMMUTABLE_FIELDS = EVENT_PAYLOAD_FIELDS.filter(
  (field) => field !== 'userId' && field !== 'sessionId',
);

const unpackPayload = EVENT_PAYLOAD_FIELDS.map((field, index) => {
  const expr = `row.${index + 1}`;
  return field === 'isPageView' ? `toUInt8(${expr}) AS ${field}` : `${expr} AS ${field}`;
}).join(',\n      ');

// One-time legacy read per monthly partition.
// 1. Collapse CollapsingMergeTree cancel pairs per (projectId, createdAt, id, userId, sessionId).
// 2. If a historical retry-before-merge left two surviving owners for the same (projectId, createdAt, id),
//    pick one deterministically (prefer identified over anonymous, then highest userId/sessionId).
const collapsedPartitionSourceSql = `SELECT
      projectId,
      createdAt,
      id,
      ${unpackPayload}
    FROM (
      SELECT
        projectId,
        createdAt,
        id,
        argMax(
          tuple(${EVENT_PAYLOAD_FIELDS.join(', ')}),
          tuple(userIdentifier != '', userId, sessionId, tuple(${EVENT_PAYLOAD_FIELDS.join(', ')}))
        ) AS row
      FROM (
        SELECT
          projectId,
          createdAt,
          id,
          userId,
          sessionId,
          ${IMMUTABLE_FIELDS.map((field) => `any(${field}) AS ${field}`).join(',\n          ')}
        FROM event
        WHERE toYYYYMM(createdAt) = {partition:UInt32}
        GROUP BY projectId, createdAt, id, userId, sessionId
        HAVING sum(sign) > 0
      )
      GROUP BY projectId, createdAt, id
    )`;

const COMPARE_KEY_COLUMNS = ['projectId', 'createdAt', 'id', ...EVENT_MUTABLE_FIELDS].join(', ');

// Keep per-partition GROUP BY / JOIN memory bounded on large production partitions by allowing
// ClickHouse to spill to disk once a single partition query exceeds 1 GiB.
const BACKFILL_QUERY_SETTINGS = {
  async_insert: 0 as const,
  max_bytes_before_external_group_by: '1073741824',
  max_bytes_before_external_sort: '1073741824',
};

export interface BackfillEventsOptions {
  writersStopped: boolean;
  /** Backfill only these YYYYMM partitions (e.g. ['202609']). */
  partitions?: string[];
  /** Resume starting at this YYYYMM partition (inclusive). */
  fromPartition?: string;
  /** Online pre-backfill mode: copy only closed months strictly before the current UTC month. */
  beforeCurrentMonth?: boolean;
  /** Check partition parity without inserting. */
  verifyOnly?: boolean;
  progress?: (message: string) => void;
}

export interface BackfillEventsResult {
  partitionsProcessed: string[];
  partitionsSkipped: string[];
}

function validatePartition(value: string): string {
  if (!/^\d{6}$/.test(value)) {
    throw new Error(`Invalid partition ${value}: expected YYYYMM`);
  }
  return value;
}

async function currentUtcPartition(client: ClickHouseClient): Promise<string> {
  const result = await client.query({
    query: `SELECT toString(toYYYYMM(now('UTC'))) AS partition`,
    format: 'JSONEachRow',
  });
  const [row] = await result.json<{ partition: string }>();
  return row!.partition;
}

async function listPartitions(client: ClickHouseClient, table: 'event' | 'event_v2'): Promise<string[]> {
  const result = await client.query({
    query: `SELECT DISTINCT partition FROM system.parts
      WHERE database = currentDatabase() AND table = {table:String} AND active
      ORDER BY partition`,
    query_params: { table },
    format: 'JSONEachRow',
  });
  return (await result.json<{ partition: string }>()).map((row) => row.partition).filter((p) => /^\d{6}$/.test(p));
}

async function targetPartitionRowCount(client: ClickHouseClient, partition: string): Promise<number> {
  const result = await client.query({
    query: `SELECT count() AS count FROM event_v2 WHERE toYYYYMM(createdAt) = {partition:UInt32}`,
    query_params: { partition: Number(partition) },
    format: 'JSONEachRow',
  });
  const [row] = await result.json<{ count: string }>();
  return Number(row?.count ?? 0);
}

async function partitionMatches(client: ClickHouseClient, partition: string): Promise<boolean> {
  const source = `SELECT ${COMPARE_KEY_COLUMNS} FROM (${collapsedPartitionSourceSql})`;
  const target = `SELECT ${COMPARE_KEY_COLUMNS} FROM event_v2 FINAL WHERE toYYYYMM(createdAt) = {partition:UInt32}`;
  for (const [left, right] of [
    [source, target],
    [target, source],
  ]) {
    const res = await client.query({
      query: `SELECT count() AS count FROM (SELECT * FROM (${left} EXCEPT DISTINCT ${right}) LIMIT 1)`,
      query_params: { partition: Number(partition) },
      clickhouse_settings: BACKFILL_QUERY_SETTINGS,
      format: 'JSONEachRow',
    });
    const [row] = await res.json<{ count: string }>();
    if (Number(row?.count ?? 0) > 0) return false;
  }
  return true;
}

/**
 * Partition-by-partition, idempotent, resumable backfill from legacy `event` (`CollapsingMergeTree`)
 * into `event_v2` (`ReplacingMergeTree(revision)`).
 *
 * Supports two modes:
 * - Online pre-backfill (`beforeCurrentMonth: true`): copies strictly past monthly partitions while
 *   production traffic continues writing to the current month.
 * - Cutover (`writersStopped: true`): copies any remaining partitions (typically the current month)
 *   plus any past-month rows whose owner changed from a merge after pre-backfill, then verifies
 *   every partition in both directions.
 */
export async function backfillEvents(
  client: ClickHouseClient,
  options: BackfillEventsOptions,
): Promise<BackfillEventsResult> {
  const {
    writersStopped,
    partitions: requestedPartitions,
    fromPartition,
    beforeCurrentMonth = false,
    verifyOnly = false,
    progress = () => {},
  } = options;

  if (!writersStopped && !beforeCurrentMonth && !verifyOnly) {
    throw new Error('Stop all ClickHouse writers and pass --writers-stopped (or use --before-current-month)');
  }

  const schema = await client.query({
    query: `SELECT name, engine_full AS engine FROM system.tables
      WHERE database = currentDatabase() AND name IN ('event', 'event_v2')`,
    format: 'JSONEachRow',
  });
  const tables = await schema.json<{ name: string; engine: string }>();
  if (!tables.some((t) => t.name === 'event' && t.engine.startsWith('CollapsingMergeTree(sign)'))) {
    throw new Error('Expected legacy event table with engine CollapsingMergeTree(sign)');
  }
  if (!tables.some((t) => t.name === 'event_v2' && t.engine.startsWith('ReplacingMergeTree(revision)'))) {
    throw new Error('Expected event_v2 table with engine ReplacingMergeTree(revision); run migration 18 first');
  }

  const sourcePartitions = await listPartitions(client, 'event');
  const targetPartitions = await listPartitions(client, 'event_v2');
  const allPartitions = Array.from(new Set([...sourcePartitions, ...targetPartitions])).sort();

  const currentMonth = beforeCurrentMonth ? await currentUtcPartition(client) : undefined;
  const from = fromPartition ? validatePartition(fromPartition) : undefined;
  const explicitSet = requestedPartitions?.length ? new Set(requestedPartitions.map(validatePartition)) : undefined;

  const selected = allPartitions.filter((partition) => {
    if (explicitSet && !explicitSet.has(partition)) return false;
    if (from && partition < from) return false;
    if (currentMonth && partition >= currentMonth) return false;
    return true;
  });

  const partitionsProcessed: string[] = [];
  const partitionsSkipped: string[] = [];

  for (let index = 0; index < selected.length; index++) {
    const partition = selected[index]!;
    const label = `[${index + 1}/${selected.length}] Partition ${partition}`;

    const existingTargetRows = await targetPartitionRowCount(client, partition);

    if (existingTargetRows > 0 && (await partitionMatches(client, partition))) {
      progress(`${label}: already in sync`);
      partitionsSkipped.push(partition);
      continue;
    }

    if (verifyOnly) {
      if (existingTargetRows === 0 && (await partitionMatches(client, partition))) {
        progress(`${label}: already in sync`);
        partitionsSkipped.push(partition);
        continue;
      }
      throw new Error(`Partition ${partition}: event_v2 does not match collapsed event rows`);
    }

    const columns = TARGET_COLUMNS.join(', ');
    const payloadCols = EVENT_PAYLOAD_FIELDS.map((field) => `src.${field}`).join(', ');
    progress(`${label}: copying ${existingTargetRows === 0 ? 'partition' : 'missing and updated rows'} into event_v2`);

    if (existingTargetRows === 0) {
      // Fast path for a fresh partition: avoid a redundant LEFT JOIN against an empty target.
      await client.command({
        query: `INSERT INTO event_v2 (${columns})
          SELECT
            src.projectId,
            src.createdAt,
            src.id,
            ${payloadCols},
            toUInt64(1) AS revision
          FROM (${collapsedPartitionSourceSql}) AS src`,
        query_params: { partition: Number(partition) },
        clickhouse_settings: BACKFILL_QUERY_SETTINGS,
      });
    } else {
      // Copy rows missing from event_v2 (at revision = 1) as well as rows whose mutable ownership
      // fields changed in legacy `event` after an earlier online pre-backfill (at existing.revision + 1).
      await client.command({
        query: `INSERT INTO event_v2 (${columns})
          SELECT
            src.projectId,
            src.createdAt,
            src.id,
            ${payloadCols},
            if(dst.maxRev = 0, toUInt64(1), dst.maxRev + toUInt64(1)) AS revision
          FROM (${collapsedPartitionSourceSql}) AS src
          LEFT JOIN (
            SELECT
              projectId,
              createdAt,
              id,
              max(revision) AS maxRev,
              argMax(tuple(${EVENT_MUTABLE_FIELDS.join(', ')}), revision) AS currentMutable
            FROM event_v2
            WHERE toYYYYMM(createdAt) = {partition:UInt32}
            GROUP BY projectId, createdAt, id
          ) AS dst
            ON src.projectId = dst.projectId AND src.createdAt = dst.createdAt AND src.id = dst.id
          WHERE dst.maxRev = 0
             OR tuple(${EVENT_MUTABLE_FIELDS.map((f) => `src.${f}`).join(', ')}) != dst.currentMutable`,
        query_params: { partition: Number(partition) },
        clickhouse_settings: BACKFILL_QUERY_SETTINGS,
      });
    }

    if (writersStopped) {
      if (!(await partitionMatches(client, partition))) {
        throw new Error(`Partition ${partition}: verification failed after backfill`);
      }
      progress(`${label}: verified`);
    } else {
      progress(`${label}: copied (online pre-backfill; re-verify with --writers-stopped at cutover)`);
    }
    partitionsProcessed.push(partition);
  }

  return { partitionsProcessed, partitionsSkipped };
}
