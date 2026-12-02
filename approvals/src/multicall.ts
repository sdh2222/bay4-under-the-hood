// Multicall3 aggregate3 reads (allowFailure = true) and decoders for the token calls.
// Every call here is a view call on a token or spender contract, sent with eth_call. The audited owner is
// never a call target: callers filter it out before building calls.

import { decodeAbiParameters, decodeFunctionResult, encodeFunctionData, hexToString, parseAbi, type Hex } from "viem";
import { MULTICALL3 } from "./chains.js";

export const MULTICALL3_ABI = parseAbi([
  "struct Call3 { address target; bool allowFailure; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate3(Call3[] calls) payable returns (Result[] returnData)",
]);

export const ERC20_ABI = parseAbi([
  "function allowance(address owner, address spender) view returns (uint256)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function totalSupply() view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
]);

export interface Call {
  target: string;
  callData: Hex;
}

export interface CallResult {
  success: boolean;
  returnData: Hex;
}

export type EthCall = (to: string, data: Hex, block: number) => Promise<Hex>;

async function aggregateOnce(ethCall: EthCall, calls: Call[], block: number): Promise<CallResult[]> {
  const data = encodeFunctionData({
    abi: MULTICALL3_ABI,
    functionName: "aggregate3",
    args: [calls.map((c) => ({ target: c.target as Hex, allowFailure: true, callData: c.callData }))],
  });
  const raw = await ethCall(MULTICALL3, data, block);
  const res = decodeFunctionResult({ abi: MULTICALL3_ABI, functionName: "aggregate3", data: raw });
  return res.map((r) => ({ success: r.success, returnData: r.returnData }));
}

/**
 * Runs calls through aggregate3 in chunks. A token that burns all gas or breaks the batch can fail a whole
 * chunk; such a chunk is split in half until the failing call stands alone, and that call is reported
 * as success = false.
 */
export async function aggregate3(
  ethCall: EthCall,
  calls: Call[],
  block: number,
  opts: { chunkSize?: number } = {},
): Promise<CallResult[]> {
  const chunkSize = opts.chunkSize ?? 250;
  const out: CallResult[] = [];
  const run = async (part: Call[]): Promise<CallResult[]> => {
    try {
      return await aggregateOnce(ethCall, part, block);
    } catch (e) {
      // Only an execution error (a JSON-RPC error object) is blamed on the calls. Transport failures and
      // "state not available" errors would fail every call the same way, so they stop the audit instead.
      if (!isExecutionError(e)) throw e;
      if (part.length === 1) return [{ success: false, returnData: "0x" }];
      const mid = Math.floor(part.length / 2);
      return [...(await run(part.slice(0, mid))), ...(await run(part.slice(mid)))];
    }
  };
  for (let i = 0; i < calls.length; i += chunkSize) {
    out.push(...(await run(calls.slice(i, i + chunkSize))));
  }
  return out;
}

const STATE_UNAVAILABLE = /missing trie node|archive|pruned|header not found|unknown block|block not found|state .*not available/i;

export function isExecutionError(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  if (e.name === "RpcError") return !STATE_UNAVAILABLE.test(e.message);
  // a reply that is not a valid aggregate3 result (viem decode error)
  return /decode|data size|out of bounds/i.test(e.message) && !STATE_UNAVAILABLE.test(e.message);
}

export const allowanceCall =(token: string, owner: string, spender: string): Call => ({
  target: token,
  callData: encodeFunctionData({ abi: ERC20_ABI, functionName: "allowance", args: [owner as Hex, spender as Hex] }),
});

export const symbolCall = (token: string): Call => ({
  target: token,
  callData: encodeFunctionData({ abi: ERC20_ABI, functionName: "symbol" }),
});

export const decimalsCall = (token: string): Call => ({
  target: token,
  callData: encodeFunctionData({ abi: ERC20_ABI, functionName: "decimals" }),
});

export const totalSupplyCall = (token: string): Call => ({
  target: token,
  callData: encodeFunctionData({ abi: ERC20_ABI, functionName: "totalSupply" }),
});

export const balanceOfCall = (token: string, who: string): Call => ({
  target: token,
  callData: encodeFunctionData({ abi: ERC20_ABI, functionName: "balanceOf", args: [who as Hex] }),
});

/** First 32-byte word as uint256, or null when the call failed or returned less than a word. */
export function decodeUint(r: CallResult): bigint | null {
  if (!r.success || r.returnData.length < 66) return null;
  return BigInt(r.returnData.slice(0, 66));
}

/** decimals() as a number 0..255, or null. */
export function decodeDecimals(r: CallResult): number | null {
  const v = decodeUint(r);
  return v !== null && v <= 255n ? Number(v) : null;
}

/** Strips control and format characters so a hostile token name cannot drive the terminal. */
export function cleanText(s: string, max = 32): string {
  const cleaned = s
    .replace(/[\p{Cc}\p{Cf}]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  return [...cleaned].slice(0, max).join("");
}

/** symbol() as a string; accepts the ABI string form and the bytes32 form (MKR style). */
export function decodeSymbol(r: CallResult): string | null {
  if (!r.success || r.returnData.length < 66) return null;
  try {
    const [s] = decodeAbiParameters([{ type: "string" }], r.returnData);
    const c = cleanText(s);
    if (c) return c;
  } catch {
    // not an ABI string
  }
  if (r.returnData.length === 66) {
    try {
      const c = cleanText(hexToString(r.returnData, { size: 32 }).replace(/\0+$/, ""));
      if (c) return c;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Token check for a spender: totalSupply(), balanceOf(owner) and decimals() each return one 32-byte word,
 * and decimals is at most 255. A contract whose fallback answers every selector with a word would pass too;
 * that is rare and is noted in the README.
 */
export function looksLikeToken(totalSupply: CallResult, balanceOf: CallResult, decimals: CallResult): boolean {
  const oneWord = (r: CallResult) => r.success && r.returnData.length === 66;
  return oneWord(totalSupply) && oneWord(balanceOf) && oneWord(decimals) && decodeDecimals(decimals) !== null;
}
