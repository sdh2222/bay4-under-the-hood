// Multichain signer requirements of graded DVN operators.
// For every chain where an operator runs a DVN contract, read quorum() and signerSize() and, where Nodit's
// indexed event search serves the chain, the UpdateSigner / UpdateQuorum history. Read-only: eth_chainId,
// eth_call, eth_getBlockByNumber and Nodit searchEvents. Nothing here signs or sends a transaction.

import { decodeAbiParameters, decodeFunctionResult, encodeFunctionData, parseAbi, type Hex } from "viem";
import type { ChainInfo, Registry } from "@bay4/lzcheck";
import { RpcClient, type RpcLog } from "./rpc.js";

/** MultiSig.quorum() */
export const QUORUM_SELECTOR = "0x1703a018" as Hex;
/** MultiSig.signerSize() */
export const SIGNER_SIZE_SELECTOR = "0xfd62e750" as Hex;
/** MultiSig.getSigners(); reverts with empty data on the older DVN build */
export const GET_SIGNERS_SELECTOR = "0x94cf795e" as Hex;
/** MultiSig.signers(address) / compatibility wrapper on both builds */
export const SIGNERS_SELECTOR = "0x736c0d5b" as Hex;
/** Multicall3, same address on most EVM chains */
export const MULTICALL3 = "0xca11bde05977b3631167028862be2a173976ca11" as Hex;
/** UpdateSigner(address,bool), no indexed fields */
export const UPDATE_SIGNER_TOPIC0 = "0x863d338cad74814b108a06288ad5e0e80d56495e0332238b1d2cdcfa0ca8e5ce" as Hex;
/** UpdateQuorum(uint64), no indexed fields */
export const UPDATE_QUORUM_TOPIC0 = "0xb600f3cf7f38a4b49bb0c75f722ef69f7e3e39ef3bb4aa8207fd86e724a23249" as Hex;

export const HOME_EID = 30101;

export interface Deployment {
  id: string;
  label: string;
  eid: number;
  chain: string;
  chainName: string;
  chainId: number;
  address: Hex;
}

export type ReadStatus = "ok" | "not_multisig" | "no_code" | "unreadable";

export interface SignerEvent {
  kind: "signer" | "quorum";
  block: number;
  time: string | null;
  tx: Hex;
  /** signer: the address; quorum: null */
  signer: Hex | null;
  /** signer: added (true) or removed (false); quorum: null */
  active: boolean | null;
  /** quorum: the new value; signer: null */
  quorum: number | null;
}

export interface DeploymentRead extends Deployment {
  status: ReadStatus;
  quorum: number | null;
  signers: number | null;
  why: string | null;
  /** RPC host the value was read from */
  rpc?: string;
  /** null: history not read on this chain (no indexed event source for it) */
  history: SignerEvent[] | null;
  /** why history is null when a source was tried */
  historyWhy?: string;
  /** getSigners() result; null on the older build where it reverts */
  signerList?: Hex[] | null;
  /** current signers known from getSigners() or signers(addr) checks of candidate addresses */
  signerSet?: Hex[];
  /** signerSet holds every signer (its size equals signerSize()) */
  signerSetComplete?: boolean;
  block: number | null;
}

/**
 * Deployments of the given operator ids on ACTIVE EVM chains that have a chainId.
 * Deprecated DVN entries are left out: LayerZero marks them as replaced, and apps should not pick them.
 */
export function deploymentsFor(reg: Registry, ids: string[]): Deployment[] {
  const chains = new Map<string, ChainInfo>(reg.chains.map((c) => [String(c.eid), c]));
  const out: Deployment[] = [];
  for (const [eid, entries] of Object.entries(reg.dvns)) {
    const c = chains.get(eid);
    if (!c || c.type !== "evm" || c.status !== "ACTIVE" || c.chainId === null) continue;
    for (const [address, e] of Object.entries(entries)) {
      if (!ids.includes(e.id) || e.deprecated) continue;
      out.push({
        id: e.id,
        label: reg.grades[e.id]?.label ?? e.name,
        eid: c.eid,
        chain: c.key,
        chainName: c.name,
        chainId: c.chainId,
        address: address.toLowerCase() as Hex,
      });
    }
  }
  return out.sort((a, b) => a.id.localeCompare(b.id) || a.eid - b.eid || a.address.localeCompare(b.address));
}

/** A uint256 return value; null when the call returned no data. */
export function decodeUint(ret: Hex): number | null {
  if (!ret || ret === "0x") return null;
  const v = BigInt(ret.length > 66 ? ret.slice(0, 66) : ret);
  return v > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(v);
}

