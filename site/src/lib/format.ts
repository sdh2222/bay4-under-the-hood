// Same formatter as the Snap panel (snap/src/format.ts), so the web preview matches it digit for digit.
/** Significant digits shown for an amount below 1; larger amounts keep every integer digit. */
const SIG_DIGITS = 4;

/**
 * Formats a token amount given in its smallest units, e.g. 69989... wei -> "0.06999".
 * Pure bigint math, so 18-decimal amounts never lose precision through floats.
 * Rounds half up to 4 significant digits and adds thousands separators.
 */
export function formatAmount(value: bigint, decimals: number): string {
  if (value < 0n) return `-${formatAmount(-value, decimals)}`;
  const digits = value.toString();
  const intDigits = Math.max(digits.length - decimals, 0);
  const wanted =
    intDigits > 0
      ? Math.max(SIG_DIGITS - intDigits, 0)
      : decimals - digits.length + SIG_DIGITS; // leading zeros after the point + 4
  const fracDigits = Math.min(wanted, decimals);

  const drop = 10n ** BigInt(decimals - fracDigits);
  const rounded = (value + drop / 2n) / drop;
  const scale = 10n ** BigInt(fracDigits);
  const whole = (rounded / scale).toString().replace(/\B(?=(\d{3})+(?!\d))/gu, ',');
  const frac =
    fracDigits === 0
      ? ''
      : (rounded % scale).toString().padStart(fracDigits, '0').replace(/0+$/u, '');
  return frac ? `${whole}.${frac}` : whole;
}

/** Basis points as a percentage with two decimals, e.g. 70 -> "0.70%". */
export function formatBps(bps: number): string {
  return `${(bps / 100).toFixed(2)}%`;
}
