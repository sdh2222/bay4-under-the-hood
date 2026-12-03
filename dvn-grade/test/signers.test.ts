import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { Hex } from "viem";
import { loadRegistry } from "../src/registry.js";
import {
  HOME_EID,
  UPDATE_QUORUM_TOPIC0,
  UPDATE_SIGNER_TOPIC0,
  decodeSignerLog,
  decodeUint,
  deploymentsFor,
  rpcCandidates,
  summarize,
  type DeploymentRead,
} from "../src/signers.js";
import { median, pathwayLatency, percentile, operatorLatency, type PathwayReport } from "../src/latency.js";

const reg = loadRegistry();
const pad = (n: number | bigint) => n.toString(16).padStart(64, "0");

describe("decodeUint", () => {
  it("reads a uint256 word and treats empty data as null", () => {
    expect(decodeUint(("0x" + pad(2)) as Hex)).toBe(2);
    expect(decodeUint("0x" as Hex)).toBeNull();
  });
});

describe("decodeSignerLog", () => {
  const base = { address: "0x0" as Hex, blockNumber: "0x10" as Hex, blockTimestamp: "0x6553f100" as Hex, transactionHash: "0xab" as Hex, transactionIndex: "0x0" as Hex, logIndex: "0x0" as Hex };
  it("decodes UpdateSigner(address,bool) from data (no indexed fields)", () => {
    const signer = "1111111111111111111111111111111111111111";
    const ev = decodeSignerLog({ ...base, topics: [UPDATE_SIGNER_TOPIC0], data: ("0x" + signer.padStart(64, "0") + pad(1)) as Hex });
    expect(ev).toMatchObject({ kind: "signer", block: 16, signer: "0x" + signer, active: true, quorum: null, time: "2023-11-14T22:13:20Z" });
  });
  it("decodes UpdateQuorum(uint64)", () => {
    const ev = decodeSignerLog({ ...base, topics: [UPDATE_QUORUM_TOPIC0], data: ("0x" + pad(3)) as Hex });
    expect(ev).toMatchObject({ kind: "quorum", quorum: 3, signer: null, active: null });
  });
});

describe("deploymentsFor", () => {
  it("lists a graded operator's non-deprecated DVNs on active EVM chains, Ethereum included", () => {
    const ds = deploymentsFor(reg, ["layerzero-labs"]);
    expect(ds.length).toBeGreaterThan(50);
    expect(ds.every((d) => d.id === "layerzero-labs")).toBe(true);
    expect(ds.some((d) => d.eid === HOME_EID && d.address === "0x589dedbd617e0cbcb916a9223f4d1300c294236b")).toBe(true);
    for (const d of ds) {
      expect(reg.dvns[String(d.eid)][d.address].deprecated).not.toBe(true);
      const c = reg.chains.find((x) => x.eid === d.eid)!;
      expect(c.type).toBe("evm");
      expect(c.status).toBe("ACTIVE");
    }
  });
});

describe("rpcCandidates", () => {
  const eth = reg.chains.find((c) => c.eid === HOME_EID)!;
  it("puts Nodit first when a key is set and never shows the key in the name", () => {
    const c = rpcCandidates(eth, "SECRET123");
    expect(c[0]).toMatchObject({ name: "nodit:ethereum-mainnet" });
    expect(c.every((x) => !x.name.includes("SECRET123"))).toBe(true);
    
  });
  it("uses registry and fallback public RPCs without a key, without duplicates", () => {
    const c = rpcCandidates(eth, null);
    expect(c.some((x) => x.name.startsWith("nodit"))).toBe(false);
    expect(new Set(c.map((x) => x.url)).size).toBe(c.length);
    expect(c.map((x) => x.url)).toContain("https://eth.drpc.org");
  });
});

const row = (over: Partial<DeploymentRead>): DeploymentRead => ({
  id: "op",
  label: "Op",
  eid: 30110,
  chain: "arbitrum",
  chainName: "Arbitrum",
  chainId: 42161,
  address: "0x01" as Hex,
  status: "ok",
  quorum: 2,
  signers: 3,
  why: null,
  history: null,
  block: 1,
  ...over,
});

