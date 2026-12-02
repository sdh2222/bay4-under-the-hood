import { describe, expect, it } from "vitest";
import { DEFAULTS, UsageError, parseArgs, type CollectArgs } from "../src/args.js";
import { selectNonces } from "../src/nonces.js";
import { loadRegistry, resolvePathway } from "../src/registry.js";
import { dvnMetric, dvnMetrics, messageDvns, type SumMessage, type SumVerification } from "../src/summary.js";
import { peerToEvmAddress, windowLabel } from "../src/collect.js";

const RECEIVER = "0x85d456b2dff1fd8245387c0bfb64dfb700e98ef3";
const SENDER = "0x4186bfc76e2e237523cbc30fd220fe055156b41f";
const base = ["--src", "arbitrum", "--dst", "ethereum", "--receiver", RECEIVER];

const pathway = (argv: string[]) => parseArgs(argv) as CollectArgs;

describe("parseArgs", () => {
  it("parses a pathway run with defaults, dropping a literal --", () => {
    const a = pathway(["--", ...base, "--last", "10"]);
    expect(a.mode).toBe("pathway");
    expect(a.src).toBe("arbitrum");
    expect(a.dst).toBe("ethereum");
    expect(a.receiver).toBe(RECEIVER);
    expect(a.sender).toBeNull();
    expect(a.nonces).toEqual({ kind: "last", n: 10 });
    expect(a.out).toBeNull();
    expect(a.windowSec).toBe(DEFAULTS.windowSec);
    expect(a.lateSec).toBe(DEFAULTS.lateSec);
    expect(a.lookbackSec).toBe(0);
    expect(a.fullWindow).toBe(false);
    expect(a.extraWindows).toEqual([]);
    expect(a.crossCheck).toBeNull();
  });

  it("parses --nonces, --sender (lower-cased), --flag=value and repeatable flags", () => {
    const a = pathway([
      ...base,
      "--sender",
      SENDER.toUpperCase().replace("0X", "0x"),
      "--nonces=290..309",
      "--out",
      "x.json",
      "--src-rpc",
      "https://a.example",
      "--src-rpc=https://b.example",
      "--extra-window",
      "incident=24907812..24908556",
      "--cross-check",
      "10..20",
      "--late-sec",
      "600",
      "--full-window",
    ]);
    expect(a.sender).toBe(SENDER);
    expect(a.nonces).toEqual({ kind: "range", from: 290, to: 309 });
    expect(a.out).toBe("x.json");
    expect(a.srcRpcs).toEqual(["https://a.example", "https://b.example"]);
    expect(a.extraWindows).toEqual([{ label: "incident", fromBlock: 24907812, toBlock: 24908556 }]);
    expect(a.crossCheck).toEqual({ fromBlock: 10, toBlock: 20 });
    expect(a.lateSec).toBe(600);
    expect(a.fullWindow).toBe(true);
  });

  it("parses the kelp preset and rejects pathway flags next to it", () => {
    expect(parseArgs(["--", "--preset", "kelp"])).toEqual({ mode: "preset", preset: "kelp", out: null, srcRpcs: [], dstRpcs: [] });
    expect(parseArgs(["--preset", "kelp", "--out", "a.json"])).toMatchObject({ mode: "preset", out: "a.json" });
    expect(() => parseArgs(["--preset", "kelp", "--last", "3"])).toThrow(UsageError);
    expect(() => parseArgs(["--preset", "other"])).toThrow(/preset/);
  });

  it("needs exactly one of --nonces and --last", () => {
    expect(() => parseArgs(base)).toThrow(/one of --nonces a..b or --last N/);
    expect(() => parseArgs([...base, "--nonces", "1..2", "--last", "3"])).toThrow(/mutually exclusive/);
  });

  it("rejects bad ranges and counts", () => {
    expect(() => parseArgs([...base, "--nonces", "309..290"])).toThrow(/start is greater than end/);
    expect(() => parseArgs([...base, "--nonces", "0..5"])).toThrow(UsageError);
    expect(() => parseArgs([...base, "--nonces", "5"])).toThrow(/a..b/);
    expect(() => parseArgs([...base, "--nonces", "1..1001"])).toThrow(/1000/);
    expect(() => parseArgs([...base, "--last", "0"])).toThrow(UsageError);
    expect(() => parseArgs([...base, "--last", "-3"])).toThrow(UsageError);
    expect(() => parseArgs([...base, "--last", "2.5"])).toThrow(UsageError);
    expect(() => parseArgs([...base, "--last", "3", "--late-sec", "7200"])).toThrow(/window-sec/);
  });

  it("rejects bad addresses, unknown flags, missing values and repeats", () => {
    expect(() => parseArgs(["--src", "a", "--dst", "b", "--receiver", "0x1234", "--last", "1"])).toThrow(/receiver/);
    expect(() => parseArgs([...base, "--sender", "abc", "--last", "1"])).toThrow(/sender/);
    expect(() => parseArgs([...base, "--last", "1", "--bogus"])).toThrow(/unknown argument/);
    expect(() => parseArgs([...base, "--last"])).toThrow(/needs a value/);
    expect(() => parseArgs([...base, "--out", "--last", "1"])).toThrow(/needs a value/);
    expect(() => parseArgs([...base, "--last", "1", "--src", "base"])).toThrow(/more than once/);
    expect(() => parseArgs([...base, "--last", "1", "--src-rpc", "ftp://x"])).toThrow(/URL/);
    expect(() => parseArgs(["--receiver", RECEIVER, "--dst", "ethereum", "--last", "1"])).toThrow(/--src/);
  });

  it("returns help for --help", () => {
    expect(parseArgs(["--help"])).toEqual({ mode: "help" });
  });
});

