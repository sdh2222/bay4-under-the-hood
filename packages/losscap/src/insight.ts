import {
  decodeFunctionResult,
  encodeFunctionData,
  parseAbi,
  type Address,
  type Hex,
} from "viem";
import { ROUTER02_ABI, decodeSwap } from "./index";
import { getChain, type ChainConfig } from "./chains";
import {
  NATIVE,
  decodeUniversalSwap,
  isUniversalRouter,
  quoteUniversalSwap,
  type PathKey,
  type PoolKey,
} from "./universal";

/** One eth_call against the wallet's own RPC: no other server is involved. */
export type EthCall = (to: Address, data: Hex) => Promise<Hex>;

export type TokenInfo = { address: Address; symbol: string; decimals: number };

export type SwapInsight = {
  /** The router function: a Router02 swap name, or "execute" for the Universal Router. */
  fn: string;
  router: "v2-router02" | "universal-router";
  chainId: number;
  tokenIn: TokenInfo;
  tokenOut: TokenInfo;
  amountIn: bigint;
  /** What the user gets at the current pool state (pool fees in, interface fees out). */
  expectedOut: bigint;
  amountOutMin: bigint;
  /** expectedOut - amountOutMin: the most a sandwich can take, in output-token units. */
  capOut: bigint;
  /** The same cap in input-token units at the trade's average price. */
  capInInput: bigint;
  /** capOut / expectedOut in basis points. */
  capBps: number;
  /** A V4 pool on the route has hooks; the quote includes what the hooks do. */
  hooks: boolean;
};

/**
 * Which kind of swap a transaction is, before any chain read:
 * - "router02": an exact-input swap sent straight to Uniswap V2 Router02
 * - "universal-router": a Universal Router swap this tool can price
 * - "universal-router-unsupported": a Universal Router call it cannot (exact output, ...)
 * - null: anything else
 */
export type SwapScope = "router02" | "universal-router" | "universal-router-unsupported";

export function swapScope(
  tx: { to?: string | null; data?: Hex; value?: bigint },
  chainId = 1,
): SwapScope | null {
  let router02 = false;
  try {
    router02 = decodeSwap(tx, chainId) !== null;
  } catch {
    // decodeSwap's getAddress throws on a malformed `to`; that is not a swap.
    return null;
  }
  if (router02) return "router02";
  if (isUniversalRouter(tx.to, chainId)) {
    return decodeUniversalSwap(tx, chainId) ? "universal-router" : "universal-router-unsupported";
  }
  return null;
}

/**
 * Replays a Universal Router swap with stand-in quotes and no chain reads, so a call whose
 * shape the replay cannot follow (a third token leaving the router, a balance it never
 * saw) is reported as unsupported rather than as a failed read. The stand-in output is
 * huge so that no real-world amount can trip the balance checks.
 */
export async function isPriceableUniversalSwap(
  tx: { to?: string | null; data?: Hex; value?: bigint; from?: string | null },
  chainId = 1,
): Promise<boolean> {
  const ur = decodeUniversalSwap(tx, chainId);
  if (!ur) return false;
  const big = async () => 1n << 200n;
  const stand = { v2: big, v3: big, v4Single: big, v4Path: big };
  return (await quoteUniversalSwap(ur, tx, stand).catch(() => null)) !== null;
}

const ERC20 = parseAbi([
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
]);

/** v3-periphery contracts/interfaces/IQuoterV2.sol. Not a view, but it answers eth_call. */
export const QUOTER_V2_ABI = parseAbi([
  "function quoteExactInput(bytes path, uint256 amountIn) returns (uint256 amountOut, uint160[] sqrtPriceX96AfterList, uint32[] initializedTicksCrossedList, uint256 gasEstimate)",
]);

/**
 * v4-periphery src/interfaces/IV4Quoter.sol, the same at the 2.0 router's pin (444c526)
 * and at main. Not views, but they answer eth_call.
 */
export const V4_QUOTER_ABI = parseAbi([
  "function quoteExactInputSingle(((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) poolKey, bool zeroForOne, uint128 exactAmount, bytes hookData) params) returns (uint256 amountOut, uint256 gasEstimate)",
  "function quoteExactInput((address exactCurrency, (address intermediateCurrency, uint24 fee, int24 tickSpacing, address hooks, bytes hookData)[] path, uint128 exactAmount) params) returns (uint256 amountOut, uint256 gasEstimate)",
]);

