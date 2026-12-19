import { TableClient } from '@azure/data-tables';

// One table, two kinds of partitions:
//   PartitionKey = "2026-07-24" (a day key) → that day's entries, RowKey = uuid
//   PartitionKey = "player"                 → legacy all-time aggregates, RowKey = uuid
// Uses the function app's own storage account (AzureWebJobsStorage), so no
// extra connection string needs configuring.
const TABLE_NAME = 'leaderboard';

export type DayEntity = {
  partitionKey: string;
  rowKey: string;
  nickname: string;
  score: number;
  guess: number;
  octave: string;
  wobble: number;
};

let client: TableClient | null = null;
let tableReady: Promise<void> | null = null;

export function getTable(): TableClient {
  if (!client) {
    const conn = process.env.AzureWebJobsStorage;
    if (!conn) throw new Error('AzureWebJobsStorage is not configured');
    client = TableClient.fromConnectionString(conn, TABLE_NAME);
  }
  return client;
}

/** Idempotent create — awaited once per instance, cheap thereafter. */
export function ensureTable(): Promise<void> {
  if (!tableReady) {
    tableReady = createIfMissing(getTable()).catch((err) => {
      tableReady = null;
      throw err;
    });
  }
  return tableReady;
}

function createIfMissing(table: TableClient): Promise<void> {
  return table.createTable().then(
    () => undefined,
    (err) => {
      // 409 TableAlreadyExists is the normal warm path
      if ((err as { statusCode?: number })?.statusCode !== 409) throw err;
    }
  );
}

// ---------- Web Push subscriptions (table: pushsubs) ----------
// PartitionKey "sub", RowKey = sha256(endpoint). One row per browser mailbox.
// `tz` is the subscriber's IANA timezone so the hourly sender can ping
// everyone at the same *local* hour, since TempoTuner days are local days.
// `uuid` is the anonymous device uuid, so the sender can skip players who
// already played today.

export type PushEntity = {
  partitionKey: string;
  rowKey: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  tz: string;
  createdAt: string;
  /** device uuid (lowercase); absent on rows from older clients until they resync */
  uuid?: string;
  /** the subscriber-local day key last notified — guards against double sends */
  lastSentDay?: string;
};

let pushClient: TableClient | null = null;
let pushReady: Promise<void> | null = null;

export function getPushTable(): TableClient {
  if (!pushClient) {
    const conn = process.env.AzureWebJobsStorage;
    if (!conn) throw new Error('AzureWebJobsStorage is not configured');
    pushClient = TableClient.fromConnectionString(conn, 'pushsubs');
  }
  return pushClient;
}

export function ensurePushTable(): Promise<void> {
  if (!pushReady) {
    pushReady = createIfMissing(getPushTable()).catch((err) => {
      pushReady = null;
      throw err;
    });
  }
  return pushReady;
}

// ---------- Cheat review (tables: flags, reveals) ----------
// Neither table is read by the leaderboard: a flag is a note for a human to
// review, never an automatic penalty.

/** One row per suspicious submission. PartitionKey = day, RowKey = `${uuid}_${ms}`. */
export type FlagEntity = {
  partitionKey: string;
  rowKey: string;
  uuid: string;
  /** '' for anonymous (not-on-the-leaderboard) runs */
  nickname: string;
  /** whether this submission became the leaderboard entry */
  stored: boolean;
  score: number;
  guess: number;
  wobble: number;
  /** comma-separated reason codes, see lib/flags.ts */
  reasons: string;
  /** JSON: per-check details */
  detail: string;
  /** JSON: the exact bpms array as posted */
  bpms: string;
  ipHash: string;
  userAgent: string;
  submittedAt: string;
};

/**
 * PartitionKey = day, RowKey = `${ipHash}_${uuid}`: which uuids an IP saw the
 * answer with. Written for every scored run, anonymous ones included, so it
 * doubles as "who played today" for pushDaily's skip-if-played check.
 */
export type RevealEntity = {
  partitionKey: string;
  rowKey: string;
  firstAt: string;
};

function lazyTable(name: string) {
  let c: TableClient | null = null;
  let ready: Promise<void> | null = null;
  const get = (): TableClient => {
    if (!c) {
      const conn = process.env.AzureWebJobsStorage;
      if (!conn) throw new Error('AzureWebJobsStorage is not configured');
      c = TableClient.fromConnectionString(conn, name);
    }
    return c;
  };
  const ensure = (): Promise<TableClient> => {
    if (!ready) {
      ready = createIfMissing(get()).catch((err) => {
        ready = null;
        throw err;
      });
    }
    return ready.then(get);
  };
  return ensure;
}

export const flagsTable = lazyTable('flags');
export const revealsTable = lazyTable('reveals');