const word = (data: Hex, i: number) => ("0x" + data.slice(2 + 64 * i, 2 + 64 * (i + 1))) as Hex;

export function decodeSignerLog(l: RpcLog): SignerEvent {
  const block = Number(BigInt(l.blockNumber));
  const time = l.blockTimestamp ? new Date(Number(BigInt(l.blockTimestamp)) * 1000).toISOString().replace(".000Z", "Z") : null;
  if (l.topics[0]?.toLowerCase() === UPDATE_QUORUM_TOPIC0) {
    return { kind: "quorum", block, time, tx: l.transactionHash, signer: null, active: null, quorum: decodeUint(word(l.data, 0)) };
  }
  const signer = ("0x" + word(l.data, 0).slice(26)).toLowerCase() as Hex;
  return { kind: "signer", block, time, tx: l.transactionHash, signer, active: BigInt(word(l.data, 1)) !== 0n, quorum: null };
}

export function decodeAddressArray(ret: Hex): Hex[] {
  const [list] = decodeAbiParameters([{ type: "address[]" }], ret);
  return (list as string[]).map((a) => a.toLowerCase() as Hex);
}

const MC_ABI = parseAbi([
  "function aggregate3((address target, bool allowFailure, bytes callData)[] calls) payable returns ((bool success, bytes returnData)[])",
]);

/**
 * signers(addr) for many (contract, address) pairs, through Multicall3 in batches.
 * true / false per pair; null when the check failed for that pair.
 */
export async function checkSigners(client: RpcClient, block: number, pairs: { contract: Hex; signer: Hex }[], batch = 150): Promise<(boolean | null)[]> {
  const out: (boolean | null)[] = new Array(pairs.length).fill(null);
  for (let i = 0; i < pairs.length; i += batch) {
    const part = pairs.slice(i, i + batch);
    const data = encodeFunctionData({
      abi: MC_ABI,
      functionName: "aggregate3",
      args: [part.map((p) => ({ target: p.contract, allowFailure: true, callData: (SIGNERS_SELECTOR + p.signer.slice(2).padStart(64, "0")) as Hex }))],
    });
    let ret: Hex;
    try {
      ret = await client.call(MULTICALL3, data, block);
    } catch {
      continue;
    }
    if (!ret || ret === "0x") continue; // no Multicall3 on this chain
    const res = decodeFunctionResult({ abi: MC_ABI, functionName: "aggregate3", data: ret }) as readonly { success: boolean; returnData: Hex }[];
    res.forEach((r, j) => {
      if (r.success && r.returnData.length >= 66) out[i + j] = BigInt(r.returnData.slice(0, 66)) !== 0n;
    });
  }
  return out;
}

/** Addresses that may be signers: getSigners() results and every address an UpdateSigner event added. */
export function signerCandidates(rows: DeploymentRead[]): Hex[] {
  const set = new Set<string>();
  for (const r of rows) {
    for (const a of r.signerList ?? []) set.add(a.toLowerCase());
    for (const e of r.history ?? []) if (e.kind === "signer" && e.active && e.signer) set.add(e.signer.toLowerCase());
  }
  return [...set].sort() as Hex[];
}

/** A revert means the function does not exist on this build; anything else is an RPC problem. */
const isRevert = (msg: string) => /revert/i.test(msg);

export async function readDeployment(
  client: RpcClient,
  d: Deployment,
  block: number,
  opts: { history: HistorySource | null },
): Promise<DeploymentRead> {
  const base = { ...d, quorum: null, signers: null, why: null, history: null, block } as DeploymentRead;
  let quorum: number | null;
  try {
    quorum = decodeUint(await client.call(d.address, QUORUM_SELECTOR, block));
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (isRevert(msg)) return { ...base, status: "not_multisig", why: "quorum() reverts: not a MultiSig DVN" };
    return { ...base, status: "unreadable", why: brief(msg) };
  }
  if (quorum === null) {
    // empty return: either no code at this address or a fallback that returns nothing
    const code = await client.request<Hex>("eth_getCode", [d.address, "0x" + block.toString(16)]).catch(() => null);
    if (code === "0x") return { ...base, status: "no_code", why: "no contract at this address" };
    return { ...base, status: "not_multisig", why: "quorum() returns no data" };
  }
  let signers: number | null = null;
  try {
    signers = decodeUint(await client.call(d.address, SIGNER_SIZE_SELECTOR, block));
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!isRevert(msg)) return { ...base, status: "unreadable", quorum, why: brief(msg) };
  }
  let signerList: Hex[] | null = null;
  try {
    const ret = await client.call(d.address, GET_SIGNERS_SELECTOR, block);
    if (ret && ret !== "0x") signerList = decodeAddressArray(ret);
  } catch {
    signerList = null;
  }
  let history: SignerEvent[] | null = null;
  let historyWhy: string | null = null;
  if (opts.history) {
    try {
      const logs = await opts.history(d.address, block);
      for (const l of logs) {
        if (!l.blockTimestamp) {
          const t = await client.blockTimestamp(Number(BigInt(l.blockNumber))).catch(() => null);
          if (t !== null) l.blockTimestamp = ("0x" + t.toString(16)) as Hex;
        }
      }
      history = logs.map(decodeSignerLog).sort((a, b) => a.block - b.block);
    } catch (e) {
      history = null;
      historyWhy = brief(e instanceof Error ? e.message : String(e));
    }
  }
  return { ...base, status: "ok", quorum, signers, history, signerList, ...(historyWhy ? { historyWhy } : {}) };
}

