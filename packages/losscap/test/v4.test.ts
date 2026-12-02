import { describe, expect, it } from "vitest";
import {
  concat,
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionData,
  encodeFunctionResult,
  getAddress,
  parseAbi,
  parseAbiParameters,
  parseUnits,
  toHex,
  type Address,
  type Hex,
} from "viem";
import {
  ADDRESS_THIS,
  CHAINS,
  MSG_SENDER,
  NATIVE,
  UNIVERSAL_ROUTER_ABI,
  UR_COMMAND,
  V4_ACTION,
  decodeUniversalSwap,
  decodeV3Path,
  v4SwapCurrencies,
} from "../src/index";
import { QUOTER_V2_ABI, V4_QUOTER_ABI, isPriceableUniversalSwap, readSwapInsight, swapScope } from "../src/insight";

const UR_12 = CHAINS[1].universalRouters["1.2"]!;
const UR_20 = CHAINS[1].universalRouters["2.0"]!;
const UR_212 = CHAINS[1].universalRouters["2.1.2"]!;
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const WBTC: Address = "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599";
const HOOK: Address = "0x0000000000000000000000000000000000004444";
const FEE_TAKER: Address = "0x000000000000000000000000000000000000fee5";
const DEADLINE = 9_999_999_999n;

// ---- V4 plans, encoded from the IV4Router structs as written in v4-periphery ----

type Key = { currency0: Address; currency1: Address; fee: number; tickSpacing: number; hooks: Address };
const key = (a: Address, b: Address, fee: number, tickSpacing: number, hooks: Address = NATIVE): Key =>
  a.toLowerCase() < b.toLowerCase()
    ? { currency0: a, currency1: b, fee, tickSpacing, hooks }
    : { currency0: b, currency1: a, fee, tickSpacing, hooks };
const POOL_KEY = "(address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks)";
const PATH_KEY = "(address intermediateCurrency, uint24 fee, int24 tickSpacing, address hooks, bytes hookData)";

/** ExactInputSingleParams: 2.0 has no minHopPriceX36; 2.1.1+ puts it before hookData. */
function inSingle(release: "2.0" | "2.1", poolKey: Key, zeroForOne: boolean, amountIn: bigint, min: bigint): Hex {
  return release === "2.0"
    ? encodeAbiParameters(parseAbiParameters(`(${POOL_KEY} poolKey, bool zeroForOne, uint128 amountIn, uint128 amountOutMinimum, bytes hookData)`), [
        { poolKey, zeroForOne, amountIn, amountOutMinimum: min, hookData: "0x" },
      ])
    : encodeAbiParameters(
        parseAbiParameters(`(${POOL_KEY} poolKey, bool zeroForOne, uint128 amountIn, uint128 amountOutMinimum, uint256 minHopPriceX36, bytes hookData)`),
        [{ poolKey, zeroForOne, amountIn, amountOutMinimum: min, minHopPriceX36: 0n, hookData: "0x" }],
      );
}
type Hop = { intermediateCurrency: Address; fee: number; tickSpacing: number; hooks: Address; hookData: Hex };
const hop = (to: Address, fee: number, tickSpacing: number, hooks: Address = NATIVE): Hop => ({
  intermediateCurrency: to,
  fee,
  tickSpacing,
  hooks,
  hookData: "0x",
});
/** ExactInputParams: 2.1.1+ puts minHopPriceX36 between path and amountIn. */
function inPath(release: "2.0" | "2.1", currencyIn: Address, path: Hop[], amountIn: bigint, min: bigint): Hex {
  return release === "2.0"
    ? encodeAbiParameters(parseAbiParameters(`(address currencyIn, ${PATH_KEY}[] path, uint128 amountIn, uint128 amountOutMinimum)`), [
        { currencyIn, path, amountIn, amountOutMinimum: min },
      ])
    : encodeAbiParameters(
        parseAbiParameters(`(address currencyIn, ${PATH_KEY}[] path, uint256[] minHopPriceX36, uint128 amountIn, uint128 amountOutMinimum)`),
        [{ currencyIn, path, minHopPriceX36: [], amountIn, amountOutMinimum: min }],
      );
}
const currencyUint = (c: Address, n: bigint) => encodeAbiParameters(parseAbiParameters("address, uint256"), [c, n]);
const settle = (c: Address, n: bigint, payerIsUser: boolean) =>
  encodeAbiParameters(parseAbiParameters("address, uint256, bool"), [c, n, payerIsUser]);