async function tokenInfo(address: Address, ethCall: EthCall): Promise<TokenInfo> {
  const [symbolHex, decimalsHex] = await Promise.all([
    ethCall(address, encodeFunctionData({ abi: ERC20, functionName: "symbol" })),
    ethCall(address, encodeFunctionData({ abi: ERC20, functionName: "decimals" })),
  ]);
  return {
    address,
    symbol: decodeFunctionResult({ abi: ERC20, functionName: "symbol", data: symbolHex }),
    decimals: decodeFunctionResult({ abi: ERC20, functionName: "decimals", data: decimalsHex }),
  };
}

/** Router02.getAmountsOut on this chain: the output of a V2 path at current reserves. */
async function quoteV2(chain: ChainConfig, ethCall: EthCall, amountIn: bigint, path: Address[]) {
  const data = await ethCall(
    chain.v2Router,
    encodeFunctionData({ abi: ROUTER02_ABI, functionName: "getAmountsOut", args: [amountIn, path] }),
  );
  const amounts = decodeFunctionResult({ abi: ROUTER02_ABI, functionName: "getAmountsOut", data }) as readonly bigint[];
  return amounts[amounts.length - 1];
}

/** QuoterV2.quoteExactInput on this chain: the output of a V3 path at the current pool state. */
async function quoteV3(chain: ChainConfig, ethCall: EthCall, path: Hex, amountIn: bigint) {
  const data = await ethCall(
    chain.quoterV2,
    encodeFunctionData({ abi: QUOTER_V2_ABI, functionName: "quoteExactInput", args: [path, amountIn] }),
  );
  const [amountOut] = decodeFunctionResult({ abi: QUOTER_V2_ABI, functionName: "quoteExactInput", data });
  return amountOut;
}

/** V4Quoter.quoteExactInputSingle on this chain. */
async function quoteV4Single(
  chain: ChainConfig,
  ethCall: EthCall,
  poolKey: PoolKey,
  zeroForOne: boolean,
  amountIn: bigint,
  hookData: Hex,
) {
  const data = await ethCall(
    chain.v4Quoter,
    encodeFunctionData({
      abi: V4_QUOTER_ABI,
      functionName: "quoteExactInputSingle",
      args: [{ poolKey, zeroForOne, exactAmount: amountIn, hookData }],
    }),
  );
  const [amountOut] = decodeFunctionResult({ abi: V4_QUOTER_ABI, functionName: "quoteExactInputSingle", data });
  return amountOut;
}

/** V4Quoter.quoteExactInput on this chain. */
async function quoteV4Path(chain: ChainConfig, ethCall: EthCall, currencyIn: Address, path: PathKey[], amountIn: bigint) {
  const data = await ethCall(
    chain.v4Quoter,
    encodeFunctionData({
      abi: V4_QUOTER_ABI,
      functionName: "quoteExactInput",
      args: [{ exactCurrency: currencyIn, path, exactAmount: amountIn }],
    }),
  );
  const [amountOut] = decodeFunctionResult({ abi: V4_QUOTER_ABI, functionName: "quoteExactInput", data });
  return amountOut;
}

/** The native coin has no contract to ask: V4 names it address(0). */
function nativeInfo(chain: ChainConfig): TokenInfo {
  return { address: NATIVE, symbol: chain.nativeSymbol, decimals: 18 };
}

function capOf(amountIn: bigint, expectedOut: bigint, amountOutMin: bigint) {
  const capOut = expectedOut > amountOutMin ? expectedOut - amountOutMin : 0n;
  const capInInput = expectedOut === 0n ? 0n : (capOut * amountIn) / expectedOut;
  const capBps = expectedOut === 0n ? 0 : Number((capOut * 10_000n) / expectedOut);
  return { capOut, capInInput, capBps };
}

/**
 * Reads the loss cap of an unsigned swap on `chainId` (Ethereum by default): a
 * Router02 exact-input swap, or a Universal Router swap of V2, V3 and V4 exact-input
 * hops. Returns null when the tx is out of scope or the chain reads fail.
 */
export async function readSwapInsight(
  tx: { to?: string | null; data?: Hex; value?: bigint; from?: string | null },
  ethCall: EthCall,
  chainId = 1,
): Promise<SwapInsight | null> {
  return (await readSwapInsightResult(tx, ethCall, chainId)).insight;
}