/** All UpdateSigner/UpdateQuorum logs of one DVN contract. `toBlock` is the block the state was read at; later events are dropped. */
export type HistorySource = (address: Hex, toBlock: number) => Promise<RpcLog[]>;

const SIGNER_EVENTS_ABI = [
  { anonymous: false, type: "event", name: "UpdateSigner", inputs: [{ indexed: false, name: "_signer", type: "address" }, { indexed: false, name: "_active", type: "bool" }] },
  { anonymous: false, type: "event", name: "UpdateQuorum", inputs: [{ indexed: false, name: "_quorum", type: "uint64" }] },
];

/** Nodit Web3 Data API networks by chainId ({protocol}/{network}). Unsupported ones answer with an error. */
export const NODIT_DATA_NETWORKS: Record<number, string> = {
  1: "ethereum/mainnet",
  10: "optimism/mainnet",
  56: "bnb/mainnet",
  137: "polygon/mainnet",
  8217: "kaia/mainnet",
  8453: "base/mainnet",
  42161: "arbitrum/mainnet",
  43114: "avalanche/mainnet",
};

type NoditEvent = { blockNumber: number; transactionHash: Hex; transactionIndex: number; logIndex: number; data: Hex; topics: Hex[]; removed?: boolean };

/**
 * Nodit searchEvents (indexed, no block-range cap), paged. The RPC plan caps eth_getLogs at 1,000 blocks,
 * which is too narrow for a contract's whole history.
 */
