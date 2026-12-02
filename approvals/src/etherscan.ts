// Etherscan API v2 client: Approval logs by topic, source verification, contract creation.
// Browser-safe (fetch only). The key is passed in; it is never logged, and error text is scrubbed of it.

import { getAddress, type Address } from "viem";
import { APPROVAL_TOPIC0, dedupeRawLogs, hexToNum, ownerTopic, type RawLog } from "./logs.js";

export const ETHERSCAN_BASE = "https://api.etherscan.io/v2/api";

/** Etherscan getLogs returns at most 1000 rows per page, and page x offset may not exceed 10000. */
export const ES_PAGE_SIZE = 1000;
export const ES_WINDOW = 10_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type EtherscanErrorKind = "chain_not_supported" | "invalid_key" | "api";

export class EtherscanError extends Error {
  constructor(
    message: string,
    readonly kind: EtherscanErrorKind,
  ) {
    super(message);
    this.name = "EtherscanError";
  }
}

export type PageFetcher = (fromBlock: number, toBlock: number, page: number, offset: number) => Promise<RawLog[]>;

/**
 * All logs in [fromBlock, toBlock]. Etherscan returns rows ascending by block. Pages run 1..10 inside one
 * window; when all ten pages are full, the window restarts at the last block seen (that block is read
 * again, and duplicates are dropped by txHash + logIndex).
 */
export async function paginateLogs(
  fetchPage: PageFetcher,
  fromBlock: number,
  toBlock: number,
  opts: { pageSize?: number; window?: number; onProgress?: (rows: number, block: number) => void } = {},
): Promise<RawLog[]> {
  const pageSize = opts.pageSize ?? ES_PAGE_SIZE;
  const maxPages = Math.floor((opts.window ?? ES_WINDOW) / pageSize);
  const all: RawLog[] = [];
  let cursor = fromBlock;
  for (;;) {
    for (let page = 1; page <= maxPages; page++) {
      const rows = await fetchPage(cursor, toBlock, page, pageSize);
      all.push(...rows);
      const lastBlock = rows.length ? hexToNum(rows[rows.length - 1].blockNumber) : cursor;
      opts.onProgress?.(all.length, lastBlock);
      if (rows.length < pageSize) return sortLogs(dedupeRawLogs(all));
    }
    const lastBlock = hexToNum(all[all.length - 1].blockNumber);
    if (lastBlock <= cursor) {
      throw new EtherscanError(`More than ${maxPages * pageSize} Approval logs in block ${cursor}; cannot page further.`, "api");
    }
    cursor = lastBlock;
  }
}

function sortLogs(rows: RawLog[]): RawLog[] {
  return rows.sort((a, b) => hexToNum(a.blockNumber) - hexToNum(b.blockNumber) || hexToNum(a.logIndex) - hexToNum(b.logIndex));
}

export interface SourceInfo {
  verified: boolean;
  /** ContractName from the explorer, or null when unverified. */
  name: string | null;
  proxy: boolean;
  implementation: Address | null;
}

export interface CreationInfo {
  address: Address;
  creator: Address | null;
  txHash: string;
  blockNumber: number | null;
  timestamp: number | null;
}

export interface EtherscanClientOptions {
  apiKey: string;
  chainId: number;
  fetch?: typeof fetch;
  baseUrl?: string;
  minIntervalMs?: number;
  retries?: number;
}

export class EtherscanClient {
  calls = 0;
  private lastAt = 0;
  private readonly key: string;
  private readonly chainId: number;
  private readonly fetchFn: typeof fetch;
  private readonly baseUrl: string;
  private readonly minIntervalMs: number;
  private readonly retries: number;
  private readonly sourceCache = new Map<string, Promise<SourceInfo>>();

  constructor(opts: EtherscanClientOptions) {
    this.key = opts.apiKey;
    this.chainId = opts.chainId;
    this.fetchFn = opts.fetch ?? ((...a) => fetch(...a));
    this.baseUrl = opts.baseUrl ?? ETHERSCAN_BASE;
    this.minIntervalMs = opts.minIntervalMs ?? 350;
    this.retries = opts.retries ?? 5;
  }

  private scrub(s: string): string {
    return this.key ? s.split(this.key).join("***") : s;
  }

  private async throttle() {
    // Reserve the slot before waiting so concurrent callers queue up instead of firing together.
    const at = Math.max(Date.now(), this.lastAt + this.minIntervalMs);
    this.lastAt = at;
    const wait = at - Date.now();
    if (wait > 0) await sleep(wait);
  }

