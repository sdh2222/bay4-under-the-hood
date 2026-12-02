import { getAddress, getCreate2Address, encodePacked, keccak256, type Address, type Hex } from "viem";

/** Universal Router releases. All of them use the same command bytes for the commands we read. */
export type UrVersion = "1.2" | "2.0" | "2.1.1" | "2.1.2" | "2.2.0";

export type ChainConfig = {
  chainId: number;
  /** CAIP-2 id, as MetaMask passes it to onTransaction. */
  caip2: string;
  name: string;
  /** Symbol of the gas token, shown when a swap pays in or pays out the native coin. */
  nativeSymbol: string;
  /** WETH9 (WPOL on Polygon): the wrapped native token V2 and V3 pools trade. */
  wrappedNative: Address;
  /** Uniswap V2 Router02, used for direct Router02 swaps and to quote V2 hops. */
  v2Router: Address;
  v2Factory: Address;
  /** keccak256 of the V2 pair creation code: with the factory it gives every pair's address. */
  v2PairInitCodeHash: Hex;
  /** Uniswap V3 QuoterV2, used to quote V3 paths through eth_call. */
  quoterV2: Address;
  v3Factory: Address;
  /** Uniswap V4 PoolManager (the singleton every V4 pool lives in). */
  v4PoolManager: Address;
  /** Uniswap V4 V4Quoter, used to quote V4 pools and paths through eth_call. */
  v4Quoter: Address;
  /** Every deployed Universal Router this tool reads, by release. */
  universalRouters: Partial<Record<UrVersion, Address>>;
};

/**
 * Addresses come from Uniswap's own sources and were checked on chain on 2026-12-02:
 * - Universal Router: Uniswap/universal-router deploy-addresses/<chain>.json, plus the
 *   2.2.0 entries in Uniswap/sdks universal-router-sdk src/utils/constants.ts.
 * - V2 Router02 and factory: Uniswap docs content/protocols/v2/deployments.mdx.
 * - QuoterV2, V3 factory, WETH: Uniswap docs content/protocols/v3/deployments/v3-<chain>-deployments.mdx.
 * - V4 PoolManager and V4Quoter: Uniswap docs content/protocols/v4/deployments.mdx. V4Quoter.poolManager()
 *   returns the PoolManager listed here, and each 2.x Universal Router's runtime code embeds it.
 * Each address has code (`cast code`), Router02.factory()/WETH() and QuoterV2.factory()/WETH9()
 * return the factory and WETH listed here, and those match the Universal Router deploy
 * parameters (script/deployParameters/Deploy<Chain>.s.sol), which also give the pair init code hash.
 * The runtime code of every Universal Router listed (older releases included) embeds this
 * chain's V2 factory, V3 factory, wrapped native token and pair init code hash.
 */
