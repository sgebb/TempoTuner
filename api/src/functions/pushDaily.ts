import { app, InvocationContext, Timer } from '@azure/functions';
import { odata } from '@azure/data-tables';
import webpush from 'web-push';
import { dailyNumber } from '../../../shared/scoring';
import { songForDay } from '../lib/songs';
import { PushEntity, RevealEntity, ensurePushTable, getPushTable, revealsTable } from '../lib/store';

/**
 * Hourly fan-out of the daily reminder. TempoTuner days are local days, so
 * instead of one global send time every subscriber is pinged at SEND_HOUR in
 * their own timezone (stored at subscribe time). Subscribers whose device
 * uuid already scored a run for their local day are skipped — it's a "you
 * haven't played yet" reminder. `lastSentDay` makes a retried or doubled
 * timer tick harmless.
 *
 * Push services answer 404/410 for subscriptions the user revoked (permission
 * pulled, app uninstalled), and those rows are deleted as we go — the table
 * cleans itself.
 *
 * Needs VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY (optionally VAPID_SUBJECT) in the
 * function app settings; without them the timer no-ops with a warning.
 */

const SEND_HOUR = 10; // local time — a daytime nudge, not a midnight buzz
const SEND_CONCURRENCY = 25;

/** The subscriber's local day key and hour right now. */
function localNow(tz: string, now: Date): { dayKey: string; hour: number } | null {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now);
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    return { dayKey: `${get('year')}-${get('month')}-${get('day')}`, hour: Number(get('hour')) };
  } catch {
    return null;
  }
}

/**
 * Device uuids that scored a run on `dayKey`, from the reveals table (written
 * for every scored run, anonymous ones included; RowKey = `${ipHash}_${uuid}`).
 */
async function playersWhoPlayed(dayKey: string, context: InvocationContext): Promise<Set<string>> {
  const played = new Set<string>();
  try {
    const reveals = await revealsTable();
    for await (const r of reveals.listEntities<RevealEntity>({
      queryOptions: { filter: odata`PartitionKey eq ${dayKey}`, select: ['RowKey'] },
    })) {
      const key = r.rowKey ?? '';
      played.add(key.slice(key.indexOf('_') + 1));
    }
  } catch (err) {
    // storage hiccup: better a redundant ping than none
    context.warn(`pushDaily: could not read plays for ${dayKey}, not skipping anyone`, err);
  }
  return played;
}

export async function pushDaily(_timer: Timer, context: InvocationContext): Promise<void> {
  const publicKey = process.env.VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  if (!publicKey || !privateKey) {
    context.warn('pushDaily: VAPID keys not configured, skipping');
    return;
  }
  webpush.setVapidDetails(process.env.VAPID_SUBJECT ?? 'https://tempotuner.app', publicKey, privateKey);

  await ensurePushTable();
  const table = getPushTable();
  const now = new Date();

  const due: { sub: PushEntity; dayKey: string }[] = [];
  for await (const e of table.listEntities<PushEntity>()) {
    const sub = e as PushEntity;
    const local = localNow(sub.tz, now);
    if (!local || local.hour !== SEND_HOUR || sub.lastSentDay === local.dayKey) continue;
    due.push({ sub, dayKey: local.dayKey });
  }
  if (due.length === 0) return;

  // Local days differ per subscriber, so read each distinct day's partition once.
  const playedByDay = new Map<string, Set<string>>();
  for (const dayKey of new Set(due.map((d) => d.dayKey))) {
    playedByDay.set(dayKey, await playersWhoPlayed(dayKey, context));
  }
  const toSend = due.filter(({ sub, dayKey }) => !sub.uuid || !playedByDay.get(dayKey)?.has(sub.uuid));
  const skipped = due.length - toSend.length;

  let sent = 0;
  let dropped = 0;
  let failed = 0;
  for (let i = 0; i < toSend.length; i += SEND_CONCURRENCY) {
    await Promise.all(
      toSend.slice(i, i + SEND_CONCURRENCY).map(async ({ sub, dayKey }) => {
        const num = dailyNumber(dayKey);
        const song = songForDay(num);
        const payload = JSON.stringify({
          title: `TempoTuner #${num} is waiting 🎵`,
          body: `You haven't played today: ${song.title} by ${song.artist}. How well do you know the beat?`,
          url: '/',
        });
        try {
          await webpush.sendNotification(
            { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
            payload,
            { TTL: 12 * 3600 } // a ping that arrives after the day is over is just noise
          );
          sent++;
          await table
            .updateEntity({ partitionKey: sub.partitionKey, rowKey: sub.rowKey, lastSentDay: dayKey }, 'Merge')
            .catch(() => undefined);
        } catch (err) {
          const status = (err as { statusCode?: number }).statusCode;
          if (status === 404 || status === 410) {
            dropped++;
            await table.deleteEntity(sub.partitionKey, sub.rowKey).catch(() => undefined);
          } else {
            failed++;
            context.warn(`pushDaily: send failed (${status ?? 'no status'})`);
          }
        }
      })
    );
  }
  context.log(
    `pushDaily: ${sent} sent, ${skipped} skipped (already played), ${dropped} dropped (revoked), ${failed} failed of ${due.length} due`
  );
}

app.timer('pushDaily', {
  schedule: '0 0 * * * *', // top of every hour
  handler: pushDaily,
});
