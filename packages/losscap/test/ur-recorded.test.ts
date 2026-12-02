import { describe, expect, it } from "vitest";
import type { Address, Hex } from "viem";
import { CONTRACT_BALANCE, decodeUniversalSwap } from "../src/index";
import { readSwapInsight } from "../src/insight";
import txs from "./fixtures/ur-mainnet.json";
import recorded from "./fixtures/ur-mainnet-calls.json";

/*
 * Four Universal Router transactions recorded from Ethereum mainnet (see the _source
 * notes in the fixture files). The decoded values below were read with
 * `cast calldata-decode` and `cast abi-decode`, not with this package, so the decoder
 * is checked against an independent reading of real calldata.
 */

type Fixture = { hash: string; from: Address; to: Address; value: Hex; input: Hex };
type Recorded = { block: string; received: string; calls: { to: string; data: string; result: Hex }[] };
const fixture = (name: keyof typeof txs) => txs[name] as unknown as Fixture;
const tx = (f: Fixture) => ({ to: f.to, data: f.input, value: BigInt(f.value), from: f.from });

/** Answers only the eth_calls recorded at the block before the tx; anything else fails the test. */
function replay(name: string) {
  const r = (recorded as unknown as Record<string, Recorded>)[name];
  return async (to: Address, data: Hex): Promise<Hex> => {
    const hit = r.calls.find((c) => c.to.toLowerCase() === to.toLowerCase() && c.data === data);
    if (!hit) throw new Error(`no recorded eth_call for ${to} ${data.slice(0, 10)}`);
    return hit.result;
  };
}
const received = (name: string) => BigInt((recorded as unknown as Record<string, Recorded>)[name].received);

describe("recorded mainnet Universal Router calldata", () => {
  it("UR 2.0, PERMIT2_PERMIT + V3_SWAP_EXACT_IN (five-field input)", async () => {
    const f = fixture("v20PermitV3");
    const s = decodeUniversalSwap(tx(f), 1);
    expect(s?.version).toBe("2.0");
    expect(s?.commands.map((c) => c.type)).toEqual(["PERMIT2_PERMIT", "V3_SWAP_EXACT_IN"]);
    expect(s?.commands[1]).toMatchObject({
      recipient: "0x0000000000000000000000000000000000000001",
      amountIn: 428984155737704917160567n,
      amountOutMin: 51965245n,
      path: "0x7adbfd873084db714a57ed648ee69aa4627cb998000bb8a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
      tokens: ["0x7AdbFd873084dB714A57eD648ee69Aa4627Cb998", "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"],
      fees: [3000],
      payerIsUser: true,
    });

    const r = await readSwapInsight(tx(f), replay("v20PermitV3"), 1);
    expect(r?.amountIn).toBe(428984155737704917160567n);
    expect(r?.amountOutMin).toBe(51965245n);
    // The quote at the previous block is exactly what the receipt shows the user got.
    expect(r?.expectedOut).toBe(received("v20PermitV3"));
    expect(`${r?.tokenIn.symbol} -> ${r?.tokenOut.symbol}`).toBe("ALBRH -> USDC");
    expect(r?.capBps).toBe(100);
  });

  it("UR 2.1.2, two V3 legs into the router, minimum only on UNWRAP_WETH (six-field input)", async () => {
    const f = fixture("v212SplitUnwrap");
    const s = decodeUniversalSwap(tx(f), 1);
    expect(s?.version).toBe("2.1.2");
    expect(s?.commands).toEqual([
      expect.objectContaining({
        type: "V3_SWAP_EXACT_IN",
        recipient: "0x0000000000000000000000000000000000000002",
        amountIn: 637000000n,
        amountOutMin: 0n,
        path: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb480001f4c02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
        payerIsUser: true,
      }),
      expect.objectContaining({
        type: "V3_SWAP_EXACT_IN",
        recipient: "0x0000000000000000000000000000000000000002",
        amountIn: 363000000n,
        amountOutMin: 0n,
        path: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48000064c02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
        payerIsUser: true,
      }),
      { type: "UNWRAP_WETH", recipient: "0x579bB00cA6145346C623C487eceA3EeE11FC17d3", amountMin: 596929429976968729n },
    ]);
    expect(s?.outputIsNative).toBe(true);

    const r = await readSwapInsight(tx(f), replay("v212SplitUnwrap"), 1);
    expect(r?.amountIn).toBe(1_000_000_000n);
    expect(r?.amountOutMin).toBe(596929429976968729n);
    expect(r?.expectedOut).toBe(received("v212SplitUnwrap"));
    expect(`${r?.tokenIn.symbol} -> ${r?.tokenOut.symbol}`).toBe("USDC -> ETH");
  });

  it("UR 2.1.2, WRAP_ETH then a V3 swap of CONTRACT_BALANCE", async () => {
    const f = fixture("v212WrapBalance");
    const s = decodeUniversalSwap(tx(f), 1);
    expect(s?.commands).toEqual([
      { type: "WRAP_ETH", recipient: "0x0000000000000000000000000000000000000002", amount: 24000000000000000n },
      expect.objectContaining({
        type: "V3_SWAP_EXACT_IN",
        recipient: "0xc885c8D5e66A577eaBf04b7739a9176f98B746b3",
        amountIn: CONTRACT_BALANCE,
        amountOutMin: 68982098441235592635042n,
        path: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2002710335f4e66b9b61cee5ceade4e727fcec20156b2f0",
        fees: [10000],
        payerIsUser: false,
      }),
    ]);
    expect(s?.inputIsNative).toBe(true);

    const r = await readSwapInsight(tx(f), replay("v212WrapBalance"), 1);
    expect(r?.amountIn).toBe(24000000000000000n);
    expect(r?.expectedOut).toBe(received("v212WrapBalance"));
    expect(r?.tokenIn.symbol).toBe("ETH");
  });

  it("UR 2.0, V2_SWAP_EXACT_IN paid by the user", async () => {
    const f = fixture("v20V2");
    const s = decodeUniversalSwap(tx(f), 1);
    expect(s?.commands).toEqual([
      {
        type: "V2_SWAP_EXACT_IN",
        recipient: "0x6aF1411E2F61571afCb4D5B1C56ae8f74C48a56b",
        amountIn: 1152506162207567212574n,
        amountOutMin: 61047099993278583n,
        path: ["0x236eB848C95b231299B4AA9f56c73D6893462720", "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"],
        payerIsUser: true,
      },
    ]);

    const r = await readSwapInsight(tx(f), replay("v20V2"), 1);
    expect(r?.amountOutMin).toBe(61047099993278583n);
    expect(r?.expectedOut).toBe(received("v20V2"));
    expect(`${r?.tokenIn.symbol} -> ${r?.tokenOut.symbol}`).toBe("YELLOW -> WETH");
  });
});