describe("summarize", () => {
  it("counts quorum values, single-key chains and chains that differ from every Ethereum contract", () => {
    const rows = [
      row({ eid: HOME_EID, chain: "ethereum", quorum: 2, address: "0xe1" as Hex }),
      row({ eid: HOME_EID, chain: "ethereum", quorum: 3, address: "0xe2" as Hex }),
      row({ eid: 30110, chain: "arbitrum", quorum: 3 }),
      row({ eid: 30184, chain: "base", quorum: 1, signers: 1 }),
      row({ eid: 30111, chain: "optimism", status: "unreadable", quorum: null, signers: null }),
      row({ eid: 30109, chain: "polygon", status: "not_multisig", quorum: null, signers: null }),
      row({ id: "other", eid: 30109, quorum: 1 }),
    ];
    const s = summarize("op", "Op", rows);
    expect(s.deployments).toBe(6);
    expect(s.read).toBe(4);
    expect(s.unreadable).toBe(1);
    expect(s.notMultisig).toBe(1);
    expect(s.quorumDist).toEqual({ "1": 1, "2": 1, "3": 2 });
    expect(s.minQuorum).toBe(1);
    expect(s.singleSig.map((x) => x.chain)).toEqual(["base"]);
    expect(s.home?.quorums).toEqual([2, 3]);
    expect(s.differsFromHome.map((x) => x.chain)).toEqual(["base"]);
    expect(s.history).toEqual({ chainsRead: 0, signerChanges: 0, quorumChanges: 0, last: null });
  });

  it("reports the most recent key change across chains", () => {
    const ev = (kind: "signer" | "quorum", time: string, tx: string) => ({ kind, block: 1, time, tx: tx as Hex, signer: null, active: null, quorum: null });
    const s = summarize("op", "Op", [
      row({ chain: "arbitrum", history: [ev("signer", "2025-01-01T00:00:00Z", "0xa"), ev("quorum", "2026-03-01T00:00:00Z", "0xb")] }),
      row({ chain: "base", eid: 30184, history: [ev("signer", "2026-02-01T00:00:00Z", "0xc")] }),
      row({ chain: "optimism", eid: 30111, history: null }),
    ]);
    expect(s.history.chainsRead).toBe(2);
    expect(s.history.signerChanges).toBe(2);
    expect(s.history.quorumChanges).toBe(1);
    expect(s.history.last).toEqual({ chain: "arbitrum", kind: "quorum", time: "2026-03-01T00:00:00Z", tx: "0xb" });
  });
});

describe("percentile and median", () => {
  it("uses nearest rank and the usual median", () => {
    expect(percentile([5, 1, 3, 2, 4], 95)).toBe(5);
    expect(percentile([5, 1, 3, 2, 4], 50)).toBe(3);
    expect(percentile([], 50)).toBeNull();
    expect(median([1, 2, 3, 4])).toBe(2.5);
  });
});

