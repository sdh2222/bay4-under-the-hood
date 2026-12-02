import { describe, expect, it } from '@jest/globals';
import { installSnap } from '@metamask/snaps-jest';
import { Box, Heading, Row, Section, Text, Value } from '@metamask/snaps-sdk/jsx';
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
} from 'viem';
import {
  ADDRESS_THIS,
  CHAINS,
  MSG_SENDER,
  ROUTER02_ABI,
  UNIVERSAL_ROUTER_ABI,
  UR_COMMAND,
  decodeV3Path,
  getAmountOut,
} from '@bay4/losscap';
import { QUOTER_V2_ABI } from '@bay4/losscap/src/insight';

const USDC: Address = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
const WETH: Address = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2';
const WBTC: Address = '0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599';
const BASE_USDC: Address = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const BASE_WETH: Address = '0x4200000000000000000000000000000000000006';
const USER: Address = '0x00000000000000000000000000000000000B0b01';
const DEADLINE = 9_999_999_999n;
const ETH_UR = CHAINS[1].universalRouters['2.0']!;
const BASE_UR = CHAINS[8453].universalRouters['2.1.2']!;

// ---- Universal Router calldata, laid out as universal-router-sdk does ----

function v3Path(tokens: Address[], fees: number[]): Hex {
  const types: ('address' | 'uint24')[] = [];
  const values: (Address | number)[] = [];
  tokens.forEach((t, i) => {
    types.push('address');
    values.push(t);
    if (i < fees.length) {
      types.push('uint24');
      values.push(fees[i]);
    }
  });
  return encodePacked(types, values);
}
const v3In = (recipient: Address, amountIn: bigint, min: bigint, path: Hex, payerIsUser: boolean) =>
  encodeAbiParameters(parseAbiParameters('address, uint256, uint256, bytes, bool, uint256[]'), [
    recipient,
    amountIn,
    min,
    path,
    payerIsUser,
    [],
  ]);
const v2In = (recipient: Address, amountIn: bigint, min: bigint, path: Address[], payerIsUser: boolean) =>
  encodeAbiParameters(parseAbiParameters('address, uint256, uint256, address[], bool'), [
    recipient,
    amountIn,
    min,
    path,
    payerIsUser,
  ]);
const wrapEth = (amount: bigint) =>
  encodeAbiParameters(parseAbiParameters('address, uint256'), [ADDRESS_THIS, amount]);
function execute(commands: [number, Hex][]): Hex {
  return encodeFunctionData({
    abi: UNIVERSAL_ROUTER_ABI,
    functionName: 'execute',
    args: [concat(commands.map(([c]) => toHex(c, { size: 1 }))), commands.map(([, i]) => i), DEADLINE],
  });
}

// ---- A fake wallet RPC with Ethereum and Base ----

