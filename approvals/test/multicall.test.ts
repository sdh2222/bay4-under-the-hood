import { decodeFunctionData, encodeFunctionResult, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { EtherscanClient, EtherscanError } from "../src/etherscan.js";
import {
  aggregate3,
  cleanText,
  decodeDecimals,
  decodeSymbol,
  decodeUint,
  looksLikeToken,
  MULTICALL3_ABI,
  symbolCall,
  type EthCall,
} from "../src/multicall.js";
import { RpcError } from "../src/rpc.js";
import { callResult, liveFixture } from "./fixtures.js";

describe("decoders on recorded multicall results", () => {
  it("allowance word matches the audited FINER allowance", () => {
    const finer = liveFixture.approvals.find((a) => a.token.symbol === "FINER")!;
    expect(decodeUint(callResult("allowance(FINER"))).toBe(BigInt(finer.allowance));
  });

  it("symbol(): ABI string (USDC) and bytes32 (MKR)", () => {
    expect(decodeSymbol(callResult("USDC.symbol()"))).toBe("USDC");
    expect(decodeSymbol(callResult("MKR.symbol()"))).toBe("MKR");
  });

  it("decimals()", () => {
    expect(decodeDecimals(callResult("USDC.decimals()"))).toBe(6);
  });

  it("token check: a Uniswap V2 pair is a token, Permit2 is not", () => {
    expect(
      looksLikeToken(callResult("UNI-V2 USDC/WETH.totalSupply()"), callResult("UNI-V2 USDC/WETH.balanceOf"), callResult("UNI-V2 USDC/WETH.decimals()")),
    ).toBe(true);
    expect(looksLikeToken(callResult("Permit2.totalSupply()"), callResult("Permit2.balanceOf"), callResult("Permit2.decimals()"))).toBe(false);
  });

  it("failed or short results decode to null", () => {
    expect(decodeUint(callResult("Permit2.totalSupply()"))).toBeNull();
    expect(decodeUint({ success: true, returnData: "0x01" })).toBeNull();
    expect(decodeDecimals({ success: true, returnData: ("0x" + "0".repeat(60) + "0100") as Hex })).toBeNull(); // 256
  });

  it("cleanText strips control characters from token text", () => {
    expect(cleanText("\u001b[2JUSD\u0000C‮")).toBe("[2JUSDC");
  });
});

// Fake eth_call: answers aggregate3 with success for every target except POISON, whose presence makes the
// whole batch fail like an out-of-gas execution error.
const POISON = "0x000000000000000000000000000000000000dEaD";
function fakeEthCall(failure: "execution" | "transport"): { ethCall: EthCall; batches: number[] } {
  const batches: number[] = [];
  const ethCall: EthCall = async (_to, data) => {
    const { args } = decodeFunctionData({ abi: MULTICALL3_ABI, data });
    const calls = args[0];
    batches.push(calls.length);
    if (calls.some((c) => c.target.toLowerCase() === POISON.toLowerCase())) {
      if (failure === "transport") throw new Error("fetch failed");
      throw new RpcError("eth_call: out of gas", -32000);
    }
    return encodeFunctionResult({
      abi: MULTICALL3_ABI,
      functionName: "aggregate3",
      result: calls.map((c) => ({ success: true, returnData: ("0x" + c.target.slice(2).padStart(64, "0")) as Hex })),
    });
  };
  return { ethCall, batches };
}

describe("aggregate3 batching", () => {
  const targets = Array.from({ length: 9 }, (_, i) => `0x${(i + 1).toString(16).padStart(40, "0")}`);

  it("isolates a call that breaks its batch, and keeps the rest", async () => {
    const { ethCall, batches } = fakeEthCall("execution");
    const calls = [...targets.slice(0, 5), POISON, ...targets.slice(5)].map(symbolCall);
    const res = await aggregate3(ethCall, calls, 1, { chunkSize: 4 });
    expect(res).toHaveLength(10);
    expect(res[5]).toEqual({ success: false, returnData: "0x" });
    expect(res.filter((r) => r.success)).toHaveLength(9);
    expect(decodeUint(res[0])).toBe(1n);
    expect(batches[0]).toBe(4);
  });

  it("does not blame the calls for a transport failure", async () => {
    const { ethCall } = fakeEthCall("transport");
    await expect(aggregate3(ethCall, [POISON].map(symbolCall), 1)).rejects.toThrow(/fetch failed/);
  });
});

describe("EtherscanClient error handling", () => {
  const KEY = "TESTKEY123456";

  it("maps the free-tier refusal to chain_not_supported", async () => {
    // body as returned for chainid 8453 on a free key, 2026-12-02
    const fakeFetch = (async () =>
      new Response(
        JSON.stringify({
          status: "0",
          message: "NOTOK",
          result: "Free API access is not supported for this chain. Please upgrade your api plan for full chain coverage. https://etherscan.io/apis",
        }),
      )) as typeof fetch;
    const es = new EtherscanClient({ apiKey: KEY, chainId: 8453, fetch: fakeFetch, minIntervalMs: 0, retries: 0 });
    const err = await es.getApprovalLogs("0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D", 0, 1).catch((e) => e);
    expect(err).toBeInstanceOf(EtherscanError);
    expect((err as EtherscanError).kind).toBe("chain_not_supported");
  });

  it("never puts the key in an error message", async () => {
    const fakeFetch = (async (url: string) => {
      throw new Error(`request to ${url} failed`);
    }) as unknown as typeof fetch;
    const es = new EtherscanClient({ apiKey: KEY, chainId: 1, fetch: fakeFetch, minIntervalMs: 0, retries: 1 });
    const err = (await es.getSourceInfo("0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D").catch((e) => e)) as Error;
    expect(err.message).toContain("***");
    expect(err.message).not.toContain(KEY);
  });
});
