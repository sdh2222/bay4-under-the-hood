import type { OnTransactionHandler } from '@metamask/snaps-sdk';
// readSwapInsight is not re-exported from the package root, so import the module directly.
import {
  isPriceableUniversalSwap,
  readSwapInsightResult,
  swapScope,
  type EthCall,
} from '@bay4/losscap/src/insight';
import { chainFromCaip2 } from '@bay4/losscap';

import {
  insightResponse,
  readFailedResponse,
  universalUnsupportedResponse,
  unsupportedChainResponse,
  wrongNetworkResponse,
} from './panel';

/**
 * One eth_call through the wallet's own provider; the snap has no network permission.
 * It carries the signer as `from`: some V4 hooks look at who is swapping and revert inside
 * V4Quoter when the caller is address(0) (68 of 97 such failures in the 2026-12-02 sample).
 */
const ethCallFrom =
  (from: string | undefined): EthCall =>
  async (to, data) =>
    (await ethereum.request({
      method: 'eth_call',
      params: [from ? { from, to, data } : { to, data }, 'latest'],
    })) as `0x${string}`;

/** The wallet sends value as a hex string; losscap wants a bigint. */
function toBigInt(hex: unknown): bigint {
  if (typeof hex !== 'string' || hex === '' || hex === '0x') return 0n;
  try {
    return BigInt(hex);
  } catch {
    return 0n;
  }
}

/**
 * A Snap has its own selected network, which need not be the one the transaction is on.
 * Point it at the transaction's chain before any eth_call: QuoterV2 sits at the same
 * address on Ethereum, Arbitrum, Optimism and Polygon, so a read on the wrong chain
 * would not fail, it would quietly return another chain's numbers.
 */
async function onChain(chainId: number): Promise<boolean> {
  const current = async () => BigInt((await ethereum.request({ method: 'eth_chainId' })) as string);
  try {
    if ((await current()) === BigInt(chainId)) return true;
    await ethereum.request({
      method: 'wallet_switchEthereumChain',
      params: [{ chainId: `0x${chainId.toString(16)}` }],
    });
    return (await current()) === BigInt(chainId);
  } catch {
    return false;
  }
}

export const onTransaction: OnTransactionHandler = async ({ transaction, chainId }) => {
  const chain = chainFromCaip2(chainId);
  if (!chain) return unsupportedChainResponse(chainId);

  const tx = {
    to: transaction.to,
    data: typeof transaction.data === 'string' ? (transaction.data as `0x${string}`) : undefined,
    value: toBigInt(transaction.value),
    from: typeof transaction.from === 'string' ? transaction.from : undefined,
  };
  const scope = swapScope(tx, chain.chainId);
  if (scope === null) return insightResponse(null);
  if (
    scope === 'universal-router-unsupported' ||
    (scope === 'universal-router' && !(await isPriceableUniversalSwap(tx, chain.chainId)))
  ) {
    return universalUnsupportedResponse();
  }

  if (!(await onChain(chain.chainId))) return wrongNetworkResponse(chain.name);
  // In scope: a null here means the chain reads failed, not that the tx is out of scope.
  const result = await readSwapInsightResult(tx, ethCallFrom(tx.from), chain.chainId).catch(
    () => ({ insight: null, failure: 'read-failed' }) as const,
  );
  return result.insight ? insightResponse(result.insight) : readFailedResponse(result.failure);
};