describe("pathwayLatency", () => {
  const A = "0x00000000000000000000000000000000000000aa";
  const B = "0x00000000000000000000000000000000000000bb";
  const msg = (nonce: number, send: string, vs: [string, string, string?][]) => ({
    nonce,
    src: { time: send },
    config: { confirmations: 10, requiredDVNs: [A, B], optionalDVNs: [] },
    verifications: vs.map(([dvn, time, c]) => ({ dvn, name: dvn === A ? "A" : "B", time, classification: c ?? "normal" })),
  });
  const report: PathwayReport = {
    pathway: { srcEid: 30110, dstEid: 30101, dstOApp: "0xabc" },
    messages: [
      msg(1, "2026-01-01T00:00:00Z", [[A, "2026-01-01T00:00:30Z"], [B, "2026-01-01T00:00:42Z"]]),
      msg(2, "2026-01-01T01:00:00Z", [[A, "2026-01-01T01:00:24Z"], [B, "2026-01-01T01:00:24Z"]]),
      // B's only verification is not normal: it does not count as verified
      msg(3, "2026-01-01T02:00:00Z", [[A, "2026-01-01T02:00:36Z"], [B, "2026-01-01T02:00:10Z", "no_source"]]),
    ],
    metrics: [{ dvn: B, anomalies: [{}] }],
  };
  it("measures delay from the send and lag behind the first DVN on each message", () => {
    const p = pathwayLatency(report, reg, "Test");
    const a = p.dvns.find((d) => d.name === "A")!;
    const b = p.dvns.find((d) => d.name === "B")!;
    expect(p.messages).toBe(3);
    expect(p.confirmations).toEqual([10]);
    expect(a).toMatchObject({ assigned: 3, verified: 3, delayMedianSec: 30, lagMedianSec: 0, lagP95Sec: 0, lastCount: 0, anomalies: 0 });
    expect(b).toMatchObject({ assigned: 3, verified: 2, delayMedianSec: 33, lagMedianSec: 6, lagP95Sec: 12, lastCount: 1, anomalies: 1 });
    expect(p.label).toBe("Test · Arbitrum → Ethereum");
  });

  it("reproduces the Arbitrum → Ethereum Kelp record and pools graded operators", () => {
    const file = resolve(import.meta.dirname, "..", "..", "site", "public", "data", "dvn-kelp-arbitrum.json");
    const r = JSON.parse(readFileSync(file, "utf8")) as PathwayReport;
    const p = pathwayLatency(r, reg, "Kelp DAO");
    expect(p.dvns.map((d) => d.name).sort()).toEqual(["Canary", "Google", "Horizen", "LayerZero Labs"]);
    for (const d of p.dvns) expect(d.verified).toBe(d.assigned);
    const lz = p.dvns.find((d) => d.name === "LayerZero Labs")!;
    expect(lz.delayMedianSec).toBe(27.5);
    const ops = operatorLatency([{ r, p }], reg);
    expect(ops.map((o) => o.id).sort()).toEqual(["canary", "google-cloud", "horizen-labs", "layerzero-labs"]);
  });
});

describe("noditHistory", () => {
  it("pages searchEvents, maps items to logs and sends the key only in the header", async () => {
    const { noditHistory } = await import("../src/signers.js");
    const calls: { url: string; init: RequestInit }[] = [];
    const item = (n: number) => ({ blockNumber: n, transactionHash: "0xt" + n, transactionIndex: 1, logIndex: 2, data: "0x" + pad(3), topics: [UPDATE_QUORUM_TOPIC0] });
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const page = JSON.parse(String(init.body)).page;
      const items = page === 1 ? Array.from({ length: 100 }, (_, i) => item(i + 1)) : [item(101)];
      return new Response(JSON.stringify({ items }), { status: 200 });
    }) as unknown as typeof fetch;
    const logs = await noditHistory("KEY", "ethereum/mainnet", fake)("0xdvn" as Hex, 100);
    // block 101 is after the read block and is dropped
    expect(logs).toHaveLength(100);
    expect(logs[99]).toMatchObject({ blockNumber: "0x64", transactionHash: "0xt100" });
    expect(decodeSignerLog(logs[0]).quorum).toBe(3);
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toBe("https://web3.nodit.io/v1/ethereum/mainnet/blockchain/searchEvents");
    expect(calls.every((c) => !c.url.includes("KEY"))).toBe(true);
    expect(JSON.parse(String(calls[0].init.body))).toMatchObject({ contractAddress: "0xdvn", fromBlock: 1, toBlock: "latest", eventNames: ["UpdateSigner", "UpdateQuorum"] });
  });

  it("throws on an API error so the chain's history stays unread", async () => {
    const { noditHistory } = await import("../src/signers.js");
    let n = 0;
    const fake = (async () => (n++, new Response(JSON.stringify({ code: "INVALID_PARAMETER", message: "network" }), { status: 400 }))) as unknown as typeof fetch;
    await expect(noditHistory("K", "foo/mainnet", fake)("0x1" as Hex, 1)).rejects.toThrow(/INVALID_PARAMETER/);
    expect(n).toBe(1); // a 400 is not retried
  });
});

