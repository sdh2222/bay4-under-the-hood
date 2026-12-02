// End-to-end auditApprovals without an Etherscan key (the browser path), offline: a fake JSON-RPC endpoint
// serves the recorded eth_getLogs row and answers multicall reads with the recorded FINER allowance.

import { decodeFunctionData, encodeAbiParameters, encodeFunctionResult, toFunctionSelector, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { auditApprovals } from "../src/audit.js";
import { MULTICALL3 } from "../src/chains.js";
import { hexToNum } from "../src/logs.js";
import { MULTICALL3_ABI } from "../src/multicall.js";
import { callResult, ROUTER02, rpcRow } from "./fixtures.js";

const FINER = "0xd312ff83CCB352Ae000ecca6ef1976FEbaC59f9E";
const HEAD = 18_142_500;
const word = (v: bigint) => encodeAbiParameters([{ type: "uint256" }], [v]);
const SEL = {
  allowance: toFunctionSelector("allowance(address,address)"),
  symbol: toFunctionSelector("symbol()"),
  decimals: toFunctionSelector("decimals()"),
  totalSupply: toFunctionSelector("totalSupply()"),
  balanceOf: toFunctionSelector("balanceOf(address)"),
};

function fakeRpc() {
  const methods = new Set<string>();
  const logRanges: [number, number][] = [];
  const callTargets: string[] = [];
  const answer = (method: string, params: unknown[]): unknown => {
    methods.add(method);
    switch (method) {
      case "eth_blockNumber":
        return "0x" + HEAD.toString(16);
      case "eth_getBlockByNumber":
        return { timestamp: "0x" + (1_694_783_999 + (hexToNum(params[0] as string) - 18_141_874) * 12).toString(16) };
      case "eth_getLogs": {
        const f = params[0] as { fromBlock: string; toBlock: string };
        const [a, b] = [hexToNum(f.fromBlock), hexToNum(f.toBlock)];
        logRanges.push([a, b]);
        const bn = hexToNum(rpcRow.blockNumber);
        return bn >= a && bn <= b ? [rpcRow] : [];
      }
      case "eth_getCode":
        return "0x6080604052";
      case "eth_call": {
        const { to, data } = params[0] as { to: string; data: Hex };
        callTargets.push(to);
        const { args } = decodeFunctionData({ abi: MULTICALL3_ABI, data });
        const result = args[0].map((c) => {
          callTargets.push(c.target);
          const sel = c.callData.slice(0, 10);
          if (sel === SEL.allowance) return { success: true, returnData: callResult("allowance(FINER").returnData };
          if (sel === SEL.symbol) return { success: true, returnData: encodeAbiParameters([{ type: "string" }], ["FINER"]) };
          if (sel === SEL.decimals) return { success: true, returnData: word(18n) };
          if (sel === SEL.totalSupply) return { success: true, returnData: word(10n ** 27n) };
          if (sel === SEL.balanceOf) return { success: true, returnData: word(0n) };
          return { success: false, returnData: "0x" as Hex };
        });
        return encodeFunctionResult({ abi: MULTICALL3_ABI, functionName: "aggregate3", result });
      }
      default:
        throw new Error(`unexpected method ${method}`);
    }
  };
  const fetch = (async (_url: string, init: { body: string }) => {
    const req = JSON.parse(init.body) as { id: number; method: string; params: unknown[] };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: answer(req.method, req.params) }));
  }) as unknown as typeof globalThis.fetch;
  return { fetch, methods, logRanges, callTargets };
}

describe("auditApprovals without an Etherscan key", () => {
  it("scans a recent window by default, reads the allowance, and marks the scan partial", async () => {
    const rpc = fakeRpc();
    const res = await auditApprovals({
      chain: "ethereum",
      owner: ROUTER02,
      etherscanApiKey: null,
      rpcLookbackBlocks: 2_000,
      fetch: rpc.fetch,
      now: 1_764_633_600,
    });
    expect(res.logSource).toBe("rpc");
    expect(res.logWindow).toBe("recent_default");
    expect(res.fromBlock).toBe(HEAD - 1_999);
    expect(res.toBlock).toBe(HEAD);
    expect(res.explorerInfo).toBe(false);
    expect(res.warnings.some((w) => w.startsWith("Partial log scan"))).toBe(true);

    // getLogs ranges: at most 100 blocks (ethereum default log endpoint) and tiling the window exactly
    expect(Math.max(...rpc.logRanges.map(([a, b]) => b - a + 1))).toBeLessThanOrEqual(100);
    expect(rpc.logRanges[0][0]).toBe(res.fromBlock);
    expect(rpc.logRanges[rpc.logRanges.length - 1][1]).toBe(HEAD);

    expect(res.approvals).toHaveLength(1);
    const a = res.approvals[0];
    expect(a.token.address).toBe(FINER);
    expect(a.token.symbol).toBe("FINER");
    expect(a.allowance).toBe(BigInt(callResult("allowance(FINER").returnData).toString());
    expect(a.allowanceDisplay).toBe("3384323.943598698811031232");
    expect(a.token.verified).toBeNull();
    expect(a.spender.verified).toBeNull();
    // only facts that do not need the explorer can raise flags
    expect(a.flags).toEqual(["spender_is_token_contract"]);
    expect(a.lastApproval.time).toBe("2023-09-15T13:19:59Z");
  });

  it("uses only read methods and never calls the audited address", async () => {
    const rpc = fakeRpc();
    await auditApprovals({ chain: "ethereum", owner: ROUTER02, etherscanApiKey: null, fromBlock: 18_141_800, fetch: rpc.fetch });
    expect([...rpc.methods].sort()).toEqual(["eth_blockNumber", "eth_call", "eth_getCode", "eth_getLogs"]);
    expect(rpc.callTargets.length).toBeGreaterThan(0);
    expect(rpc.callTargets.some((t) => t.toLowerCase() === ROUTER02.toLowerCase())).toBe(false);
    expect(rpc.callTargets.filter((t) => t.toLowerCase() === MULTICALL3.toLowerCase()).length).toBeGreaterThan(0);
  });

  it("reports a caller-given fromBlock as a requested range, with no partial-scan warning", async () => {
    const rpc = fakeRpc();
    const res = await auditApprovals({ chain: "ethereum", owner: ROUTER02, etherscanApiKey: null, fromBlock: 18_141_800, fetch: rpc.fetch });
    expect(res.logWindow).toBe("requested");
    expect(res.warnings).toEqual([]);
    expect(res.approvals).toHaveLength(1);
  });
});
