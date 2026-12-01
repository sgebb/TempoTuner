import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { DailyResult, dailyNumber, shiftDateKey } from '../lib/daily';
import {
  LeaderboardData,
  apiConfigured,
  fetchLeaderboard,
  getNickname,
  maybeSubmitToday,
  saveNickname,
} from '../lib/leaderboard';

type Props = {
  /** the real today — the newest day the arrows can reach */
  todayKey: string;
  /** the day the daily tab opens on (a past day when opened from the calendar) */
  initialDay?: string;
  todayResult: DailyResult | undefined;
  onClose: () => void;
};

const MEDALS = ['🥇', '🥈', '🥉'];
const rankBadge = (rank: number) => MEDALS[rank - 1] ?? `${rank}.`;
const DEFAULT_ALL_TIME_RULES = { attemptWindow: 20, scoresCounted: 15, minimumGames: 8 };
// rapid ‹ › clicks settle before fetching — the endpoint is rate-limited
const NAV_DEBOUNCE_MS = 220;

// Session cache for settled days. Today and yesterday can still gain scores
// (yesterday is still open somewhere on Earth), so those always refetch.
const boardCache = new Map<string, LeaderboardData>();

const LeaderboardSheet = ({ todayKey, initialDay, todayResult, onClose }: Props) => {
  const [tab, setTab] = useState<'today' | 'alltime'>('today');
  const [boardDay, setBoardDay] = useState(initialDay ?? todayKey);
  const [data, setData] = useState<LeaderboardData | null>(() => boardCache.get(initialDay ?? todayKey) ?? null);
  const [error, setError] = useState(false);
  const [joined, setJoined] = useState(() => getNickname() !== null);
  const [editing, setEditing] = useState(false);
  const [nickDraft, setNickDraft] = useState(() => getNickname() ?? '');
  const firstLoad = useRef(true);

  const load = useCallback(
    async (key: string, force = false) => {
      setError(false);
      const cached = boardCache.get(key);
      if (cached && !force) {
        setData(cached);
        return;
      }
      try {
        // only today's run can still be submitted
        if (key === todayKey) await maybeSubmitToday(todayKey, todayResult).catch(() => undefined);
        const fresh = await fetchLeaderboard(key);
        if (key < shiftDateKey(todayKey, -1)) boardCache.set(key, fresh);
        setData(fresh);
      } catch {
        setError(true);
      }
    },
    [todayKey, todayResult]
  );

  useEffect(() => {
    if (!apiConfigured()) return;
    if (firstLoad.current) {
      firstLoad.current = false;
      load(boardDay);
      return;
    }
    const t = window.setTimeout(() => load(boardDay), boardCache.has(boardDay) ? 0 : NAV_DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [boardDay, load]);

  const num = dailyNumber(boardDay);
  const canPrev = num > 1;
  const canNext = boardDay < todayKey;
  const isToday = boardDay === todayKey;
  const step = useCallback(
    (by: number) =>
      setBoardDay((d) => {
        const next = shiftDateKey(d, by);
        return dailyNumber(next) < 1 || next > todayKey ? d : next;
      }),
    [todayKey]
  );

  // ←/→ flip days from a keyboard, like the arrows
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (tab !== 'today' || e.target instanceof HTMLInputElement) return;
      if (e.key === 'ArrowLeft') step(-1);
      else if (e.key === 'ArrowRight') step(1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [tab, step]);

  // The daily list belongs to boardDay; all-time is identical in every
  // response, so it keeps showing whatever arrived last while a day loads.
  const dayData = data && data.day === boardDay ? data : null;
  const dateLabel = new Date(`${boardDay}T12:00:00`).toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });

  const join = () => {
    const nick = nickDraft.trim();
    if (nick.length < 2) return;
    saveNickname(nick);
    setJoined(true);
    setEditing(false);
    load(boardDay, true);
  };

  const allTimeRules = data?.allTimeRules ?? DEFAULT_ALL_TIME_RULES;
  const pendingAllTime = data?.you && !data.you.eligible ? data.you : null;
  const pendingRank = pendingAllTime?.allTimeRank;
  const pendingInsertIndex =
    pendingRank === null || pendingRank === undefined ? -1 : (data?.allTime.findIndex((entry) => entry.rank >= pendingRank) ?? -1);

  return (
    <div className="overlay overlay-center" data-no-tap>
      <div className="sheet">
        <div className="sheet-header">
          <h2>🏆 Leaderboard</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>

        {!apiConfigured() ? (
          <p className="sheet-hint">The leaderboard isn't live yet — check back soon!</p>
        ) : !joined || editing ? (
          <>
            <p className="sheet-hint">
              {joined
                ? 'Pick a new nickname — it applies from your next daily.'
                : 'Join with a nickname — no account, no email. Your daily scores appear under this name.'}
            </p>
            <div className="lb-join">
              <input
                className="nick-input"
                type="text"
                placeholder="nickname"
                maxLength={20}
                value={nickDraft}
                onChange={(e) => setNickDraft(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && join()}
              />
              <button className="btn btn-primary" onClick={join} disabled={nickDraft.trim().length < 2}>
                {joined ? 'Save' : 'Join'}
              </button>
            </div>
            {!joined && data && <p className="sheet-hint">…or just peek below 👇</p>}
          </>
        ) : (
          <p className="sheet-hint lb-playing-as">
            playing as <strong>{getNickname()}</strong>{' '}
            <button className="linklike" onClick={() => setEditing(true)}>
              change
            </button>
          </p>
        )}

        {apiConfigured() && (
          <>
            <div className="preset-row">
              <button className={`chip ${tab === 'today' ? 'chip-active' : ''}`} onClick={() => setTab('today')}>
                Daily
              </button>
              <button className={`chip ${tab === 'alltime' ? 'chip-active' : ''}`} onClick={() => setTab('alltime')}>
                All-time
              </button>
            </div>

            {tab === 'today' && (
              <div className="lb-day-nav" aria-label="Leaderboard day">
                <button className="icon-btn" onClick={() => step(-1)} disabled={!canPrev} aria-label="Previous day">
                  ‹
                </button>
                <span className="lb-day-title">
                  <strong>Daily #{num}</strong>
                  <span className="lb-day-date">{isToday ? 'today' : dateLabel}</span>
                </span>
                <button className="icon-btn" onClick={() => step(1)} disabled={!canNext} aria-label="Next day">
                  ›
                </button>
              </div>
            )}

            {/* the daily tab keeps a steady height, so the ‹ › arrows stay put
                under your finger while flipping between short and long boards */}
            <div className={tab === 'today' ? 'lb-day-body' : undefined}>
            {error ? (
              <p className="sheet-hint">
                Couldn't reach the leaderboard.{' '}
                <button className="linklike" onClick={() => load(boardDay, true)}>
                  Try again
                </button>
              </p>
            ) : tab === 'today' ? (
              !dayData ? (
                <p className="sheet-hint lb-loading">loading…</p>
              ) : dayData.today.length === 0 ? (
                <p className="sheet-hint lb-loading">
                  {isToday ? 'No scores yet today — be the first!' : 'Nobody on the board that day.'}
                </p>
              ) : (
                <ol className="lb-list">
                  {dayData.today.map((e, i) => (
                    <li key={i} className={`lb-row ${e.you ? 'lb-you' : ''}`}>
                      <span className="lb-rank">{rankBadge(i + 1)}</span>
                      <span className="lb-nick">{e.nickname}</span>
                      <span className="lb-score">{e.score}</span>
                    </li>
                  ))}
                </ol>
              )
            ) : !data ? (
              <p className="sheet-hint">loading…</p>
            ) : (
              <>
                <p className="sheet-hint lb-rules">
                  Best {allTimeRules.scoresCounted} scores from your latest {allTimeRules.attemptWindow} tries ·{' '}
                  {allTimeRules.minimumGames} tries to qualify
                </p>
                {data.allTime.length === 0 && !pendingAllTime ? (
                  <p className="sheet-hint">Nobody on the all-time board yet.</p>
                ) : (
                  <ol className="lb-list">
                    {data.allTime.map((e, i) => (
                      <Fragment key={i}>
                        {pendingAllTime && pendingInsertIndex === i && (
                          <li key="pending" className="lb-row lb-pending">
                            <span className="lb-rank">#{pendingRank}</span>
                            <span className="lb-nick">
                              you <span className="lb-games">· {pendingAllTime.games} played</span>
                            </span>
                            <span className="lb-score">{pendingAllTime.total}</span>
                          </li>
                        )}
                        <li className={`lb-row ${e.you ? 'lb-you' : ''}`}>
                          <span className="lb-rank">{rankBadge(e.rank ?? i + 1)}</span>
                          <span className="lb-nick">
                            {e.nickname} <span className="lb-games">· {e.games} played</span>
                          </span>
                          <span className="lb-score">{e.total}</span>
                        </li>
                      </Fragment>
                    ))}
                    {pendingAllTime && pendingInsertIndex < 0 && (
                      <li className="lb-row lb-pending">
                        <span className="lb-rank">
                          {pendingAllTime.allTimeRank === null ? '—' : `#${pendingAllTime.allTimeRank}`}
                        </span>
                        <span className="lb-nick">
                          you <span className="lb-games">· {pendingAllTime.games} played</span>
                        </span>
                        <span className="lb-score">{pendingAllTime.total}</span>
                      </li>
                    )}
                  </ol>
                )}
                {pendingAllTime && (
                  <p className="sheet-hint lb-pending-note">
                    You'd be #{pendingAllTime.allTimeRank ?? '—'} — not on the all-time board yet. Play{' '}
                    {allTimeRules.minimumGames - pendingAllTime.games} more{' '}
                    {allTimeRules.minimumGames - pendingAllTime.games === 1 ? 'daily' : 'dailies'} to qualify.
                  </p>
                )}
              </>
            )}

            {tab === 'today'
              ? dayData?.you?.todayRank != null && (
                  <p className="sheet-hint lb-you-line">
                    you're #{dayData.you.todayRank} {isToday ? 'today' : 'that day'}
                  </p>
                )
              : data?.you?.eligible &&
                data.you.allTimeRank !== null && (
                  <p className="sheet-hint lb-you-line">
                    you're #{data.you.allTimeRank} all-time · {data.you.total} pts from your best{' '}
                    {allTimeRules.scoresCounted} of the latest {allTimeRules.attemptWindow} tries
                  </p>
                )}
            </div>
          </>
        )}
      </div>
    </div>
  );
};

export default LeaderboardSheet;
