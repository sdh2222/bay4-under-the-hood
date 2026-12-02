import { describe, expect, it } from "vitest";
import { encodeFunctionData, parseUnits } from "viem";
import {
  ROUTER02,
  ROUTER02_ABI,
  assess,
  decodeSwap,
  getAmountOut,
  lossCap,
} from "../src/index";

const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const USER = "0x00000000000000000000000000000000000B0b01"; // checksummed, as viem decodes it

describe("getAmountOut", () => {
  it("matches the Uniswap V2 formula with the 0.3% fee", () => {
    // 1 token into a 100/200 pool: floor(997e18 * 200e18 / (100e18 * 1000 + 997e18))
    expect(getAmountOut(10n ** 18n, 100n * 10n ** 18n, 200n * 10n ** 18n)).toBe(
      1974316068794122597n,
    );
  });

  it("drops the fee when feeBps is 0", () => {
    expect(getAmountOut(100n, 1000n, 1000n, 0)).toBe(90n);
  });
});

describe("lossCap (article 2.2 example)", () => {
  // Pool: 1,000 ETH and 3,000,000 USDC. The user buys 10 ETH with about
  // 30,303 USDC at a 1% tolerance, so the minimum is 9.9 ETH.
  const reserveUsdc = parseUnits("3000000", 6);
  const reserveWeth = parseUnits("1000", 18);
  const amountIn = parseUnits("30303.030304", 6);
  const amountOutMin = parseUnits("9.9", 18);

  it("returns a cap of about 0.1 ETH without the pool fee", () => {
    const r = lossCap({
      amountIn,
      amountOutMin,
      hops: [{ reserveIn: reserveUsdc, reserveOut: reserveWeth }],
      feeBps: 0,
    });
    expect(Number(r.expectedOut) / 1e18).toBeCloseTo(10, 5);
    expect(Number(r.capOut) / 1e18).toBeCloseTo(0.1, 5);
  });

  it("states the cap in input-token terms at the pool price (about 300 USDC)", () => {
    const r = lossCap({
      amountIn,
      amountOutMin,
      hops: [{ reserveIn: reserveUsdc, reserveOut: reserveWeth }],
      feeBps: 0,
    });
    expect(Number(r.capInInput) / 1e6).toBeCloseTo(300, 0);
  });

  it("reports the cap as a share of the expected output in basis points", () => {
    const r = lossCap({
      amountIn,
      amountOutMin,
      hops: [{ reserveIn: reserveUsdc, reserveOut: reserveWeth }],
      feeBps: 0,
    });
    expect(r.capBps).toBe(100);
  });

  it("is zero when the minimum is above the expected output", () => {
    const r = lossCap({
      amountIn,
      amountOutMin: parseUnits("11", 18),
      hops: [{ reserveIn: reserveUsdc, reserveOut: reserveWeth }],
      feeBps: 0,
    });
    expect(r.capOut).toBe(0n);
  });

  it("chains reserves across a two-hop path", () => {
    const r = lossCap({
      amountIn: 100n,
      amountOutMin: 0n,
      hops: [
        { reserveIn: 1000n, reserveOut: 1000n },
        { reserveIn: 1000n, reserveOut: 1000n },
      ],
      feeBps: 0,
    });
    // 100 -> 90 -> floor(90*1000/1090) = 82
    expect(r.expectedOut).toBe(82n);
  });
});

describe("decodeSwap", () => {
  it("reads amountIn, amountOutMin and path from swapExactTokensForTokens", () => {
    const data = encodeFunctionData({
      abi: ROUTER02_ABI,
      functionName: "swapExactTokensForTokens",
      args: [1000n, 990n, [USDC, WETH], USER, 9999999999n],
    });
    const s = decodeSwap({ to: ROUTER02, data, value: 0n });
    expect(s).toEqual({
      fn: "swapExactTokensForTokens",
      amountIn: 1000n,
      amountOutMin: 990n,
      path: [USDC, WETH],
      recipient: USER,
    });
  });

  it("takes amountIn from the tx value for swapExactETHForTokens", () => {
    const data = encodeFunctionData({
      abi: ROUTER02_ABI,
      functionName: "swapExactETHForTokens",
      args: [990n, [WETH, USDC], USER, 9999999999n],
    });
    const s = decodeSwap({ to: ROUTER02, data, value: 5n });
    expect(s?.amountIn).toBe(5n);
    expect(s?.amountOutMin).toBe(990n);
  });

  it("returns null for a call to another contract", () => {
    const data = encodeFunctionData({
      abi: ROUTER02_ABI,
      functionName: "swapExactTokensForTokens",
      args: [1000n, 990n, [USDC, WETH], USER, 9999999999n],
    });
    expect(decodeSwap({ to: USDC, data, value: 0n })).toBeNull();
  });

  it("returns null for an exact-output swap", () => {
    const data = encodeFunctionData({
      abi: ROUTER02_ABI,
      functionName: "swapTokensForExactTokens",
      args: [990n, 1000n, [USDC, WETH], USER, 9999999999n],
    });
    expect(decodeSwap({ to: ROUTER02, data, value: 0n })).toBeNull();
  });
});

describe("assess", () => {
  it("is critical when the cap share reaches the threshold", () => {
    expect(assess(300, 200)).toBe("critical");
  });

  it("is informational below the threshold", () => {
    expect(assess(100, 200)).toBe("info");
  });
});
