import assert from 'node:assert/strict';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'vite';
import { encodeFunctionData, encodeFunctionResult, parseEther } from 'viem';

const vite = await createServer({
  server: { middlewareMode: true, hmr: { server: createHttpServer() } },
  appType: 'custom',
  configFile: false,
});
try {
  const { calculateLoss } = await vite.ssrLoadModule('/src/shared/loss.ts');
  const { decodeSwap, quoteAbi, tokenAbi, swapAbi, ROUTER, WETH, USDC } =
    await vite.ssrLoadModule('/src/shared/router.ts');
  const { createAnalyzer } = await vite.ssrLoadModule('/src/shared/analyzer.ts');
  const { onTransaction } = await vite.ssrLoadModule('/src/snap/index.tsx');

  assert.deepEqual(calculateLoss(30_000_000_000n, parseEther('10'), parseEther('9.9')), {
    loss: parseEther('0.1'), inputEquivalent: 300_000_000n, ratioBps: 100,
  });
  assert.equal(calculateLoss(100n, 100n, 101n).loss, 0n);

  const account = '0x0000000000000000000000000000000000000001';
  const base = { chainId: 31337, router: ROUTER, account };
  for (const { name, inputs } of swapAbi) {
    const nativeIn = inputs.length === 4;
    const nativeOut = name.startsWith('swapExactTokensForETH');
    const path = nativeOut ? [USDC, WETH] : [WETH, USDC];
    const args = [900_000n, path, account, 1_900_000_000n];
    const calldata = encodeFunctionData({ abi: swapAbi, functionName: name,
      args: nativeIn ? args : [parseEther('1'), ...args] });
    const analyzed = decodeSwap({ ...base, calldata, value: nativeIn ? String(parseEther('1')) : '0' });
    assert.equal(analyzed.method, name);
    assert.equal(analyzed.amountIn, parseEther('1'));
    assert.equal(analyzed.min, 900_000n);
    assert.equal(analyzed.recipient.toLowerCase(), account);
    assert.deepEqual(analyzed.path.map((address) => address.toLowerCase()), path.map((address) => address.toLowerCase()));
  }

  const tx = (minimum) => ({
    to: ROUTER, from: account, value: '0x1',
    data: encodeFunctionData({ abi: swapAbi, functionName: 'swapExactETHForTokens',
      args: [minimum, [WETH, USDC], account, 1_900_000_000n] }),
  });
  let quotes = 0;
  const rpc = async ({ method, params }) => {
    if (method === 'eth_chainId') return '0x7a69';
    const [{ to, data }] = params;
    if (to === ROUTER) {
      assert.equal(data.slice(0, 10), '0xd06ca61f');
      quotes += 1;
      return encodeFunctionResult({ abi: quoteAbi, functionName: 'getAmountsOut', result: [1n, 1_000_000n] });
    }
    assert.equal(to.toLowerCase(), USDC.toLowerCase());
    return data === '0x95d89b41'
      ? encodeFunctionResult({ abi: tokenAbi, functionName: 'symbol', result: 'USDC' })
      : encodeFunctionResult({ abi: tokenAbi, functionName: 'decimals', result: 6 });
  };
  globalThis.ethereum = { request: rpc };
  const insight = (transaction) => onTransaction({ transaction, chainId: 'eip155:31337' });
  const regular = await insight(tx(990_000n));
  assert.ok(regular.content);
  assert.equal(regular.severity, undefined);
  assert.equal((await insight(tx(989_999n))).severity, 'critical');
  assert.equal(await insight({ ...tx(990_000n), to: account }), null);
  assert.equal(await insight({ ...tx(990_000n), data: '0xfb3bdb41' }), null);
  assert.equal(quotes, 2);

  const unavailable = createAnalyzer(async () => { throw new Error('RPC unavailable'); });
  assert.deepEqual(await unavailable.analyze({ ...base, calldata: tx(990_000n).data, value: '1' }),
    { supported: false, reason: 'quote-unavailable' });
  console.log('PASS: manuscript example, six swap methods, quote count, warning boundary, filters and RPC failure');
} finally {
  delete globalThis.ethereum;
  await vite.close();
}
