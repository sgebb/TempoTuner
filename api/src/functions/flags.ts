import { app, HttpRequest, HttpResponseInit } from '@azure/functions';
import { FlagEntity, flagsTable } from '../lib/store';

const DEFAULT_DAYS = 7;
const MAX_DAYS = 90;

/**
 * Review list of flagged submissions, newest first. Protected by a function
 * key (authLevel 'function'): call it as /api/flags?code=<key>&days=14.
 * Get the key from the portal (Functions → flags → Function Keys) or
 * `az functionapp function keys list -n tempotuner-api -g tempotuner-rg --function-name flags`.
 */
export async function flags(req: HttpRequest): Promise<HttpResponseInit> {
  const daysRaw = Number(req.query.get('days') ?? DEFAULT_DAYS);
  const days = Number.isFinite(daysRaw) ? Math.min(MAX_DAYS, Math.max(1, Math.floor(daysRaw))) : DEFAULT_DAYS;
  // day keys are user-local; one extra day of slack covers every timezone
  const since = new Date(Date.now() - (days + 1) * 86400000).toISOString().slice(0, 10);

  const table = await flagsTable();
  const rows: unknown[] = [];
  for await (const e of table.listEntities<FlagEntity>({
    queryOptions: { filter: `PartitionKey ge '${since}'` },
  })) {
    rows.push({
      day: e.partitionKey,
      submittedAt: e.submittedAt,
      nickname: e.nickname || null,
      uuid: e.uuid,
      onLeaderboard: e.stored,
      score: e.score,
      guess: e.guess,
      wobble: e.wobble,
      reasons: e.reasons.split(','),
      detail: JSON.parse(e.detail),
      bpms: JSON.parse(e.bpms),
      ipHash: e.ipHash,
      userAgent: e.userAgent,
    });
  }
  rows.sort((a, b) =>
    (b as { submittedAt: string }).submittedAt.localeCompare((a as { submittedAt: string }).submittedAt)
  );

  return { status: 200, headers: { 'Cache-Control': 'no-store' }, jsonBody: { days, count: rows.length, flags: rows } };
}

app.http('flags', {
  methods: ['GET'],
  authLevel: 'function',
  route: 'flags',
  handler: flags,
});
