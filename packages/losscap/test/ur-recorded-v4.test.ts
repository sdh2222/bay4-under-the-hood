import { describe, expect, it } from "vitest";
import type { Address, Hex } from "viem";
import { CONTRACT_BALANCE, NATIVE, decodeUniversalSwap, type V4Action } from "../src/index";
import { readSwapInsight } from "../src/insight";
import txs from "./fixtures/ur-mainnet-v4.json";
import recorded from "./fixtures/ur-mainnet-v4-calls.json";

/*
 * Six Universal Router transactions with V4 swaps, recorded from Ethereum mainnet (see the
 * _source notes in the fixture files). Every decoded value asserted below was read with
 * `cast calldata-decode` and `cast abi-decode` using the IV4Router struct layout of the
 * router's release, not with this package.
 */

type Fixture = { hash: string; from: Address; to: Address; value: Hex; input: Hex };
type Recorded = { block: string; received: string; calls: { to: string; data: string; result: Hex }[] };
const fixture = (name: keyof typeof txs) => txs[name] as unknown as Fixture;
const tx = (f: Fixture) => ({ to: f.to, data: f.input, value: BigInt(f.value), from: f.from });
const rec = (name: string) => (recorded as unknown as Record<string, Recorded>)[name];

function replay(name: string) {
  return async (to: Address, data: Hex): Promise<Hex> => {
    const hit = rec(name).calls.find((c) => c.to.toLowerCase() === to.toLowerCase() && c.data === data);
    if (!hit) throw new Error(`no recorded eth_call for ${to} ${data.slice(0, 10)}`);
    return hit.result;
  };
}
const v4Actions = (name: keyof typeof txs): V4Action[] => {
  const s = decodeUniversalSwap(tx(fixture(name)), 1);
  const c = s?.commands.find((x) => x.type === "V4_SWAP");
  return c?.type === "V4_SWAP" ? c.actions : [];
};

