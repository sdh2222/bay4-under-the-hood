// Classification of one DVN verification against the source chain, plus small stats helpers.

export type Classification = "normal" | "no_source" | "hash_mismatch";

/**
 * - no_source: at the verification time the source endpoint had not yet sent this nonce
 *   (outboundNonce < nonce), so nothing on the source chain backs the verification.
 * - hash_mismatch: a send with this nonce exists, but its payloadHash differs from the verified one.
 * - normal: a send exists and the payloadHash matches.
 * The header alone is never enough: a real packet sent later can share header and GUID with a forged one.
 */
export function classifyVerification(input: {
  nonce: bigint;
  outboundNonceAtVerification: bigint;
  sourcePayloadHash: string | null;
  verifiedPayloadHash: string;
}): Classification {
  if (input.outboundNonceAtVerification < input.nonce) return "no_source";
  if (
    input.sourcePayloadHash === null ||
    input.sourcePayloadHash.toLowerCase() !== input.verifiedPayloadHash.toLowerCase()
  ) {
    return "hash_mismatch";
  }
  return "normal";
}

const SEVERITY: Record<Classification, number> = { normal: 0, hash_mismatch: 1, no_source: 2 };

/** Message-level classification: the worst of its verifications (no_source > hash_mismatch > normal). */
export function worstClassification(cs: Classification[]): Classification | null {
  if (cs.length === 0) return null;
  return cs.reduce((a, b) => (SEVERITY[b] > SEVERITY[a] ? b : a));
}

export function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Nearest-rank percentile: the smallest value with at least p of the sample at or below it. */
export function percentileNearestRank(xs: number[], p: number): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil(p * s.length));
  return s[rank - 1];
}
