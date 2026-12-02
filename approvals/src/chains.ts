// Chains the audit supports. Default endpoints are public and need no key:
// - rpcUrl answers eth_call, eth_getCode and eth_getBlockByNumber at recent blocks.
// - logRpcUrl is used only by the RPC log fallback. It must accept eth_getLogs without an address filter,
//   which most public endpoints refuse; the ones below did on 2026-12-02 (drpc free: 100-block ranges;
//   bsc.drpc.org capped at 25 and bloXroute took ~25 s per 5000 blocks, so BSC uses thirdweb: 1000-block ranges).
// The rpcUrl option replaces both. Without an Etherscan key and without fromBlock, the RPC log scan covers
// only the last rpcLookbackBlocks blocks (about 100 requests on logRpcUrl).

export type ChainName = "ethereum" | "base" | "arbitrum" | "optimism" | "polygon" | "bsc";

export interface ChainInfo {
  name: ChainName;
  chainId: number;
  rpcUrl: string;
  logRpcUrl: string;
  /** Widest eth_getLogs span the RPC fallback tries on logRpcUrl. It halves on errors. */
  logChunkSize: number;
  /** Default RPC log window when no fromBlock is given. */
  rpcLookbackBlocks: number;
}

export const CHAINS: Record<ChainName, ChainInfo> = {
  ethereum: { name: "ethereum", chainId: 1, rpcUrl: "https://ethereum-rpc.publicnode.com", logRpcUrl: "https://eth.drpc.org", logChunkSize: 100, rpcLookbackBlocks: 10_000 },
  base: { name: "base", chainId: 8453, rpcUrl: "https://base-rpc.publicnode.com", logRpcUrl: "https://base.drpc.org", logChunkSize: 100, rpcLookbackBlocks: 10_000 },
  arbitrum: { name: "arbitrum", chainId: 42161, rpcUrl: "https://arb1.arbitrum.io/rpc", logRpcUrl: "https://arb1.arbitrum.io/rpc", logChunkSize: 10_000, rpcLookbackBlocks: 1_000_000 },
  optimism: { name: "optimism", chainId: 10, rpcUrl: "https://mainnet.optimism.io", logRpcUrl: "https://mainnet.optimism.io", logChunkSize: 10_000, rpcLookbackBlocks: 1_000_000 },
  polygon: { name: "polygon", chainId: 137, rpcUrl: "https://polygon-bor-rpc.publicnode.com", logRpcUrl: "https://polygon.drpc.org", logChunkSize: 100, rpcLookbackBlocks: 10_000 },
  bsc: { name: "bsc", chainId: 56, rpcUrl: "https://bsc-rpc.publicnode.com", logRpcUrl: "https://56.rpc.thirdweb.com", logChunkSize: 1_000, rpcLookbackBlocks: 100_000 },
};

export const CHAIN_NAMES = Object.keys(CHAINS) as ChainName[];

export function isChainName(s: string): s is ChainName {
  return (CHAIN_NAMES as string[]).includes(s);
}

/** Multicall3, same address on all six chains. */
export const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11" as const;