const take = (c: Address, to: Address, n: bigint) => encodeAbiParameters(parseAbiParameters("address, address, uint256"), [c, to, n]);
const plan = (actions: [number, Hex][]) =>
  encodeAbiParameters(parseAbiParameters("bytes, bytes[]"), [
    concat(actions.map(([a]) => toHex(a, { size: 1 }))),
    actions.map(([, p]) => p),
  ]);
function execute(commands: [number, Hex][]): Hex {
  return encodeFunctionData({
    abi: UNIVERSAL_ROUTER_ABI,
    functionName: "execute",
    args: [concat(commands.map(([c]) => toHex(c, { size: 1 }))), commands.map(([, i]) => i), DEADLINE],
  });
}
const v3In = (recipient: Address, amountIn: bigint, min: bigint, tokens: Address[], fee: number, payerIsUser: boolean) =>
  encodeAbiParameters(parseAbiParameters("address, uint256, uint256, bytes, bool, uint256[]"), [
    recipient,
    amountIn,
    min,
    concat([tokens[0], toHex(fee, { size: 3 }), tokens[1]]),
    payerIsUser,
    [],
  ]);
const addrUint = (a: Address, n: bigint) => encodeAbiParameters(parseAbiParameters("address, uint256"), [a, n]);
const addrAddrUint = (a: Address, b: Address, n: bigint) =>
  encodeAbiParameters(parseAbiParameters("address, address, uint256"), [a, b, n]);

// ---- A fake chain: V4Quoter, QuoterV2 and ERC20 metadata at fixed prices ----

const ERC20 = parseAbi(["function symbol() view returns (string)", "function decimals() view returns (uint8)"]);
const TOKENS: Record<string, { symbol: string; decimals: number }> = {
  [USDC]: { symbol: "USDC", decimals: 6 },
  [WETH]: { symbol: "WETH", decimals: 18 },
  [WBTC]: { symbol: "WBTC", decimals: 8 },
};
/** Out per in at a fixed rate; the native coin trades like WETH. */
const RATE: Record<string, [bigint, bigint]> = {
  [`${NATIVE}/${USDC}`]: [3000n * 10n ** 6n, 10n ** 18n],
  [`${USDC}/${NATIVE}`]: [10n ** 18n, 3000n * 10n ** 6n],
  [`${WETH}/${USDC}`]: [3000n * 10n ** 6n, 10n ** 18n],
  [`${USDC}/${WETH}`]: [10n ** 18n, 3000n * 10n ** 6n],
  [`${USDC}/${WBTC}`]: [10n ** 8n, 100_000n * 10n ** 6n],
  [`${WBTC}/${NATIVE}`]: [30n * 10n ** 18n, 10n ** 8n],
};
const swapOut = (amount: bigint, from: Address, to: Address, fee: number) => {
  const [num, den] = RATE[`${getAddress(from)}/${getAddress(to)}`];
  return (((amount * (1_000_000n - BigInt(fee))) / 1_000_000n) * num) / den;
};

function fakeChain() {
  const chain = CHAINS[1];
  const calls: string[] = [];
  const ethCall = async (to: Address, data: Hex): Promise<Hex> => {
    const target = getAddress(to);
    if (target === getAddress(chain.v4Quoter)) {
      const call = decodeFunctionData({ abi: V4_QUOTER_ABI, data });
      if (call.functionName === "quoteExactInputSingle") {
        const [p] = call.args;
        const { currency0, currency1, fee } = p.poolKey;
        const [from, to] = p.zeroForOne ? [currency0, currency1] : [currency1, currency0];
        calls.push(`v4Single ${TOKENS[from]?.symbol ?? "ETH"}>${TOKENS[to]?.symbol ?? "ETH"}`);
        return encodeFunctionResult({
          abi: V4_QUOTER_ABI,
          functionName: "quoteExactInputSingle",
          result: [swapOut(p.exactAmount, from, to, fee), 0n],
        });
      }
      const [p] = call.args;
      let amount = p.exactAmount;
      let from = p.exactCurrency;
      for (const k of p.path) {
        amount = swapOut(amount, from, k.intermediateCurrency, k.fee);
        from = k.intermediateCurrency;
      }
      calls.push(`v4Path ${p.path.length} hops`);
      return encodeFunctionResult({ abi: V4_QUOTER_ABI, functionName: "quoteExactInput", result: [amount, 0n] });
    }
    if (target === getAddress(chain.quoterV2)) {
      const [path, amountIn] = decodeFunctionData({ abi: QUOTER_V2_ABI, data }).args as [Hex, bigint];
      const { tokens, fees } = decodeV3Path(path);
      calls.push("v3");
      return encodeFunctionResult({
        abi: QUOTER_V2_ABI,
        functionName: "quoteExactInput",
        result: [swapOut(amountIn, tokens[0], tokens[1], fees[0]), [], [], 0n],
      });
    }
    const token = TOKENS[target];
    if (!token) throw new Error(`unexpected eth_call to ${target}`);
    const { functionName } = decodeFunctionData({ abi: ERC20, data });
    calls.push(`${token.symbol}.${functionName}`);
    return functionName === "symbol"
      ? encodeFunctionResult({ abi: ERC20, functionName: "symbol", result: token.symbol })
      : encodeFunctionResult({ abi: ERC20, functionName: "decimals", result: token.decimals });
  };
  return { ethCall, calls };
}