  /** One API call. Returns `result` (an empty array for "no records"). */
  async get(params: Record<string, string>): Promise<unknown> {
    const qs = new URLSearchParams({ chainid: String(this.chainId), ...params, apikey: this.key });
    let lastErr = "";
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      await this.throttle();
      let body: { status?: string; message?: string; result?: unknown };
      try {
        const res = await this.fetchFn(`${this.baseUrl}?${qs.toString()}`, { signal: AbortSignal.timeout(45_000) });
        this.calls++;
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        body = (await res.json()) as typeof body;
      } catch (e) {
        lastErr = this.scrub(e instanceof Error ? e.message : String(e));
        if (attempt < this.retries) await sleep(Math.min(15_000, 800 * 2 ** attempt));
        continue;
      }
      if (body.status === "1") return body.result;
      const msg = `${body.message ?? ""} ${typeof body.result === "string" ? body.result : ""}`.trim();
      if (/no (records|data) found/i.test(msg)) return [];
      if (/free api access is not supported|upgrade your api plan/i.test(msg)) {
        throw new EtherscanError(`Etherscan API: chain ${this.chainId} is not covered by this API key's plan.`, "chain_not_supported");
      }
      if (/invalid api key|missing\/invalid api key/i.test(msg)) {
        throw new EtherscanError(`Etherscan API: invalid API key.`, "invalid_key");
      }
      if (/result window is too large|invalid|error!/i.test(msg) && !/rate limit|timeout/i.test(msg)) {
        throw new EtherscanError(`Etherscan API: ${this.scrub(msg)}`, "api");
      }
      // rate limits, query timeouts, other transient errors
      lastErr = this.scrub(msg);
      if (attempt < this.retries) await sleep(Math.min(15_000, 800 * 2 ** attempt));
    }
    throw new EtherscanError(`Etherscan API ${params.module}/${params.action} failed: ${lastErr}`, "api");
  }

  /** All Approval logs with topic1 = owner in [fromBlock, toBlock], any token address. */
  async getApprovalLogs(
    owner: string,
    fromBlock: number,
    toBlock: number,
    onProgress?: (rows: number, block: number) => void,
  ): Promise<RawLog[]> {
    const fetchPage: PageFetcher = async (from, to, page, offset) => {
      const result = await this.get({
        module: "logs",
        action: "getLogs",
        fromBlock: String(from),
        toBlock: String(to),
        topic0: APPROVAL_TOPIC0,
        topic1: ownerTopic(owner),
        topic0_1_opr: "and",
        page: String(page),
        offset: String(offset),
      });
      if (!Array.isArray(result)) throw new EtherscanError("Etherscan API getLogs: unexpected response", "api");
      return result as RawLog[];
    };
    return paginateLogs(fetchPage, fromBlock, toBlock, { onProgress });
  }

  /** Source verification for one address. Cached per client. */
  getSourceInfo(address: string): Promise<SourceInfo> {
    const k = address.toLowerCase();
    let p = this.sourceCache.get(k);
    if (!p) {
      p = this.fetchSourceInfo(address);
      this.sourceCache.set(k, p);
      p.catch(() => this.sourceCache.delete(k));
    }
    return p;
  }

  private async fetchSourceInfo(address: string): Promise<SourceInfo> {
    const result = await this.get({ module: "contract", action: "getsourcecode", address });
    const r = (Array.isArray(result) ? result[0] : undefined) as Record<string, string> | undefined;
    return parseSourceInfo(r);
  }

  /** Creation tx, block and time for up to 5 contracts per call. Addresses with no creation record are omitted. */
  async getCreations(addresses: string[]): Promise<Map<string, CreationInfo>> {
    const out = new Map<string, CreationInfo>();
    for (let i = 0; i < addresses.length; i += 5) {
      const batch = addresses.slice(i, i + 5);
      const result = await this.get({ module: "contract", action: "getcontractcreation", contractaddresses: batch.join(",") });
      if (!Array.isArray(result)) continue;
      for (const row of result as Record<string, string>[]) {
        const c = parseCreation(row);
        if (c) out.set(c.address.toLowerCase(), c);
      }
    }
    return out;
  }
}

export function parseSourceInfo(r: Record<string, string> | undefined): SourceInfo {
  if (!r) return { verified: false, name: null, proxy: false, implementation: null };
  const verified = typeof r.SourceCode === "string" && r.SourceCode.length > 0;
  const impl = r.Implementation && /^0x[0-9a-fA-F]{40}$/.test(r.Implementation) ? getAddress(r.Implementation) : null;
  return {
    verified,
    name: verified && r.ContractName ? r.ContractName : null,
    proxy: r.Proxy === "1",
    implementation: impl,
  };
}

export function parseCreation(row: Record<string, string>): CreationInfo | null {
  if (!row?.contractAddress || !/^0x[0-9a-fA-F]{40}$/.test(row.contractAddress)) return null;
  const num = (v: string | undefined) => (v && /^\d+$/.test(v) ? Number(v) : null);
  return {
    address: getAddress(row.contractAddress),
    creator: row.contractCreator && /^0x[0-9a-fA-F]{40}$/.test(row.contractCreator) ? getAddress(row.contractCreator) : null,
    txHash: (row.txHash ?? "").toLowerCase(),
    blockNumber: num(row.blockNumber),
    timestamp: num(row.timestamp),
  };
}
