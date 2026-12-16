// Christmas decorations. Purely decorative: aria-hidden and pointer-events
// none, so they never swallow a tap.

const FLAKES = Array.from({ length: 22 }, (_, i) => {
  // deterministic spread, so nothing reshuffles on re-render
  const r = (n: number) => ((Math.sin(i * 12.9898 + n * 78.233) * 43758.5453) % 1 + 1) % 1;
  return {
    left: `${(i / 22) * 100 + r(1) * 4}%`,
    size: 6 + r(2) * 8,
    duration: 9 + r(3) * 9,
    delay: -r(4) * 18,
    drift: (r(5) - 0.5) * 60,
    opacity: 0.45 + r(6) * 0.45,
  };
});

export const Snowfall = () => (
  <div className="xmas-snow" aria-hidden="true">
    {FLAKES.map((f, i) => (
      <span
        key={i}
        className="xmas-flake"
        style={
          {
            left: f.left,
            width: f.size,
            height: f.size,
            opacity: f.opacity,
            animationDuration: `${f.duration}s`,
            animationDelay: `${f.delay}s`,
            '--drift': `${f.drift}px`,
          } as React.CSSProperties
        }
      />
    ))}
  </div>
);

/** A sprig of mistletoe with a red bow, hanging from a ribbon. */
export const Mistletoe = ({ size = 40 }: { size?: number }) => (
  <svg className="xmas-mistletoe" width={size} height={size * 1.25} viewBox="0 0 40 50" aria-hidden="true">
    <path d="M20 0 V14" stroke="#c8102e" strokeWidth="2" />
    {/* bow */}
    <path d="M20 14 C 12 8, 8 16, 20 16 C 32 16, 28 8, 20 14 Z" fill="#c8102e" />
    <path d="M19 16 L 15 24 M21 16 L 25 24" stroke="#c8102e" strokeWidth="2.2" strokeLinecap="round" />
    {/* leaves */}
    <ellipse cx="11" cy="28" rx="10" ry="4.6" transform="rotate(-28 11 28)" fill="#2e8b4a" />
    <ellipse cx="29" cy="28" rx="10" ry="4.6" transform="rotate(28 29 28)" fill="#2e8b4a" />
    <ellipse cx="14" cy="36" rx="8.5" ry="4" transform="rotate(-62 14 36)" fill="#3fa35c" />
    <ellipse cx="26" cy="36" rx="8.5" ry="4" transform="rotate(62 26 36)" fill="#3fa35c" />
    <path d="M11 28 L 20 21 L 29 28 M14 36 L 20 22 L 26 36" stroke="#1f6b37" strokeWidth="0.9" fill="none" />
    {/* berries */}
    <circle cx="17" cy="24" r="3.2" fill="#f4f1ea" stroke="#d9d3c4" strokeWidth="0.6" />
    <circle cx="23" cy="24" r="3.2" fill="#f4f1ea" stroke="#d9d3c4" strokeWidth="0.6" />
    <circle cx="20" cy="27.5" r="3.2" fill="#f4f1ea" stroke="#d9d3c4" strokeWidth="0.6" />
  </svg>
);

/** A red-and-white candy cane. */
export const CandyCane = ({ size = 30 }: { size?: number }) => (
  <svg className="xmas-cane" width={size * 0.6} height={size} viewBox="0 0 24 40" aria-hidden="true">
    <defs>
      <pattern id="xmas-cane-stripes" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <rect width="6" height="6" fill="#fff" />
        <rect width="3" height="6" fill="#d42a3c" />
      </pattern>
    </defs>
    <path
      d="M7 38 V12 A 6 6 0 0 1 19 12 V15"
      fill="none"
      stroke="#b8b0a0"
      strokeWidth="7.6"
      strokeLinecap="round"
    />
    <path
      d="M7 38 V12 A 6 6 0 0 1 19 12 V15"
      fill="none"
      stroke="url(#xmas-cane-stripes)"
      strokeWidth="6"
      strokeLinecap="round"
    />
  </svg>
);
