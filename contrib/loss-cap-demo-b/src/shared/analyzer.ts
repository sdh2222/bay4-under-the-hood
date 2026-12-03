import { decodeFunctionResult, encodeFunctionData, isHex } from 'viem';
import { calculateLoss } from './loss';
import { decodeSwap, quoteAbi, ROUTER, tokenAbi } from './router';
import type { Address, Hex, LossCapAnalyzer } from './types';

export type WalletRpc = (request: { method: string; params?: unknown[] }) => Promise<unknown>;

export async function call(rpc: WalletRpc, to: Address, data: Hex): Promise<Hex> {
  const response = await rpc({ method: 'eth_call', params: [{ to, data }, 'latest'] });
  if (typeof response !== 'string' || !isHex(response) || response === '0x') {
    throw new Error('Invalid eth_call result');
  }
  return response;
}

export async function quote(rpc: WalletRpc, amount: bigint, path: readonly Address[]) {
  const data = await call(rpc, ROUTER, encodeFunctionData({
    abi: quoteAbi, functionName: 'getAmountsOut', args: [amount, path],
  }));
  const amounts = decodeFunctionResult({ abi: quoteAbi, functionName: 'getAmountsOut', data });
  const expected = amounts[amounts.length - 1];
  if (amounts.length !== path.length || amounts[0] !== amount || expected <= 0n) {
    throw new Error('Invalid Router02 quote');
  }
  return expected;
}

async function metadata(rpc: WalletRpc, token: Address, native: boolean) {
  if (native) return { token, symbol: 'ETH', decimals: 18 };
  const [symbol, decimals] = await Promise.all([
    call(rpc, token, encodeFunctionData({ abi: tokenAbi, functionName: 'symbol' })),
    call(rpc, token, encodeFunctionData({ abi: tokenAbi, functionName: 'decimals' })),
  ]);
  const label = decodeFunctionResult({ abi: tokenAbi, functionName: 'symbol', data: symbol });
  return {
    token,
    symbol: /^[A-Za-z0-9 ._-]{1,24}$/.test(label) ? label : token,
    decimals: decodeFunctionResult({ abi: tokenAbi, functionName: 'decimals', data: decimals }),
  };
}

export function createAnalyzer(rpc: WalletRpc): LossCapAnalyzer {
  return {
    async analyze(input) {
      const swap = decodeSwap(input);
      if (!swap) return { supported: false, reason: 'unsupported' };
      try {
        const network = await rpc({ method: 'eth_chainId' });
        if (typeof network !== 'string' || BigInt(network) !== BigInt(input.chainId)) {
          throw new Error('Wallet network mismatch');
        }
        const { path, amountIn, min } = swap;
        const [expected, tokenIn, tokenOut] = await Promise.all([
          quote(rpc, amountIn, path),
          metadata(rpc, path[0], swap.nativeIn),
          metadata(rpc, path[path.length - 1], swap.nativeOut),
        ]);
        const { loss, inputEquivalent, ratioBps } = calculateLoss(amountIn, expected, min);
        return {
          supported: true, method: swap.method, path: [...path], recipient: swap.recipient,
          amountIn: { ...tokenIn, raw: String(amountIn) },
          amountOutMin: { ...tokenOut, raw: String(min) },
          amountOutExpected: { ...tokenOut, raw: String(expected) },
          lossCap: { ...tokenOut, raw: String(loss) },
          lossCapInInputToken: { ...tokenIn, raw: String(inputEquivalent) },
          lossRatioBps: ratioBps,
        };
      } catch {
        return { supported: false, reason: 'quote-unavailable' };
      }
    },
  };
}
