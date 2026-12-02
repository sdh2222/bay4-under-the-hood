// Etherscan API v2 getLogs, used only for the incident-window cross-check.
// The key is read at runtime from ETHERSCAN_API_KEY, or from the ETHERSCAN_API_KEY line of an
// env file (ETHERSCAN_ENV_FILE, default: ../scan2026/.env next to this repo). It is never printed
// or written; error messages are scrubbed of it.

import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Hex } from "viem";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const ETHERSCAN_BASE = "https://api.etherscan.io/v2/api";

export function loadEtherscanKey(): string | null {
  const fromEnv = process.env.ETHERSCAN_API_KEY?.trim();
  if (fromEnv) return fromEnv;
  const here = dirname(fileURLToPath(import.meta.url));
  const repoRoot = resolve(here, "..", "..");
  const file = process.env.ETHERSCAN_ENV_FILE ?? resolve(repoRoot, "..", "scan2026", ".env");
  if (!existsSync(file)) return null;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?ETHERSCAN_API_KEY\s*=\s*(.*)\s*$/);
    if (m) {
      const v = m[1].trim().replace(/^["']|["']$/g, "");
      return v || null;
    }
  }
  return null;
}

export interface EtherscanLog {
  address: Hex;
  topics: Hex[];
  data: Hex;
  blockNumber: number;
  timeStamp: number;
  transactionHash: Hex;
  logIndex: number;
}

// Etherscan returns "0x" for index 0.
const hexNum = (h: string) => (h === "0x" || h === "" ? 0 : Number(BigInt(h)));

export class EtherscanClient {
  calls = 0;
  private lastAt = 0;

  constructor(
    private readonly key: string,
    private readonly chainId: number,
    private readonly minIntervalMs = 400,
    private readonly retries = 6,
  ) {}

  private scrub(s: string): string {
    return this.key ? s.split(this.key).join("***") : s;
  }

  /** One getLogs page. Throws if the result looks truncated (1000 rows). */
  private async getLogsOnce(address: Hex, topic0: Hex, fromBlock: number, toBlock: number): Promise<EtherscanLog[]> {
    const params = new URLSearchParams({
      chainid: String(this.chainId),
      module: "logs",
      action: "getLogs",
      address,
      topic0,
      fromBlock: String(fromBlock),
      toBlock: String(toBlock),
      page: "1",
      offset: "1000",
      apikey: this.key,
    });
    let lastErr = "";
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      const wait = this.lastAt + this.minIntervalMs - Date.now();
      if (wait > 0) await sleep(wait);
      this.lastAt = Date.now();
      try {
        const res = await fetch(`${ETHERSCAN_BASE}?${params.toString()}`, { signal: AbortSignal.timeout(45_000) });
        this.calls++;
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = (await res.json()) as { status: string; message: string; result: unknown };
        if (body.status === "0" && /no records found/i.test(body.message)) return [];
        if (body.status !== "1" || !Array.isArray(body.result)) {
          throw new Error(`etherscan: ${body.message} ${typeof body.result === "string" ? body.result : ""}`);
        }
        return (body.result as Record<string, string | string[]>[]).map((r) => ({
          address: (r.address as string).toLowerCase() as Hex,
          topics: (r.topics as string[]).map((t) => t.toLowerCase() as Hex),
          data: (r.data as string).toLowerCase() as Hex,
          blockNumber: hexNum(r.blockNumber as string),
          timeStamp: hexNum(r.timeStamp as string),
          transactionHash: (r.transactionHash as string).toLowerCase() as Hex,
          logIndex: hexNum(r.logIndex as string),
        }));
      } catch (e) {
        lastErr = this.scrub(e instanceof Error ? e.message : String(e));
        if (attempt < this.retries) await sleep(Math.min(20_000, 800 * 2 ** attempt));
      }
    }
    throw new Error(`etherscan getLogs ${fromBlock}-${toBlock} failed: ${lastErr}`);
  }

  /** All logs in [fromBlock, toBlock], splitting the range when a page comes back full. */
  async getLogs(address: Hex, topic0: Hex, fromBlock: number, toBlock: number): Promise<EtherscanLog[]> {
    const rows = await this.getLogsOnce(address, topic0, fromBlock, toBlock);
    if (rows.length < 1000) return rows;
    if (fromBlock === toBlock) throw new Error(`etherscan: 1000+ logs in single block ${fromBlock}`);
    const mid = Math.floor((fromBlock + toBlock) / 2);
    return [
      ...(await this.getLogs(address, topic0, fromBlock, mid)),
      ...(await this.getLogs(address, topic0, mid + 1, toBlock)),
    ];
  }
}
