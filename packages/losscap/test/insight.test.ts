import { describe, expect, it } from "vitest";
import {
  decodeFunctionData,
  encodeFunctionData,
  encodeFunctionResult,
  parseAbi,
  parseUnits,
  type Address,
  type Hex,
} from "viem";
import { ROUTER02, ROUTER02_ABI, getAmountOut } from "../src/index";
import { readSwapInsight } from "../src/insight";

const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const USER: Address = "0x00000000000000000000000000000000000B0b01";

const ERC20 = parseAbi([
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
]);

/** A fake chain: the article's 2.2 pool (3,000,000 USDC / 1,000 WETH) behind Router02. */
function fakeChain() {
  const calls: { to: Address; fn: string }[] = [];
  const tokens: Record<string, { symbol: string; decimals: number }> = {
    [USDC]: { symbol: "USDC", decimals: 6 },
    [WETH]: { symbol: "WETH", decimals: 18 },
  };
  const reserves: Record<string, bigint> = {
    [USDC]: parseUnits("3000000", 6),
    [WETH]: parseUnits("1000", 18),
  };
  const ethCall = async (to: Address, data: Hex): Promise<Hex> => {
    if (to === ROUTER02) {
      const d = decodeFunctionData({ abi: ROUTER02_ABI, data });
      calls.push({ to, fn: d.functionName });
      const [amountIn, path] = d.args as [bigint, Address[]];
      const amounts = [amountIn];
      for (let i = 0; i + 1 < path.length; i++) {
        amounts.push(getAmountOut(amounts[i], reserves[path[i]], reserves[path[i + 1]]));
      }
      return encodeFunctionResult({ abi: ROUTER02_ABI, functionName: "getAmountsOut", result: amounts });
    }
    const d = decodeFunctionData({ abi: ERC20, data });
    calls.push({ to, fn: d.functionName });
    const t = tokens[to];
    return d.functionName === "symbol"
      ? encodeFunctionResult({ abi: ERC20, functionName: "symbol", result: t.symbol })
      : encodeFunctionResult({ abi: ERC20, functionName: "decimals", result: t.decimals });
  };
  return { ethCall, calls };
}

const swapUsdcForWeth = (amountIn: bigint, amountOutMin: bigint) =>
  encodeFunctionData({
    abi: ROUTER02_ABI,
    functionName: "swapExactTokensForTokens",
    args: [amountIn, amountOutMin, [USDC, WETH], USER, 9999999999n],
  });

describe("readSwapInsight", () => {
  it("makes no calls and returns null for a tx that is not a Router02 swap", async () => {
    const chain = fakeChain();
    const r = await readSwapInsight({ to: USDC, data: "0x", value: 0n }, chain.ethCall);
    expect(r).toBeNull();
    expect(chain.calls).toHaveLength(0);
  });

  it("gets the expected output from Router02.getAmountsOut, with the pool fee", async () => {
    const chain = fakeChain();
    const amountIn = parseUnits("30303.030304", 6);
    const r = await readSwapInsight(
      { to: ROUTER02, data: swapUsdcForWeth(amountIn, parseUnits("9.9", 18)), value: 0n },
      chain.ethCall,
    );
    expect(r?.expectedOut).toBe(
      getAmountOut(amountIn, parseUnits("3000000", 6), parseUnits("1000", 18)),
    );
    // With the 0.3% fee the user expects about 9.970 WETH, so a 9.9 minimum caps the loss near 0.070.
    expect(Number(r?.capOut) / 1e18).toBeCloseTo(0.07, 2);
  });

  it("labels tokens with their symbols and decimals", async () => {
    const chain = fakeChain();
    const r = await readSwapInsight(
      { to: ROUTER02, data: swapUsdcForWeth(1_000_000n, 0n), value: 0n },
      chain.ethCall,
    );
    expect(r?.tokenIn).toEqual({ address: USDC, symbol: "USDC", decimals: 6 });
    expect(r?.tokenOut).toEqual({ address: WETH, symbol: "WETH", decimals: 18 });
  });

  it("prices the cap in input-token units at the trade's average price", async () => {
    const chain = fakeChain();
    const amountIn = parseUnits("30303.030304", 6);
    const r = await readSwapInsight(
      { to: ROUTER02, data: swapUsdcForWeth(amountIn, parseUnits("9.9", 18)), value: 0n },
      chain.ethCall,
    );
    expect(r?.capInInput).toBe((r!.capOut * amountIn) / r!.expectedOut);
  });

  it("names the input ETH when the swap is paid in ETH", async () => {
    const chain = fakeChain();
    const data = encodeFunctionData({
      abi: ROUTER02_ABI,
      functionName: "swapExactETHForTokens",
      args: [0n, [WETH, USDC], USER, 9999999999n],
    });
    const r = await readSwapInsight({ to: ROUTER02, data, value: 10n ** 18n }, chain.ethCall);
    expect(r?.tokenIn.symbol).toBe("ETH");
    expect(r?.amountIn).toBe(10n ** 18n);
  });

  it("returns null when the router call fails, for example on an unknown pair", async () => {
    const failing = async (): Promise<Hex> => {
      throw new Error("execution reverted");
    };
    const r = await readSwapInsight(
      { to: ROUTER02, data: swapUsdcForWeth(1n, 0n), value: 0n },
      failing,
    );
    expect(r).toBeNull();
  });
});
