// auditApprovals: lists the ERC-20 allowances an address has granted that are still above zero.
// Read-only: Etherscan GET requests, and eth_blockNumber / eth_getLogs / eth_getCode / eth_call /
// eth_getBlockByNumber over JSON-RPC. It never builds, signs or sends a transaction, and it never sends
// an eth_call to the audited address itself.

import { formatUnits, getAddress, isAddress, type Address, type Hex } from "viem";
import { CHAINS, type ChainName } from "./chains.js";
import { EtherscanClient, EtherscanError, type SourceInfo } from "./etherscan.js";
import { computeFlags, FLAGS, riskScore, sortByRisk, UNLIMITED_THRESHOLD, type Flag, type SpenderKind } from "./flags.js";
import { dedupePairs, hexToNum, parseApprovalLogs, type ApprovalPair, type RawLog, type SkipReason } from "./logs.js";
import {
  aggregate3,
  allowanceCall,
  balanceOfCall,
  decimalsCall,
  decodeDecimals,
  decodeSymbol,
  decodeUint,
  looksLikeToken,
  symbolCall,
  totalSupplyCall,
  type EthCall,
} from "./multicall.js";
import { RpcClient, scanLogsInChunks } from "./rpc.js";

export interface AuditOptions {
  chain: ChainName;
  /** The address whose granted allowances are listed (topic1 of Approval). */
  owner: string;
  /**
   * First block of the log scan. Default with Etherscan: 0 (full history). Default with the RPC fallback:
   * the last rpcLookbackBlocks blocks only (see logWindow in the result).
   */
  fromBlock?: number;
  /** Last block of the log scan. Default: the latest block when the audit starts. */
  toBlock?: number;
  /**
   * Etherscan API v2 key. Without one (or when the key's plan does not cover the chain), logs come from
   * RPC eth_getLogs and source verification and deployment age are unavailable. This module never reads
   * the environment; the CLI does.
   */
  etherscanApiKey?: string | null;
  /** JSON-RPC endpoint for all reads. Default: the chain's public endpoints. */
  rpcUrl?: string;
  /** Widest eth_getLogs span for the RPC fallback. Default: the chain's setting, or 10000 with rpcUrl. */
  logChunkSize?: number;
  /** RPC log window when fromBlock is not given. Default: the chain's setting. */
  rpcLookbackBlocks?: number;
  fetch?: typeof fetch;
  /** Unix seconds used for age checks. Default: now. */
  now?: number;
  onProgress?: (msg: string) => void;
}

export interface TokenInfo {
  address: Address;
  symbol: string | null;
  decimals: number | null;
  /** Explorer source verification (for a proxy: proxy and implementation). null = unknown. */
  verified: boolean | null;
}

export interface SpenderInfo {
  address: Address;
  kind: SpenderKind;
  /** EIP-7702 delegation target, when the EOA has one. */
  delegatedTo: Address | null;
  /** Explorer source verification (for a proxy: proxy and implementation). null = unknown or EOA. */
  verified: boolean | null;
  /** Explorer ContractName, when verified. */
  name: string | null;
  proxy: boolean;
  implementation: Address | null;
  isToken: boolean;
  deployedAt: number | null;
  deployedAtIso: string | null;
  deployBlock: number | null;
  deployTx: string | null;
  ageDays: number | null;
}

export interface LiveApproval {
  token: TokenInfo;
  spender: SpenderInfo;
  /** Current allowance as a base-10 integer string. */
  allowance: string;
  /** "unlimited", the amount in token units, or the raw integer when decimals are unknown. */
  allowanceDisplay: string;
  /** The latest Approval event for this pair (usually the approve tx). */
  /** value: the logged amount, or null when the log carried none. */
  lastApproval: { txHash: Hex; blockNumber: number; timestamp: number | null; time: string | null; value: string | null };
  approvalEvents: number;
  flags: Flag[];
  riskScore: number;
}

export interface UnreadablePair {
  token: Address;
  spender: Address;
  reason: string;
  lastApproval: { txHash: Hex; blockNumber: number };
}

