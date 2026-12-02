import { describe, expect, it } from '@jest/globals';
import { installSnap } from '@metamask/snaps-jest';
import { Box, Heading, Row, Section, Text, Value } from '@metamask/snaps-sdk/jsx';
import {
  decodeFunctionData,
  encodeFunctionData,
  encodeFunctionResult,
  getAddress,
  parseAbi,
  parseUnits,
  toHex,
  type Address,
  type Hex,
} from 'viem';
import { ROUTER02, ROUTER02_ABI, getAmountOut } from '@bay4/losscap';

const USDC: Address = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
const WETH: Address = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2';
const USER: Address = '0x00000000000000000000000000000000000B0b01';
const DEADLINE = 9_999_999_999n;

const ERC20 = parseAbi([
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
]);

const TOKENS: Record<string, { symbol: string; decimals: number }> = {
  [USDC]: { symbol: 'USDC', decimals: 6 },
  [WETH]: { symbol: 'WETH', decimals: 18 },
};

/** The article's 2.2 pool: 3,000,000 USDC and 1,000 WETH. */
const RESERVES: Record<string, bigint> = {
  [USDC]: parseUnits('3000000', 6),
  [WETH]: parseUnits('1000', 18),
};

type Snap = Awaited<ReturnType<typeof installSnap>>;

/**
 * Answers every eth_call the snap makes from the fake 2.2 pool. An eth_call the
 * fake chain doesn't know is recorded and fails, so the test sees it instead of
 * the request falling through to a real RPC.
 */
function mockChain(snap: Snap) {
  const ethCalls: string[] = [];
  const unexpected: string[] = [];
  snap.mockJsonRpc((request) => {
    if (request.method !== 'eth_call') return undefined;
    const [{ to, data }] = request.params as [{ to: string; data: Hex }];
    const target = getAddress(to);
    try {
      if (target === ROUTER02) {
        const call = decodeFunctionData({ abi: ROUTER02_ABI, data });
        if (call.functionName !== 'getAmountsOut') throw new Error(call.functionName);
        const [amountIn, path] = call.args as [bigint, Address[]];
        const amounts = [amountIn];
        for (let i = 0; i + 1 < path.length; i++) {
          amounts.push(getAmountOut(amounts[i], RESERVES[path[i]], RESERVES[path[i + 1]]));
        }
        ethCalls.push('getAmountsOut');
        return encodeFunctionResult({ abi: ROUTER02_ABI, functionName: 'getAmountsOut', result: amounts });
      }
      const token = TOKENS[target];
      if (!token) throw new Error('unknown contract');
      const call = decodeFunctionData({ abi: ERC20, data });
      ethCalls.push(`${token.symbol}.${call.functionName}`);
      return call.functionName === 'symbol'
        ? encodeFunctionResult({ abi: ERC20, functionName: 'symbol', result: token.symbol })
        : encodeFunctionResult({ abi: ERC20, functionName: 'decimals', result: token.decimals });
    } catch (error) {
      unexpected.push(`${target} ${data.slice(0, 10)}: ${String(error)}`);
      throw error;
    }
  });
  return { ethCalls, unexpected };
}

/** Every string in a rendered component tree (labels, text, values). */
function texts(node: unknown): string[] {
  if (typeof node === 'string') return [node];
  if (Array.isArray(node)) return node.flatMap(texts);
  if (node && typeof node === 'object' && 'props' in node) {
    return Object.values((node as { props: Record<string, unknown> }).props).flatMap(texts);
  }
  return [];
}

