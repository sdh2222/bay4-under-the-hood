// Minimal JSON-RPC client (read-only methods only) and the chunked eth_getLogs fallback.
// Browser-safe (fetch only).

import type { Hex } from "viem";
import { APPROVAL_TOPIC0, dedupeRawLogs, hexToNum, ownerTopic, type RawLog } from "./logs.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const toHex = (n: number) => "0x" + n.toString(16);

/** A JSON-RPC error object came back. Not retried by the client: the caller decides (e.g. shrink a range). */
export class RpcError extends Error {
  constructor(
    message: string,
    readonly code: number | undefined,
  ) {
    super(message);
    this.name = "RpcError";
  }
}

// The only methods this tool sends. Nothing here signs or sends a transaction.
type ReadMethod = "eth_blockNumber" | "eth_call" | "eth_getCode" | "eth_getLogs" | "eth_getBlockByNumber";

export interface RpcClientOptions {
  fetch?: typeof fetch;
  minIntervalMs?: number;
  retries?: number;
}

export class RpcClient {
  calls = 0;
  private id = 0;
  private lastAt = 0;
  private readonly fetchFn: typeof fetch;
  private readonly minIntervalMs: number;
  private readonly retries: number;
  private readonly tsCache = new Map<number, Promise<number>>();

  constructor(
    readonly url: string,
    opts: RpcClientOptions = {},
  ) {
    this.fetchFn = opts.fetch ?? ((...a) => fetch(...a));
    this.minIntervalMs = opts.minIntervalMs ?? 60;
    this.retries = opts.retries ?? 5;
  }

  private async throttle() {
    const at = Math.max(Date.now(), this.lastAt + this.minIntervalMs);
    this.lastAt = at;
    const wait = at - Date.now();
    if (wait > 0) await sleep(wait);
  }

  async request<T>(method: ReadMethod, params: unknown[]): Promise<T> {
    let lastErr = "";
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      await this.throttle();
      let body: { result?: T; error?: { code?: number; message?: string } };
      try {
        const res = await this.fetchFn(this.url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: ++this.id, method, params }),
          signal: AbortSignal.timeout(45_000),
        });
        this.calls++;
        if (res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}`);
        body = (await res.json()) as typeof body;
      } catch (e) {
        lastErr = e instanceof Error ? e.message : String(e);
        if (attempt < this.retries) await sleep(Math.min(15_000, 500 * 2 ** attempt) + Math.random() * 200);
        continue;
      }
      if (body.error) {
        const msg = body.error.message ?? "unknown error";
        // rate limits and provider timeouts are transient; anything else goes back to the caller
        if (/rate limit|too many requests|request limit reached|timeout|timed out/i.test(msg) && attempt < this.retries) {
          lastErr = msg;
          await sleep(Math.min(15_000, 1000 * 2 ** attempt));
          continue;
        }
        throw new RpcError(`${method}: ${msg}`, body.error.code);
      }
      if (body.result === undefined) throw new RpcError(`${method}: empty result`, undefined);
      return body.result;
    }
    throw new Error(`${method} failed after ${this.retries + 1} attempts: ${lastErr}`);
  }

  async blockNumber(): Promise<number> {
    return hexToNum(await this.request<Hex>("eth_blockNumber", []));
  }

  async call(to: string, data: Hex, block: number): Promise<Hex> {
    return this.request<Hex>("eth_call", [{ to, data }, toHex(block)]);
  }

  async getCode(address: string, block: number | "latest" = "latest"): Promise<Hex> {
    return this.request<Hex>("eth_getCode", [address, typeof block === "number" ? toHex(block) : block]);
  }

  async getApprovalLogs(owner: string, fromBlock: number, toBlock: number): Promise<RawLog[]> {
    return this.request<RawLog[]>("eth_getLogs", [
      { topics: [APPROVAL_TOPIC0, ownerTopic(owner)], fromBlock: toHex(fromBlock), toBlock: toHex(toBlock) },
    ]);
  }

  blockTimestamp(n: number): Promise<number> {
    let p = this.tsCache.get(n);
    if (!p) {
      p = this.request<{ timestamp: Hex }>("eth_getBlockByNumber", [toHex(n), false]).then((b) => hexToNum(b.timestamp));
      this.tsCache.set(n, p);
      p.catch(() => this.tsCache.delete(n));
    }
    return p;
  }
}

export type RangeFetcher = (fromBlock: number, toBlock: number) => Promise<RawLog[]>;

/**
 * Scans [fromBlock, toBlock] in chunks. A failed chunk is split in half (providers refuse wide ranges or
 * large results with differing messages); after a success the span doubles again, up to maxSpan.
 * A chunk that still fails at minSpan is an error.
 */
export async function scanLogsInChunks(
  fetchRange: RangeFetcher,
  fromBlock: number,
  toBlock: number,
  opts: { maxSpan: number; minSpan?: number; onProgress?: (doneTo: number, rows: number) => void },
): Promise<RawLog[]> {
  const minSpan = Math.max(1, opts.minSpan ?? 10);
  let span = Math.max(minSpan, opts.maxSpan);
  const out: RawLog[] = [];
  let start = fromBlock;
  while (start <= toBlock) {
    const end = Math.min(toBlock, start + span - 1);
    try {
      const rows = await fetchRange(start, end);
      out.push(...rows);
      opts.onProgress?.(end, out.length);
      start = end + 1;
      span = Math.min(opts.maxSpan, span * 2);
    } catch (e) {
      if (end - start + 1 <= minSpan) {
        const msg = e instanceof Error ? e.message : String(e);
        throw new Error(`eth_getLogs ${start}-${end} failed at the smallest span (${minSpan} blocks): ${msg}`);
      }
      span = Math.max(minSpan, Math.floor((end - start + 1) / 2));
    }
  }
  return dedupeRawLogs(out);
}
