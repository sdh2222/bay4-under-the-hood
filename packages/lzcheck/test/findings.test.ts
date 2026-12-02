import { describe, expect, it } from "vitest";
import {
  NIL_CONFIRMATIONS,
  adminFindings,
  codeKind,
  directionFindings,
  fieldSources,
  isZeroPeer,
  peerToAddress,
  worst,
  type Dvn,
  type Side,
} from "../src/findings.js";
import { buildChains, buildDvns, findChain, type Registry } from "../src/registry.js";

const A = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as const;

function dvn(id: string | null, over: Partial<Dvn> = {}): Dvn {
  return { address: A(id ? id.length : 999), name: id, id, deprecated: false, dead: false, quorum: 2, signers: 3, grade: null, ...over };
}

function side(over: Partial<Side> = {}): Side {
  return {
    chainEid: 30101,
    lib: A(1),
    libKind: "uln302",
    libDefault: false,
    confirmations: 15,
    required: [dvn("layerzero-labs"), dvn("google-cloud")],
    optional: [],
    threshold: 0,
    source: { confirmations: "custom", required: "custom", optional: "default" },
    error: null,
    ...over,
  };
}

const codes = (fs: { code: string }[]) => fs.map((f) => f.code).sort();

describe("fieldSources (UlnBase: 0 = default, max = none)", () => {
  it("reads each field on its own", () => {
    const s = fieldSources({
      confirmations: 0n,
      requiredDVNCount: 2,
      optionalDVNCount: 255,
      optionalDVNThreshold: 0,
      requiredDVNs: [],
      optionalDVNs: [],
    });
    expect(s).toEqual({ confirmations: "default", required: "custom", optional: "none" });
    expect(fieldSources({ confirmations: NIL_CONFIRMATIONS, requiredDVNCount: 0, optionalDVNCount: 1, optionalDVNThreshold: 1, requiredDVNs: [], optionalDVNs: [] })).toEqual({
      confirmations: "none",
      required: "default",
      optional: "custom",
    });
  });
});

describe("directionFindings", () => {
  it("a matched 2-of-2 custom pathway has no findings", () => {
    expect(directionFindings(side(), side(), "Arbitrum", "Ethereum")).toEqual([]);
  });

  it("flags a single required DVN as high (the 1/1 pathway)", () => {
    const one = side({ required: [dvn("layerzero-labs")] });
    const fs = directionFindings(one, one, "Unichain", "Ethereum");
    expect(fs.find((f) => f.code === "single_verifier")?.severity).toBe("high");
    expect(fs.find((f) => f.code === "single_verifier")?.text).toContain("layerzero-labs");
  });

  it("counts optional threshold: 0 required + 1-of-3 optional is still one verifier", () => {
    const r = side({ required: [], optional: [dvn("a"), dvn("bb"), dvn("ccc")], threshold: 1 });
    expect(codes(directionFindings(r, r, "X", "Y"))).toContain("single_verifier");
  });

  it("warns when the required set comes from LayerZero's default", () => {
    const r = side({ source: { confirmations: "custom", required: "default", optional: "default" } });
    expect(directionFindings(side(), r, "X", "Y").find((f) => f.code === "inherits_default")?.severity).toBe("medium");
  });

  it("does not warn about an optional default that is empty today", () => {
    const r = side({ source: { confirmations: "custom", required: "custom", optional: "default" }, optional: [] });
    expect(codes(directionFindings(side(), r, "X", "Y"))).not.toContain("inherits_default");
  });

  it("is directional: a receive-required DVN missing on send is high, an extra send DVN is only low", () => {
    const send = side({ required: [dvn("layerzero-labs"), dvn("nethermind")] });
    const recv = side({ required: [dvn("layerzero-labs"), dvn("google-cloud")] });
    const fs = directionFindings(send, recv, "X", "Y");
    expect(fs.find((f) => f.code === "dvn_not_on_send")?.severity).toBe("high");
    expect(fs.find((f) => f.code === "dvn_not_on_send")?.text).toContain("google-cloud");
    expect(fs.find((f) => f.code === "extra_send_dvn")?.severity).toBe("low");

    const superset = side({ required: [dvn("layerzero-labs"), dvn("google-cloud"), dvn("nethermind")] });
    expect(codes(directionFindings(superset, recv, "X", "Y"))).toEqual(["extra_send_dvn"]);
  });

  it("an unlisted DVN on the send side makes a mismatch unknown, not high", () => {
    const send = side({ required: [dvn("layerzero-labs"), dvn(null, { address: A(77) })] });
    const recv = side({ required: [dvn("layerzero-labs"), dvn("google-cloud")] });
    expect(directionFindings(send, recv, "X", "Y").find((f) => f.code === "dvn_not_on_send")?.severity).toBe("unknown");
  });

  it("optional threshold not reachable from the send side is high", () => {
    const recv = side({ optional: [dvn("a"), dvn("bb")], threshold: 2 });
    const send = side({ optional: [dvn("a")], threshold: 1 });
    expect(directionFindings(send, recv, "X", "Y").find((f) => f.code === "optional_short_on_send")?.severity).toBe("high");
  });

  it("send confirmations below the receive requirement is high (ReceiveUlnBase._verified)", () => {
    const fs = directionFindings(side({ confirmations: 5 }), side({ confirmations: 15 }), "X", "Y");
    expect(fs.find((f) => f.code === "confirmations_short")?.severity).toBe("high");
    expect(codes(directionFindings(side({ confirmations: 20 }), side({ confirmations: 15 }), "X", "Y"))).toEqual([]);
  });

  it("a dead DVN or the blocked library closes the pathway and nothing else is reported", () => {
    const dead = side({ required: [dvn("dead", { dead: true })] });
    expect(directionFindings(side(), dead, "X", "Y")).toEqual([expect.objectContaining({ code: "closed", severity: "info" })]);
    expect(codes(directionFindings(side({ libKind: "blocked", required: [] }), side(), "X", "Y"))).toEqual(["closed"]);
  });

  it("an unread side is unknown, never clean", () => {
    const fs = directionFindings(side(), side({ error: "RPC timeout" }), "X", "Y");
    expect(fs.map((f) => f.severity)).toEqual(["unknown"]);
    expect(worst(fs)).toBe("unknown");
  });

  it("deprecated and unlisted DVNs on the receive side are reported", () => {
    const r = side({ required: [dvn("polyhedra-network", { deprecated: true }), dvn(null, { address: A(5) })] });
    const c = codes(directionFindings(null, r, "X", "Y"));
    expect(c).toContain("deprecated_dvn");
    expect(c).toContain("unlisted_dvn");
  });
});

