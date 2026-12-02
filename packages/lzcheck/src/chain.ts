import { createPublicClient, fallback, http, parseAbi, type Abi, type Address, type Hex, type PublicClient } from "viem";
import type { ChainInfo } from "./registry.js";

export const MULTICALL3: Address = "0xcA11bde05977b3631167028862bE2a173976CA11";

export const ENDPOINT_ABI = parseAbi([
  "function getSendLibrary(address sender, uint32 dstEid) view returns (address)",
  "function isDefaultSendLibrary(address sender, uint32 dstEid) view returns (bool)",
  "function getReceiveLibrary(address receiver, uint32 srcEid) view returns (address lib, bool isDefault)",
  "function delegates(address oapp) view returns (address)",
]);

export const ULN_ABI = parseAbi([
  "struct UlnConfig { uint64 confirmations; uint8 requiredDVNCount; uint8 optionalDVNCount; uint8 optionalDVNThreshold; address[] requiredDVNs; address[] optionalDVNs; }",
  "function getUlnConfig(address oapp, uint32 remoteEid) view returns (UlnConfig)",
  "function getAppUlnConfig(address oapp, uint32 remoteEid) view returns (UlnConfig)",
]);

export const OAPP_ABI = parseAbi([
  "function peers(uint32 eid) view returns (bytes32)",
  "function endpoint() view returns (address)",
  "function owner() view returns (address)",
]);

export const DVN_ABI = parseAbi(["function quorum() view returns (uint64)", "function signerSize() view returns (uint256)"]);

export const ADMIN_ABI = parseAbi([
  "function getThreshold() view returns (uint256)",
  "function getOwners() view returns (address[])",
  "function getMinDelay() view returns (uint256)",
  "function threshold() view returns (uint256)",
  "function getSigners() view returns (address[])",
]);

export type Call = { address: Address; abi: Abi; functionName: string; args?: readonly unknown[] };
export type Result<T = unknown> = { ok: true; value: T } | { ok: false; error: string };

export interface ChainReader {
  readonly eid: number;
  read(calls: Call[]): Promise<Result[]>;
  code(address: Address): Promise<Result<Hex>>;
  blockNumber(): Promise<bigint | null>;
}

const short = (e: unknown) => {
  const m = e instanceof Error ? ((e as { shortMessage?: string }).shortMessage ?? e.message) : String(e);
  return m.split("\n")[0].slice(0, 200);
};

async function pool<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

/** eth_chainId of one RPC, or null when it does not answer in time. */
async function rpcChainId(url: string, timeoutMs: number): Promise<number | null> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const j = (await res.json()) as { result?: string };
    return j.result ? Number(BigInt(j.result)) : null;
  } catch {
    return null;
  }
}

/**
 * A read-only reader over a chain's public RPCs. Before the first read it asks every RPC for
 * eth_chainId and keeps only those on the registry's chain, so a testnet URL in the metadata can't
 * be read as mainnet. Uses multicall3 when the chain has it, otherwise plain eth_calls.
 */
export class RpcReader implements ChainReader {
  private clientP: Promise<PublicClient> | null = null;
  private hasMulticall: Promise<boolean> | null = null;
  /** RPCs dropped because they answered with another chain id. */
  readonly wrongChain: string[] = [];

  /** `atBlock` pins every read to that block (needs an archive RPC). */
  constructor(
    readonly chain: ChainInfo,
    private readonly rpcs: string[],
    private readonly timeoutMs = 20_000,
    readonly atBlock: bigint | null = null,
  ) {
    if (!rpcs.length) throw new Error(`no RPC for ${chain.key}`);
  }

  get eid() {
    return this.chain.eid;
  }

  private client(): Promise<PublicClient> {
    this.clientP ??= (async () => {
      let urls = [...new Set(this.rpcs)];
      if (this.chain.chainId !== null) {
        const ids = await Promise.all(urls.map((u) => rpcChainId(u, 8_000)));
        this.wrongChain.push(...urls.filter((_, i) => ids[i] !== null && ids[i] !== this.chain.chainId));
        const ok = urls.filter((_, i) => ids[i] === this.chain.chainId);
        // Keep silent RPCs last; they may still answer later. Drop only the ones on another chain.
        urls = [...ok, ...urls.filter((_, i) => ids[i] === null)];
        if (!urls.length) throw new Error(`all public RPCs report chain id ${ids.filter((x) => x !== null).join(", ")}`);
      }
      return createPublicClient({
        transport: fallback(urls.map((u) => http(u, { timeout: this.timeoutMs, retryCount: 1 }))),
      }) as PublicClient;
    })();
    return this.clientP;
  }

  private multicallReady(c: PublicClient): Promise<boolean> {
    this.hasMulticall ??= c
      .getCode({ address: MULTICALL3, ...(this.atBlock !== null ? { blockNumber: this.atBlock } : {}) })
      .then((x) => !!x && x !== "0x")
      .catch(() => false);
    return this.hasMulticall;
  }

  async read(calls: Call[]): Promise<Result[]> {
    if (!calls.length) return [];
    let c: PublicClient;
    try {
      c = await this.client();
    } catch (e) {
      return calls.map(() => ({ ok: false as const, error: short(e) }));
    }
    if (await this.multicallReady(c)) {
      try {
        const res = await c.multicall({
          contracts: calls as any,
          allowFailure: true,
          multicallAddress: MULTICALL3,
          batchSize: 4096,
          ...(this.atBlock !== null ? { blockNumber: this.atBlock } : {}),
        });
        return res.map((r: any) => (r.status === "success" ? { ok: true, value: r.result } : { ok: false, error: short(r.error) }));
      } catch {
        // The RPC itself failed; fall through to single calls so one bad batch doesn't blank everything.
      }
    }
    return pool(calls, 6, async (call) => {
      try {
        return { ok: true as const, value: await c.readContract({ ...(call as any), ...(this.atBlock !== null ? { blockNumber: this.atBlock } : {}) }) };
      } catch (e) {
        return { ok: false as const, error: short(e) };
      }
    });
  }

  async code(address: Address): Promise<Result<Hex>> {
    try {
      const c = await this.client();
      const at = this.atBlock !== null ? { blockNumber: this.atBlock } : {};
      return { ok: true, value: ((await c.getCode({ address, ...at })) ?? "0x") as Hex };
    } catch (e) {
      return { ok: false, error: short(e) };
    }
  }

  async blockNumber(): Promise<bigint | null> {
    try {
      return this.atBlock ?? (await (await this.client()).getBlockNumber());
    } catch {
      return null;
    }
  }
}

export { pool };
