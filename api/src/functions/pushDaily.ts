import { app, InvocationContext, Timer } from '@azure/functions';
import webpush from 'web-push';
import { dailyNumber } from '../../../shared/scoring';
import { songForDay } from '../lib/songs';
import { PushEntity, ensurePushTable, getPushTable } from '../lib/store';

/**
 * Hourly fan-out of the "today's song is live" ping. TempoTuner days are
 * local days, so instead of one global send time every subscriber is pinged
 * at SEND_HOUR in their own timezone (stored at subscribe time). `lastSentDay`
 * makes a retried or doubled timer tick harmless.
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

  let sent = 0;
  let dropped = 0;
  let failed = 0;
  for (let i = 0; i < due.length; i += SEND_CONCURRENCY) {
    await Promise.all(
      due.slice(i, i + SEND_CONCURRENCY).map(async ({ sub, dayKey }) => {
        const num = dailyNumber(dayKey);
        const song = songForDay(num);
        const payload = JSON.stringify({
          title: `TempoTuner #${num} is live 🎵`,
          body: `Today's song: ${song.title} by ${song.artist}. How well do you know the beat?`,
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
  context.log(`pushDaily: ${sent} sent, ${dropped} dropped (revoked), ${failed} failed of ${due.length} due`);
}

app.timer('pushDaily', {
  schedule: '0 0 * * * *', // top of every hour
  handler: pushDaily,
});