describe("who can change the config", () => {
  it("tells EOA, EIP-7702 EOA and contract apart", () => {
    expect(codeKind("0x")).toBe("eoa");
    expect(codeKind("0xef0100" + "ab".repeat(20))).toBe("eoa7702");
    expect(codeKind("0x6080604052")).toBe("contract");
  });

  it("single-key delegate or owner is high; a 3/5 Safe or a timelock is information", () => {
    const fs = adminFindings({ address: A(1), kind: "multisig", flavor: "Safe", threshold: 3, owners: 5 }, { address: A(2), kind: "eoa7702" });
    expect(fs.find((f) => f.code === "delegate_single_key")?.severity).toBe("high");
    expect(fs.find((f) => f.code === "owner")?.severity).toBe("info");
    expect(adminFindings({ address: A(1), kind: "multisig", flavor: "OneSig", threshold: 1, owners: 4 }, null)[0].code).toBe("owner_single_key");
    expect(adminFindings(null, { address: A(3), kind: "timelock", delaySec: 864000 })[0].text).toContain("10d");
    expect(adminFindings(null, { address: A(3), kind: "contract" })[0].severity).toBe("unknown");
  });
});

describe("peers", () => {
  it("bytes32 peer to address, and non-EVM peers stay null", () => {
    expect(peerToAddress("0x0000000000000000000000004186bfc76e2e237523cbc30fd220fe055156b41f")).toBe(
      "0x4186bfc76e2e237523cbc30fd220fe055156b41f",
    );
    expect(peerToAddress("0x170725394aa56136fbd27d0ce31d8a98e0f8ae72a4d2379b5dde83e211a2d5fa")).toBeNull();
    expect(isZeroPeer("0x" + "0".repeat(64))).toBe(true);
  });
});

describe("registry", () => {
  const raw = {
    ethereum: {
      chainDetails: { chainType: "evm", nativeChainId: 1, name: "Ethereum", chainStatus: "ACTIVE" },
      deployments: [
        { version: 1, eid: "101" },
        {
          version: 2,
          eid: "30101",
          stage: "mainnet",
          endpointV2: { address: "0x1A44076050125825900e736c501f859c50fE728c" },
          receiveUln302: { address: "0xc02Ab410f0734EFa3F14628780e6e695156024C2" },
        },
      ],
      rpcs: [
        { url: "https://rpc.b", rank: 1 },
        { url: "https://mainnet.infura.io/v3/${INFURA_API_KEY}", rank: 0 },
        { url: "https://rpc.a", rank: 0 },
      ],
      dvns: { "0x589dEDbD617e0CBcB916A9223F4d1300c294236b": { canonicalName: "LayerZero Labs", id: "layerzero-labs", version: 2 } },
    },
    unichain: { chainName: "unichain", chainDetails: { chainType: "evm", nativeChainId: 130 }, deployments: [{ version: 2, eid: "30320", stage: "mainnet" }] },
    solana: {
      chainDetails: { chainType: "solana", name: "Solana" },
      deployments: [{ version: 2, eid: "30168", stage: "mainnet", endpointV2: { address: "76y77prsiCMvXMjuoZ5VRrhG5qYBrUMYTE5WgHqgjEn6" } }],
    },
  };

  it("keeps mainnet V2 eids, lower-cases addresses, drops RPCs that need a key, and keeps non-EVM eids without addresses", () => {
    const chains = buildChains(raw as any);
    expect(chains.map((c) => c.eid)).toEqual([30101, 30168, 30320]);
    const eth = chains[0];
    expect(eth.endpointV2).toBe("0x1a44076050125825900e736c501f859c50fe728c");
    expect(eth.rpcs).toEqual(["https://rpc.a", "https://rpc.b"]);
    expect(chains[1]).toMatchObject({ type: "solana", endpointV2: null, rpcs: [] });
    expect(chains[2].name).toBe("Unichain");
    const reg: Registry = { generatedAt: "", source: "", chains, dvns: buildDvns(raw as any, chains), grades: {}, gradesAsOf: null };
    expect(reg.dvns["30101"]["0x589dedbd617e0cbcb916a9223f4d1300c294236b"].id).toBe("layerzero-labs");
    expect(findChain(reg, "ethereum")?.eid).toBe(30101);
    expect(findChain(reg, "30320")?.key).toBe("unichain");
    expect(findChain(reg, "130")?.key).toBe("unichain");
  });
});
