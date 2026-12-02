import { decodeFunctionData, getAddress, parseAbi, type Address, type Hex } from "viem";
import { getChain } from "./chains";

export * from "./chains";
export * from "./universal";

/** Uniswap V2 Router02 on Ethereum mainnet. */
export const ROUTER02: Address = "0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D";
/** Uniswap V2 Factory on Ethereum mainnet. */
export const FACTORY_V2: Address = "0x5C69bEe701ef814a2B6a3EDD4B1652CB9cc5aA6f";

export const ROUTER02_ABI = parseAbi([
  "function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline) returns (uint256[] amounts)",
  "function swapExactETHForTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable returns (uint256[] amounts)",
  "function swapExactTokensForETH(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline) returns (uint256[] amounts)",
  "function swapExactTokensForTokensSupportingFeeOnTransferTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)",
  "function swapExactETHForTokensSupportingFeeOnTransferTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable",
  "function swapExactTokensForETHSupportingFeeOnTransferTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)",
  "function swapTokensForExactTokens(uint256 amountOut, uint256 amountInMax, address[] path, address to, uint256 deadline) returns (uint256[] amounts)",
  "function getAmountsOut(uint256 amountIn, address[] path) view returns (uint256[] amounts)",
]);

export const PAIR_ABI = parseAbi([
  "function getReserves() view returns (uint112 reserve0, uint112 reserve1, uint32 blockTimestampLast)",
  "function token0() view returns (address)",
]);

export const FACTORY_ABI = parseAbi([
  "function getPair(address tokenA, address tokenB) view returns (address pair)",
]);

/** Uniswap V2 output for an exact input. feeBps 30 is the pool's 0.3% fee. */
export function getAmountOut(
  amountIn: bigint,
  reserveIn: bigint,
  reserveOut: bigint,
  feeBps = 30,
): bigint {
  const amountInWithFee = amountIn * BigInt(10_000 - feeBps);
  return (amountInWithFee * reserveOut) / (reserveIn * 10_000n + amountInWithFee);
}

export type Hop = { reserveIn: bigint; reserveOut: bigint };

export type LossCap = {
  /** Output the user would get at the current reserves, with nobody in front. */
  expectedOut: bigint;
  /** The least the user accepts (the slippage tolerance written into the tx). */
  amountOutMin: bigint;
  /** expectedOut - amountOutMin: the most a sandwich can take, in output-token units. */
  capOut: bigint;
  /** The same cap priced in input-token units at the pools' current mid prices. */
  capInInput: bigint;
  /** capOut as a share of expectedOut, in basis points (rounded down). */
  capBps: number;
};

export function lossCap(args: {
  amountIn: bigint;
  amountOutMin: bigint;
  hops: Hop[];
  feeBps?: number;
}): LossCap {
  const { amountIn, amountOutMin, hops, feeBps = 30 } = args;
  let expectedOut = amountIn;
  for (const h of hops) expectedOut = getAmountOut(expectedOut, h.reserveIn, h.reserveOut, feeBps);

  const capOut = expectedOut > amountOutMin ? expectedOut - amountOutMin : 0n;

  let num = capOut;
  let den = 1n;
  for (const h of [...hops].reverse()) {
    num *= h.reserveIn;
    den *= h.reserveOut;
  }
  const capInInput = den === 0n ? 0n : num / den;
  const capBps = expectedOut === 0n ? 0 : Number((capOut * 10_000n) / expectedOut);

  return { expectedOut, amountOutMin, capOut, capInInput, capBps };
}

export type DecodedSwap = {
  fn: string;
  amountIn: bigint;
  amountOutMin: bigint;
  path: Address[];
  recipient: Address;
};

const EXACT_INPUT = new Set([
  "swapExactTokensForTokens",
  "swapExactTokensForETH",
  "swapExactTokensForTokensSupportingFeeOnTransferTokens",
  "swapExactTokensForETHSupportingFeeOnTransferTokens",
]);
const EXACT_ETH_INPUT = new Set([
  "swapExactETHForTokens",
  "swapExactETHForTokensSupportingFeeOnTransferTokens",
]);

/**
 * Reads an exact-input swap sent straight to Router02 on `chainId` (Ethereum by
 * default). Anything else (another contract, an exact-output swap, unknown calldata,
 * an unsupported chain) returns null and gets no panel.
 */
export function decodeSwap(
  tx: { to?: string | null; data?: Hex; value?: bigint },
  chainId = 1,
): DecodedSwap | null {
  const router = getChain(chainId)?.v2Router;
  if (!router || !tx.to || !tx.data || getAddress(tx.to) !== getAddress(router)) return null;
  let decoded;
  try {
    decoded = decodeFunctionData({ abi: ROUTER02_ABI, data: tx.data });
  } catch {
    return null;
  }
  const fn = decoded.functionName;
  const a = decoded.args as readonly unknown[];
  if (EXACT_INPUT.has(fn)) {
    return {
      fn,
      amountIn: a[0] as bigint,
      amountOutMin: a[1] as bigint,
      path: [...(a[2] as Address[])],
      recipient: a[3] as Address,
    };
  }
  if (EXACT_ETH_INPUT.has(fn)) {
    return {
      fn,
      amountIn: tx.value ?? 0n,
      amountOutMin: a[0] as bigint,
      path: [...(a[1] as Address[])],
      recipient: a[2] as Address,
    };
  }
  return null;
}

export type Severity = "critical" | "info";

/** Warn before signing when the cap share reaches the threshold (both in bps). */
export function assess(capBps: number, thresholdBps: number): Severity {
  return capBps >= thresholdBps ? "critical" : "info";
}
