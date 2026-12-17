import { createHash } from 'node:crypto';
import { HttpRequest, InvocationContext } from '@azure/functions';
import { clientIp } from './rateLimit';
import { FlagEntity, flagsTable, RevealEntity, revealsTable } from './store';

// Warn-only cheat signals. Nothing here rejects or hides a run: a flag just
// stores the exact submission so a human can look at it (GET /api/flags).
// The code is public, so a determined bot author can read these checks and
// dodge them — they're meant to catch the low-effort cases and to collect
// data, not to be a wall.

/**
 * Browsers round performance.now() to a fixed step: 100µs in Chrome, 1ms in
 * Safari/Firefox, 5µs/20µs when cross-origin isolated, 1/60s with Firefox's
 * resistFingerprinting. The app sends 60000/dt where dt is a difference of two
 * such timestamps, so 60000/bpm should land on one of these grids (to within
 * float error). 5µs divides 20µs, 100µs and 1ms, so two grids cover them all.
 * Hand-made decimals like 143.2817 almost never do.
 */
const TIMER_GRIDS_MS = [0.005, 1000 / 60];
const GRID_TOLERANCE_MS = 1e-6;
/** One stray interval could be a fluke of some browser we don't know about. */
const OFF_GRID_FLAG_AT = 2;

function onGrid(dtMs: number, grid: number): boolean {
  const steps = dtMs / grid;
  return Math.abs(steps - Math.round(steps)) * grid < GRID_TOLERANCE_MS;
}

/** How many intervals can't have come from a browser timer. */
export function offGridCount(bpms: number[]): number {
  const dts = bpms.map((b) => 60000 / b);
  // The whole run comes from one browser, so all intervals share one grid:
  // take the grid that explains the most of them.
  const best = Math.max(...TIMER_GRIDS_MS.map((g) => dts.filter((dt) => onGrid(dt, g)).length));
  return dts.length - best;
}

export type Reason = 'off-timer-grid' | 'ip-saw-answer';

/** Hash with a secret salt and the day, so hashes can't be reversed or linked across days. */
export function hashIp(ip: string, day: string): string {
  const salt = process.env.IP_HASH_SALT || process.env.AzureWebJobsStorage || '';
  return createHash('sha256').update(`${salt}|${day}|${ip}`).digest('hex').slice(0, 32);
}

type Submission = {
  req: HttpRequest;
  day: string;
  uuid: string;
  nickname: string | null;
  bpms: number[];
  result: { score: number; guess: number; wobble: number };
  stored: boolean;
};

/**
 * Run the checks, store a flag row if any fire, and record that this IP has
 * now seen today's answer. Never throws: a review aid must not break scoring.
 */
export async function reviewSubmission(s: Submission, context: InvocationContext): Promise<void> {
  try {
    const uuid = s.uuid.toLowerCase();
    const ipHash = hashIp(clientIp(s.req), s.day);
    const reasons: Reason[] = [];
    const detail: Record<string, unknown> = {};

    const offGrid = offGridCount(s.bpms);
    detail.offGrid = offGrid;
    if (offGrid >= OFF_GRID_FLAG_AT) reasons.push('off-timer-grid');

    // Did another uuid on this IP already get today's answer back? That's
    // what probing looks like — but also what a family on one Wi-Fi looks
    // like, so it's only ever a warning. Only leaderboard runs matter here.
    const reveals = await revealsTable();
    if (s.nickname) {
      const others: string[] = [];
      for await (const r of reveals.listEntities<RevealEntity>({
        queryOptions: {
          // RowKeys are `${ipHash}_${uuid}`; '`' sorts right after '_'
          filter: `PartitionKey eq '${s.day}' and RowKey ge '${ipHash}_' and RowKey lt '${ipHash}\`'`,
        },
      })) {
        const other = r.rowKey!.slice(ipHash.length + 1);
        if (other !== uuid) others.push(other);
      }
      if (others.length) {
        reasons.push('ip-saw-answer');
        detail.otherUuidsOnIp = others;
      }
    }
    await reveals
      .createEntity<RevealEntity>({ partitionKey: s.day, rowKey: `${ipHash}_${uuid}`, firstAt: new Date().toISOString() })
      .catch((err) => {
        if ((err as { statusCode?: number })?.statusCode !== 409) throw err; // already recorded
      });

    if (!reasons.length) return;
    const flags = await flagsTable();
    await flags.createEntity<FlagEntity>({
      partitionKey: s.day,
      rowKey: `${uuid}_${Date.now()}`,
      uuid,
      nickname: s.nickname ?? '',
      stored: s.stored,
      score: s.result.score,
      guess: s.result.guess,
      wobble: s.result.wobble,
      reasons: reasons.join(','),
      detail: JSON.stringify(detail),
      bpms: JSON.stringify(s.bpms),
      ipHash,
      userAgent: (s.req.headers.get('user-agent') ?? '').slice(0, 300),
      submittedAt: new Date().toISOString(),
    });
    context.log(`flagged: day=${s.day} uuid=${uuid} nick=${s.nickname ?? '-'} reasons=${reasons.join(',')}`);
  } catch (err) {
    context.warn(`flag review failed: ${(err as Error).message}`);
  }
}