const ERC20 = parseAbi([
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
]);
const TOKENS: Record<number, Record<string, { symbol: string; decimals: number }>> = {
  1: {
    [USDC]: { symbol: 'USDC', decimals: 6 },
    [WETH]: { symbol: 'WETH', decimals: 18 },
    [WBTC]: { symbol: 'WBTC', decimals: 8 },
  },
  8453: {
    [BASE_USDC]: { symbol: 'USDC', decimals: 6 },
    [BASE_WETH]: { symbol: 'WETH', decimals: 18 },
  },
};
/** The article's 2.2 V2 pool: 3,000,000 USDC and 1,000 WETH. */
const RESERVES: Record<string, bigint> = {
  [USDC]: parseUnits('3000000', 6),
  [WETH]: parseUnits('1000', 18),
};
/** V3 pools priced at a fixed rate (out per in) minus the pool fee. */
const V3_RATE: Record<string, [bigint, bigint]> = {
  [`${WBTC}/${WETH}`]: [30n * 10n ** 18n, 10n ** 8n],
  [`${WETH}/${USDC}`]: [3000n * 10n ** 6n, 10n ** 18n],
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

type Snap = Awaited<ReturnType<typeof installSnap>>;

/**
 * Answers eth_call from the contracts of the chain the Snap's provider is on. It follows
 * wallet_switchEthereumChain, so a read sent before switching hits the wrong chain's
 * table and fails. Every other method passes through to the simulator.
 */
function mockWallet(snap: Snap, opts: { refuseSwitch?: boolean } = {}) {
  let current = 1;
  const methods: string[] = [];
  const ethCalls: string[] = [];
  const unexpected: string[] = [];
  snap.mockJsonRpc((request) => {
    methods.push(request.method);
    if (request.method === 'wallet_switchEthereumChain') {
      if (opts.refuseSwitch) throw new Error('switch refused');
      current = Number(BigInt((request.params as [{ chainId: string }])[0].chainId));
      return undefined;
    }
    if (request.method !== 'eth_call') return undefined;
    const [{ to, data }] = request.params as [{ to: string; data: Hex }];
    const target = getAddress(to);
    const chain = CHAINS[current];
    try {
      if (target === getAddress(chain.quoterV2)) {
        const [path, amountIn] = decodeFunctionData({ abi: QUOTER_V2_ABI, data }).args as [Hex, bigint];
        const { tokens, fees } = decodeV3Path(path);
        ethCalls.push(`${current}:quoteExactInput`);
        return encodeFunctionResult({
          abi: QUOTER_V2_ABI,
          functionName: 'quoteExactInput',
          result: [v3Out(amountIn, tokens, fees), [], [], 0n],
        });
      }
      if (target === getAddress(chain.v2Router)) {
        const [amountIn, path] = decodeFunctionData({ abi: ROUTER02_ABI, data }).args as [bigint, Address[]];
        ethCalls.push(`${current}:getAmountsOut`);
        return encodeFunctionResult({
          abi: ROUTER02_ABI,
          functionName: 'getAmountsOut',
          result: [amountIn, getAmountOut(amountIn, RESERVES[path[0]], RESERVES[path[1]])],
        });
      }
      const token = TOKENS[current][target];
      if (!token) throw new Error(`no contract at ${target} on chain ${current}`);
      const { functionName } = decodeFunctionData({ abi: ERC20, data });
      ethCalls.push(`${current}:${token.symbol}.${functionName}`);
      return functionName === 'symbol'
        ? encodeFunctionResult({ abi: ERC20, functionName: 'symbol', result: token.symbol })
        : encodeFunctionResult({ abi: ERC20, functionName: 'decimals', result: token.decimals });
    } catch (error) {
      unexpected.push(`${current}:${target} ${data.slice(0, 10)}: ${String(error)}`);
      throw error;
    }
  });
  return { methods, ethCalls, unexpected };
}

describe('onTransaction with the Universal Router', () => {
  it('shows the loss cap of a Universal Router V2 swap (the article 2.2 trade through execute)', async () => {
    const snap = await installSnap();
    const wallet = mockWallet(snap);
    const amountIn = parseUnits('30303.030304', 6);
    const amountOutMin = parseUnits('9.9', 18);

    const response = await snap.onTransaction({
      chainId: 'eip155:1',
      to: ETH_UR,
      value: '0x0',
      data: execute([[UR_COMMAND.V2_SWAP_EXACT_IN, v2In(MSG_SENDER, amountIn, amountOutMin, [USDC, WETH], true)]]),
    });

    expect(wallet.unexpected).toEqual([]);
    expect(wallet.ethCalls).toContain('1:getAmountsOut');
    expect(wallet.methods).not.toContain('wallet_switchEthereumChain');
    // Same pool, same numbers as the Router02 test: the panel does not depend on the router.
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

  it('switches the Snap to Base and quotes a V3 single-hop ETH swap with Base QuoterV2', async () => {
    const snap = await installSnap();
    const wallet = mockWallet(snap);
    const value = parseUnits('1', 18);
    const expectedOut = v3Out(value, [BASE_WETH, BASE_USDC], [500]);
    expect(expectedOut).toBe(2_998_500_000n);
    const amountOutMin = (expectedOut * 9_950n) / 10_000n; // 0.5% slippage

    const response = await snap.onTransaction({
      chainId: 'eip155:8453',
      to: BASE_UR,
      value: toHex(value),
      data: execute([
        [UR_COMMAND.WRAP_ETH, wrapEth(value)],
        [UR_COMMAND.V3_SWAP_EXACT_IN, v3In(MSG_SENDER, value, amountOutMin, v3Path([BASE_WETH, BASE_USDC], [500]), false)],
      ]),
    });

    expect(wallet.unexpected).toEqual([]);
    expect(wallet.methods.slice(0, 3)).toEqual(['eth_chainId', 'wallet_switchEthereumChain', 'eth_chainId']);
    expect(wallet.ethCalls).toContain('8453:quoteExactInput');
    expect(wallet.ethCalls.every((c) => c.startsWith('8453:'))).toBe(true);
    expect(response.getInterface()).toRender(
      <Box>
        <Heading>Sandwich loss cap</Heading>
        <Section>
          <Row label="Slippage tolerance">
            <Text>0.50%</Text>
          </Row>
          <Row label="Expected output">
            <Text>2,999 USDC</Text>
          </Row>
          <Row label="Minimum output">
            <Text>2,984 USDC</Text>
          </Row>
          <Row label="Max loss">
            <Value value="14.99 USDC" extra="≈ 0.005 ETH" />
          </Row>
        </Section>
        <Text>Lower the slippage tolerance or use a private RPC to reduce exposure.</Text>
      </Box>,
    );
    expect(response.response).not.toHaveProperty('result.severity');
  });

  it('quotes a V3 multi-hop path (WBTC > WETH > USDC) and warns at a 3% cap', async () => {
    const snap = await installSnap();
    const wallet = mockWallet(snap);
    const amountIn = parseUnits('0.1', 8);
    const tokens = [WBTC, WETH, USDC];
    const expectedOut = v3Out(amountIn, tokens, [3000, 500]);
    expect(expectedOut).toBe(8_968_513_500n);
    const amountOutMin = (expectedOut * 9_700n) / 10_000n;

    const response = await snap.onTransaction({
      chainId: 'eip155:1',
      to: ETH_UR,
      value: '0x0',
      data: execute([
        [UR_COMMAND.V3_SWAP_EXACT_IN, v3In(MSG_SENDER, amountIn, amountOutMin, v3Path(tokens, [3000, 500]), true)],
      ]),
    });

    expect(wallet.unexpected).toEqual([]);
    expect(response.getInterface()).toRender(
      <Box>
        <Heading>Sandwich loss cap</Heading>
        <Section>
          <Row label="Slippage tolerance">
            <Text>3.00%</Text>
          </Row>
          <Row label="Expected output">
            <Text>8,969 USDC</Text>
          </Row>
          <Row label="Minimum output">
            <Text>8,699 USDC</Text>
          </Row>
          <Row label="Max loss">
            <Value value="269.1 USDC" extra="≈ 0.003 WBTC" />
          </Row>
        </Section>
        <Text>Lower the slippage tolerance or use a private RPC to reduce exposure.</Text>
      </Box>,
    );
    expect(response.response).toHaveProperty('result.severity', 'critical');
  });

  it('shows one clear line, and reads nothing, on a chain it does not support', async () => {
    const snap = await installSnap();
    const wallet = mockWallet(snap);

    const response = await snap.onTransaction({
      chainId: 'eip155:56',
      to: ETH_UR,
      value: '0x0',
      data: execute([
        [UR_COMMAND.V3_SWAP_EXACT_IN, v3In(MSG_SENDER, 1n, 0n, v3Path([WETH, USDC], [500]), true)],
      ]),
    });

    expect(response.getInterface()).toRender(
      <Box>
        <Text>Chain not supported (eip155:56).</Text>
      </Box>,
    );
    expect(wallet.methods).toEqual([]);
    expect(response.response).not.toHaveProperty('result.severity');
  });

  it('says a Universal Router call is not priced when it is an exact-output swap, without reading', async () => {
    const snap = await installSnap();
    const wallet = mockWallet(snap);

    const response = await snap.onTransaction({
      chainId: 'eip155:1',
      to: ETH_UR,
      value: '0x0',
      data: execute([[UR_COMMAND.V3_SWAP_EXACT_OUT, v3In(MSG_SENDER, 1n, 1n, v3Path([WETH, USDC], [500]), true)]]),
    });

    expect(response.getInterface()).toRender(
      <Box>
        <Text>Universal Router route not supported (exact output or unknown command). Loss cap not shown.</Text>
      </Box>,
    );
    expect(wallet.methods).toEqual([]);
  });

  it('refuses to quote when the Snap cannot move to the transaction chain', async () => {
    const snap = await installSnap();
    const wallet = mockWallet(snap, { refuseSwitch: true });
    const value = parseUnits('1', 18);

    const response = await snap.onTransaction({
      chainId: 'eip155:8453',
      to: BASE_UR,
      value: toHex(value),
      data: execute([
        [UR_COMMAND.WRAP_ETH, wrapEth(value)],
        [UR_COMMAND.V3_SWAP_EXACT_IN, v3In(MSG_SENDER, value, 1n, v3Path([BASE_WETH, BASE_USDC], [500]), false)],
      ]),
    });

    expect(response.getInterface()).toRender(
      <Box>
        <Text>Could not switch the Snap's network to Base. Loss cap unavailable.</Text>
      </Box>,
    );
    expect(wallet.ethCalls).toEqual([]);
    expect(wallet.methods).not.toContain('eth_call');
  });
});
