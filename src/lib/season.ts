// Seasonal look. Christmas runs Dec 1–27 in the player's local time (the
// Christmas song run ends on the 27th too), then it's back to normal.
// `?xmas=1` / `?xmas=0` forces it on or off, for checking the look any day.

export function isChristmasSeason(d: Date = new Date()): boolean {
  const force = new URLSearchParams(window.location.search).get('xmas');
  if (force === '1') return true;
  if (force === '0') return false;
  return d.getMonth() === 11 && d.getDate() <= 27;
}