// Nodit's Data API rate-limits bursts: every call goes through one queue, spaced apart.
let noditQueue: Promise<unknown> = Promise.resolve();
const noditSerial = <T>(fn: () => Promise<T>): Promise<T> => {
  const run = noditQueue.then(fn, fn);
  noditQueue = run.then(() => sleep(250), () => sleep(250));
  return run;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function noditHistory(key: string, network: string, fetchImpl: typeof fetch = fetch, retries = 4): HistorySource {
  const call = async (body: string) => {
    let last = "";
    for (let attempt = 0; attempt <= retries; attempt++) {
      const res = await noditSerial(() =>
        fetchImpl(`https://web3.nodit.io/v1/${network}/blockchain/searchEvents`, {
          method: "POST",
          headers: { "X-API-KEY": key, "content-type": "application/json", accept: "application/json" },
          body,
          signal: AbortSignal.timeout(40_000),
        }),
      );
      const json = (await res.json().catch(() => ({}))) as { items?: NoditEvent[]; code?: string; message?: string };
      if (res.ok && Array.isArray(json.items)) return json.items;
      last = `${json.code ?? res.status} ${json.message ?? ""}`.trim();
      // 429 and 5xx are worth retrying; a parameter or network error is not
      if (res.status !== 429 && res.status < 500) break;
      if (attempt < retries) await sleep(1000 * 2 ** attempt);
    }
    throw new Error(`Nodit searchEvents ${network}: ${last}`);
  };
  return async (address, toBlock) => {
    const out: RpcLog[] = [];
    for (let page = 1; page <= 50; page++) {
      const items = await call(
        JSON.stringify({ contractAddress: address, eventNames: ["UpdateSigner", "UpdateQuorum"], abi: SIGNER_EVENTS_ABI, fromBlock: 1, toBlock: "latest", page, rpp: 100 }),
      );
      const body = { items };
      for (const e of body.items) {
        // the index trails the head by a few blocks, so the query runs to "latest" and is cut here
        if (e.removed || e.blockNumber > toBlock) continue;
        out.push({
          address,
          topics: e.topics,
          data: e.data,
          blockNumber: ("0x" + e.blockNumber.toString(16)) as Hex,
          transactionHash: e.transactionHash,
          transactionIndex: ("0x" + e.transactionIndex.toString(16)) as Hex,
          logIndex: ("0x" + e.logIndex.toString(16)) as Hex,
        });
      }
      if (body.items.length < 100) break;
    }
    return out;
  };
}

const brief = (s: string) => s.replace(/\s+/g, " ").replace(/https?:\/\/\S+/g, "<rpc>").slice(0, 160);

// ---------------------------------------------------------------- summary

export interface OperatorSummary {
  id: string;
  label: string;
  deployments: number;
  read: number;
  notMultisig: number;
  unreadable: number;
  /** quorum value -> chains */
  quorumDist: Record<string, number>;
  minQuorum: number | null;
  /** chains whose DVN accepts one signature */
  singleSig: { chain: string; eid: number; address: Hex; quorum: number; signers: number | null }[];
  /** the operator's DVN contracts on Ethereum (some operators run two per chain) */
  home: { quorums: number[]; contracts: { address: Hex; quorum: number; signers: number | null }[] } | null;
  /** chains with a DVN contract whose quorum matches none of the operator's Ethereum DVN contracts */
  differsFromHome: { chain: string; eid: number; address: Hex; quorum: number; signers: number | null }[];
  history: {
    chainsRead: number;
    signerChanges: number;
    quorumChanges: number;
    /** most recent UpdateSigner/UpdateQuorum across chains */
    last: { chain: string; kind: SignerEvent["kind"]; time: string | null; tx: Hex } | null;
  };
}

export function summarize(id: string, label: string, rows: DeploymentRead[]): OperatorSummary {
  const mine = rows.filter((r) => r.id === id);
  const ok = mine.filter((r) => r.status === "ok" && r.quorum !== null);
  const quorumDist: Record<string, number> = {};
  for (const r of ok) quorumDist[String(r.quorum)] = (quorumDist[String(r.quorum)] ?? 0) + 1;
  const homeRows = ok.filter((r) => r.eid === HOME_EID);
  const homeQuorums = [...new Set(homeRows.map((r) => r.quorum as number))].sort((a, b) => a - b);
  const home = homeRows.length ? { quorums: homeQuorums, contracts: homeRows.map((r) => ({ address: r.address, quorum: r.quorum as number, signers: r.signers })) } : null;
  const brief = (r: DeploymentRead) => ({ chain: r.chain, eid: r.eid, address: r.address, quorum: r.quorum as number, signers: r.signers });
  const withHistory = ok.filter((r) => r.history !== null);
  let last: OperatorSummary["history"]["last"] = null;
  let lastKey = -1;
  for (const r of withHistory) {
    for (const ev of r.history!) {
      const t = ev.time ? Date.parse(ev.time) : -1;
      if (t > lastKey) {
        lastKey = t;
        last = { chain: r.chain, kind: ev.kind, time: ev.time, tx: ev.tx };
      }
    }
  }
  return {
    id,
    label,
    deployments: mine.length,
    read: ok.length,
    notMultisig: mine.filter((r) => r.status === "not_multisig" || r.status === "no_code").length,
    unreadable: mine.filter((r) => r.status === "unreadable").length,
    quorumDist,
    minQuorum: ok.length ? Math.min(...ok.map((r) => r.quorum as number)) : null,
    singleSig: ok.filter((r) => (r.quorum as number) <= 1).map(brief),
    home,
    differsFromHome: home ? ok.filter((r) => r.eid !== HOME_EID && !homeQuorums.includes(r.quorum as number)).map(brief) : [],
    history: {
      chainsRead: withHistory.length,
      signerChanges: withHistory.reduce((n, r) => n + r.history!.filter((e) => e.kind === "signer").length, 0),
      quorumChanges: withHistory.reduce((n, r) => n + r.history!.filter((e) => e.kind === "quorum").length, 0),
      last,
    },
  };
}

// ---------------------------------------------------------------- key reuse

export interface KeyUse {
  address: Hex;
  /** chains where this address is a current signer of the operator's DVN */
  chains: string[];
}

export interface OperatorKeys {
  id: string;
  /** contracts whose signer set is fully known */
  completeContracts: number;
  okContracts: number;
  /** distinct current signer addresses found */
  keys: number;
  /** most chains any single key signs on */
  maxChains: number;
  perKey: KeyUse[];
}

export function operatorKeys(id: string, rows: DeploymentRead[]): OperatorKeys {
  const mine = rows.filter((r) => r.id === id && r.status === "ok");
  const by = new Map<string, Set<string>>();
  for (const r of mine) for (const a of r.signerSet ?? []) by.set(a, (by.get(a) ?? new Set()).add(r.chainName));
  const perKey = [...by.entries()].map(([address, c]) => ({ address: address as Hex, chains: [...c].sort() })).sort((a, b) => b.chains.length - a.chains.length || a.address.localeCompare(b.address));
  return {
    id,
    completeContracts: mine.filter((r) => r.signerSetComplete).length,
    okContracts: mine.length,
    keys: perKey.length,
    maxChains: perKey[0]?.chains.length ?? 0,
    perKey,
  };
}

/** Addresses that sign for more than one operator. */
export function sharedKeys(rows: DeploymentRead[]): { address: Hex; operators: string[]; chains: number }[] {
  const by = new Map<string, { ops: Set<string>; chains: Set<string> }>();
  for (const r of rows) {
    if (r.status !== "ok") continue;
    for (const a of r.signerSet ?? []) {
      const e = by.get(a) ?? { ops: new Set(), chains: new Set() };
      e.ops.add(r.id);
      e.chains.add(r.chain);
      by.set(a, e);
    }
  }
  return [...by.entries()]
    .filter(([, e]) => e.ops.size > 1)
    .map(([address, e]) => ({ address: address as Hex, operators: [...e.ops].sort(), chains: e.chains.size }))
    .sort((a, b) => b.operators.length - a.operators.length || b.chains - a.chains);
}

// ---------------------------------------------------------------- RPC choice

/** Nodit RPC hosts by chainId. Only used when NODIT_API_KEY is set; each is still checked with eth_chainId. */
export const NODIT_HOSTS: Record<number, string> = {
  1: "ethereum-mainnet",
  10: "optimism-mainnet",
  56: "bnb-mainnet",
  137: "polygon-mainnet",
  8217: "kaia-mainnet",
  8453: "base-mainnet",
  42161: "arbitrum-mainnet",
  43114: "avalanche-mainnet",
};

export interface RpcCandidate {
  url: string;
  /** shown in logs and output instead of the URL (hides keys) */
  name: string;
  /** can serve eth_getLogs over wide ranges (none of the current candidates; history comes from Nodit searchEvents) */
  wideLogs: boolean;
}

/** Public RPCs tried after the registry's, for chains whose registry RPCs are often rate-limited. */
export const EXTRA_RPCS: Record<number, string[]> = {
  1: ["https://eth.drpc.org", "https://ethereum-rpc.publicnode.com"],
  56: ["https://bsc-rpc.publicnode.com", "https://bsc.drpc.org"],
  137: ["https://polygon.drpc.org", "https://polygon-bor-rpc.publicnode.com"],
  250: ["https://fantom.drpc.org", "https://fantom-rpc.publicnode.com"],
  5000: ["https://mantle.drpc.org", "https://mantle-rpc.publicnode.com"],
  8217: ["https://klaytn.drpc.org", "https://public-en.node.kaia.io"],
  42161: ["https://arbitrum.drpc.org", "https://arbitrum-one-rpc.publicnode.com"],
  592: ["https://astar.drpc.org"],
};

export function rpcCandidates(c: ChainInfo, noditKey: string | null): RpcCandidate[] {
  const out: RpcCandidate[] = [];
  const host = c.chainId !== null ? NODIT_HOSTS[c.chainId] : undefined;
  if (noditKey && host) out.push({ url: `https://${host}.nodit.io/${noditKey}`, name: `nodit:${host}`, wideLogs: false });
  const seen = new Set<string>();
  for (const url of [...c.rpcs, ...(c.chainId !== null ? EXTRA_RPCS[c.chainId] ?? [] : [])]) {
    if (seen.has(url)) continue;
    seen.add(url);
    out.push({ url, name: new URL(url).host, wideLogs: false });
  }
  return out;
}

/** eth_chainId must match: some registry RPCs point at a testnet or another chain. */
export async function probeChainId(url: string, chainId: number, timeoutMs = 8000): Promise<string | null> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return `HTTP ${res.status}`;
    const body = (await res.json()) as { result?: string; error?: unknown };
    if (!body.result) return "no result";
    const got = Number(BigInt(body.result));
    return got === chainId ? null : `chainId ${got}, expected ${chainId}`;
  } catch (e) {
    return brief(e instanceof Error ? e.message : String(e));
  }
}
