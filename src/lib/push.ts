// Daily "you haven't played yet" reminder via Web Push. The subscription lives
// in the browser's push manager; the API keeps the delivery address, timezone
// and device uuid (api/src/functions/push.ts), and pings at 10:00 local time
// unless that uuid already played today. Opt-out lives in the help sheet;
// revoking notification permission in the browser/OS also stops delivery, and
// the server drops dead subscriptions.
//
// The VAPID public key identifies our sender to the push service. It is not a
// secret — the paired PRIVATE key lives only in the function app settings.

import { API_BASE, apiConfigured, getUuid } from './leaderboard';

const VAPID_PUBLIC_KEY =
  'BErH-QXSGExmxpJHitf00R3UbfWVUN1w-wUezH5T5k-oJqVHlRlT1qtroTqVP_BNpwIqgYB15zM9RsQa2cYREow';

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

export function onPushStateChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** The service worker is only registered in production builds (main.tsx). */
async function registration(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null;
  return (await navigator.serviceWorker.getRegistration()) ?? null;
}

/**
 * Whether it makes sense to offer the toggle at all. iOS only exposes
 * PushManager inside an installed home-screen app, so in Safari proper this
 * is false and nothing is shown.
 */
export async function canOfferPush(): Promise<boolean> {
  return (
    apiConfigured() &&
    'Notification' in window &&
    'PushManager' in window &&
    Notification.permission !== 'denied' &&
    (await registration()) !== null
  );
}

export async function isPushEnabled(): Promise<boolean> {
  if (!('Notification' in window) || Notification.permission !== 'granted') return false;
  const reg = await registration();
  return !!reg && (await reg.pushManager.getSubscription()) !== null;
}

function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

const post = (path: string, body: unknown) =>
  fetch(`${API_BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

const sendSubscription = (sub: PushSubscription) =>
  post('/push/subscribe', {
    subscription: sub.toJSON(),
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
    uuid: getUuid(),
  });

/**
 * If this device is already subscribed, re-send the subscription (called on
 * app start). Idempotent server-side; it backfills the uuid on rows from older
 * clients, follows timezone changes, and restores a lost server row.
 */
export async function resyncPush(): Promise<void> {
  if (!apiConfigured() || !('Notification' in window) || Notification.permission !== 'granted') return;
  const sub = await (await registration())?.pushManager.getSubscription().catch(() => null);
  if (sub) await sendSubscription(sub).catch(() => undefined);
}

/** Ask for permission (must run from a user gesture) and subscribe. */
export async function enablePush(): Promise<boolean> {
  const reg = await registration();
  if (!reg || !(await canOfferPush())) return false;
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    notify();
    return false;
  }
  try {
    const sub =
      (await reg.pushManager.getSubscription()) ??
      (await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
      }));
    const res = await sendSubscription(sub);
    if (!res.ok) {
      // the server never saw it — don't leave a half-enabled state behind
      await sub.unsubscribe().catch(() => undefined);
      return false;
    }
    notify();
    return true;
  } catch {
    return false;
  }
}

export async function disablePush(): Promise<void> {
  const reg = await registration();
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return;
  const endpoint = sub.endpoint;
  await sub.unsubscribe().catch(() => undefined);
  // best effort — a dead row also self-cleans on the next send
  void post('/push/unsubscribe', { endpoint }).catch(() => undefined);
  notify();
}