export interface SkippedLog {
  token: string;
  txHash: string;
  blockNumber: number;
  logIndex: number;
  reason: SkipReason;
  topics: number;
  dataBytes: number;
}

/** At most this many skipped logs are listed in the result (all are counted). */
export const SKIPPED_LIST_MAX = 200;

export interface AuditResult {
  chain: ChainName;
  chainId: number;
  owner: Address;
  fromBlock: number;
  toBlock: number;
  /** Block at which allowances, code and token calls were read. */
  stateBlock: number;
  generatedAt: string;
  logSource: "etherscan" | "rpc";
  /**
   * full_history: blocks 0 to toBlock. requested: the caller's fromBlock. recent_default: RPC fallback
   * without fromBlock, so only the most recent blocks were scanned and older approvals are not listed.
   */
  logWindow: "full_history" | "requested" | "recent_default";
  /** True when explorer facts (verification, deployment time) were available. */
  explorerInfo: boolean;
  counts: {
    logRows: number;
    erc20ApprovalLogs: number;
    skippedLogs: Record<SkipReason, number>;
    pairs: number;
    live: number;
    zero: number;
    unreadable: number;
    eoaSpenders: number;
    flagged: Record<Flag, number>;
  };
  approvals: LiveApproval[];
  unreadable: UnreadablePair[];
  /** Logs with the Approval topic0 that were not used (ERC-721 shape, malformed, ...), up to SKIPPED_LIST_MAX. */
  skippedLogs: SkippedLog[];
  warnings: string[];
  requests: { etherscan: number; rpc: number };
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const isoUtc = (ts: number) => new Date(ts * 1000).toISOString().replace(".000Z", "Z");
const uniq = (xs: Address[]) => [...new Map(xs.map((x) => [x.toLowerCase(), x])).values()];

async function mapLimit<T, R>(xs: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(xs.length);
  let next = 0;
  const worker = async () => {
    while (next < xs.length) {
      const i = next++;
      out[i] = await fn(xs[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, xs.length) }, worker));
  return out;
}

/** 0xef0100 || 20-byte address: an EOA with an EIP-7702 delegation. */
function delegationTarget(code: Hex): Address | null {
  return /^0xef0100[0-9a-fA-F]{40}$/.test(code) ? getAddress("0x" + code.slice(8)) : null;
}

export async function auditApprovals(opts: AuditOptions): Promise<AuditResult> {
  const chain = CHAINS[opts.chain];
  if (!chain) throw new Error(`Unknown chain: ${opts.chain}`);
  if (!isAddress(opts.owner, { strict: false })) throw new Error(`Invalid address: ${opts.owner}`);
  const owner = getAddress(opts.owner);
  const progress = opts.onProgress ?? (() => {});
  const warnings: string[] = [];

  const customRpc = opts.rpcUrl;
  const rpc = new RpcClient(customRpc ?? chain.rpcUrl, { fetch: opts.fetch });
  const logRpc = customRpc || chain.logRpcUrl === chain.rpcUrl ? rpc : new RpcClient(chain.logRpcUrl, { fetch: opts.fetch });
  const key = opts.etherscanApiKey?.trim() || null;
  const esClient = key ? new EtherscanClient({ apiKey: key, chainId: chain.chainId, fetch: opts.fetch }) : null;
  let es: EtherscanClient | null = esClient;

  const head = await rpc.blockNumber();
  let toBlock = opts.toBlock ?? head;
  if (toBlock > head) {
    warnings.push(`toBlock ${toBlock} is past the latest block ${head}. Using ${head}.`);
    toBlock = head;
  }
  if (opts.fromBlock !== undefined && opts.fromBlock > toBlock) {
    throw new Error(`fromBlock ${opts.fromBlock} is after toBlock ${toBlock}`);
  }

  // 1. Approval logs with topic1 = owner
  let rawLogs: RawLog[] | null = null;
  let logSource: "etherscan" | "rpc" = "etherscan";
  let fromBlock = opts.fromBlock ?? 0;
  let logWindow: AuditResult["logWindow"] = opts.fromBlock === undefined || opts.fromBlock === 0 ? "full_history" : "requested";
  if (es) {
    try {
      rawLogs = await es.getApprovalLogs(owner, fromBlock, toBlock, (rows, block) =>
        progress(`Etherscan getLogs: ${rows} logs through block ${block}`),
      );
    } catch (e) {
      if (e instanceof EtherscanError && (e.kind === "chain_not_supported" || e.kind === "invalid_key")) {
        warnings.push(`${e.message} Logs were read via RPC. Source verification and deployment age are unavailable.`);
        es = null;
      } else {
        throw e;
      }
    }
  }
  if (!rawLogs) {
    logSource = "rpc";
    if (opts.fromBlock === undefined) {
      const lookback = opts.rpcLookbackBlocks ?? chain.rpcLookbackBlocks;
      fromBlock = Math.max(0, toBlock - lookback + 1);
      logWindow = fromBlock === 0 ? "full_history" : "recent_default";
      if (logWindow === "recent_default") {
        const since = isoUtc(await rpc.blockTimestamp(fromBlock));
        warnings.push(
          `Partial log scan: blocks ${fromBlock} to ${toBlock} only (since ${since}). Approvals granted before ` +
            `block ${fromBlock} are not listed. For full history, set fromBlock, use an Etherscan API key, or use an ` +
            `RPC endpoint that serves wide eth_getLogs ranges.`,
        );
      }
    }
    rawLogs = await scanLogsInChunks((a, b) => logRpc.getApprovalLogs(owner, a, b), fromBlock, toBlock, {
      maxSpan: opts.logChunkSize ?? (customRpc ? 10_000 : chain.logChunkSize),
      onProgress: (done, rows) => progress(`RPC getLogs: ${rows} logs through block ${done}`),
    });
  }

  // 2. Parse and dedupe to (token, spender)
  const { logs, skipped, skippedRows } = parseApprovalLogs(rawLogs, owner);
  const pairs = dedupePairs(logs);
  progress(`${logs.length} Approval logs, ${pairs.length} token/spender pairs`);

  // 3. Current allowances. Pin state reads to a fresh head (non-archive nodes keep only recent state).
  const stateBlock = await rpc.blockNumber();
  const ethCall: EthCall = (to, data, block) => rpc.call(to, data, block);
  const unreadable: UnreadablePair[] = [];
  const readable: ApprovalPair[] = [];
  for (const p of pairs) {
    if (same(p.token, owner)) {
      unreadable.push({
        token: p.token,
        spender: p.spender,
        reason: "Token is the audited address; not called",
        lastApproval: { txHash: p.last.txHash, blockNumber: p.last.blockNumber },
      });
    } else {
      readable.push(p);
    }
  }
  progress(`Reading ${readable.length} allowances at block ${stateBlock}`);
  const allowRes = await aggregate3(
    ethCall,
    readable.map((p) => allowanceCall(p.token, owner, p.spender)),
    stateBlock,
  );
  const live: { pair: ApprovalPair; allowance: bigint }[] = [];
  let zero = 0;
  readable.forEach((p, i) => {
    const v = decodeUint(allowRes[i]);
    if (v === null) {
      unreadable.push({
        token: p.token,
        spender: p.spender,
        reason: allowRes[i].success ? "allowance() returned fewer than 32 bytes" : "allowance() reverted",
        lastApproval: { txHash: p.last.txHash, blockNumber: p.last.blockNumber },
      });
    } else if (v > 0n) {
      live.push({ pair: p, allowance: v });
    } else {
      zero++;
    }
  });
  progress(`${live.length} live, ${zero} zero, ${unreadable.length} unreadable`);

  // 4. Token metadata
  const tokens = uniq(live.map((l) => l.pair.token));
  const tokRes = await aggregate3(ethCall, tokens.flatMap((t) => [symbolCall(t), decimalsCall(t)]), stateBlock);
  const tokenMeta = new Map<string, { symbol: string | null; decimals: number | null }>();
  tokens.forEach((t, i) =>
    tokenMeta.set(t.toLowerCase(), { symbol: decodeSymbol(tokRes[2 * i]), decimals: decodeDecimals(tokRes[2 * i + 1]) }),
  );

  // 5. Spender kind (code at stateBlock) and the token check for contract spenders
  const spenders = uniq(live.map((l) => l.pair.spender));
  progress(`Checking ${spenders.length} spenders`);
  const codes = await mapLimit(spenders, 4, (s) => rpc.getCode(s, stateBlock));
  const kindOf = new Map<string, { kind: SpenderKind; delegatedTo: Address | null }>();
  spenders.forEach((s, i) => {
    const code = codes[i];
    const delegatedTo = delegationTarget(code);
    const isContract = code !== "0x" && code !== "0x0" && delegatedTo === null;
    kindOf.set(s.toLowerCase(), { kind: isContract ? "contract" : "eoa", delegatedTo });
  });
  const probeTargets = spenders.filter((s) => kindOf.get(s.toLowerCase())!.kind === "contract" && !same(s, owner));
  const probeRes = await aggregate3(
    ethCall,
    probeTargets.flatMap((s) => [totalSupplyCall(s), balanceOfCall(s, owner), decimalsCall(s)]),
    stateBlock,
  );
  const isTokenSpender = new Set<string>();
  probeTargets.forEach((s, i) => {
    if (looksLikeToken(probeRes[3 * i], probeRes[3 * i + 1], probeRes[3 * i + 2])) isTokenSpender.add(s.toLowerCase());
  });
  // a spender that is one of the approved tokens is a token contract too (covers spender == owner, never called)
  for (const t of tokens) {
    if (spenders.some((s) => same(s, t)) && kindOf.get(t.toLowerCase())?.kind === "contract") isTokenSpender.add(t.toLowerCase());
  }

  // 6. Explorer facts: verification (tokens and contract spenders), deployment of contract spenders
  const sourceOf = new Map<string, { verified: boolean; name: string | null; proxy: boolean; implementation: Address | null }>();
  const creations = new Map<string, { block: number | null; ts: number | null; tx: string }>();
  if (es) {
    const client = es;
    const contractSpenders = spenders.filter((s) => kindOf.get(s.toLowerCase())!.kind === "contract");
    const targets = uniq([...tokens, ...contractSpenders]);
    progress(`Etherscan source lookups: ${targets.length} contracts`);
    let failed = 0;
    const lookup = async (a: Address): Promise<SourceInfo | null> => {
      try {
        return await client.getSourceInfo(a);
      } catch {
        failed++;
        return null;
      }
    };
    for (const a of targets) {
      const info = await lookup(a);
      if (!info) continue;
      let verified = info.verified;
      if (info.proxy && info.implementation) {
        const impl = await lookup(info.implementation);
        verified = impl ? verified && impl.verified : verified;
      }
      sourceOf.set(a.toLowerCase(), { verified, name: info.name, proxy: info.proxy, implementation: info.implementation });
    }
    if (failed) warnings.push(`${failed} Etherscan source lookups failed. Verification shows as unknown for those contracts.`);
    try {
      const rows = await client.getCreations(contractSpenders);
      for (const [k, c] of rows) creations.set(k, { block: c.blockNumber, ts: c.timestamp, tx: c.txHash });
    } catch (e) {
      warnings.push(`Etherscan contract creation lookup failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // 7. Timestamps of the last approvals (RPC logs may not carry them)
  const missingTs = [...new Set(live.filter((l) => l.pair.last.timestamp === null).map((l) => l.pair.last.blockNumber))];
  const tsOf = new Map<number, number>();
  if (missingTs.length) {
    progress(`Fetching ${missingTs.length} block timestamps`);
    const ts = await mapLimit(missingTs, 4, (n) => rpc.blockTimestamp(n));
    missingTs.forEach((n, i) => tsOf.set(n, ts[i]));
  }

  // 8. Assemble, flag, sort
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  const approvals = live.map(({ pair, allowance }): LiveApproval => {
    const tk = pair.token.toLowerCase();
    const sk = pair.spender.toLowerCase();
    const meta = tokenMeta.get(tk)!;
    const kind = kindOf.get(sk)!;
    const src = sourceOf.get(sk);
    const cr = creations.get(sk);
    const token: TokenInfo = {
      address: pair.token,
      symbol: meta.symbol,
      decimals: meta.decimals,
      verified: es ? (sourceOf.get(tk)?.verified ?? null) : null,
    };
    const deployedAt = kind.kind === "contract" ? (cr?.ts ?? null) : null;
    const spender: SpenderInfo = {
      address: pair.spender,
      kind: kind.kind,
      delegatedTo: kind.delegatedTo,
      verified: kind.kind === "contract" && es ? (src?.verified ?? null) : null,
      name: kind.kind === "contract" ? (src?.name ?? null) : null,
      proxy: src?.proxy ?? false,
      implementation: src?.implementation ?? null,
      isToken: isTokenSpender.has(sk),
      deployedAt,
      deployedAtIso: deployedAt === null ? null : isoUtc(deployedAt),
      deployBlock: kind.kind === "contract" ? (cr?.block ?? null) : null,
      deployTx: kind.kind === "contract" ? (cr?.tx ?? null) : null,
      ageDays: deployedAt === null ? null : Math.floor((now - deployedAt) / 86_400),
    };
    const flags = computeFlags({
      allowance,
      token: { verified: token.verified },
      spender: { kind: spender.kind, verified: spender.verified, isToken: spender.isToken, deployedAt },
      now,
    });
    const ts = pair.last.timestamp ?? tsOf.get(pair.last.blockNumber) ?? null;
    return {
      token,
      spender,
      allowance: allowance.toString(),
      allowanceDisplay:
        allowance >= UNLIMITED_THRESHOLD
          ? "unlimited"
          : token.decimals !== null
            ? formatUnits(allowance, token.decimals)
            : allowance.toString(),
      lastApproval: {
        txHash: pair.last.txHash,
        blockNumber: pair.last.blockNumber,
        timestamp: ts,
        time: ts === null ? null : isoUtc(ts),
        value: pair.last.value === null ? null : pair.last.value.toString(),
      },
      approvalEvents: pair.events,
      flags,
      riskScore: riskScore(flags, spender.kind),
    };
  });

  const sorted = sortByRisk(approvals);
  const flagged = Object.fromEntries(FLAGS.map((f) => [f, sorted.filter((a) => a.flags.includes(f)).length])) as Record<Flag, number>;

  return {
    chain: chain.name,
    chainId: chain.chainId,
    owner,
    fromBlock,
    toBlock,
    stateBlock,
    generatedAt: new Date(now * 1000).toISOString(),
    logSource,
    logWindow,
    explorerInfo: es !== null,
    counts: {
      logRows: rawLogs.length,
      erc20ApprovalLogs: logs.length,
      skippedLogs: skipped,
      pairs: pairs.length,
      live: sorted.length,
      zero,
      unreadable: unreadable.length,
      eoaSpenders: sorted.filter((a) => a.spender.kind === "eoa").length,
      flagged,
    },
    approvals: sorted,
    unreadable,
    skippedLogs: skippedRows.slice(0, SKIPPED_LIST_MAX).map(({ raw, reason }) => ({
      token: raw.address,
      txHash: raw.transactionHash,
      blockNumber: hexToNum(raw.blockNumber),
      logIndex: hexToNum(raw.logIndex),
      reason,
      topics: raw.topics.length,
      dataBytes: Math.max(0, Math.floor((raw.data.length - 2) / 2)),
    })),
    warnings,
    requests: { etherscan: esClient?.calls ?? 0, rpc: rpc.calls + (logRpc === rpc ? 0 : logRpc.calls) },
  };
}
