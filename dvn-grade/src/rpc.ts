// Minimal JSON-RPC client with throttling and retries, plus block-by-time search.
// Free drpc plan: eth_getLogs spans at most 100 blocks per call.

import type { Hex } from "viem";

export interface RpcLog {
  address: Hex;
  topics: Hex[];
  data: Hex;
  blockNumber: Hex;
  blockTimestamp?: Hex;
  transactionHash: Hex;
  transactionIndex: Hex;
  logIndex: Hex;
  removed?: boolean;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const toHex = (n: number) => "0x" + n.toString(16);

export const MAX_LOG_SPAN = 100;
/** Nodit's RPC serves eth_getLogs over 1,000 blocks on the free plan. */
export const NODIT_LOG_SPAN = 1000;

export const isNodit = (url: string) => /\.nodit\.io\//.test(url);
export const logSpanFor = (url: string) => (isNodit(url) ? NODIT_LOG_SPAN : MAX_LOG_SPAN);
/** Hide API keys that sit in RPC URL paths (Nodit) before anything is printed or written. */
export const redactKeys = (s: string) => s.replace(/(\.nodit\.io\/)[A-Za-z0-9_-]+/g, "$1<key>");

export class RpcClient {
  calls = 0;
  private lastAt = 0;
  private id = 0;
  private tsCache = new Map<number, number>();
  // known (block, timestamp) points, kept sorted by block, used to bracket time searches
  private known: { n: number; ts: number }[] = [];

  /** widest eth_getLogs block span this RPC serves */
  readonly logSpan: number;

  constructor(
    readonly chain: string,
    readonly url: string,
    private readonly minIntervalMs = 150,
    private readonly retries = 7,
  ) {
    this.logSpan = logSpanFor(url);
  }

  private async throttle() {
    const wait = this.lastAt + this.minIntervalMs - Date.now();
    if (wait > 0) await sleep(wait);
    this.lastAt = Date.now();
  }

  /**
   * One JSON-RPC call with retries. A revert is deterministic, so it is never retried.
   * Pass `retries` to override the client default (0 for probes).
   */
  async request<T>(method: string, params: unknown[], retries = this.retries): Promise<T> {
    let lastErr = "";
    for (let attempt = 0; attempt <= retries; attempt++) {
      await this.throttle();
      try {
        const res = await fetch(this.url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: ++this.id, method, params }),
          signal: AbortSignal.timeout(45_000),
        });
        this.calls++;
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = (await res.json()) as { result?: T; error?: { code?: number; message?: string } | string };
        if (body.error) {
          const e = body.error;
          throw new Error(typeof e === "object" && e.message ? `RPC ${e.code}: ${e.message}` : `RPC error: ${JSON.stringify(e).slice(0, 200)}`);
        }
        if (body.result === undefined || body.result === null) throw new Error("empty result");
        return body.result;
      } catch (e) {
        lastErr = e instanceof Error ? e.message : String(e);
        if (/revert/i.test(lastErr)) throw new Error(`${this.chain} ${method} reverted: ${lastErr}`);
        if (attempt < retries) await sleep(Math.min(20_000, 600 * 2 ** attempt) + Math.random() * 300);
      }
    }
    throw new Error(`${this.chain} ${method} failed after ${retries + 1} tries: ${lastErr}`);
  }

  async blockNumber(retries = this.retries): Promise<number> {
    return Number(BigInt(await this.request<Hex>("eth_blockNumber", [], retries)));
  }

  /** eth_call; returns "0x" when the target had no code at that block. */
  async call(to: Hex, data: Hex, block: number, retries = this.retries): Promise<Hex> {
    return this.request<Hex>("eth_call", [{ to, data }, toHex(block)], retries);
  }

  async getLogs(address: Hex, topic0: Hex, fromBlock: number, toBlock: number, retries = this.retries): Promise<RpcLog[]> {
    if (toBlock - fromBlock + 1 > this.logSpan) throw new Error(`log span ${fromBlock}-${toBlock} exceeds ${this.logSpan}`);
    const logs = await this.request<RpcLog[]>(
      "eth_getLogs",
      [{ address, topics: [topic0], fromBlock: toHex(fromBlock), toBlock: toHex(toBlock) }],
      retries,
    );
    for (const l of logs) {
      if (l.blockTimestamp) this.remember(Number(BigInt(l.blockNumber)), Number(BigInt(l.blockTimestamp)));
    }
    return logs;
  }

  private remember(n: number, ts: number) {
    if (this.tsCache.has(n)) return;
    this.tsCache.set(n, ts);
    // insert sorted
    let lo = 0;
    let hi = this.known.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.known[mid].n < n) lo = mid + 1;
      else hi = mid;
    }
    this.known.splice(lo, 0, { n, ts });
  }

  async blockTimestamp(n: number): Promise<number> {
    const c = this.tsCache.get(n);
    if (c !== undefined) return c;
    const b = await this.request<{ timestamp: Hex }>("eth_getBlockByNumber", [toHex(n), false]);
    const ts = Number(BigInt(b.timestamp));
    this.remember(n, ts);
    return ts;
  }

  /** Last block with timestamp <= t. Requires a known upper bound block (e.g. latest). */
  async blockAtOrBefore(t: number, latest: number): Promise<number> {
    const latestTs = await this.blockTimestamp(latest);
    if (t >= latestTs) return latest;
    const genesisTs = await this.blockTimestamp(0);
    if (t < genesisTs) throw new Error(`${this.chain}: time ${t} is before genesis`);

    // tightest bracket from known points: lo.ts <= t < hi.ts
    let lo = { n: 0, ts: genesisTs };
    let hi = { n: latest, ts: latestTs };
    for (const p of this.known) {
      if (p.n > latest) break;
      if (p.ts <= t && p.n >= lo.n) lo = p;
      if (p.ts > t && p.n < hi.n) hi = p;
    }

    let step = 0;
    while (hi.n - lo.n > 1) {
      let guess: number;
      if (step++ % 2 === 0 && hi.ts > lo.ts) {
        // interpolation step
        guess = lo.n + Math.floor(((t - lo.ts) * (hi.n - lo.n)) / (hi.ts - lo.ts));
      } else {
        guess = lo.n + Math.floor((hi.n - lo.n) / 2);
      }
      guess = Math.min(hi.n - 1, Math.max(lo.n + 1, guess));
      const ts = await this.blockTimestamp(guess);
      if (ts <= t) lo = { n: guess, ts };
      else hi = { n: guess, ts };
    }
    return lo.n;
  }

  /** First block with timestamp >= t. */
  async blockAtOrAfter(t: number, latest: number): Promise<number> {
    const before = await this.blockAtOrBefore(t - 1, latest);
    return before + 1;
  }
}

export function isoUtc(ts: number): string {
  return new Date(ts * 1000).toISOString().replace(".000Z", "Z");
}
