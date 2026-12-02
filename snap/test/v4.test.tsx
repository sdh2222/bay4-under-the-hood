import { describe, expect, it } from '@jest/globals';
import { installSnap } from '@metamask/snaps-jest';
import { Box, Heading, Row, Section, Text, Value } from '@metamask/snaps-sdk/jsx';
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
} from 'viem';
import { CHAINS, NATIVE, UNIVERSAL_ROUTER_ABI, UR_COMMAND, V4_ACTION } from '@bay4/losscap';
import { V4_QUOTER_ABI } from '@bay4/losscap/src/insight';

const USDC: Address = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
const BASE_USDC: Address = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
/** A made-up Base token for the middle hop. */
const TKN: Address = '0x000000000000000000000000000000000000c0DE';
const HOOK: Address = '0x0000000000000000000000000000000000004444';
const DEADLINE = 9_999_999_999n;

// ---- V4 calldata in the 2.1.1+ layout (IV4Router with minHopPriceX36) ----

const POOL_KEY = '(address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks)';
const PATH_KEY = '(address intermediateCurrency, uint24 fee, int24 tickSpacing, address hooks, bytes hookData)';
const inSingle = (
  poolKey: { currency0: Address; currency1: Address; fee: number; tickSpacing: number; hooks: Address },
  zeroForOne: boolean,
  amountIn: bigint,
  min: bigint,
) =>
  encodeAbiParameters(
    parseAbiParameters(
      `(${POOL_KEY} poolKey, bool zeroForOne, uint128 amountIn, uint128 amountOutMinimum, uint256 minHopPriceX36, bytes hookData)`,
    ),
    [{ poolKey, zeroForOne, amountIn, amountOutMinimum: min, minHopPriceX36: 0n, hookData: '0x' }],
  );
const inPath = (
  currencyIn: Address,
  path: { intermediateCurrency: Address; fee: number; tickSpacing: number; hooks: Address; hookData: Hex }[],
  amountIn: bigint,
  min: bigint,
) =>
  encodeAbiParameters(
    parseAbiParameters(
      `(address currencyIn, ${PATH_KEY}[] path, uint256[] minHopPriceX36, uint128 amountIn, uint128 amountOutMinimum)`,
    ),
    [{ currencyIn, path, minHopPriceX36: [], amountIn, amountOutMinimum: min }],
  );
const currencyUint = (c: Address, n: bigint) => encodeAbiParameters(parseAbiParameters('address, uint256'), [c, n]);
const plan = (actions: [number, Hex][]) =>
  encodeAbiParameters(parseAbiParameters('bytes, bytes[]'), [
    concat(actions.map(([a]) => toHex(a, { size: 1 }))),
    actions.map(([, p]) => p),
  ]);
const execute = (v4: Hex) =>
  encodeFunctionData({
    abi: UNIVERSAL_ROUTER_ABI,
    functionName: 'execute',
    args: [toHex(UR_COMMAND.V4_SWAP, { size: 1 }), [v4], DEADLINE],
  });

// ---- A fake wallet RPC: V4Quoter and ERC20 metadata on the chain the Snap is on ----

const ERC20 = parseAbi([
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
]);
const TOKENS: Record<number, Record<string, { symbol: string; decimals: number }>> = {
  1: { [USDC]: { symbol: 'USDC', decimals: 6 } },
  8453: { [BASE_USDC]: { symbol: 'USDC', decimals: 6 }, [getAddress(TKN)]: { symbol: 'TKN', decimals: 18 } },
};
const RATE: Record<string, [bigint, bigint]> = {
  [`${NATIVE}/${USDC}`]: [3000n * 10n ** 6n, 10n ** 18n],
  [`${BASE_USDC}/${getAddress(TKN)}`]: [10n ** 18n, 100n * 10n ** 6n],
  [`${getAddress(TKN)}/${NATIVE}`]: [3n * 10n ** 16n, 10n ** 18n],
};
const swapOut = (amount: bigint, from: Address, to: Address, fee: number) => {
  const [num, den] = RATE[`${getAddress(from)}/${getAddress(to)}`];
  return (((amount * (1_000_000n - BigInt(fee))) / 1_000_000n) * num) / den;
};

