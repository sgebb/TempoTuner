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
// PartitionKey "sub", RowKey = sha256(endpoint). One row per browser mailbox;
// no player identity involved. `tz` is the subscriber's IANA timezone so the
// hourly sender can ping everyone at the same *local* hour, since TempoTuner
// days are local days.

export type PushEntity = {
  partitionKey: string;
  rowKey: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  tz: string;
  createdAt: string;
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
