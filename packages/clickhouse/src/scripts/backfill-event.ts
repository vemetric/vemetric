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

const database = process.env.CH_MIGRATIONS_DB ?? process.env.CLICKHOUSE_DB ?? 'vemetric';
const url = process.env.CH_MIGRATIONS_HOST ?? process.env.CLICKHOUSE_HOST ?? 'http://localhost:8123';
const username = process.env.CH_MIGRATIONS_USER ?? process.env.CLICKHOUSE_USER ?? 'default';

function promptSecret(promptText: string): Promise<string> {
  return new Promise((resolve) => {
    const { stdin, stdout } = process;
    stdout.write(promptText);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');

    let value = '';
    const cleanup = () => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off('data', onData);
      stdout.write('\n');
    };

    const onData = (chunk: string) => {
      // Strip bracketed-paste markers if the terminal wraps pasted text.
      const cleaned = chunk.replaceAll('\u001b[200~', '').replaceAll('\u001b[201~', '');
      for (const ch of cleaned) {
        if (ch === '\r' || ch === '\n') {
          cleanup();
          resolve(value);
          return;
        }
        if (ch === '\u0003') {
          cleanup();
          process.exit(130);
        }
        if (ch === '\u007f' || ch === '\b') {
          value = value.slice(0, -1);
        } else {
          value += ch;
        }
      }
    };

    stdin.on('data', onData);
  });
}

async function main() {
  console.log(`Target: ${url} (db: ${database}, user: ${username})`);
  const envPassword = process.env.CH_MIGRATIONS_PASSWORD ?? process.env.CLICKHOUSE_PASSWORD;
  const password =
    envPassword !== undefined
      ? envPassword
      : process.stdin.isTTY
        ? await promptSecret('ClickHouse password: ')
        : '';

  const client = createClient({
    database,
    url,
    username,
    password,
    request_timeout: 30 * 60 * 1000,
    clickhouse_settings: {
      send_progress_in_http_headers: 1,
      http_headers_progress_interval_ms: '30000',
    },
  });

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