/**
 * Why there is no insight, when there is none:
 * - "hook-quote-failed": a V4Quoter call failed on a route whose V4 pools have hooks. On mainnet
 *   (2026-12-02 sample) every such failure was the hook reverting under the quoter, either because
 *   it only accepts allow-listed callers or because a call it makes fails in the simulation.
 * - "read-failed": any other failed read.
 */
export type InsightResult =
  | { insight: SwapInsight; failure?: undefined }
  | { insight: null; failure: "hook-quote-failed" | "read-failed" };

export async function readSwapInsightResult(
  tx: { to?: string | null; data?: Hex; value?: bigint; from?: string | null },
  ethCall: EthCall,
  chainId = 1,
): Promise<InsightResult> {
  const chain = getChain(chainId);
  let v4QuoteFailed = false;
  const watched: EthCall = async (to, data) => {
    try {
      return await ethCall(to, data);
    } catch (error) {
      if (chain && to.toLowerCase() === chain.v4Quoter.toLowerCase()) v4QuoteFailed = true;
      throw error;
    }
  };
  const insight = await readInsight(tx, watched, chainId);
  if (insight) return { insight };
  const hooks = decodeUniversalSwap(tx, chainId)?.hooks ?? false;
  return { insight: null, failure: v4QuoteFailed && hooks ? "hook-quote-failed" : "read-failed" };
}

async function readInsight(
  tx: { to?: string | null; data?: Hex; value?: bigint; from?: string | null },
  ethCall: EthCall,
  chainId: number,
): Promise<SwapInsight | null> {
  const chain = getChain(chainId);
  if (!chain) return null;
  try {
    const swap = decodeSwap(tx, chainId);
    if (swap) {
      if (swap.path.length < 2) return null;
      const expectedOut = await quoteV2(chain, ethCall, swap.amountIn, swap.path);
      const first = swap.path[0];
      const last = swap.path[swap.path.length - 1];
      const [tokenIn, tokenOut] = await Promise.all([tokenInfo(first, ethCall), tokenInfo(last, ethCall)]);
      if (swap.fn.startsWith("swapExactETH") && first === chain.wrappedNative) tokenIn.symbol = chain.nativeSymbol;
      if (swap.fn.includes("ForETH") && last === chain.wrappedNative) tokenOut.symbol = chain.nativeSymbol;
      return {
        fn: swap.fn,
        router: "v2-router02",
        chainId,
        tokenIn,
        tokenOut,
        amountIn: swap.amountIn,
        expectedOut,
        amountOutMin: swap.amountOutMin,
        ...capOf(swap.amountIn, expectedOut, swap.amountOutMin),
        hooks: false,
      };
    }

    const ur = decodeUniversalSwap(tx, chainId);
    if (!ur) return null;
    const q = await quoteUniversalSwap(ur, tx, {
      v2: (amountIn, path) => quoteV2(chain, ethCall, amountIn, path),
      v3: (path, amountIn) => quoteV3(chain, ethCall, path, amountIn),
      v4Single: (poolKey, zeroForOne, amountIn, hookData) =>
        quoteV4Single(chain, ethCall, poolKey, zeroForOne, amountIn, hookData),
      v4Path: (currencyIn, path, amountIn) => quoteV4Path(chain, ethCall, currencyIn, path, amountIn),
    });
    if (!q) return null;
    const info = (token: Address) => (token === NATIVE ? Promise.resolve(nativeInfo(chain)) : tokenInfo(token, ethCall));
    // Name the output by what the payouts actually are: V4 can pay ETH that a later command wraps.
    let outToken: Address = ur.tokenOut;
    let outNative = ur.outputIsNative;
    if (q.outputForm === "wrapped") [outToken, outNative] = [chain.wrappedNative, false];
    if (q.outputForm === "native") outNative = true;
    const [tokenIn, tokenOut] = await Promise.all([info(ur.tokenIn), info(outToken)]);
    if (ur.inputIsNative) tokenIn.symbol = chain.nativeSymbol;
    if (outNative) tokenOut.symbol = chain.nativeSymbol;
    return {
      fn: "execute",
      router: "universal-router",
      chainId,
      tokenIn,
      tokenOut,
      amountIn: q.amountIn,
      expectedOut: q.expectedOut,
      amountOutMin: q.amountOutMin,
      ...capOf(q.amountIn, q.expectedOut, q.amountOutMin),
      hooks: ur.hooks,
    };
  } catch {
    return null;
  }
}
