/* eslint-disable no-console */
/**
 * Partition-by-partition backfill from legacy `event` to `event_v2`.
 *
 * Usage:
 *   # Optional online pre-backfill of closed historical months while prod stays live:
 *   bun run backfill-event -- --before-current-month
 *
 *   # Final cutover with all ClickHouse writers (workers) stopped:
 *   bun run backfill-event -- --writers-stopped
 *
 *   # Single partition or resume:
 *   bun run backfill-event -- --writers-stopped --partition=202611
 *   bun run backfill-event -- --writers-stopped --from-partition=202609
 *   bun run backfill-event -- --verify-only
 */
import { createClient } from '@clickhouse/client-web';
import { backfillEvents } from '../event-backfill';

const args = process.argv.slice(2);
const hasFlag = (flag: string) => args.includes(flag);
const flagValues = (prefix: string) =>
  args.filter((arg) => arg.startsWith(prefix)).map((arg) => arg.slice(prefix.length));

const writersStopped = hasFlag('--writers-stopped');
const beforeCurrentMonth = hasFlag('--before-current-month');
const verifyOnly = hasFlag('--verify-only');
const partitions = flagValues('--partition=');
const fromPartition = flagValues('--from-partition=')[0];

const client = createClient({
  database: process.env.CH_MIGRATIONS_DB ?? process.env.CLICKHOUSE_DB ?? 'vemetric',
  host: process.env.CH_MIGRATIONS_HOST ?? process.env.CLICKHOUSE_HOST ?? 'http://localhost:8123',
  username: process.env.CH_MIGRATIONS_USER ?? process.env.CLICKHOUSE_USER ?? 'default',
  password: process.env.CH_MIGRATIONS_PASSWORD ?? process.env.CLICKHOUSE_PASSWORD ?? '',
  request_timeout: 30 * 60 * 1000,
});

async function main() {
  try {
    const result = await backfillEvents(client, {
      writersStopped,
      beforeCurrentMonth,
      verifyOnly,
      partitions: partitions.length ? partitions : undefined,
      fromPartition,
      progress: (message) => console.log(message),
    });
    console.log(
      `Done. Copied ${result.partitionsProcessed.length} partition(s), skipped ${result.partitionsSkipped.length} already-synced partition(s).`,
    );
  } finally {
    await client.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
