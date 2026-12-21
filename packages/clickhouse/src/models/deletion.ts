import type { ClickHouseClient } from '@clickhouse/client-web';
import { formatClickhouseDate } from '@vemetric/common/date';
import { escape } from 'sqlstring';
import { clickhouseClient } from '../client';
import { EVENT_TABLE_NAME } from './event';
import { runMutationStatements } from '../utils/mutations';

// Deleting analytics data (deleted projects, single users of a project) with lightweight deletes.
//
// `ALTER TABLE … DELETE` rewrites every part that holds a matching row, all columns of it. Parts mix many projects,
// so deleting one project comes close to rewriting the table. A lightweight delete only writes a small mask
// (`_row_exists`) per affected part: the rows are hidden right away and dropped on later merges. Big old parts may not
// be merged for a long time, so `applyDeletedMasks` removes the masked rows physically, batched for all deletions.
//
// All statements run asynchronously in ClickHouse; we wait by polling `system.mutations` instead of keeping one HTTP
// request open for the whole time. ClickHouse retries failing mutations by itself, so a failure reason alone doesn't end
// the wait. If they aren't done by the deadline, they're killed, so a stuck mutation can't block every later one on the
// table; repeating the deletes in the next run is harmless.

/**
 * Every analytics table with per-project data, its analytics user id column, and the column with the time the hub
 * accepted a row's data. Deletions only touch these tables. When adding a table with a `projectId` column, add it
 * here: `checkTableList` fails every deletion run until then, so a forgotten table shows up as a failed job instead of
 * data that's silently kept.
 */
export const DELETION_TABLES = [
  { table: EVENT_TABLE_NAME, userIdColumn: 'userId', timeColumn: 'createdAt' },
  { table: 'session_v3', userIdColumn: 'userId', timeColumn: 'startedAt' },
  { table: 'device_v2', userIdColumn: 'userId', timeColumn: 'createdAt' },
  { table: 'user', userIdColumn: 'id', timeColumn: 'createdAt' },
] as const;

const DEFAULT_TIMEOUT_MS = 2 * 60 * 60 * 1000;
const DEFAULT_PARTITION_TIMEOUT_MS = 60 * 60 * 1000;
const CHUNK_SIZE = 500;
const SAFE_IDENTIFIER = /^[\w-]+$/;

const assertSafeIdentifier = (value: string, name: string) => {
  if (!SAFE_IDENTIFIER.test(value)) throw new Error(`Unexpected ${name}: ${value}`);
};

// Ids are numeric (UInt64), checked before they are inlined.
const toUInt64List = (ids: Array<string | bigint>) => {
  const values = ids.map(String);
  for (const value of values) {
    if (!/^\d+$/.test(value)) throw new Error(`Unexpected id: ${value}`);
  }
  return values.join(', ');
};

async function query<T>(
  sql: string,
  params: Record<string, unknown> = {},
  client: ClickHouseClient = clickhouseClient,
) {
  const result = await client.query({ query: sql, query_params: params, format: 'JSONEachRow' });
  return (await result.json()) as T[];
}

/**
 * Compares `DELETION_TABLES` with the database: throws if a MergeTree table has a `projectId` column but isn't listed,
 * or a listed table (or one of its columns) doesn't exist anymore.
 */
