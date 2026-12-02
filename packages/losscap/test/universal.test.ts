import { describe, expect, it } from "vitest";
import {
  concat,
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionData,
  encodeFunctionResult,
  encodePacked,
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
  CONTRACT_BALANCE,
  MSG_SENDER,
  ROUTER02,
  ROUTER02_ABI,
  UNIVERSAL_ROUTER_ABI,
  UR_COMMAND,
  chainFromCaip2,
  decodeSwap,
  decodeUniversalSwap,
  decodeV3Path,
  getAmountOut,
  v2PairAddress,
} from "../src/index";
import { QUOTER_V2_ABI, isPriceableUniversalSwap, readSwapInsight, swapScope } from "../src/insight";

const ETH_UR_20 = CHAINS[1].universalRouters["2.0"]!;
const ETH_UR_212 = CHAINS[1].universalRouters["2.1.2"]!;
const BASE_UR_212 = CHAINS[8453].universalRouters["2.1.2"]!;

const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const WBTC: Address = "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599";
const BASE_USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const BASE_WETH: Address = "0x4200000000000000000000000000000000000006";
const USER: Address = "0x00000000000000000000000000000000000B0b01";
const FEE_TAKER: Address = "0x000000000000000000000000000000000000fee5";
const DEADLINE = 9_999_999_999n;

// ---- Calldata the way universal-router-sdk lays it out (src/entities/actions/uniswap.ts) ----

/** tokenIn | fee | token | ... | tokenOut, as v3-sdk encodeRouteToPath packs it. */
function v3Path(tokens: Address[], fees: number[]): Hex {
  const types: ("address" | "uint24")[] = [];
  const values: (Address | number)[] = [];
  tokens.forEach((t, i) => {
    types.push("address");
    values.push(t);
    if (i < fees.length) {
      types.push("uint24");
      values.push(fees[i]);
    }
  });
  return encodePacked(types, values);
}

/** `minHop` adds the sixth field that releases 2.1.1 and later read. */
const v3In = (recipient: Address, amountIn: bigint, min: bigint, path: Hex, payerIsUser: boolean, minHop?: bigint[]) =>
  minHop
    ? encodeAbiParameters(parseAbiParameters("address, uint256, uint256, bytes, bool, uint256[]"), [recipient, amountIn, min, path, payerIsUser, minHop])
    : encodeAbiParameters(parseAbiParameters("address, uint256, uint256, bytes, bool"), [recipient, amountIn, min, path, payerIsUser]);
const v2In = (recipient: Address, amountIn: bigint, min: bigint, path: Address[], payerIsUser: boolean, minHop?: bigint[]) =>
  minHop
    ? encodeAbiParameters(parseAbiParameters("address, uint256, uint256, address[], bool, uint256[]"), [recipient, amountIn, min, path, payerIsUser, minHop])
    : encodeAbiParameters(parseAbiParameters("address, uint256, uint256, address[], bool"), [recipient, amountIn, min, path, payerIsUser]);
const addrUint = (a: Address, n: bigint) => encodeAbiParameters(parseAbiParameters("address, uint256"), [a, n]);
const addrAddrUint = (a: Address, b: Address, n: bigint) =>
  encodeAbiParameters(parseAbiParameters("address, address, uint256"), [a, b, n]);
const permit2Permit = (token: Address, spender: Address) =>
  encodeAbiParameters(
    parseAbiParameters("((address token, uint160 amount, uint48 expiration, uint48 nonce) details, address spender, uint256 sigDeadline), bytes"),
    [{ details: { token, amount: (1n << 160n) - 1n, expiration: 1_800_000_000, nonce: 0 }, spender, sigDeadline: DEADLINE }, `0x${"11".repeat(65)}`],
  );

function execute(commands: [number, Hex][], withDeadline = true): Hex {
  const bytes = concat(commands.map(([c]) => toHex(c, { size: 1 })));
  const inputs = commands.map(([, i]) => i);
  return withDeadline
    ? encodeFunctionData({ abi: UNIVERSAL_ROUTER_ABI, functionName: "execute", args: [bytes, inputs, DEADLINE] })
    : encodeFunctionData({ abi: UNIVERSAL_ROUTER_ABI, functionName: "execute", args: [bytes, inputs] });
}