type Snap = Awaited<ReturnType<typeof installSnap>>;

function mockWallet(snap: Snap) {
  let current = 1;
  const methods: string[] = [];
  const ethCalls: string[] = [];
  const froms: (string | undefined)[] = [];
  const unexpected: string[] = [];
  snap.mockJsonRpc((request) => {
    methods.push(request.method);
    if (request.method === 'wallet_switchEthereumChain') {
      current = Number(BigInt((request.params as [{ chainId: string }])[0].chainId));
      return undefined;
    }
    if (request.method !== 'eth_call') return undefined;
    const [{ from, to, data }] = request.params as [{ from?: string; to: string; data: Hex }];
    froms.push(from);
    const target = getAddress(to);
    try {
      if (target === getAddress(CHAINS[current].v4Quoter)) {
        const call = decodeFunctionData({ abi: V4_QUOTER_ABI, data });
        if (call.functionName === 'quoteExactInputSingle') {
          const [p] = call.args;
          const [from, out] = p.zeroForOne
            ? [p.poolKey.currency0, p.poolKey.currency1]
            : [p.poolKey.currency1, p.poolKey.currency0];
          ethCalls.push(`${current}:quoteExactInputSingle`);
          return encodeFunctionResult({
            abi: V4_QUOTER_ABI,
            functionName: 'quoteExactInputSingle',
            result: [swapOut(p.exactAmount, from, out, p.poolKey.fee), 0n],
          });
        }
        const [p] = call.args;
        let amount = p.exactAmount;
        let from = p.exactCurrency;
        for (const k of p.path) {
          amount = swapOut(amount, from, k.intermediateCurrency, k.fee);
          from = k.intermediateCurrency;
        }
        ethCalls.push(`${current}:quoteExactInput`);
        return encodeFunctionResult({ abi: V4_QUOTER_ABI, functionName: 'quoteExactInput', result: [amount, 0n] });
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
  return { methods, ethCalls, froms, unexpected };
}

const SIGNER: Address = '0x00000000000000000000000000000000000B0b01';

describe('onTransaction with Uniswap V4, hooked pools', () => {
  it('says the quote failed on a hooked pool when V4Quoter reverts', async () => {
    const snap = await installSnap();
    const value = parseUnits('1', 18);
    const pool = { currency0: NATIVE, currency1: USDC, fee: 0, tickSpacing: 60, hooks: HOOK };
    snap.mockJsonRpc((request) => {
      if (request.method !== 'eth_call') return undefined;
      // On mainnet the hook reverts inside V4Quoter's simulation; the call fails.
      throw new Error('execution reverted');
    });

    const response = await snap.onTransaction({
      chainId: 'eip155:1',
      to: CHAINS[1].universalRouters['2.1.2']!,
      value: toHex(value),
      data: execute(
        plan([
          [V4_ACTION.SWAP_EXACT_IN_SINGLE, inSingle(pool, true, value, 0n)],
          [V4_ACTION.SETTLE_ALL, currencyUint(NATIVE, value)],
          [V4_ACTION.TAKE_ALL, currencyUint(USDC, 0n)],
        ]),
      ),
    });

    expect(response.getInterface()).toRender(
      <Box>
        <Text>Quote failed on a pool with hooks. Loss cap unavailable.</Text>
      </Box>,
    );
  });
});

describe('onTransaction with Uniswap V4', () => {
  it('prices a V4 single-hop paid in native ETH and notes the pool hooks', async () => {
    const snap = await installSnap();
    const wallet = mockWallet(snap);
    const value = parseUnits('1', 18);
    const pool = { currency0: NATIVE, currency1: USDC, fee: 500, tickSpacing: 10, hooks: HOOK };
    const expectedOut = swapOut(value, NATIVE, USDC, 500);
    expect(expectedOut).toBe(2_998_500_000n);
    const min = (expectedOut * 9_950n) / 10_000n;

    const response = await snap.onTransaction({
      chainId: 'eip155:1',
      from: SIGNER,
      to: CHAINS[1].universalRouters['2.1.2']!,
      value: toHex(value),
      data: execute(
        plan([
          [V4_ACTION.SWAP_EXACT_IN_SINGLE, inSingle(pool, true, value, min)],
          [V4_ACTION.SETTLE_ALL, currencyUint(NATIVE, value)],
          [V4_ACTION.TAKE_ALL, currencyUint(USDC, min)],
        ]),
      ),
    });

    expect(wallet.unexpected).toEqual([]);
    expect(wallet.ethCalls).toContain('1:quoteExactInputSingle');
    // Every read carries the signer, so hooks that look at the swapper see the real one.
    expect(wallet.froms.length).toBeGreaterThan(0);
    expect(wallet.froms.every((f) => f?.toLowerCase() === SIGNER.toLowerCase())).toBe(true);
    // ETH is address(0) in V4: nothing is asked of it.
    expect(wallet.ethCalls.filter((c) => c.includes('ETH'))).toEqual([]);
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
        <Text>Pool has hooks; quote includes hook effects.</Text>
        <Text>Lower the slippage tolerance or use a private RPC to reduce exposure.</Text>
      </Box>,
    );
    expect(response.response).not.toHaveProperty('result.severity');
  });

  it('prices a V4 multi-hop path on Base (USDC > TKN > ETH) with Base V4Quoter', async () => {
    const snap = await installSnap();
    const wallet = mockWallet(snap);
    const amountIn = parseUnits('10000', 6);
    const path = [
      { intermediateCurrency: TKN, fee: 3000, tickSpacing: 60, hooks: NATIVE, hookData: '0x' as Hex },
      { intermediateCurrency: NATIVE, fee: 500, tickSpacing: 10, hooks: NATIVE, hookData: '0x' as Hex },
    ];
    const expectedOut = swapOut(swapOut(amountIn, BASE_USDC, TKN, 3000), TKN, NATIVE, 500);
    expect(expectedOut).toBe(2_989_504_500_000_000_000n);
    const takeMin = (expectedOut * 99n) / 100n;

    const response = await snap.onTransaction({
      chainId: 'eip155:8453',
      to: CHAINS[8453].universalRouters['2.1.2']!,
      value: '0x0',
      data: execute(
        plan([
          [V4_ACTION.SWAP_EXACT_IN, inPath(BASE_USDC, path, amountIn, 0n)],
          [V4_ACTION.SETTLE_ALL, currencyUint(BASE_USDC, amountIn)],
          [V4_ACTION.TAKE_ALL, currencyUint(NATIVE, takeMin)],
        ]),
      ),
    });

    expect(wallet.unexpected).toEqual([]);
    expect(wallet.methods.slice(0, 3)).toEqual(['eth_chainId', 'wallet_switchEthereumChain', 'eth_chainId']);
    expect(wallet.ethCalls).toContain('8453:quoteExactInput');
    expect(response.getInterface()).toRender(
      <Box>
        <Heading>Sandwich loss cap</Heading>
        <Section>
          <Row label="Slippage tolerance">
            <Text>1.00%</Text>
          </Row>
          <Row label="Expected output">
            <Text>2.99 ETH</Text>
          </Row>
          <Row label="Minimum output">
            <Text>2.96 ETH</Text>
          </Row>
          <Row label="Max loss">
            <Value value="0.0299 ETH" extra="≈ 100 USDC" />
          </Row>
        </Section>
        <Text>Lower the slippage tolerance or use a private RPC to reduce exposure.</Text>
      </Box>,
    );
    expect(response.response).not.toHaveProperty('result.severity');
  });
});