// ---------------------------------------------------------------------------

describe("V4_SWAP decode", () => {
  const pool = key(NATIVE, USDC, 500, 10);

  it("reads a single-hop swap the same way in the 2.0 and 2.1+ layouts", () => {
    const actions = (release: "2.0" | "2.1"): [number, Hex][] => [
      [V4_ACTION.SWAP_EXACT_IN_SINGLE, inSingle(release, pool, true, 10n ** 18n, 2_900n * 10n ** 6n)],
      [V4_ACTION.SETTLE_ALL, currencyUint(NATIVE, 10n ** 18n)],
      [V4_ACTION.TAKE_ALL, currencyUint(USDC, 2_900n * 10n ** 6n)],
    ];
    const v20 = decodeUniversalSwap({ to: UR_20, data: execute([[UR_COMMAND.V4_SWAP, plan(actions("2.0"))]]) });
    const v212 = decodeUniversalSwap({ to: UR_212, data: execute([[UR_COMMAND.V4_SWAP, plan(actions("2.1"))]]) });
    expect(v20?.commands).toEqual(v212?.commands);
    expect(v20?.commands[0]).toEqual({
      type: "V4_SWAP",
      actions: [
        { type: "SWAP_EXACT_IN_SINGLE", poolKey: pool, zeroForOne: true, amountIn: 10n ** 18n, amountOutMinimum: 2_900n * 10n ** 6n, hookData: "0x" },
        { type: "SETTLE_ALL", currency: NATIVE, maxAmount: 10n ** 18n },
        { type: "TAKE_ALL", currency: USDC, minAmount: 2_900n * 10n ** 6n },
      ],
    });
    // V4 names the native coin address(0): it is ETH in, not WETH.
    expect(v20).toMatchObject({ tokenIn: NATIVE, tokenOut: USDC, inputIsNative: true, outputIsNative: false, hooks: false });
  });

  it("reads a multi-hop PathKey[] and its end currencies", () => {
    const path = [hop(WBTC, 3000, 60), hop(NATIVE, 500, 10, HOOK)];
    const data = execute([
      [UR_COMMAND.V4_SWAP, plan([[V4_ACTION.SWAP_EXACT_IN, inPath("2.1", USDC, path, 1_000n, 1n)]])],
    ]);
    const s = decodeUniversalSwap({ to: UR_212, data });
    const a = s?.commands[0].type === "V4_SWAP" ? s.commands[0].actions[0] : null;
    expect(a).toEqual({ type: "SWAP_EXACT_IN", currencyIn: USDC, path, amountIn: 1_000n, amountOutMinimum: 1n });
    expect(v4SwapCurrencies(a as never)).toEqual({ tokenIn: USDC, tokenOut: NATIVE });
    expect(s).toMatchObject({ outputIsNative: true, hooks: true });
  });

  it("keeps exact-output V4 actions out of scope", () => {
    for (const action of [V4_ACTION.SWAP_EXACT_OUT_SINGLE, V4_ACTION.SWAP_EXACT_OUT]) {
      const data = execute([[UR_COMMAND.V4_SWAP, plan([[action, inSingle("2.1", pool, true, 1n, 1n)]])]]);
      expect(decodeUniversalSwap({ to: UR_212, data })).toBeNull();
      expect(swapScope({ to: UR_212, data })).toBe("universal-router-unsupported");
    }
  });

  it("does not read 0x10 as V4 on a 1.2 router (it is SEAPORT_V1_5 there)", () => {
    const data = execute([[UR_COMMAND.V4_SWAP, plan([[V4_ACTION.SWAP_EXACT_IN_SINGLE, inSingle("2.0", pool, true, 1n, 0n)]])]]);
    expect(decodeUniversalSwap({ to: UR_12, data })).toBeNull();
  });
});