async function checkTableList(client: ClickHouseClient = clickhouseClient) {
  const rows = await query<{ table: string; columns: string[] }>(
    `SELECT table, groupArray(name) AS columns FROM system.columns
     WHERE database = currentDatabase()
       AND table IN (SELECT name FROM system.tables WHERE database = currentDatabase() AND engine LIKE '%MergeTree%')
     GROUP BY table`,
    {},
    client,
  );
  const columns = new Map(rows.map((row) => [row.table, row.columns]));
  const listed = new Set<string>(DELETION_TABLES.map((entry) => entry.table));

  const unlisted = rows
    .filter((row) => row.columns.includes('projectId') && !listed.has(row.table))
    .map((r) => r.table);
  const stale = DELETION_TABLES.filter((entry) => {
    const tableColumns = columns.get(entry.table) ?? [];
    return [entry.userIdColumn, entry.timeColumn, 'projectId'].some((column) => !tableColumns.includes(column));
  }).map((entry) => `${entry.table} (projectId, ${entry.userIdColumn}, ${entry.timeColumn})`);

  const problems = [
    ...(unlisted.length ? [`tables with projectId missing in DELETION_TABLES: ${unlisted.join(', ')}`] : []),
    ...(stale.length ? [`DELETION_TABLES entries not found in the database: ${stale.join(', ')}`] : []),
  ];
  if (problems.length > 0) {
    throw new Error(
      `Deletion table list is out of date (packages/clickhouse/src/models/deletion.ts): ${problems.join('; ')}`,
    );
  }
}

/**
 * Finds only the `event_v2` keys whose latest revision belongs to `users` (respecting `before`)
 * AND that still have an unmerged older revision owned by another user (e.g. a merged-away
 * anonymous id). Standard `userId IN (...)` deletion already handles unmoved and merged rows in
 * one mutation per user chunk (and masking an old revision of an event that later moved to another
 * user is harmless because the new owner's higher revision remains). Only these leftover cross-owner
 * keys need explicit `(createdAt, id)` deletes so older anonymous revisions cannot resurrect.
 */
async function buildUnmergedMovedEventDeleteStatements(
  chunks: Array<Array<{ project: string; users: string; before?: string }>>,
): Promise<Array<{ table: string; sql: string }>> {
  const statements: Array<{ table: string; sql: string }> = [];
  for (const chunk of chunks) {
    for (const { project, users, before } of chunk) {
      const beforeClause = before ? ` AND createdAt < toDateTime64('${before}', 3, 'UTC')` : '';
      const keys = await query<{ createdAt: string; id: string }>(
        `SELECT createdAt, id
         FROM ${EVENT_TABLE_NAME}
         WHERE projectId = ${project}${beforeClause}
           AND (createdAt, id) IN (
             SELECT createdAt, id
             FROM ${EVENT_TABLE_NAME}
             WHERE projectId = ${project} AND userId IN (${users})${beforeClause}
           )
         GROUP BY createdAt, id
         HAVING argMax(userId, revision) IN (${users}) AND countIf(userId NOT IN (${users})) > 0`,
      );
      for (let i = 0; i < keys.length; i += CHUNK_SIZE) {
        const tupleList = keys
          .slice(i, i + CHUNK_SIZE)
          .map(({ createdAt, id }) => `(toDateTime64(${escape(createdAt)}, 3, 'UTC'), ${escape(id)})`)
          .join(', ');
        statements.push({
          table: EVENT_TABLE_NAME,
          sql: `DELETE FROM \`${EVENT_TABLE_NAME}\` WHERE projectId = ${project} AND (createdAt, id) IN (${tupleList})`,
        });
      }
    }
  }
  return statements;
}