// ---- A fake chain: Router02 and QuoterV2 of one chain, plus ERC20 metadata ----

const ERC20 = parseAbi(["function symbol() view returns (string)", "function decimals() view returns (uint8)"]);
const TOKENS: Record<string, { symbol: string; decimals: number }> = {
  [USDC]: { symbol: "USDC", decimals: 6 },
  [WETH]: { symbol: "WETH", decimals: 18 },
  [WBTC]: { symbol: "WBTC", decimals: 8 },
  [BASE_USDC]: { symbol: "USDC", decimals: 6 },
  [BASE_WETH]: { symbol: "WETH", decimals: 18 },
};
/** V2 reserves: 3,000 USD per ETH, 100,000 USD per BTC. */
const RESERVES: Record<string, bigint> = {
  [`${USDC}/${WETH}`]: parseUnits("3000000", 6),
  [`${WETH}/${USDC}`]: parseUnits("1000", 18),
  [`${WETH}/${WBTC}`]: parseUnits("3000", 18),
  [`${WBTC}/${WETH}`]: parseUnits("90", 8),
};
/** V3 pools priced at a fixed rate (out per in, as num/den) minus the pool fee. */
const V3_RATE: Record<string, [bigint, bigint]> = {
  [`${WETH}/${USDC}`]: [3000n * 10n ** 6n, 10n ** 18n],
  [`${USDC}/${WETH}`]: [10n ** 18n, 3000n * 10n ** 6n],
  [`${WBTC}/${WETH}`]: [30n * 10n ** 18n, 10n ** 8n],
  [`${WETH}/${WBTC}`]: [10n ** 8n, 30n * 10n ** 18n],
  [`${BASE_WETH}/${BASE_USDC}`]: [3000n * 10n ** 6n, 10n ** 18n],
};
function v3Out(amountIn: bigint, tokens: Address[], fees: number[]): bigint {
  let amount = amountIn;
  for (let i = 0; i < fees.length; i++) {
    const [num, den] = V3_RATE[`${tokens[i]}/${tokens[i + 1]}`];
    amount = (((amount * (1_000_000n - BigInt(fees[i]))) / 1_000_000n) * num) / den;
  }
  return amount;
}
function v2Out(amountIn: bigint, path: Address[]): bigint {
  let amount = amountIn;
  for (let i = 0; i + 1 < path.length; i++) {
    amount = getAmountOut(amount, RESERVES[`${path[i]}/${path[i + 1]}`], RESERVES[`${path[i + 1]}/${path[i]}`]);
  }
  return amount;
}

