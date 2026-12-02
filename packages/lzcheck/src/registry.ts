/**
 * The LayerZero registry this tool reads from: chains, their V2 contracts, public RPCs,
 * DVN names, OApp names, and the operator grades from the disclosure dataset.
 *
 * Source: https://metadata.layerzero-api.com/v1/metadata (LayerZero's own metadata API).
 * scripts/build-registry.ts trims it into data/registry.json and data/oapps.json.
 */

export type Address = `0x${string}`;

export type ChainInfo = {
  eid: number;
  key: string;
  name: string;
  /** "evm", "solana", "aptos", ... Only "evm" chains are read. */
  type: string;
  chainId: number | null;
  status: string | null;
  endpointV2: Address | null;
  sendUln302: Address | null;
  receiveUln302: Address | null;
  deadDVN: Address | null;
  blockedMessageLib: Address | null;
  /** Public RPCs from the metadata, best rank first. Empty when LayerZero lists none. */
  rpcs: string[];
  explorer: string | null;
};

export type DvnEntry = { name: string; id: string; deprecated?: boolean };

export type Unmet = { level: 1 | 2; rule: string; item?: string; why: string };

/** A grade from the disclosure dataset (packages/dvnrules). Only operators in that dataset have one. */
export type OperatorGrade = { label: string; grade: 0 | 1 | 2; asOf: string; unmet: Unmet[] };

export type Registry = {
  generatedAt: string;
  source: string;
  chains: ChainInfo[];
  /** eid -> lower-case DVN address -> entry */
  dvns: Record<string, Record<string, DvnEntry>>;
  /** DVN id (as in `dvns`) -> grade */
  grades: Record<string, OperatorGrade>;
  gradesAsOf: string | null;
};

/** eid -> lower-case OApp address -> project name */
export type OAppNames = Record<string, Record<string, string>>;

export const METADATA_URL = "https://metadata.layerzero-api.com/v1/metadata";

type RawDeployment = {
  version?: number;
  eid?: string;
  stage?: string;
  endpointV2?: { address: string };
  sendUln302?: { address: string };
  receiveUln302?: { address: string };
  deadDVN?: { address: string };
  blockedMessageLib?: { address: string };
};

type RawChain = {
  chainKey?: string;
  chainName?: string;
  chainDetails?: { chainType?: string; nativeChainId?: number; chainStatus?: string; name?: string };
  deployments?: RawDeployment[];
  rpcs?: { url: string; rank?: number }[];
  blockExplorers?: { url: string }[];
  dvns?: Record<string, { canonicalName?: string; id?: string; version?: number; deprecated?: boolean }>;
  addressToOApp?: Record<string, { id?: string; canonicalName?: string }>;
};

const addr = (v: { address: string } | undefined): Address | null =>
  v?.address && /^0x[0-9a-fA-F]{40}$/.test(v.address) ? (v.address.toLowerCase() as Address) : null;

/** Some chains are listed only by their lower-case key ("unichain"); capitalise those. */
export const prettyName = (n: string) => (n === n.toLowerCase() ? n.charAt(0).toUpperCase() + n.slice(1) : n);

/** Every mainnet V2 deployment in the raw metadata, one entry per eid. */
export function buildChains(raw: Record<string, RawChain>): ChainInfo[] {
  const out: ChainInfo[] = [];
  for (const [key, c] of Object.entries(raw)) {
    const type = c.chainDetails?.chainType ?? "unknown";
    for (const d of c.deployments ?? []) {
      if (d.version !== 2 || d.stage !== "mainnet" || !d.eid) continue;
      const evm = type === "evm";
      out.push({
        eid: Number(d.eid),
        key,
        name: prettyName(c.chainDetails?.name ?? c.chainName ?? key),
        type,
        chainId: c.chainDetails?.nativeChainId ?? null,
        status: c.chainDetails?.chainStatus ?? null,
        endpointV2: evm ? addr(d.endpointV2) : null,
        sendUln302: evm ? addr(d.sendUln302) : null,
        receiveUln302: evm ? addr(d.receiveUln302) : null,
        deadDVN: evm ? addr(d.deadDVN) : null,
        blockedMessageLib: evm ? addr(d.blockedMessageLib) : null,
        rpcs: evm
          ? [...(c.rpcs ?? [])]
              .filter((r) => /^https:\/\//.test(r.url) && !/\$\{|\{.*\}/.test(r.url))
              .sort((a, b) => (a.rank ?? 9) - (b.rank ?? 9))
              .map((r) => r.url)
              .slice(0, 4)
          : [],
        explorer: c.blockExplorers?.[0]?.url ?? null,
      });
    }
  }
  return out.sort((a, b) => a.eid - b.eid);
}

/** DVN names per eid. Only V2 DVNs. */
export function buildDvns(raw: Record<string, RawChain>, chains: ChainInfo[]): Registry["dvns"] {
  const out: Registry["dvns"] = {};
  for (const ch of chains) {
    const map: Record<string, DvnEntry> = {};
    for (const [a, d] of Object.entries(raw[ch.key]?.dvns ?? {})) {
      if (d.version !== 2 || !d.id) continue;
      map[a.toLowerCase()] = { name: d.canonicalName ?? d.id, id: d.id, ...(d.deprecated ? { deprecated: true } : {}) };
    }
    out[String(ch.eid)] = map;
  }
  return out;
}

export function buildOAppNames(raw: Record<string, RawChain>, chains: ChainInfo[]): OAppNames {
  const out: OAppNames = {};
  for (const ch of chains) {
    const map: Record<string, string> = {};
    for (const [a, o] of Object.entries(raw[ch.key]?.addressToOApp ?? {})) {
      if (/^0x[0-9a-fA-F]{40}$/.test(a)) map[a.toLowerCase()] = o.canonicalName ?? o.id ?? "";
    }
    if (Object.keys(map).length) out[String(ch.eid)] = map;
  }
  return out;
}

export function chainByEid(reg: Registry, eid: number): ChainInfo | undefined {
  return reg.chains.find((c) => c.eid === eid);
}

/** Finds a chain by eid ("30101"), key ("ethereum"), name ("Ethereum") or native chain id ("1"). */
export function findChain(reg: Registry, q: string): ChainInfo | undefined {
  const s = q.trim().toLowerCase();
  const n = Number(s);
  return (
    reg.chains.find((c) => c.key === s) ??
    reg.chains.find((c) => c.name.toLowerCase() === s) ??
    (Number.isInteger(n) ? reg.chains.find((c) => c.eid === n) ?? reg.chains.find((c) => c.chainId === n && c.type === "evm") : undefined)
  );
}

export function dvnEntry(reg: Registry, eid: number, address: string): DvnEntry | null {
  return reg.dvns[String(eid)]?.[address.toLowerCase()] ?? null;
}