describe("recorded mainnet V4 swaps", () => {
  it("UR 2.0 single hop in the 2.0 layout: SWAP_EXACT_IN_SINGLE, SETTLE_ALL, TAKE_ALL", async () => {
    expect(v4Actions("v20Single")).toEqual([
      {
        type: "SWAP_EXACT_IN_SINGLE",
        poolKey: {
          currency0: "0x419D0d8BdD9aF5e606Ae2232ed285Aff190E711b",
          currency1: "0xdAC17F958D2ee523a2206206994597C13D831ec7",
          fee: 100,
          tickSpacing: 1,
          hooks: NATIVE,
        },
        zeroForOne: false,
        amountIn: 109292838n,
        amountOutMinimum: 4565908127021n,
        hookData: "0x",
      },
      { type: "SETTLE_ALL", currency: "0xdAC17F958D2ee523a2206206994597C13D831ec7", maxAmount: 109292838n },
      { type: "TAKE_ALL", currency: "0x419D0d8BdD9aF5e606Ae2232ed285Aff190E711b", minAmount: 4565908127021n },
    ]);
    const r = await readSwapInsight(tx(fixture("v20Single")), replay("v20Single"), 1);
    expect(r?.expectedOut).toBe(BigInt(rec("v20Single").received));
    expect(r).toMatchObject({ amountIn: 109292838n, amountOutMin: 4565908127021n, hooks: false });
  });

  it("UR 2.0 two-pool path through native ETH, with a USDC fee sent by Permit2 afterwards", async () => {
    expect(v4Actions("v20PathFee")[0]).toEqual({
      type: "SWAP_EXACT_IN",
      currencyIn: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
      path: [
        { intermediateCurrency: NATIVE, fee: 500, tickSpacing: 10, hooks: NATIVE, hookData: "0x" },
        { intermediateCurrency: "0x7E13B43065380aCdeC1c2d138c579cbBbafA0731", fee: 3000, tickSpacing: 60, hooks: NATIVE, hookData: "0x" },
      ],
      amountIn: 10395000n,
      amountOutMinimum: 4363736280484101339603n,
    });
    const r = await readSwapInsight(tx(fixture("v20PathFee")), replay("v20PathFee"), 1);
    expect(r?.expectedOut).toBe(BigInt(rec("v20PathFee").received));
    // The 0.105 USDC fee leaves with PERMIT2_TRANSFER_FROM; it is not part of the swap.
    expect(r).toMatchObject({ amountIn: 10395000n, amountOutMin: 4363736280484101339603n });
  });

  it("UR 2.1.2 hooked dynamic-fee pool: SWAP_EXACT_IN, SETTLE of the open delta, TAKE", async () => {
    const actions = v4Actions("v212HookedDynamicFee");
    expect(actions[0]).toEqual({
      type: "SWAP_EXACT_IN",
      currencyIn: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
      path: [
        {
          intermediateCurrency: "0xdAC17F958D2ee523a2206206994597C13D831ec7",
          fee: 8388608, // 0x800000: the dynamic-fee flag
          tickSpacing: 1,
          hooks: "0x0000113dCf4ADd69999Fad8F20F2b63F979bfcC0",
          hookData: "0x",
        },
      ],
      amountIn: 2889718332n,
      amountOutMinimum: 2889412122n,
    });
    expect(actions.slice(1)).toEqual([
      { type: "SETTLE", currency: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", amount: 0n, payerIsUser: true },
      { type: "TAKE", currency: "0xdAC17F958D2ee523a2206206994597C13D831ec7", recipient: "0x7c6D922CEa23cd57903C28C7aB1fcD8492795b6c", amount: 0n },
    ]);
    const r = await readSwapInsight(tx(fixture("v212HookedDynamicFee")), replay("v212HookedDynamicFee"), 1);
    // V4Quoter ran the hook; its quote matches what arrived.
    expect(r?.expectedOut).toBe(BigInt(rec("v212HookedDynamicFee").received));
    expect(r).toMatchObject({ amountOutMin: 2889412122n, hooks: true });
  });

  it("UR 2.1.2 native ETH out: SETTLE, SWAP_EXACT_IN_SINGLE (ezETH -> address(0)), TAKE", async () => {
    expect(v4Actions("v212NativeOut")[1]).toEqual({
      type: "SWAP_EXACT_IN_SINGLE",
      poolKey: { currency0: NATIVE, currency1: "0xbf5495Efe5DB9ce00f80364C8B423567e58d2110", fee: 375, tickSpacing: 4, hooks: NATIVE },
      zeroForOne: false,
      amountIn: 98241083675981826n,
      amountOutMinimum: 106103061852816174n,
      hookData: "0x",
    });
    const r = await readSwapInsight(tx(fixture("v212NativeOut")), replay("v212NativeOut"), 1);
    expect(r?.tokenOut).toEqual({ address: NATIVE, symbol: "ETH", decimals: 18 });
    expect(r?.expectedOut).toBe(BigInt(rec("v212NativeOut").received));
    expect(r?.amountOutMin).toBe(106103061852816174n);
  });

  it("UR 2.1.2 V3 leg into the router, then V4 settles CONTRACT_BALANCE and swaps the open delta", async () => {
    const s = decodeUniversalSwap(tx(fixture("v212V3ThenV4")), 1);
    expect(s?.commands.map((c) => c.type)).toEqual(["WRAP_ETH", "V3_SWAP_EXACT_IN", "V4_SWAP"]);
    expect(s?.commands[1]).toMatchObject({
      recipient: "0x0000000000000000000000000000000000000002",
      amountIn: 500000000000000000n,
      amountOutMin: 0n,
      path: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc200006472dfb2e44f59c5ad2bafe84314e5b99a7cd5075e0000642260fac5e5542a773aa44fbcfedf7c193bc2c599",
    });
    expect(v4Actions("v212V3ThenV4")).toEqual([
      { type: "SETTLE", currency: "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599", amount: CONTRACT_BALANCE, payerIsUser: false },
      {
        type: "SWAP_EXACT_IN",
        currencyIn: "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599",
        path: [{ intermediateCurrency: "0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf", fee: 50, tickSpacing: 1, hooks: NATIVE, hookData: "0x" }],
        amountIn: 0n,
        amountOutMinimum: 1381272n,
      },
      { type: "TAKE", currency: "0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf", recipient: "0x47104887A02Ad4c2B3647107d098Aa179806870f", amount: 0n },
    ]);
    const r = await readSwapInsight(tx(fixture("v212V3ThenV4")), replay("v212V3ThenV4"), 1);
    expect(r?.tokenIn.symbol).toBe("ETH");
    expect(r?.amountIn).toBe(500000000000000000n);
    expect(r?.expectedOut).toBe(BigInt(rec("v212V3ThenV4").received));
  });

  it("UR 2.1.2 split: a V3 leg unwrapped and a hooked V4 leg, both paid out in ETH, minimums added", async () => {
    const s = decodeUniversalSwap(tx(fixture("v212SplitV3V4Hooked")), 1);
    expect(s?.commands.map((c) => c.type)).toEqual(["PERMIT2_PERMIT", "V3_SWAP_EXACT_IN", "V4_SWAP", "UNWRAP_WETH", "SWEEP"]);
    expect(s?.commands[3]).toEqual({ type: "UNWRAP_WETH", recipient: "0xCDFA53Ef48a53DA152779D72c7eD6EA9A85E0C6B", amountMin: 2725586335159249n });
    expect(v4Actions("v212SplitV3V4Hooked")[1]).toMatchObject({
      type: "SWAP_EXACT_IN_SINGLE",
      poolKey: { hooks: "0xe54082DfBf044B6a8F584bdDdb90a22d5613C440", fee: 10000, tickSpacing: 60 },
      amountIn: 955499252441626670n,
      amountOutMinimum: 39721988084561263n,
    });
    const r = await readSwapInsight(tx(fixture("v212SplitV3V4Hooked")), replay("v212SplitV3V4Hooked"), 1);
    expect(r?.expectedOut).toBe(BigInt(rec("v212SplitV3V4Hooked").received));
    // The V4 swap's floor plus the UNWRAP_WETH floor on the V3 leg.
    expect(r?.amountOutMin).toBe(39721988084561263n + 2725586335159249n);
    expect(r).toMatchObject({ hooks: true, tokenOut: { symbol: "ETH" } });
  });
});
