import { app, HttpRequest, HttpResponseInit, InvocationContext } from '@azure/functions';
import { createHash } from 'node:crypto';
import { rateLimit } from '../lib/rateLimit';
import { PushEntity, ensurePushTable, getPushTable } from '../lib/store';

/**
 * Web Push subscription registry. The browser hands us a PushSubscription
 * (endpoint + encryption keys) plus its timezone and device uuid; pushDaily.ts
 * sends the daily reminder, skipping players who already played. Rows are
 * keyed by a hash of the endpoint, so subscribing is idempotent (the client
 * re-sends on every app start to keep the row fresh) and unsubscribing is a
 * plain delete.
 */

const MAX_ENDPOINT_LENGTH = 1024;
const MAX_KEY_LENGTH = 256;
const B64URL_RE = /^[A-Za-z0-9_-]+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const bad = (error: string): HttpResponseInit => ({ status: 400, jsonBody: { error } });

const rowKeyFor = (endpoint: string) => createHash('sha256').update(endpoint).digest('hex');

function validEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== 'string' || endpoint.length > MAX_ENDPOINT_LENGTH) return false;
  try {
    return new URL(endpoint).protocol === 'https:';
  } catch {
    return false;
  }
}

function validTimeZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

async function readJson(req: HttpRequest): Promise<Record<string, unknown> | null> {
  try {
    const body = await req.json();
    return body && typeof body === 'object' ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function pushSubscribe(req: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {
  const limited = rateLimit(req, 'push', 10);
  if (limited) return limited;

  const body = await readJson(req);
  if (!body) return bad('invalid JSON');

  // the standard PushSubscription.toJSON() shape
  const sub = body.subscription as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | undefined;
  if (!sub || !validEndpoint(sub.endpoint)) return bad('invalid subscription endpoint');
  const { p256dh, auth } = sub.keys ?? {};
  if (
    typeof p256dh !== 'string' || !B64URL_RE.test(p256dh) || p256dh.length > MAX_KEY_LENGTH ||
    typeof auth !== 'string' || !B64URL_RE.test(auth) || auth.length > MAX_KEY_LENGTH
  ) {
    return bad('invalid subscription keys');
  }
  const tz = validTimeZone(body.tz) ? body.tz : 'Europe/Oslo';

  const entity: PushEntity = {
    partitionKey: 'sub',
    rowKey: rowKeyFor(sub.endpoint),
    endpoint: sub.endpoint,
    p256dh,
    auth,
    tz,
    createdAt: new Date().toISOString(),
  };
  if (typeof body.uuid === 'string' && UUID_RE.test(body.uuid)) entity.uuid = body.uuid.toLowerCase();

  try {
    await ensurePushTable();
    // Merge, not Replace: the client re-subscribes on every app start, and
    // that must not wipe lastSentDay (which would allow a same-day resend).
    await getPushTable().upsertEntity(entity, 'Merge');
    return { status: 201, jsonBody: { ok: true } };
  } catch (err) {
    context.error('push subscribe failed', err);
    return { status: 500, jsonBody: { error: 'storage error' } };
  }
}

export async function pushUnsubscribe(req: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {
  const limited = rateLimit(req, 'push', 10);
  if (limited) return limited;

  const body = await readJson(req);
  if (!body) return bad('invalid JSON');
  if (!validEndpoint(body.endpoint)) return bad('invalid endpoint');

  try {
    await ensurePushTable();
    await getPushTable().deleteEntity('sub', rowKeyFor(body.endpoint));
  } catch (err) {
    // already gone is success; anything else is still "ok" — the browser-side
    // unsubscribe is what actually stops delivery, and dead rows self-clean
    if ((err as { statusCode?: number }).statusCode !== 404) context.error('push unsubscribe failed', err);
  }
  return { status: 200, jsonBody: { ok: true } };
}

app.http('pushSubscribe', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'push/subscribe',
  handler: pushSubscribe,
});

app.http('pushUnsubscribe', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'push/unsubscribe',
  handler: pushUnsubscribe,
});
