import { describe, expect, it } from "vitest";
import type { LiveApproval } from "../src/audit.js";
import {
  computeFlags,
  RECENT_SPENDER_SECONDS,
  riskScore,
  sortByRisk,
  UNLIMITED_THRESHOLD,
  type FlagInput,
} from "../src/flags.js";
import { liveFixture } from "./fixtures.js";

const NOW = Math.floor(Date.parse(liveFixture.generatedAt) / 1000);
const MAX = 2n ** 256n - 1n;

const inputOf = (a: LiveApproval, now = NOW): FlagInput => ({
  allowance: BigInt(a.allowance),
  token: { verified: a.token.verified },
  spender: { kind: a.spender.kind, verified: a.spender.verified, isToken: a.spender.isToken, deployedAt: a.spender.deployedAt },
  now,
});

const bySymbol = (s: string) => liveFixture.approvals.find((a) => a.token.symbol === s)!;

describe("flags on recorded live approvals (Router02 audit)", () => {
  it("EOA spender with an unlimited allowance: unlimited only (no source to verify)", () => {
    const a = bySymbol("MAGAGA");
    expect(a.spender.kind).toBe("eoa");
    expect(BigInt(a.allowance)).toBe(MAX);
    expect(computeFlags(inputOf(a))).toEqual(["unlimited"]);
    expect(riskScore(["unlimited"], "eoa")).toBe(35);
  });

  it("spender is the token itself, unverified, on an unverified token", () => {
    const a = bySymbol("FINER");
    expect(a.spender.address).toBe(a.token.address);
    expect(computeFlags(inputOf(a))).toEqual(["spender_is_token_contract", "spender_unverified", "token_unverified"]);
    expect(riskScore(computeFlags(inputOf(a)), "contract")).toBe(75);
  });

  it("unverified contract spender with an unlimited allowance", () => {
    const a = bySymbol("JUNNI");
    expect(computeFlags(inputOf(a))).toEqual(["spender_unverified", "unlimited"]);
  });

  it("verified, old, non-token spender with a finite allowance: no flags", () => {
    const a = bySymbol("echoes");
    expect(a.spender.name).toBe("UniswapV2Router02");
    expect(computeFlags(inputOf(a))).toEqual([]);
    expect(riskScore([], "contract")).toBe(0);
  });

  it("recent_spender appears when the same spender is checked 10 days after its deployment", () => {
    const a = bySymbol("JUNNI");
    const deployedAt = a.spender.deployedAt!;
    expect(computeFlags(inputOf(a, deployedAt + 10 * 86_400))).toContain("recent_spender");
    expect(computeFlags(inputOf(a, deployedAt + 31 * 86_400))).not.toContain("recent_spender");
  });

  it("the recorded flags match a fresh computation", () => {
    for (const a of liveFixture.approvals) expect(computeFlags(inputOf(a))).toEqual(a.flags);
  });

  it("sorts by risk score, highest first", () => {
    const shuffled = [liveFixture.approvals[3], liveFixture.approvals[0], liveFixture.approvals[2], liveFixture.approvals[1]];
    expect(sortByRisk(shuffled).map((a) => a.token.symbol)).toEqual(["FINER", "JUNNI", "MAGAGA", "echoes"]);
  });
});

// Constructed inputs for the boundaries.
const base: FlagInput = {
  allowance: 1n,
  token: { verified: true },
  spender: { kind: "contract", verified: true, isToken: false, deployedAt: NOW - 400 * 86_400 },
  now: NOW,
};

describe("flag boundaries", () => {
  it("unlimited starts at 2^255", () => {
    expect(computeFlags({ ...base, allowance: UNLIMITED_THRESHOLD })).toEqual(["unlimited"]);
    expect(computeFlags({ ...base, allowance: UNLIMITED_THRESHOLD - 1n })).toEqual([]);
    expect(computeFlags({ ...base, allowance: MAX })).toEqual(["unlimited"]);
  });

  it("recent_spender is under 30 days", () => {
    const at = (age: number) => computeFlags({ ...base, spender: { ...base.spender, deployedAt: NOW - age } });
    expect(at(RECENT_SPENDER_SECONDS - 1)).toEqual(["recent_spender"]);
    expect(at(RECENT_SPENDER_SECONDS)).toEqual([]);
  });

  it("unknown facts raise no flag", () => {
    expect(
      computeFlags({ ...base, token: { verified: null }, spender: { ...base.spender, verified: null, deployedAt: null } }),
    ).toEqual([]);
  });

  it("an EOA is never spender_unverified, spender_is_token_contract or recent_spender", () => {
    expect(
      computeFlags({ ...base, spender: { kind: "eoa", verified: false, isToken: true, deployedAt: NOW - 60 } }),
    ).toEqual([]);
  });
});