function fakeChain(chainId = 1) {
  const chain = CHAINS[chainId];
  const calls: string[] = [];
  const ethCall = async (to: Address, data: Hex): Promise<Hex> => {
    const target = getAddress(to);
    if (target === getAddress(chain.quoterV2)) {
      const { args } = decodeFunctionData({ abi: QUOTER_V2_ABI, data });
      const [path, amountIn] = args as [Hex, bigint];
      const { tokens, fees } = decodeV3Path(path);
      calls.push(`quoteExactInput ${tokens.map((t) => TOKENS[t]?.symbol).join(">")}`);
      return encodeFunctionResult({
        abi: QUOTER_V2_ABI,
        functionName: "quoteExactInput",
        result: [v3Out(amountIn, tokens, fees), [], [], 100_000n],
      });
    }
    if (target === getAddress(chain.v2Router)) {
      const { args } = decodeFunctionData({ abi: ROUTER02_ABI, data });
      const [amountIn, path] = args as [bigint, Address[]];
      calls.push(`getAmountsOut ${path.map((t) => TOKENS[t]?.symbol).join(">")}`);
      return encodeFunctionResult({ abi: ROUTER02_ABI, functionName: "getAmountsOut", result: [amountIn, v2Out(amountIn, path)] });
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

describe("decodeV3Path", () => {
  it("reads a single-hop path", () => {
    expect(decodeV3Path(v3Path([WETH, USDC], [500]))).toEqual({ tokens: [WETH, USDC], fees: [500] });
  });

  it("reads a multi-hop path with a fee per hop", () => {
    expect(decodeV3Path(v3Path([WBTC, WETH, USDC], [3000, 500]))).toEqual({
      tokens: [WBTC, WETH, USDC],
      fees: [3000, 500],
    });
  });

  it("rejects a path that is not 20 + 23n bytes", () => {
    expect(() => decodeV3Path(`${v3Path([WETH, USDC], [500])}00`)).toThrow();
    expect(() => decodeV3Path(WETH)).toThrow();
  });
});

describe("decodeUniversalSwap", () => {
  it("decodes the five-field (1.2, 2.0) and six-field (2.1.1+) swap inputs the same way", () => {
    const path = v3Path([USDC, WETH], [500]);
    const five = decodeUniversalSwap({ to: ETH_UR_20, data: execute([[UR_COMMAND.V3_SWAP_EXACT_IN, v3In(MSG_SENDER, 1_000n, 900n, path, true)]]) });
    const six = decodeUniversalSwap({ to: ETH_UR_212, data: execute([[UR_COMMAND.V3_SWAP_EXACT_IN, v3In(MSG_SENDER, 1_000n, 900n, path, true, [7n])]]) });
    expect(five?.commands).toEqual(six?.commands);
    expect(five?.commands[0]).toMatchObject({ type: "V3_SWAP_EXACT_IN", amountIn: 1_000n, amountOutMin: 900n, tokens: [USDC, WETH] });
    expect([five?.version, six?.version]).toEqual(["2.0", "2.1.2"]);

    const v2five = decodeUniversalSwap({ to: ETH_UR_20, data: execute([[UR_COMMAND.V2_SWAP_EXACT_IN, v2In(MSG_SENDER, 5n, 4n, [USDC, WETH], true)]]) });
    const v2six = decodeUniversalSwap({ to: ETH_UR_212, data: execute([[UR_COMMAND.V2_SWAP_EXACT_IN, v2In(MSG_SENDER, 5n, 4n, [USDC, WETH], true, [1n, 2n])]]) });
    expect(v2five?.commands).toEqual(v2six?.commands);
  });

  it("reads execute without a deadline too", () => {
    const data = execute([[UR_COMMAND.V3_SWAP_EXACT_IN, v3In(MSG_SENDER, 1n, 0n, v3Path([USDC, WETH], [500]), true)]], false);
    expect(decodeUniversalSwap({ to: ETH_UR_20, data })?.commands).toHaveLength(1);
  });

  it("returns null for exact-output and unknown commands, as for Router02", () => {
    const swap = v3In(MSG_SENDER, 1_000n, 900n, v3Path([USDC, WETH], [500]), true);
    for (const command of [UR_COMMAND.V3_SWAP_EXACT_OUT, UR_COMMAND.V2_SWAP_EXACT_OUT, 0x21, 0x3f]) {
      const data = execute([[UR_COMMAND.V3_SWAP_EXACT_IN, swap], [command, "0x"]]);
      expect(decodeUniversalSwap({ to: ETH_UR_20, data })).toBeNull();
      expect(swapScope({ to: ETH_UR_20, data })).toBe("universal-router-unsupported");
    }
  });

  it("returns null when a swap may revert silently (allow-revert flag) or inputs and commands differ in count", () => {
    const swap = v3In(MSG_SENDER, 1_000n, 900n, v3Path([USDC, WETH], [500]), true);
    expect(decodeUniversalSwap({ to: ETH_UR_20, data: execute([[UR_COMMAND.V3_SWAP_EXACT_IN | 0x80, swap]]) })).toBeNull();
    const mismatch = encodeFunctionData({ abi: UNIVERSAL_ROUTER_ABI, functionName: "execute", args: ["0x0000", [swap], DEADLINE] });
    expect(decodeUniversalSwap({ to: ETH_UR_20, data: mismatch })).toBeNull();
  });

  it("accepts an allow-revert Permit2 permit, which moves no tokens", () => {
    const data = execute([
      [UR_COMMAND.PERMIT2_PERMIT | 0x80, permit2Permit(USDC, ETH_UR_20)],
      [UR_COMMAND.V3_SWAP_EXACT_IN, v3In(MSG_SENDER, 1_000n, 900n, v3Path([USDC, WETH], [500]), true)],
    ]);
    expect(decodeUniversalSwap({ to: ETH_UR_20, data })?.commands.map((c) => c.type)).toEqual(["PERMIT2_PERMIT", "V3_SWAP_EXACT_IN"]);
  });

  it("only reads routers of the chain it is told about", () => {
    const data = execute([[UR_COMMAND.V3_SWAP_EXACT_IN, v3In(MSG_SENDER, 1n, 0n, v3Path([USDC, WETH], [500]), true)]]);
    expect(decodeUniversalSwap({ to: ETH_UR_20, data }, 8453)).toBeNull();
    expect(decodeUniversalSwap({ to: BASE_UR_212, data }, 8453)).not.toBeNull();
    expect(decodeUniversalSwap({ to: BASE_UR_212, data }, 1)).toBeNull();
  });
});

describe("readSwapInsight on the Universal Router", () => {
  it("prices a V2 swap (PERMIT2_PERMIT, V2_SWAP_EXACT_IN) with the chain's Router02.getAmountsOut", async () => {
    const chain = fakeChain(1);
    const amountIn = parseUnits("30303.030304", 6);
    const amountOutMin = parseUnits("9.9", 18);
    const data = execute([
      [UR_COMMAND.PERMIT2_PERMIT, permit2Permit(USDC, ETH_UR_20)],
      [UR_COMMAND.V2_SWAP_EXACT_IN, v2In(MSG_SENDER, amountIn, amountOutMin, [USDC, WETH], true)],
    ]);
    const r = await readSwapInsight({ to: ETH_UR_20, data, value: 0n }, chain.ethCall, 1);

    const expectedOut = getAmountOut(amountIn, RESERVES[`${USDC}/${WETH}`], RESERVES[`${WETH}/${USDC}`]);
    expect(r).toMatchObject({
      fn: "execute",
      router: "universal-router",
      chainId: 1,
      amountIn,
      expectedOut,
      amountOutMin,
      capOut: expectedOut - amountOutMin,
      capBps: 70,
    });
    expect(r?.tokenIn.symbol).toBe("USDC");
    expect(r?.tokenOut.symbol).toBe("WETH");
    expect(chain.calls).toContain("getAmountsOut USDC>WETH");
  });

  it("prices a V3 single-hop ETH swap on Base with Base's QuoterV2 (WRAP_ETH, V3_SWAP_EXACT_IN)", async () => {
    const chain = fakeChain(8453);
    const value = parseUnits("1", 18);
    const path = v3Path([BASE_WETH, BASE_USDC], [500]);
    const expectedOut = v3Out(value, [BASE_WETH, BASE_USDC], [500]);
    const amountOutMin = (expectedOut * 9_950n) / 10_000n;
    const data = execute([
      [UR_COMMAND.WRAP_ETH, addrUint(ADDRESS_THIS, value)],
      [UR_COMMAND.V3_SWAP_EXACT_IN, v3In(MSG_SENDER, value, amountOutMin, path, false, [])],
    ]);
    const r = await readSwapInsight({ to: BASE_UR_212, data, value }, chain.ethCall, 8453);

    expect(r).toMatchObject({ chainId: 8453, amountIn: value, expectedOut, amountOutMin, capBps: 50 });
    expect(r?.tokenIn.symbol).toBe("ETH");
    expect(r?.tokenOut).toEqual({ address: BASE_USDC, symbol: "USDC", decimals: 6 });
    expect(chain.calls).toContain("quoteExactInput WETH>USDC");
  });

  it("spends CONTRACT_BALANCE after a wrap of the whole msg.value", async () => {
    const chain = fakeChain(1);
    const value = parseUnits("2", 18);
    const data = execute([
      [UR_COMMAND.WRAP_ETH, addrUint(ADDRESS_THIS, CONTRACT_BALANCE)],
      [UR_COMMAND.V3_SWAP_EXACT_IN, v3In(USER, CONTRACT_BALANCE, 1n, v3Path([WETH, USDC], [3000]), false, [])],
    ]);
    const r = await readSwapInsight({ to: ETH_UR_212, data, value }, chain.ethCall, 1);
    expect(r?.amountIn).toBe(value);
    expect(r?.expectedOut).toBe(v3Out(value, [WETH, USDC], [3000]));
  });

  it("prices a V3 multi-hop sale for ETH where the minimum sits on UNWRAP_WETH after an interface fee", async () => {
    // What the SDK sends when the router must custody the output: the swap pays the router
    // with minimum 0, PAY_PORTION takes 25 bps, and UNWRAP_WETH carries the trade's minimum.
    const chain = fakeChain(1);
    const amountIn = parseUnits("0.5", 8);
    const tokens = [WBTC, WETH];
    const gross = v3Out(amountIn, tokens, [3000]);
    const fee = (gross * 25n) / 10_000n;
    const unwrapMin = ((gross - fee) * 9_900n) / 10_000n;
    const data = execute([
      [UR_COMMAND.PERMIT2_PERMIT, permit2Permit(WBTC, ETH_UR_20)],
      [UR_COMMAND.V3_SWAP_EXACT_IN, v3In(ADDRESS_THIS, amountIn, 0n, v3Path(tokens, [3000]), true)],
      [UR_COMMAND.PAY_PORTION, addrAddrUint(WETH, FEE_TAKER, 25n)],
      [UR_COMMAND.UNWRAP_WETH, addrUint(MSG_SENDER, unwrapMin)],
    ]);
    const r = await readSwapInsight({ to: ETH_UR_20, data, value: 0n }, chain.ethCall, 1);

    expect(r?.expectedOut).toBe(gross - fee);
    expect(r?.amountOutMin).toBe(unwrapMin);
    expect(r?.capBps).toBe(100);
    expect(r?.tokenOut.symbol).toBe("ETH");
    expect(r?.tokenIn.symbol).toBe("WBTC");
  });

  it("prices a V3 multi-hop path through every pool (WBTC > WETH > USDC)", async () => {
    const chain = fakeChain(1);
    const amountIn = parseUnits("0.1", 8);
    const tokens = [WBTC, WETH, USDC];
    const expectedOut = v3Out(amountIn, tokens, [3000, 500]);
    const amountOutMin = (expectedOut * 9_700n) / 10_000n;
    const data = execute([[UR_COMMAND.V3_SWAP_EXACT_IN, v3In(MSG_SENDER, amountIn, amountOutMin, v3Path(tokens, [3000, 500]), true, [])]]);
    const r = await readSwapInsight({ to: ETH_UR_212, data, value: 0n }, chain.ethCall, 1);

    expect(r?.expectedOut).toBe(expectedOut);
    expect(r?.capBps).toBe(300);
    expect(chain.calls).toContain("quoteExactInput WBTC>WETH>USDC");
  });

  it("adds up split routes and takes the stronger of the per-leg and final minimums", async () => {
    const chain = fakeChain(1);
    const a = parseUnits("600", 6);
    const b = parseUnits("400", 6);
    const outA = v3Out(a, [USDC, WETH], [500]);
    const outB = v2Out(b, [USDC, WETH]);
    const sweepMin = ((outA + outB) * 9_800n) / 10_000n;
    const data = execute([
      [UR_COMMAND.V3_SWAP_EXACT_IN, v3In(ADDRESS_THIS, a, 0n, v3Path([USDC, WETH], [500]), true)],
      [UR_COMMAND.V2_SWAP_EXACT_IN, v2In(ADDRESS_THIS, b, 0n, [USDC, WETH], true)],
      [UR_COMMAND.SWEEP, addrAddrUint(WETH, MSG_SENDER, sweepMin)],
    ]);
    const r = await readSwapInsight({ to: ETH_UR_20, data, value: 0n }, chain.ethCall, 1);
    expect(r?.amountIn).toBe(a + b);
    expect(r?.expectedOut).toBe(outA + outB);
    expect(r?.amountOutMin).toBe(sweepMin);
    expect(r?.capBps).toBe(200);
  });

  it("follows a mixed route whose V3 leg pays the V2 pair directly", async () => {
    // universal-router-sdk addMixedSwap: the V3 section sends WETH straight to the WETH/WBTC
    // pair, and the V2 section spends CONTRACT_BALANCE (nothing) plus what the pair holds.
    const chain = fakeChain(1);
    const amountIn = parseUnits("3000", 6);
    const pair = v2PairAddress(CHAINS[1], WETH, WBTC);
    const weth = v3Out(amountIn, [USDC, WETH], [500]);
    const expectedOut = v2Out(weth, [WETH, WBTC]);
    const data = execute([
      [UR_COMMAND.V3_SWAP_EXACT_IN, v3In(pair, amountIn, 0n, v3Path([USDC, WETH], [500]), true, [])],
      [UR_COMMAND.V2_SWAP_EXACT_IN, v2In(USER, CONTRACT_BALANCE, (expectedOut * 99n) / 100n, [WETH, WBTC], false, [])],
    ]);
    const r = await readSwapInsight({ to: ETH_UR_212, data, value: 0n }, chain.ethCall, 1);
    expect(r?.tokenIn.symbol).toBe("USDC");
    expect(r?.tokenOut.symbol).toBe("WBTC");
    expect(r?.expectedOut).toBe(expectedOut);
    expect(r?.capBps).toBe(100);
  });

  it("counts a full-precision portion fee (2.1.1+) out of the expected output", async () => {
    const chain = fakeChain(1);
    const amountIn = parseUnits("1000", 6);
    const gross = v3Out(amountIn, [USDC, WETH], [500]);
    const portion = 15n * 10n ** 14n; // 0.15%
    const fee = (gross * portion) / 10n ** 18n;
    const data = execute([
      [UR_COMMAND.V3_SWAP_EXACT_IN, v3In(ADDRESS_THIS, amountIn, 0n, v3Path([USDC, WETH], [500]), true, [])],
      [UR_COMMAND.PAY_PORTION_FULL_PRECISION, addrAddrUint(WETH, FEE_TAKER, portion)],
      [UR_COMMAND.SWEEP, addrAddrUint(WETH, MSG_SENDER, 1n)],
    ]);
    const r = await readSwapInsight({ to: ETH_UR_212, data, value: 0n }, chain.ethCall, 1);
    expect(r?.expectedOut).toBe(gross - fee);
    expect(r?.amountOutMin).toBe(1n);
  });

  it("returns null when a swap spends a router balance it never received", async () => {
    const chain = fakeChain(1);
    const data = execute([[UR_COMMAND.V3_SWAP_EXACT_IN, v3In(MSG_SENDER, CONTRACT_BALANCE, 1n, v3Path([USDC, WETH], [500]), false)]]);
    expect(await readSwapInsight({ to: ETH_UR_20, data, value: 0n }, chain.ethCall, 1)).toBeNull();
    expect(chain.calls).toEqual([]);
  });

  it("tells an unfollowable route (two output tokens) apart from a failed read, without RPC", async () => {
    const twoOutputs = execute([
      [UR_COMMAND.V3_SWAP_EXACT_IN, v3In(MSG_SENDER, 1_000n, 1n, v3Path([USDC, WETH], [500]), true)],
      [UR_COMMAND.V3_SWAP_EXACT_IN, v3In(MSG_SENDER, 1_000n, 1n, v3Path([USDC, WETH, WBTC], [500, 3000]), true)],
    ]);
    const plain = execute([[UR_COMMAND.V3_SWAP_EXACT_IN, v3In(MSG_SENDER, 1_000n, 1n, v3Path([USDC, WETH], [500]), true)]]);
    expect(swapScope({ to: ETH_UR_20, data: twoOutputs })).toBe("universal-router");
    expect(await isPriceableUniversalSwap({ to: ETH_UR_20, data: twoOutputs, value: 0n })).toBe(false);
    expect(await isPriceableUniversalSwap({ to: ETH_UR_20, data: plain, value: 0n })).toBe(true);
  });

  it("returns null when the output stays in the router (no SWEEP or UNWRAP_WETH after it)", async () => {
    const chain = fakeChain(1);
    const stranded = execute([[UR_COMMAND.V3_SWAP_EXACT_IN, v3In(ADDRESS_THIS, 1_000n, 0n, v3Path([USDC, WETH], [500]), true)]]);
    expect(await readSwapInsight({ to: ETH_UR_20, data: stranded, value: 0n }, chain.ethCall, 1)).toBeNull();
    expect(await isPriceableUniversalSwap({ to: ETH_UR_20, data: stranded, value: 0n })).toBe(false);
  });

  it("returns null when the quoter call fails", async () => {
    const data = execute([[UR_COMMAND.V3_SWAP_EXACT_IN, v3In(MSG_SENDER, 1n, 0n, v3Path([USDC, WETH], [500]), true)]]);
    const failing = async (): Promise<Hex> => {
      throw new Error("execution reverted");
    };
    expect(await readSwapInsight({ to: ETH_UR_20, data, value: 0n }, failing, 1)).toBeNull();
  });
});

describe("chains", () => {
  it("covers Ethereum, Base, Arbitrum, Optimism and Polygon, keyed by CAIP-2 id", () => {
    expect(["eip155:1", "eip155:8453", "eip155:42161", "eip155:10", "eip155:137"].map((id) => chainFromCaip2(id)?.name)).toEqual([
      "Ethereum",
      "Base",
      "Arbitrum",
      "Optimism",
      "Polygon",
    ]);
    expect(chainFromCaip2("eip155:56")).toBeNull();
    expect(chainFromCaip2("solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp")).toBeNull();
    expect(CHAINS[137].nativeSymbol).toBe("POL");
  });

  it("stores every address in checksummed form", () => {
    for (const chain of Object.values(CHAINS)) {
      const addresses = [chain.wrappedNative, chain.v2Router, chain.v2Factory, chain.quoterV2, chain.v3Factory, ...Object.values(chain.universalRouters)];
      for (const a of addresses) expect(getAddress(a!)).toBe(a);
    }
  });

  it("gives nothing on an unsupported chain", async () => {
    const data = execute([[UR_COMMAND.V3_SWAP_EXACT_IN, v3In(MSG_SENDER, 1n, 0n, v3Path([USDC, WETH], [500]), true)]]);
    const chain = fakeChain(1);
    expect(swapScope({ to: ETH_UR_20, data }, 56)).toBeNull();
    expect(await readSwapInsight({ to: ETH_UR_20, data, value: 0n }, chain.ethCall, 56)).toBeNull();
    expect(chain.calls).toEqual([]);
  });
});

describe("Router02 on other chains", () => {
  const swap = encodeFunctionData({
    abi: ROUTER02_ABI,
    functionName: "swapExactTokensForTokens",
    args: [1_000n, 990n, [BASE_USDC, BASE_WETH], USER, DEADLINE],
  });

  it("reads a Router02 swap at that chain's Router02 address", () => {
    expect(decodeSwap({ to: CHAINS[8453].v2Router, data: swap }, 8453)?.amountOutMin).toBe(990n);
    expect(decodeSwap({ to: ROUTER02, data: swap }, 8453)).toBeNull();
    expect(swapScope({ to: CHAINS[8453].v2Router, data: swap }, 8453)).toBe("router02");
  });

  it("names the native coin POL on Polygon", async () => {
    const polygon = CHAINS[137];
    const WPOL = polygon.wrappedNative;
    const PUSDC: Address = "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359";
    const data = encodeFunctionData({
      abi: ROUTER02_ABI,
      functionName: "swapExactETHForTokens",
      args: [0n, [WPOL, PUSDC], USER, DEADLINE],
    });
    const ethCall = async (to: Address, call: Hex): Promise<Hex> => {
      if (getAddress(to) === getAddress(polygon.v2Router)) {
        return encodeFunctionResult({ abi: ROUTER02_ABI, functionName: "getAmountsOut", result: [10n ** 18n, 75_000n] });
      }
      const { functionName } = decodeFunctionData({ abi: ERC20, data: call });
      const info = getAddress(to) === WPOL ? { symbol: "WPOL", decimals: 18 } : { symbol: "USDC", decimals: 6 };
      return functionName === "symbol"
        ? encodeFunctionResult({ abi: ERC20, functionName: "symbol", result: info.symbol })
        : encodeFunctionResult({ abi: ERC20, functionName: "decimals", result: info.decimals });
    };
    const r = await readSwapInsight({ to: polygon.v2Router, data, value: 10n ** 18n }, ethCall, 137);
    expect(r?.tokenIn.symbol).toBe("POL");
    expect(r?.expectedOut).toBe(75_000n);
  });
});
