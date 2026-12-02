// Flags and risk ordering for live approvals. Pure functions.

export type Flag = "unlimited" | "spender_unverified" | "spender_is_token_contract" | "recent_spender" | "token_unverified";

export const FLAGS: Flag[] = [
  "spender_is_token_contract",
  "spender_unverified",
  "recent_spender",
  "unlimited",
  "token_unverified",
];

/** Allowances at or above 2^255 count as unlimited (covers 2^256-1 and tokens that decrement from max). */
export const UNLIMITED_THRESHOLD = 2n ** 255n;
export const RECENT_SPENDER_SECONDS = 30 * 24 * 60 * 60;

export type SpenderKind = "eoa" | "contract";

export interface FlagInput {
  allowance: bigint;
  token: { verified: boolean | null };
  spender: {
    kind: SpenderKind;
    /** null when unknown (no explorer access) or not applicable (EOA). */
    verified: boolean | null;
    isToken: boolean;
    /** Deployment time in unix seconds, null when unknown. */
    deployedAt: number | null;
  };
  /** Unix seconds. */
  now: number;
}

/**
 * Unknown facts (null) never raise a flag; the output shows them as unknown instead.
 * spender_unverified applies to contracts only: an EOA has no source to verify.
 */
export function computeFlags(i: FlagInput): Flag[] {
  const flags: Flag[] = [];
  if (i.spender.kind === "contract" && i.spender.isToken) flags.push("spender_is_token_contract");
  if (i.spender.kind === "contract" && i.spender.verified === false) flags.push("spender_unverified");
  if (i.spender.kind === "contract" && i.spender.deployedAt !== null && i.now - i.spender.deployedAt < RECENT_SPENDER_SECONDS) {
    flags.push("recent_spender");
  }
  if (i.allowance >= UNLIMITED_THRESHOLD) flags.push("unlimited");
  if (i.token.verified === false) flags.push("token_unverified");
  return flags;
}

export const FLAG_WEIGHT: Record<Flag, number> = {
  spender_is_token_contract: 40,
  spender_unverified: 30,
  recent_spender: 20,
  unlimited: 10,
  token_unverified: 5,
};

/** An EOA spender is not a flag, but it adds to the score: nothing on chain limits what that key does. */
export const EOA_SPENDER_WEIGHT = 25;

export function riskScore(flags: Flag[], spenderKind: SpenderKind): number {
  return flags.reduce((s, f) => s + FLAG_WEIGHT[f], 0) + (spenderKind === "eoa" ? EOA_SPENDER_WEIGHT : 0);
}

export interface Rankable {
  riskScore: number;
  token: { address: string };
  spender: { address: string };
  lastApproval: { blockNumber: number };
}

/** Highest score first; ties go to the most recent approval, then token and spender address. */
export function sortByRisk<T extends Rankable>(items: T[]): T[] {
  return [...items].sort(
    (a, b) =>
      b.riskScore - a.riskScore ||
      b.lastApproval.blockNumber - a.lastApproval.blockNumber ||
      a.token.address.toLowerCase().localeCompare(b.token.address.toLowerCase()) ||
      a.spender.address.toLowerCase().localeCompare(b.spender.address.toLowerCase()),
  );
}