describe("signer sets and key reuse", async () => {
  const { decodeAddressArray, operatorKeys, sharedKeys, signerCandidates, checkSigners } = await import("../src/signers.js");
  const K1 = "0x00000000000000000000000000000000000000a1" as Hex;
  const K2 = "0x00000000000000000000000000000000000000a2" as Hex;
  const K3 = "0x00000000000000000000000000000000000000a3" as Hex;

  it("decodes getSigners() address[] output", () => {
    const ret = ("0x" + pad(32) + pad(2) + K1.slice(2).padStart(64, "0") + K2.slice(2).padStart(64, "0")) as Hex;
    expect(decodeAddressArray(ret)).toEqual([K1, K2]);
  });

  it("takes candidates from getSigners() lists and UpdateSigner adds, not removals", () => {
    const ev = (signer: Hex, active: boolean) => ({ kind: "signer" as const, block: 1, time: null, tx: "0x" as Hex, signer, active, quorum: null });
    const c = signerCandidates([row({ signerList: [K2] }), row({ history: [ev(K1, true), ev(K3, false)] })]);
    expect(c).toEqual([K1, K2]);
  });

  it("counts chains per key and keys shared between operators", () => {
    const rows = [
      row({ id: "a", chainName: "Ethereum", chain: "ethereum", signerSet: [K1, K2], signers: 2, signerSetComplete: true }),
      row({ id: "a", chainName: "Base", chain: "base", signerSet: [K1], signers: 2, signerSetComplete: false }),
      row({ id: "b", chainName: "Base", chain: "base", signerSet: [K1], signers: 1, signerSetComplete: true }),
      row({ id: "b", chainName: "Optimism", chain: "optimism", status: "unreadable", signerSet: [K3] }),
    ];
    const a = operatorKeys("a", rows);
    expect(a).toMatchObject({ keys: 2, maxChains: 2, completeContracts: 1, okContracts: 2 });
    expect(a.perKey[0]).toEqual({ address: K1, chains: ["Base", "Ethereum"] });
    expect(sharedKeys(rows)).toEqual([{ address: K1, operators: ["a", "b"], chains: 2 }]);
  });

  it("checks signers(addr) through one Multicall3 call and maps results back to pairs", async () => {
    const { encodeAbiParameters } = await import("viem");
    const calls: { to: string; data: string }[] = [];
    const client = {
      call: async (to: Hex, data: Hex) => {
        calls.push({ to, data });
        return encodeAbiParameters(
          [{ type: "tuple[]", components: [{ type: "bool", name: "success" }, { type: "bytes", name: "returnData" }] }],
          [[{ success: true, returnData: ("0x" + pad(1)) as Hex }, { success: true, returnData: ("0x" + pad(0)) as Hex }, { success: false, returnData: "0x" }]],
        );
      },
    } as any;
    const res = await checkSigners(client, 10, [{ contract: K3, signer: K1 }, { contract: K3, signer: K2 }, { contract: K2, signer: K1 }]);
    expect(res).toEqual([true, false, null]);
    expect(calls).toHaveLength(1);
    expect(calls[0].to).toBe("0xca11bde05977b3631167028862be2a173976ca11");
  });
});

describe("Nodit in the pathway collector", async () => {
  const { logSpanFor, redactKeys, RpcClient } = await import("../src/rpc.js");
  const { noditUrl } = await import("../src/rpcpick.js");
  const { resolveEvmChain } = await import("../src/registry.js");
  it("uses 1,000-block log chunks on Nodit and 100 elsewhere", () => {
    expect(logSpanFor("https://arbitrum-mainnet.nodit.io/abcDEF123")).toBe(1000);
    expect(logSpanFor("https://eth.drpc.org")).toBe(100);
    expect(new RpcClient("x", "https://ethereum-mainnet.nodit.io/k").logSpan).toBe(1000);
  });
  it("redacts keys in Nodit URLs and leaves other text alone", () => {
    expect(redactKeys("rpc https://base-mainnet.nodit.io/abc_DEF-123 eth_getLogs, https://eth.drpc.org")).toBe(
      "rpc https://base-mainnet.nodit.io/<key> eth_getLogs, https://eth.drpc.org",
    );
  });
  it("offers Nodit only with a key and on chains Nodit serves", () => {
    const arb = resolveEvmChain(reg, "arbitrum", "--src");
    const uni = resolveEvmChain(reg, "unichain", "--src");
    expect(noditUrl(arb, "K")).toBe("https://arbitrum-mainnet.nodit.io/K");
    expect(noditUrl(arb, null)).toBeNull();
    expect(noditUrl(uni, "K")).toBeNull();
  });
});
