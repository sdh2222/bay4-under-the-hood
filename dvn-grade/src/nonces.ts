// Which nonces a run covers. Pure.

export type NonceSpec = { kind: "range"; from: number; to: number } | { kind: "last"; n: number };

export interface NonceSelection {
  from: number;
  to: number;
  /** Nonces in [from, to] that the source endpoint had not sent at its latest block. */
  unsent: number[];
}

/**
 * - range a..b: exactly a..b. Nonces above the current outboundNonce stay in the list as unsent.
 * - last N: the latest N by outboundNonce, clamped at nonce 1. Throws when nothing was sent yet.
 */
export function selectNonces(spec: NonceSpec, outboundNow: number): NonceSelection {
  if (!Number.isSafeInteger(outboundNow) || outboundNow < 0) throw new Error(`bad outboundNonce ${outboundNow}`);
  let from: number;
  let to: number;
  if (spec.kind === "range") {
    if (spec.from < 1 || spec.from > spec.to) throw new Error(`bad nonce range ${spec.from}..${spec.to}`);
    from = spec.from;
    to = spec.to;
  } else {
    if (spec.n < 1) throw new Error(`bad --last ${spec.n}`);
    if (outboundNow === 0) throw new Error("no message sent on this pathway yet (outboundNonce 0)");
    to = outboundNow;
    from = Math.max(1, outboundNow - spec.n + 1);
  }
  const unsent: number[] = [];
  for (let n = Math.max(from, outboundNow + 1); n <= to; n++) unsent.push(n);
  return { from, to, unsent };
}