describe('onTransaction', () => {
  it('shows the out-of-scope line, and reads nothing, for a tx that is not a Router02 swap', async () => {
    const snap = await installSnap();
    const chain = mockChain(snap);

    const response = await snap.onTransaction({
      to: USDC,
      value: '0x0',
      data: encodeFunctionData({
        abi: parseAbi(['function transfer(address to, uint256 amount) returns (bool)']),
        functionName: 'transfer',
        args: [USER, 1_000_000n],
      }),
    });

    expect(response.getInterface()).toRender(
      <Box>
        <Text>Not a supported Uniswap swap. Loss cap not shown.</Text>
      </Box>,
    );
    expect(response.response).not.toHaveProperty('result.severity');
    expect(chain.ethCalls).toEqual([]);
    expect(chain.unexpected).toEqual([]);
  });

  it('says the quote could not be read (not "not a swap") when a Router02 swap read fails', async () => {
    const snap = await installSnap();
    const chain = mockChain(snap);
    const UNKNOWN = getAddress('0x000000000000000000000000000000000000bad1');

    const response = await snap.onTransaction({
      to: ROUTER02,
      value: '0x0',
      data: encodeFunctionData({
        abi: ROUTER02_ABI,
        functionName: 'swapExactTokensForTokens',
        args: [1_000_000n, 0n, [UNKNOWN, WETH], USER, DEADLINE],
      }),
    });

    expect(chain.unexpected.length).toBeGreaterThan(0);
    expect(response.getInterface()).toRender(
      <Box>
        <Text>Supported swap, but pool data could not be read. Loss cap unavailable.</Text>
      </Box>,
    );
    expect(response.response).not.toHaveProperty('result.severity');
  });

  it('shows the loss cap for the article 2.2 swap (30,303 USDC -> WETH, minimum 9.9 WETH)', async () => {
    const snap = await installSnap();
    const chain = mockChain(snap);

    const amountIn = parseUnits('30303.030304', 6);
    const amountOutMin = parseUnits('9.9', 18);
    const response = await snap.onTransaction({
      to: ROUTER02,
      value: '0x0',
      data: encodeFunctionData({
        abi: ROUTER02_ABI,
        functionName: 'swapExactTokensForTokens',
        args: [amountIn, amountOutMin, [USDC, WETH], USER, DEADLINE],
      }),
    });

    // Router02 quotes with the 0.3% pool fee, so the user expects 9.9703 WETH,
    // not the article's fee-free 10. Cap = 9.9703 - 9.9 = 0.0703 WETH (70 bps),
    // which is 213.66 USDC at the trade's average price.
    const expectedOut = getAmountOut(amountIn, RESERVES[USDC], RESERVES[WETH]);
    expect(expectedOut).toBe(9_970_299_109_289_137_749n);
    expect(((expectedOut - amountOutMin) * amountIn) / expectedOut).toBe(213_662_199n);

    expect(chain.unexpected).toEqual([]);
    expect(chain.ethCalls).toContain('getAmountsOut');
    expect(response.getInterface()).toRender(
      <Box>
        <Heading>Sandwich loss cap</Heading>
        <Section>
          <Row label="Slippage tolerance">
            <Text>0.70%</Text>
          </Row>
          <Row label="Expected output">
            <Text>9.97 WETH</Text>
          </Row>
          <Row label="Minimum output">
            <Text>9.9 WETH</Text>
          </Row>
          <Row label="Max loss">
            <Value value="0.0703 WETH" extra="≈ 213.7 USDC" />
          </Row>
        </Section>
        <Text>Lower the slippage tolerance or use a private RPC to reduce exposure.</Text>
      </Box>,
    );
    expect(response.response).not.toHaveProperty('result.severity');
  });

  // 10 ETH -> USDC on the same pool, with the minimum set from the quote the way
  // the /snap/demo page does it: amountOutMin = quote * (1 - slippage).
  it.each([
    { slippageBps: 100n, shown: '1.00%', critical: false },
    { slippageBps: 200n, shown: '2.00%', critical: true },
    { slippageBps: 500n, shown: '5.00%', critical: true },
  ])(
    'marks the insight critical at $shown slippage: $critical',
    async ({ slippageBps, shown, critical }) => {
      const snap = await installSnap();
      const chain = mockChain(snap);

      const amountIn = parseUnits('10', 18);
      const quote = getAmountOut(amountIn, RESERVES[WETH], RESERVES[USDC]);
      const amountOutMin = (quote * (10_000n - slippageBps)) / 10_000n;
      const response = await snap.onTransaction({
        to: ROUTER02,
        value: toHex(amountIn),
        data: encodeFunctionData({
          abi: ROUTER02_ABI,
          functionName: 'swapExactETHForTokens',
          args: [amountOutMin, [WETH, USDC], USER, DEADLINE],
        }),
      });

      expect(chain.unexpected).toEqual([]);
      const screen = texts(response.getInterface().content);
      expect(screen).toContain(shown);
      // The input side of an ETH swap is named ETH, not WETH, and its amount comes from tx.value.
      expect(screen.some((t) => t.startsWith('≈ ') && t.endsWith(' ETH'))).toBe(true);
      if (critical) {
        expect(response.response).toHaveProperty('result.severity', 'critical');
      } else {
        expect(response.response).not.toHaveProperty('result.severity');
      }
    },
  );
});