describe("readSwapInsight on V4", () => {
  it("prices a native ETH single-hop with V4Quoter.quoteExactInputSingle, without reading address(0)", async () => {
    const chain = fakeChain();
    const pool = key(NATIVE, USDC, 500, 10);
    const value = 10n ** 18n;
    const expectedOut = swapOut(value, NATIVE, USDC, 500);
    const min = (expectedOut * 9_950n) / 10_000n;
    const data = execute([
      [
        UR_COMMAND.V4_SWAP,
        plan([
          [V4_ACTION.SWAP_EXACT_IN_SINGLE, inSingle("2.1", pool, true, value, min)],
          [V4_ACTION.SETTLE_ALL, currencyUint(NATIVE, value)],
          [V4_ACTION.TAKE_ALL, currencyUint(USDC, min)],
        ]),
      ],
    ]);
    const r = await readSwapInsight({ to: UR_212, data, value }, chain.ethCall, 1);
    expect(r).toMatchObject({ amountIn: value, expectedOut, amountOutMin: min, capBps: 50, hooks: false });
    expect(r?.tokenIn).toEqual({ address: NATIVE, symbol: "ETH", decimals: 18 });
    expect(chain.calls).toContain("v4Single ETH>USDC");
    expect(chain.calls.some((c) => c.startsWith("ETH."))).toBe(false);
  });

  it("prices a multi-hop V4 path paid out in native ETH, with hooks flagged", async () => {
    const chain = fakeChain();
    const amountIn = parseUnits("10000", 6);
    const path = [hop(WBTC, 3000, 60), hop(NATIVE, 500, 10, HOOK)];
    const expectedOut = swapOut(swapOut(amountIn, USDC, WBTC, 3000), WBTC, NATIVE, 500);
    const takeMin = (expectedOut * 9_800n) / 10_000n;
    const data = execute([
      [
        UR_COMMAND.V4_SWAP,
        plan([
          [V4_ACTION.SWAP_EXACT_IN, inPath("2.1", USDC, path, amountIn, 0n)],
          [V4_ACTION.SETTLE_ALL, currencyUint(USDC, amountIn)],
          [V4_ACTION.TAKE_ALL, currencyUint(NATIVE, takeMin)],
        ]),
      ],
    ]);
    const r = await readSwapInsight({ to: UR_212, data, value: 0n }, chain.ethCall, 1);
    // The swap itself has no minimum; TAKE_ALL carries it.
    expect(r).toMatchObject({ amountIn, expectedOut, amountOutMin: takeMin, capBps: 200, hooks: true });
    expect(r?.tokenOut).toEqual({ address: NATIVE, symbol: "ETH", decimals: 18 });
    expect(chain.calls).toContain("v4Path 2 hops");
  });

  it("follows SETTLE before the swap (OPEN_DELTA amountIn) and a TAKE of the open delta", async () => {
    const chain = fakeChain();
    const amountIn = parseUnits("3000", 6);
    const expectedOut = swapOut(amountIn, USDC, NATIVE, 500);
    const min = (expectedOut * 99n) / 100n;
    const data = execute([
      [
        UR_COMMAND.V4_SWAP,
        plan([
          [V4_ACTION.SETTLE, settle(USDC, amountIn, true)],
          [V4_ACTION.SWAP_EXACT_IN_SINGLE, inSingle("2.0", key(NATIVE, USDC, 500, 10), false, 0n, min)],
          [V4_ACTION.TAKE, take(NATIVE, MSG_SENDER, 0n)],
        ]),
      ],
    ]);
    const r = await readSwapInsight({ to: UR_20, data, value: 0n }, chain.ethCall, 1);
    expect(r).toMatchObject({ amountIn, expectedOut, amountOutMin: min, capBps: 100 });
  });

  it("takes a TAKE_PORTION fee out of the expected output", async () => {
    const chain = fakeChain();
    const value = 10n ** 18n;
    const gross = swapOut(value, NATIVE, USDC, 500);
    const fee = (gross * 25n) / 10_000n;
    const data = execute([
      [
        UR_COMMAND.V4_SWAP,
        plan([
          [V4_ACTION.SWAP_EXACT_IN_SINGLE, inSingle("2.1", key(NATIVE, USDC, 500, 10), true, value, 0n)],
          [V4_ACTION.SETTLE_ALL, currencyUint(NATIVE, value)],
          [V4_ACTION.TAKE_PORTION, take(USDC, FEE_TAKER, 25n)],
          [V4_ACTION.TAKE_ALL, currencyUint(USDC, 1n)],
        ]),
      ],
    ]);
    const r = await readSwapInsight({ to: UR_212, data, value }, chain.ethCall, 1);
    expect(r?.expectedOut).toBe(gross - fee);
    expect(r?.amountOutMin).toBe(1n);
  });

  it("adds a V3 leg and a V4 leg that both end in ETH, with the minimum on the final SWEEP", async () => {
    const chain = fakeChain();
    const a = parseUnits("600", 6);
    const b = parseUnits("400", 6);
    const v3 = swapOut(a, USDC, WETH, 500);
    const v4 = swapOut(b, USDC, NATIVE, 500);
    const sweepMin = ((v3 + v4) * 99n) / 100n;
    const data = execute([
      [UR_COMMAND.V3_SWAP_EXACT_IN, v3In(ADDRESS_THIS, a, 0n, [USDC, WETH], 500, true)],
      [UR_COMMAND.UNWRAP_WETH, addrUint(ADDRESS_THIS, 0n)],
      [
        UR_COMMAND.V4_SWAP,
        plan([
          [V4_ACTION.SWAP_EXACT_IN_SINGLE, inSingle("2.1", key(NATIVE, USDC, 500, 10), false, b, 0n)],
          [V4_ACTION.SETTLE_ALL, currencyUint(USDC, b)],
          [V4_ACTION.TAKE, take(NATIVE, ADDRESS_THIS, 0n)],
        ]),
      ],
      [UR_COMMAND.SWEEP, addrAddrUint(NATIVE, MSG_SENDER, sweepMin)],
    ]);
    const r = await readSwapInsight({ to: UR_212, data, value: 0n }, chain.ethCall, 1);
    expect(r).toMatchObject({ amountIn: a + b, expectedOut: v3 + v4, amountOutMin: sweepMin, capBps: 100 });
    expect(r?.tokenOut.symbol).toBe("ETH");
  });

  it("names the output WETH when the V4 ETH is wrapped for the user, and the input WETH when it is unwrapped for the pool", async () => {
    const chain = fakeChain();
    const amountIn = parseUnits("3000", 6);
    const out = swapOut(amountIn, USDC, NATIVE, 500);
    const sellForWeth = execute([
      [
        UR_COMMAND.V4_SWAP,
        plan([
          [V4_ACTION.SWAP_EXACT_IN_SINGLE, inSingle("2.1", key(NATIVE, USDC, 500, 10), false, amountIn, 1n)],
          [V4_ACTION.SETTLE_ALL, currencyUint(USDC, amountIn)],
          [V4_ACTION.TAKE, take(NATIVE, ADDRESS_THIS, 0n)],
        ]),
      ],
      [UR_COMMAND.WRAP_ETH, addrUint(MSG_SENDER, 1n << 255n)],
    ]);
    expect(decodeUniversalSwap({ to: UR_212, data: sellForWeth })).toMatchObject({ tokenOut: WETH, outputIsNative: false });
    const r = await readSwapInsight({ to: UR_212, data: sellForWeth, value: 0n }, chain.ethCall, 1);
    expect(r?.tokenOut.symbol).toBe("WETH");
    expect(r?.expectedOut).toBe(out);

    // Wrapped into the router, then swept to the user as WETH (seen on mainnet, 0xab2e37c9...).
    const wrapThenSweep = execute([
      [
        UR_COMMAND.V4_SWAP,
        plan([
          [V4_ACTION.SWAP_EXACT_IN_SINGLE, inSingle("2.1", key(NATIVE, USDC, 500, 10), false, amountIn, 0n)],
          [V4_ACTION.SETTLE_ALL, currencyUint(USDC, amountIn)],
          [V4_ACTION.TAKE, take(NATIVE, ADDRESS_THIS, 0n)],
        ]),
      ],
      [UR_COMMAND.WRAP_ETH, addrUint(ADDRESS_THIS, 1n << 255n)],
      [UR_COMMAND.SWEEP, addrAddrUint(WETH, MSG_SENDER, 7n)],
    ]);
    const w = await readSwapInsight({ to: UR_212, data: wrapThenSweep, value: 0n }, chain.ethCall, 1);
    expect(w).toMatchObject({ expectedOut: out, amountOutMin: 7n, tokenOut: { address: WETH, symbol: "WETH" } });

    const value = 10n ** 18n;
    const payInWeth = execute([
      [UR_COMMAND.PERMIT2_TRANSFER_FROM, addrAddrUint(WETH, ADDRESS_THIS, value)],
      [UR_COMMAND.UNWRAP_WETH, addrUint(ADDRESS_THIS, 0n)],
      [
        UR_COMMAND.V4_SWAP,
        plan([
          [V4_ACTION.SETTLE, settle(NATIVE, 1n << 255n, false)],
          [V4_ACTION.SWAP_EXACT_IN_SINGLE, inSingle("2.1", key(NATIVE, USDC, 500, 10), true, 0n, 1n)],
          [V4_ACTION.TAKE_ALL, currencyUint(USDC, 1n)],
        ]),
      ],
    ]);
    expect(decodeUniversalSwap({ to: UR_212, data: payInWeth })).toMatchObject({ tokenIn: WETH, inputIsNative: false });
    const p = await readSwapInsight({ to: UR_212, data: payInWeth, value: 0n }, chain.ethCall, 1);
    expect(p?.tokenIn.symbol).toBe("WETH");
    expect(p?.amountIn).toBe(value);
    expect(p?.expectedOut).toBe(swapOut(value, NATIVE, USDC, 500));
  });

  it("reports a failed V4 quote on a hooked pool apart from other failed reads", async () => {
    const value = 10n ** 18n;
    const onPool = (hooks: Address) =>
      execute([
        [
          UR_COMMAND.V4_SWAP,
          plan([
            [V4_ACTION.SWAP_EXACT_IN_SINGLE, inSingle("2.1", key(NATIVE, USDC, 0, 60, hooks), true, value, 0n)],
            [V4_ACTION.SETTLE_ALL, currencyUint(NATIVE, value)],
            [V4_ACTION.TAKE_ALL, currencyUint(USDC, 0n)],
          ]),
        ],
      ]);
    const reverts = async (): Promise<Hex> => {
      throw new Error("execution reverted");
    };
    const { readSwapInsightResult } = await import("../src/insight");
    expect(await readSwapInsightResult({ to: UR_212, data: onPool(HOOK), value }, reverts, 1)).toEqual({
      insight: null,
      failure: "hook-quote-failed",
    });
    expect(await readSwapInsightResult({ to: UR_212, data: onPool(NATIVE), value }, reverts, 1)).toEqual({
      insight: null,
      failure: "read-failed",
    });
  });

  it("returns null when the plan would leave a delta unsettled (the unlock would revert)", async () => {
    const value = 10n ** 18n;
    const data = execute([
      [
        UR_COMMAND.V4_SWAP,
        plan([
          [V4_ACTION.SWAP_EXACT_IN_SINGLE, inSingle("2.1", key(NATIVE, USDC, 500, 10), true, value, 0n)],
          [V4_ACTION.SETTLE_ALL, currencyUint(NATIVE, value)],
          [V4_ACTION.TAKE, take(USDC, MSG_SENDER, 5n)],
        ]),
      ],
    ]);
    expect(await readSwapInsight({ to: UR_212, data, value }, fakeChain().ethCall, 1)).toBeNull();
    expect(await isPriceableUniversalSwap({ to: UR_212, data, value })).toBe(false);
  });

  it("returns null when SETTLE_ALL would pay more than its maximum", async () => {
    const value = 10n ** 18n;
    const data = execute([
      [
        UR_COMMAND.V4_SWAP,
        plan([
          [V4_ACTION.SWAP_EXACT_IN_SINGLE, inSingle("2.1", key(NATIVE, USDC, 500, 10), true, value, 0n)],
          [V4_ACTION.SETTLE_ALL, currencyUint(NATIVE, value - 1n)],
          [V4_ACTION.TAKE_ALL, currencyUint(USDC, 0n)],
        ]),
      ],
    ]);
    expect(await readSwapInsight({ to: UR_212, data, value }, fakeChain().ethCall, 1)).toBeNull();
  });
});
