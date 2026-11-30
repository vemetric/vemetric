import type { ClickHouseClient } from '@clickhouse/client-web';
import { clickhouseClient } from '../client';

export const DEFAULT_MUTATION_POLL_INTERVAL_MS = 5_000;
// Cap concurrent unfinished mutations per wave well below ClickHouse's default delay/throw limits (500/1000).
export const MAX_IN_FLIGHT_MUTATIONS = 50;

export interface PendingMutation {
  table: string;
  mutation_id: string;
  parts_to_do?: number | string;
  latest_fail_reason: string;
}

export interface WaitForMutationsOptions {
  client?: ClickHouseClient;
  /** Only wait for mutations created at or after this ClickHouse DateTime string. */
  since?: string;
  /** Kill pending mutations and throw if they are still running after this duration. */
  timeoutMs?: number;
  pollIntervalMs?: number;
  /** Return once pending count is at or below this threshold (default 0 = wait until all finish). */
  maxPending?: number;
  onPending?: (pending: PendingMutation[]) => void;
}

async function serverNow(client: ClickHouseClient) {
  const result = await client.query({ query: 'SELECT toString(now()) AS now', format: 'JSONEachRow' });
  const [row] = (await result.json()) as Array<{ now: string }>;
  return row.now;
}

// Mutation ids are numbered per table, so the same id can exist on another table: kill exact (table, id) pairs.
export async function killMutations(
  mutations: Array<{ table: string; mutation_id: string }>,
  client: ClickHouseClient = clickhouseClient,
) {
  for (const value of mutations.flatMap((mutation) => [mutation.table, mutation.mutation_id])) {
    if (!/^[\w.-]+$/.test(value)) throw new Error(`Unexpected mutation table or id: ${value}`);
  }
  const pairs = mutations.map((mutation) => `('${mutation.table}', '${mutation.mutation_id}')`).join(', ');
  await client.command({
    query: `KILL MUTATION WHERE database = currentDatabase() AND (table, mutation_id) IN (${pairs})`,
  });
}

/**
 * Polls `system.mutations` until unfinished mutations on `tables` drop to `maxPending` (default 0).
 * ClickHouse retries failing mutations automatically, so a failure reason alone doesn't end the wait.
 * When `timeoutMs` is set and exceeded, unfinished mutations are killed and an error is thrown.
 */
export async function waitForMutations(tables: string[], options: WaitForMutationsOptions = {}) {
  const {
    client = clickhouseClient,
    since,
    timeoutMs,
    pollIntervalMs = DEFAULT_MUTATION_POLL_INTERVAL_MS,
    maxPending = 0,
    onPending,
  } = options;

  const deadline = timeoutMs !== undefined ? Date.now() + timeoutMs : undefined;
  let lastFailReason = '';

  for (;;) {
    const result = await client.query({
      query: `SELECT table, mutation_id, parts_to_do, latest_fail_reason FROM system.mutations
       WHERE database = currentDatabase() AND table IN {tables:Array(String)}${since ? ' AND create_time >= {since:DateTime}' : ''}
         AND is_done = 0`,
      query_params: since ? { tables, since } : { tables },
      format: 'JSONEachRow',
    });
    const pending = (await result.json()) as PendingMutation[];
    if (pending.length <= maxPending) return;

    const failed = pending.find((mutation) => mutation.latest_fail_reason);
    if (failed) lastFailReason = `${failed.table}: ${failed.latest_fail_reason}`;
    onPending?.(pending);

    if (deadline !== undefined && Date.now() > deadline) {
      await killMutations(pending, client);
      throw new Error(
        `Mutations not done after ${timeoutMs! / 1000}s, killed: ${pending.map((m) => `${m.table} ${m.mutation_id}`).join(', ')}` +
          (lastFailReason ? `. Last failure: ${lastFailReason}` : ''),
      );
    }
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }
}

export interface RunMutationStatementsOptions {
  client?: ClickHouseClient;
  timeoutMs: number;
  maxInFlight?: number;
  pollIntervalMs?: number;
}

/**
 * Runs asynchronous ClickHouse mutation statements in bounded waves, waiting for each wave to finish
 * via `system.mutations` before queueing the next so the server's unfinished-mutation limits aren't hit.
 */
export async function runMutationStatements(
  statements: Array<{ table: string; sql: string }>,
  options: RunMutationStatementsOptions,
) {
  if (statements.length === 0) return;
  const { client = clickhouseClient, timeoutMs, maxInFlight = MAX_IN_FLIGHT_MUTATIONS, pollIntervalMs } = options;
  const deadline = Date.now() + timeoutMs;

  for (let offset = 0; offset < statements.length; offset += maxInFlight) {
    const wave = statements.slice(offset, offset + maxInFlight);
    const since = await serverNow(client);
    for (const { sql } of wave) {
      await client.command({
        query: sql,
        clickhouse_settings: { lightweight_deletes_sync: '0', mutations_sync: '0' },
      });
    }
    const remainingMs = Math.max(0, deadline - Date.now());
    await waitForMutations(Array.from(new Set(wave.map((statement) => statement.table))), {
      client,
      since,
      timeoutMs: remainingMs,
      pollIntervalMs,
    });
  }
}