export const clickhouseDeletion = {
  checkTableList,

  /** Deletes all analytics data of the projects. */
  deleteProjects: async (projectIds: Array<string | bigint>, timeoutMs = DEFAULT_TIMEOUT_MS) => {
    if (projectIds.length === 0) return;
    await checkTableList();
    const statements: Array<{ table: string; sql: string }> = [];
    for (const { table } of DELETION_TABLES) {
      for (let i = 0; i < projectIds.length; i += CHUNK_SIZE) {
        const ids = toUInt64List(projectIds.slice(i, i + CHUNK_SIZE));
        statements.push({ table, sql: `DELETE FROM \`${table}\` WHERE projectId IN (${ids})` });
      }
    }
    await runMutationStatements(statements, { timeoutMs });
  },

  /** With `before`, only what the hub accepted before that time. */
  deleteUsers: async (
    groups: Array<{ projectId: string | bigint; userIds: Array<string | bigint>; before?: Date }>,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  ) => {
    const chunks: Array<Array<{ project: string; users: string; before?: string }>> = [[]];
    let chunkSize = 0;
    for (const group of groups) {
      const before = group.before && formatClickhouseDate(group.before);
      for (let i = 0; i < group.userIds.length; i += CHUNK_SIZE) {
        const userIds = group.userIds.slice(i, i + CHUNK_SIZE);
        if (chunkSize + userIds.length > CHUNK_SIZE) {
          chunks.push([]);
          chunkSize = 0;
        }
        chunks.at(-1)!.push({
          project: toUInt64List([group.projectId]),
          users: toUInt64List(userIds),
          before,
        });
        chunkSize += userIds.length;
      }
    }
    if (chunkSize === 0) return;

    await checkTableList();
    // Resolve and delete unmerged cross-owner keys BEFORE issuing userId-based deletes so that:
    // 1. argMax(userId, revision) still sees the deleted user's newer revision, and
    // 2. if a multi-wave run fails or times out partway through, retries still see remaining
    //    unmerged moved keys instead of masking the newer revision and stranding an older one.
    const unmergedMovedStatements = await buildUnmergedMovedEventDeleteStatements(chunks);
    const statements = [
      ...unmergedMovedStatements,
      ...DELETION_TABLES.flatMap(({ table, userIdColumn, timeColumn }) =>
        chunks.map((chunk) => ({
          table,
          sql: `DELETE FROM \`${table}\` WHERE ${chunk
            .map(
              ({ project, users, before }) =>
                `(projectId = ${project} AND ${userIdColumn} IN (${users})` +
                (before ? ` AND ${timeColumn} < toDateTime64('${before}', 3, 'UTC'))` : ')'),
            )
            .join(' OR ')}`,
        })),
      ),
    ];
    await runMutationStatements(statements, { timeoutMs });
  },

  /**
   * Physically removes all rows hidden by lightweight deletes, one partition at a time (rewriting only parts that
   * have masked rows). Running partitions sequentially spreads I/O and limits temporary extra disk space to a single
   * partition; `timeoutMs` applies per partition.
   */
  applyDeletedMasks: async (timeoutMs = DEFAULT_PARTITION_TIMEOUT_MS) => {
    await checkTableList();
    const tables = DELETION_TABLES.map(({ table }) => table);
    const partitions = await query<{ table: string; partition_id: string }>(
      `SELECT DISTINCT table, partition_id FROM system.parts
       WHERE database = currentDatabase()
         AND table IN {tables:Array(String)}
         AND active = 1
         AND has_lightweight_delete = 1
       ORDER BY table, partition_id`,
      { tables },
    );
    if (partitions.length === 0) return;

    for (const { table, partition_id } of partitions) {
      assertSafeIdentifier(table, 'table');
      assertSafeIdentifier(partition_id, 'partition_id');
    }

    for (const { table, partition_id } of partitions) {
      await runMutationStatements(
        [{ table, sql: `ALTER TABLE \`${table}\` APPLY DELETED MASK IN PARTITION ID '${partition_id}'` }],
        { timeoutMs },
      );
    }
  },

  /**
   * Every project id with data in the deletion tables, with the stored rows per table. Takes a client so scripts can use
   * their own connection (e.g. `CH_MIGRATIONS_*`).
   */
  getStoredProjects: async (client: ClickHouseClient = clickhouseClient) => {
    await checkTableList(client);
    const projects = new Map<string, Record<string, number>>();
    for (const { table } of DELETION_TABLES) {
      const rows = await query<{ projectId: string; rows: string }>(
        `SELECT toString(projectId) AS projectId, count() AS rows FROM \`${table}\` GROUP BY projectId`,
        {},
        client,
      );
      for (const row of rows) {
        projects.set(row.projectId, { ...projects.get(row.projectId), [table]: Number(row.rows) });
      }
    }
    return projects;
  },
};