describe("resolvePathway (registry)", () => {
  const reg = loadRegistry();

  it("resolves chains by key, eid and chain id", () => {
    const { src, dst } = resolvePathway(reg, "arbitrum", "1");
    expect(src.eid).toBe(30110);
    expect(dst.eid).toBe(30101);
    expect(dst.receiveUln302).toBe("0xc02ab410f0734efa3f14628780e6e695156024c2");
    expect(resolvePathway(reg, "30320", "Ethereum").src.endpointV2).toBe("0x6f475642a6e85809b1c36fa62763669b1b48dd5b");
  });

  it("rejects the same chain twice, non-EVM chains and unknown chains", () => {
    expect(() => resolvePathway(reg, "ethereum", "30101")).toThrow(/same chain/);
    expect(() => resolvePathway(reg, "solana", "ethereum")).toThrow(/not an EVM chain/);
    expect(() => resolvePathway(reg, "ethereum", "nowhere")).toThrow(/not in the registry/);
  });
});

describe("selectNonces", () => {
  it("--last N takes the latest N by outboundNonce", () => {
    expect(selectNonces({ kind: "last", n: 10 }, 320)).toEqual({ from: 311, to: 320, unsent: [] });
    expect(selectNonces({ kind: "last", n: 1 }, 320)).toEqual({ from: 320, to: 320, unsent: [] });
  });

  it("--last clamps at nonce 1 when N exceeds what was sent", () => {
    expect(selectNonces({ kind: "last", n: 10 }, 3)).toEqual({ from: 1, to: 3, unsent: [] });
  });

  it("--last fails when nothing was sent", () => {
    expect(() => selectNonces({ kind: "last", n: 5 }, 0)).toThrow(/no message sent/);
  });

  it("a range keeps nonces above outboundNonce as unsent", () => {
    expect(selectNonces({ kind: "range", from: 290, to: 309 }, 320)).toEqual({ from: 290, to: 309, unsent: [] });
    expect(selectNonces({ kind: "range", from: 305, to: 312 }, 309)).toEqual({ from: 305, to: 312, unsent: [310, 311, 312] });
    expect(selectNonces({ kind: "range", from: 1, to: 2 }, 0).unsent).toEqual([1, 2]);
  });
});

describe("helpers", () => {
  it("peers bytes32 -> address", () => {
    expect(peerToEvmAddress(("0x" + "0".repeat(24) + SENDER.slice(2)) as `0x${string}`)).toBe(SENDER);
    expect(peerToEvmAddress(("0x" + "0".repeat(64)) as `0x${string}`)).toBeNull();
    expect(peerToEvmAddress(("0x" + "1".repeat(64)) as `0x${string}`)).toBeNull(); // non-EVM peer
  });

  it("window labels", () => {
    expect(windowLabel(308, 7200, 0)).toBe("nonce 308 send +2h");
    expect(windowLabel(1, 5400, 1800)).toBe("nonce 1 send -30m..+90m");
  });
});

// ---------------------------------------------------------------- summary math

const A = "0x00000000000000000000000000000000000000aa";
const B = "0x00000000000000000000000000000000000000bb";
const C = "0x00000000000000000000000000000000000000cc";

let txn = 0;
function v(dvn: string, latencySec: number | null, extra: Partial<SumVerification> = {}): SumVerification {
  const cls = extra.classification ?? "normal";
  return {
    dvn,
    tx: `0x${(++txn).toString(16).padStart(64, "0")}`,
    block: 1000 + (latencySec ?? 0),
    time: "2026-01-01T00:00:00Z",
    payloadHash: "0xaa",
    classification: cls,
    latencySec: cls === "normal" ? latencySec : null,
    latencySrcBlocks: cls === "normal" && latencySec !== null ? Math.round(latencySec / 2) : null,
    outboundNonce: 10,
    ...extra,
  };
}
function msg(nonce: number, verifications: SumVerification[], o: Partial<SumMessage> = {}): SumMessage {
  return {
    nonce,
    sent: true,
    sourcePayloadHash: "0xaa",
    config: { requiredDVNs: [A, B], optionalDVNs: [] },
    windowOpen: false,
    verifications,
    ...o,
  };
}

