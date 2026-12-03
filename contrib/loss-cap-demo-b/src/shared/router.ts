import { decodeFunctionData, parseAbi } from 'viem';
import type { AnalyzeSwapInput } from './types';

export const ROUTER = '0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D';
export const WETH = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2';
export const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
export const FORK_CHAIN_ID = 31337;
export const WARNING_BPS = 100;

export const swapAbi = parseAbi([
  'function swapExactTokensForTokens(uint256,uint256,address[],address,uint256) returns (uint256[])',
  'function swapExactTokensForETH(uint256,uint256,address[],address,uint256) returns (uint256[])',
  'function swapExactETHForTokens(uint256,address[],address,uint256) payable returns (uint256[])',
  'function swapExactTokensForTokensSupportingFeeOnTransferTokens(uint256,uint256,address[],address,uint256)',
  'function swapExactTokensForETHSupportingFeeOnTransferTokens(uint256,uint256,address[],address,uint256)',
  'function swapExactETHForTokensSupportingFeeOnTransferTokens(uint256,address[],address,uint256) payable',
]);
export const quoteAbi = parseAbi([
  'function getAmountsOut(uint256,address[]) view returns (uint256[])',
]);
export const tokenAbi = parseAbi([
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
  'function allowance(address,address) view returns (uint256)',
  'function approve(address,uint256) returns (bool)',
]);

export function decodeSwap(input: AnalyzeSwapInput) {
  if ((input.chainId !== 1 && input.chainId !== FORK_CHAIN_ID)
      || input.router.toLowerCase() !== ROUTER.toLowerCase()) return null;
  try {
    const { functionName: method, args } = decodeFunctionData({ abi: swapAbi, data: input.calldata });
    const value = BigInt(input.value);
    const nativeIn = args.length === 4;
    const nativeOut = method.startsWith('swapExactTokensForETH');
    const [min, path, recipient] = nativeIn ? args : [args[1], args[2], args[3]];
    const amountIn = nativeIn ? value : args[0];
    if (amountIn <= 0n || (!nativeIn && value !== 0n) || path.length < 2
        || (nativeIn && path[0].toLowerCase() !== WETH.toLowerCase())
        || (nativeOut && path[path.length - 1].toLowerCase() !== WETH.toLowerCase())) return null;
    return { method, amountIn, min, path, recipient, nativeIn, nativeOut };
  } catch {
    return null;
  }
}