const V2_PAIR_INIT_CODE_HASH: Hex = "0x96e8ac4277198ff8b6f785478aa9a39f403cb768dd02cbee326c3e7da348845f";
export const CHAINS: Record<number, ChainConfig> = {
  1: {
    chainId: 1,
    caip2: "eip155:1",
    name: "Ethereum",
    nativeSymbol: "ETH",
    wrappedNative: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
    v2Router: "0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D",
    v2Factory: "0x5C69bEe701ef814a2B6a3EDD4B1652CB9cc5aA6f",
    v2PairInitCodeHash: V2_PAIR_INIT_CODE_HASH,
    quoterV2: "0x61fFE014bA17989E743c5F6cB21bF9697530B21e",
    v3Factory: "0x1F98431c8aD98523631AE4a59f267346ea31F984",
    v4PoolManager: "0x000000000004444c5dc75cB358380D2e3dE08A90",
    v4Quoter: "0x99bd42B2B22e531f283b7F8a86dFf631EB16A9D1",
    universalRouters: {
      "1.2": "0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD",
      "2.0": "0x66a9893cC07D91D95644AEDD05D03f95e1dBA8Af",
      "2.1.1": "0x4C82D1fBFe28C977cBB58D8C7FF8FCF9F70a2cCA",
      "2.1.2": "0x23617e59A5925b2A4Bf75d73ff6711cD0b29De85",
      "2.2.0": "0xab863E752Bf67D8DCDD929EaAe9Be9dc83Fb3BbB",
    },
  },
  8453: {
    chainId: 8453,
    caip2: "eip155:8453",
    name: "Base",
    nativeSymbol: "ETH",
    wrappedNative: "0x4200000000000000000000000000000000000006",
    v2Router: "0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24",
    v2Factory: "0x8909Dc15e40173Ff4699343b6eB8132c65e18eC6",
    v2PairInitCodeHash: V2_PAIR_INIT_CODE_HASH,
    quoterV2: "0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a",
    v3Factory: "0x33128a8fC17869897dcE68Ed026d694621f6FDfD",
    v4PoolManager: "0x498581fF718922c3f8e6A244956aF099B2652b2b",
    v4Quoter: "0xE1A6C5803e3c44368b171BD680c7D32dfc92CA47",
    universalRouters: {
      "1.2": "0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD",
      "2.0": "0x6fF5693b99212Da76ad316178A184AB56D299b43",
      "2.1.1": "0xFdf682F51FE81Aa4898F0AE2163d8A55c127fbC7",
      "2.1.2": "0xd6145b2D3F379919E8CdEda7B97e37c4b2Ca9c40",
      "2.2.0": "0xBE2257d1aAfBE6B73F67A9ac971C2F0B344Bb3c5",
    },
  },
  42161: {
    chainId: 42161,
    caip2: "eip155:42161",
    name: "Arbitrum",
    nativeSymbol: "ETH",
    wrappedNative: "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1",
    v2Router: "0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24",
    v2Factory: "0xf1D7CC64Fb4452F05c498126312eBE29f30Fbcf9",
    v2PairInitCodeHash: V2_PAIR_INIT_CODE_HASH,
    quoterV2: "0x61fFE014bA17989E743c5F6cB21bF9697530B21e",
    v3Factory: "0x1F98431c8aD98523631AE4a59f267346ea31F984",
    v4PoolManager: "0x360E68faCcca8cA495c1B759Fd9EEe466db9FB32",
    v4Quoter: "0x8928074CA1b241D8Ec02815881c1Af11E8bC5219",
    universalRouters: {
      "1.2": "0x5E325eDA8064b456f4781070C0738d849c824258",
      "2.0": "0xA51afAFe0263b40EdaEf0Df8781eA9aa03E381a3",
      "2.1.1": "0x8B844f885672f333Bc0042cB669255f93a4C1E6b",
      "2.1.2": "0x2d01411773c8C24805306E89A41F7855C3c4Fe65",
    },
  },
  10: {
    chainId: 10,
    caip2: "eip155:10",
    name: "Optimism",
    nativeSymbol: "ETH",
    wrappedNative: "0x4200000000000000000000000000000000000006",
    v2Router: "0x4A7b5Da61326A6379179b40d00F57E5bbDC962c2",
    v2Factory: "0x0c3c1c532F1e39EdF36BE9Fe0bE1410313E074Bf",
    v2PairInitCodeHash: V2_PAIR_INIT_CODE_HASH,
    quoterV2: "0x61fFE014bA17989E743c5F6cB21bF9697530B21e",
    v3Factory: "0x1F98431c8aD98523631AE4a59f267346ea31F984",
    v4PoolManager: "0x9a13F98Cb987694C9F086b1F5eB990EeA8264Ec3",
    v4Quoter: "0xd673F731EDFe5AaF1bDa7FD43D13Bbb5150B87Ca",
    universalRouters: {
      "1.2": "0xCb1355ff08Ab38bBCE60111F1bb2B784bE25D7e8",
      "2.0": "0x851116D9223fabED8E56C0E6b8Ad0c31d98B3507",
      "2.1.1": "0x8B844f885672f333Bc0042cB669255f93a4C1E6b",
      "2.1.2": "0xC09255D86DB563cBc11C2fCf4a0C512e160111B4",
    },
  },
  137: {
    chainId: 137,
    caip2: "eip155:137",
    name: "Polygon",
    nativeSymbol: "POL",
    wrappedNative: "0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270",
    v2Router: "0xedf6066a2b290C185783862C7F4776A2C8077AD1",
    v2Factory: "0x9e5A52f57b3038F1B8EeE45F28b3C1967e22799C",
    v2PairInitCodeHash: V2_PAIR_INIT_CODE_HASH,
    quoterV2: "0x61fFE014bA17989E743c5F6cB21bF9697530B21e",
    v3Factory: "0x1F98431c8aD98523631AE4a59f267346ea31F984",
    v4PoolManager: "0x67366782805870060151383F4BbFF9daB53e5cD6",
    v4Quoter: "0x31AB0Dea31FC0ad5A54F03cD59C896eCD067447B",
    universalRouters: {
      "1.2": "0xec7BE89e9d109e7e3Fec59c222CF297125FEFda2",
      "2.0": "0x1095692A6237d83C6a72F3F5eFEdb9A670C49223",
      "2.1.1": "0x8B844f885672f333Bc0042cB669255f93a4C1E6b",
      "2.1.2": "0xDc264714F68d84CF29BC605589405E78bDBE7C9f",
    },
  },
};

/** In the order the panel lists them (object keys would sort numerically). */
export const SUPPORTED_CHAIN_IDS = [1, 8453, 42161, 10, 137];

export function getChain(chainId: number): ChainConfig | null {
  return CHAINS[chainId] ?? null;
}

/** "eip155:8453" -> the Base config; anything else (another namespace, an unknown chain) -> null. */
export function chainFromCaip2(caip2: string | undefined | null): ChainConfig | null {
  if (typeof caip2 !== "string") return null;
  const match = /^eip155:(\d+)$/u.exec(caip2);
  return match ? getChain(Number(match[1])) : null;
}

/** The Universal Router release at `to` on this chain, or null when `to` is not one of them. */
export function universalRouterVersion(chainId: number, to: string): UrVersion | null {
  const chain = getChain(chainId);
  if (!chain) return null;
  let target: Address;
  try {
    target = getAddress(to);
  } catch {
    return null;
  }
  for (const [version, address] of Object.entries(chain.universalRouters)) {
    if (address && getAddress(address) === target) return version as UrVersion;
  }
  return null;
}

/** UniswapV2Library.pairFor: the CREATE2 address of the tokenA/tokenB pair on this chain. */
export function v2PairAddress(chain: ChainConfig, tokenA: Address, tokenB: Address): Address {
  const [token0, token1] =
    tokenA.toLowerCase() < tokenB.toLowerCase() ? [tokenA, tokenB] : [tokenB, tokenA];
  return getCreate2Address({
    from: chain.v2Factory,
    salt: keccak256(encodePacked(["address", "address"], [token0, token1])),
    bytecodeHash: chain.v2PairInitCodeHash,
  });
}