describe("per-DVN summary", () => {
  it("median and p95 at n = 0, 1 and 20", () => {
    // n = 0: B never verifies
    const zero = dvnMetric([msg(1, [v(A, 10)])], B, 1800);
    expect(zero.verified).toBe(0);
    expect(zero.latencyMedianSec).toBeNull();
    expect(zero.latencyP95Sec).toBeNull();
    expect(zero.missing).toBe(1);
    expect(zero.missedAssigned).toEqual([1]);
    expect(zero.uptime).toBe(0);

    // n = 1
    const one = dvnMetric([msg(1, [v(A, 42)])], A, 1800);
    expect(one.verified).toBe(1);
    expect(one.latencyMedianSec).toBe(42);
    expect(one.latencyP95Sec).toBe(42);
    expect(one.latencyMedianSrcBlocks).toBe(21);

    // n = 20: latencies 10, 20, ..., 200. median = (100 + 110) / 2, p95 = rank ceil(19) = 190, p90 = rank 18 = 180
    const twenty = dvnMetric(
      Array.from({ length: 20 }, (_, i) => msg(i + 1, [v(A, (i + 1) * 10)])),
      A,
      1800,
    );
    expect(twenty.verified).toBe(20);
    expect(twenty.latencyMedianSec).toBe(105);
    expect(twenty.latencyP90Sec).toBe(180);
    expect(twenty.latencyP95Sec).toBe(190);
    expect(twenty.latencyP95SrcBlocks).toBe(95);
    expect(twenty.uptime).toBe(1);
  });

  it("late is strictly after lateSec and still counts as verified", () => {
    const ms = [msg(1, [v(A, 1800)]), msg(2, [v(A, 1801)])];
    const mt = dvnMetric(ms, A, 1800);
    expect(mt.verified).toBe(2);
    expect(mt.late).toBe(1);
    expect(mt.lateNonces).toEqual([2]);
    expect(mt.uptime).toBe(1);
    expect(messageDvns(ms[0], 1800).find((d) => d.dvn === A)!.status).toBe("verified");
    expect(messageDvns(ms[1], 1800).find((d) => d.dvn === A)!.status).toBe("late");
  });

  it("anomalies are listed but kept out of the delay stats", () => {
    const ms = [
      msg(1, [v(A, null, { classification: "no_source", outboundNonce: 0 }), v(A, 60)]),
      msg(2, [v(A, null, { classification: "hash_mismatch", payloadHash: "0xbb" })]),
    ];
    const mt = dvnMetric(ms, A, 1800);
    expect(mt.anomalies.map((x) => [x.nonce, x.kind])).toEqual([
      [1, "no_source"],
      [2, "hash_mismatch"],
    ]);
    expect(mt.anomalies[0].outboundNonceAtVerification).toBe(0);
    expect(mt.verified).toBe(1);
    expect(mt.latencyMedianSec).toBe(60);
    expect(mt.missedAssigned).toEqual([2]);
    const d2 = messageDvns(ms[1], 1800).find((d) => d.dvn === A)!;
    expect(d2.status).toBe("missing");
    expect(d2.classification).toBe("hash_mismatch");
  });

  it("the earliest of several normal verifications is the one counted", () => {
    const m = msg(1, [v(A, 300), v(A, 50), v(A, 4000)]);
    const mt = dvnMetric([m], A, 1800);
    expect(mt.latencyMedianSec).toBe(50);
    expect(mt.late).toBe(0);
    const d = messageDvns(m, 1800).find((x) => x.dvn === A)!;
    expect(d.latencySec).toBe(50);
    expect(d.status).toBe("verified");
  });

  it("pending messages stay out of missing and uptime", () => {
    const ms = [msg(1, [v(A, 10), v(B, 20)]), msg(2, [v(A, 15)], { windowOpen: true })];
    const b = dvnMetric(ms, B, 1800);
    expect(b.pending).toBe(1);
    expect(b.pendingNonces).toEqual([2]);
    expect(b.missing).toBe(0);
    expect(b.missedAssigned).toEqual([]);
    expect(b.uptime).toBe(1); // 1 verified / 1 counted
    expect(messageDvns(ms[1], 1800).map((d) => [d.dvn, d.status])).toEqual([
      [A, "verified"],
      [B, "pending"],
    ]);
  });

  it("roles: required, optional and unlisted; unsent messages carry no DVN rows", () => {
    const m = msg(1, [v(C, 30)], { config: { requiredDVNs: [A], optionalDVNs: [B] } });
    expect(messageDvns(m, 1800).map((d) => [d.dvn, d.role, d.status])).toEqual([
      [A, "required", "missing"],
      [B, "optional", "missing"],
      [C, "unlisted", "verified"],
    ]);
    const all = dvnMetrics([m, msg(2, [], { sent: false, config: null, sourcePayloadHash: null })], 1800);
    expect(all.map((x) => x.dvn)).toEqual([A, B, C]);
    const [a, b, c] = all;
    expect([a.assigned, a.assignedOptional, a.missing, a.uptime]).toEqual([1, 0, 1, 0]);
    expect([b.assigned, b.assignedOptional, b.missing, b.uptime]).toEqual([0, 1, 1, null]);
    expect([c.assigned, c.verified, c.missing, c.uptime]).toEqual([0, 1, 0, null]);
    expect(messageDvns(msg(2, [], { sent: false }), 1800)).toEqual([]);
  });
});
