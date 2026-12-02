// Pixel-style icons from the design system (square cells, one accent row). Fixed meanings:
// shield = verifier (DVN), ledger = contract/records, bot = MEV bot, phone = what the user sees, server = off-chain server.
type P = { size?: number; accent?: string; color?: string };

export function Shield({ size = 72, color = "var(--ink)", accent = "var(--accent)" }: P) {
  return (
    <svg width={size} height={size} viewBox="0 0 96 96" aria-hidden="true">
      <path d="M8 8 L88 8 L88 48 L48 88 L8 48 Z" fill="none" stroke={accent} strokeWidth="6" />
      <path d="M28 44 L42 58 L68 30" fill="none" stroke={color} strokeWidth="7" />
    </svg>
  );
}

export function Ledger({ size = 72, color = "var(--ink)", accent = "var(--accent)" }: P) {
  return (
    <svg width={size} height={size} viewBox="0 0 96 96" aria-hidden="true">
      <rect x="18" y="6" width="60" height="84" fill="none" stroke={color} strokeWidth="6" />
      <rect x="30" y="24" width="36" height="7" fill="var(--line-strong)" />
      <rect x="30" y="42" width="36" height="7" fill="var(--line-strong)" />
      <rect x="30" y="60" width="36" height="7" fill={accent} />
    </svg>
  );
}

const BOT = ["...BB...", ".BBBBBB.", ".B.BB.B.", ".BBBBBB.", ".BB..BB.", "BBBBBBBB", "B.BBBB.B", "..B..B.."];
export function Bot({ size = 72, color = "var(--accent)" }: P) {
  const c = 96 / 8;
  return (
    <svg width={size} height={size} viewBox="0 0 96 96" aria-hidden="true" shapeRendering="crispEdges">
      {BOT.flatMap((row, j) => [...row].map((ch, i) => (ch === "B" ? <rect key={`${i}-${j}`} x={i * c} y={j * c} width={c} height={c} fill={color} /> : null)))}
    </svg>
  );
}

export function Phone({ size = 72, color = "var(--ink)", accent = "var(--accent)" }: P) {
  return (
    <svg width={size} height={size} viewBox="0 0 96 96" aria-hidden="true">
      <rect x="24" y="4" width="48" height="88" fill="none" stroke={color} strokeWidth="6" />
      <rect x="40" y="12" width="16" height="4" fill={color} />
      <rect x="34" y="30" width="28" height="10" fill="var(--line-strong)" />
      <rect x="34" y="50" width="28" height="10" fill={accent} />
    </svg>
  );
}
