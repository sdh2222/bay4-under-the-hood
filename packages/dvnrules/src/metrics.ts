import { ITEM_KEYS, type Snapshot } from "./index";

export type MetricGroup = "disclosure" | "signers" | "performance" | "evidence";
export type MetricKey = "disclosure" | "rpcQuorum" | "haltOnFailure" | "clientDiversity" | "soloRefusal"
  | "minQuorum" | "offlineTolerance" | "singleKeyShare" | "keyReuse"
  | "completion" | "delayP50" | "delayP95" | "lagP95" | "anomalies"
  | "readCoverage" | "signerCoverage" | "sampleSize";

export const METRIC_SOURCES = {
  hardening: "https://docs.layerzero.network/v2/workers/off-chain/gasolina-implementation#production-hardening-checklist",
  stack: "https://docs.layerzero.network/v2/concepts/modular-security/security-stack-dvns",
  diversity: "https://docs.layerzero.network/v2/concepts/modular-security/production-dvn-configuration",
  contract: "https://docs.layerzero.network/v2/workers/off-chain/dvn-technical-reference",
};

export type MetricDefinition = {
  key: MetricKey;
  group: MetricGroup;
  label: string;
  unit: "percent" | "seconds" | "count" | "boolean";
  order: "asc" | "desc";
  formula: string;
  caveat: string;
  source: keyof typeof METRIC_SOURCES;
};

/** Project-defined measurements, not a LayerZero score or a security certification. */
export const METRICS: MetricDefinition[] = [
  { key: "disclosure", group: "disclosure", label: "Disclosure coverage", unit: "percent", order: "desc", formula: "Disclosed items / 6 × 100", caveat: "Measures public evidence, not the quality of undisclosed operations.", source: "hardening" },
  { key: "rpcQuorum", group: "disclosure", label: "Independent RPC quorum ≥3", unit: "boolean", order: "desc", formula: "Evidence-backed interpretation: rpc3Plus", caveat: "Multiple URLs from one provider do not establish independent providers.", source: "hardening" },
  { key: "haltOnFailure", group: "disclosure", label: "Halts on RPC disagreement", unit: "boolean", order: "desc", formula: "Evidence-backed interpretation: haltOnFailure", caveat: "Unknown means the policy has not been verified.", source: "hardening" },
  { key: "clientDiversity", group: "disclosure", label: "Independent clients ≥2", unit: "boolean", order: "desc", formula: "Evidence-backed interpretation: clients2Plus", caveat: "Replicas of the same implementation are not independent clients.", source: "hardening" },
  { key: "soloRefusal", group: "disclosure", label: "Refuses sole required role", unit: "boolean", order: "desc", formula: "Evidence-backed interpretation: soloRefuse", caveat: "This is the original rubric's operator policy, not a measurement of every OApp's configuration.", source: "diversity" },
  { key: "minQuorum", group: "signers", label: "Minimum signer quorum", unit: "count", order: "desc", formula: "min(q) across readable multisig contracts", caveat: "Counts keys, not independent operators. Non-multisig adapters need a separate evaluation.", source: "hardening" },
  { key: "offlineTolerance", group: "signers", label: "Minimum offline tolerance", unit: "count", order: "desc", formula: "min(n − q) across valid q-of-n contracts", caveat: "Key-count availability margin only; shared infrastructure can fail together. Read alongside quorum.", source: "contract" },
  { key: "singleKeyShare", group: "signers", label: "Single-key contract share", unit: "percent", order: "asc", formula: "Readable contracts with q = 1 / readable quorum contracts × 100", caveat: "Unreadable deployments are excluded, not assumed safe. This is a contract count, not a chain count.", source: "hardening" },
  { key: "keyReuse", group: "signers", label: "Max observed key reuse", unit: "count", order: "asc", formula: "Maximum distinct chains sharing an observed signer address", caveat: "Observed lower bound on exposure; a shared key alone may not satisfy quorum. Larger networks have more opportunities for reuse.", source: "diversity" },
  { key: "completion", group: "performance", label: "Observed verification rate", unit: "percent", order: "desc", formula: "Normal verifications / configured assignments in the selected sample × 100", caveat: "Not uptime or an SLA: recent pending jobs, optional roles, and collection gaps affect the denominator.", source: "stack" },
  { key: "delayP50", group: "performance", label: "Median verification delay", unit: "seconds", order: "asc", formula: "Median(PayloadVerified time − PacketSent time)", caveat: "Includes finality waiting and destination inclusion. Compare the same pathway; faster does not mean safer.", source: "stack" },
  { key: "delayP95", group: "performance", label: "P95 verification delay", unit: "seconds", order: "asc", formula: "Nearest-rank P95 of normal verification delays", caveat: "Small samples make tail estimates unstable. No averaging of pathway percentiles.", source: "stack" },
  { key: "lagP95", group: "performance", label: "P95 relative lag", unit: "seconds", order: "asc", formula: "P95(time − earliest assigned normal verification for the same message)", caveat: "Descriptive lag in the existing collector; sole-verifier messages yield zero. Not a finality-adjusted speed or bottleneck score.", source: "stack" },
  { key: "anomalies", group: "performance", label: "Observed anomaly events", unit: "count", order: "asc", formula: "Collected no-source or payload-mismatch verification events", caveat: "An event count, not a message rate. Zero in a sample does not establish a clean 90-day history; absence needs investigation of collection coverage.", source: "stack" },
  { key: "readCoverage", group: "evidence", label: "Quorum read coverage", unit: "percent", order: "desc", formula: "Readable quorum contracts / collected active EVM deployments × 100", caveat: "Measures this dataset's visibility. RPC errors and incompatible interfaces are not security failures.", source: "contract" },
  { key: "signerCoverage", group: "evidence", label: "Complete signer sets", unit: "percent", order: "desc", formula: "Contracts with a complete enumerated signer set / readable quorum contracts × 100", caveat: "Partial enumeration cannot prove the absence of shared keys.", source: "contract" },
  { key: "sampleSize", group: "evidence", label: "Assigned sample size", unit: "count", order: "desc", formula: "Configured DVN assignments in the selected pathway sample", caveat: "Latest-N samples are not random or continuous monitoring; more observations do not certify security.", source: "stack" },
];

export type OperatorEvidence = { id?: string; key: string; label: string; address: string; snapshots: Record<string, Snapshot> };
export type DisclosureDataset = { asOf: string; snapshots: string[]; operators: OperatorEvidence[] };
export type SignerEvidence = {
  id: string;
  rows: { eid: number; address: string; status: string; quorum: number | null; signers: number | null; signerSet?: string[]; signerSetComplete?: boolean }[];
};
export type SignerDataset = { asOf: string; operators: SignerEvidence[] };
export type PerformanceEvidence = {
  dvn: string; operatorId: string | null; assigned: number; verified: number;
  delayMedianSec: number | null; delayP95Sec: number | null; lagP95Sec: number | null; anomalies: number;
};
export type PerformancePath = {
  label: string; from: string | null; to: string | null; confirmations: number[]; dvns: PerformanceEvidence[];
};
export type PerformanceDataset = { asOf: string; pathways: PerformancePath[] };
export type MetricReading = { value: number | null; note: string; sample: number | null };
export type MetricRow = { id: string; label: string; metrics: Record<MetricKey, MetricReading> };

const validCount = (n: number | null | undefined): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const percent = (a: number, b: number) => b > 0 && a <= b ? a / b * 100 : null;
const min = (ns: number[]) => ns.length ? Math.min(...ns) : null;
const flag = (v: boolean | null | undefined) => v === true ? 1 : v === false ? 0 : null;
const seconds = (v: number | null | undefined) => typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;

export function evaluateMetrics(op: OperatorEvidence, snapshot: string, signer?: SignerEvidence, performance?: PerformanceEvidence): MetricRow {
  const s = op.snapshots[snapshot];
  const rows = signer?.rows ?? [];
  const readable = rows.filter(r => r.status === "ok" && validCount(r.quorum) && r.quorum > 0 && (r.signers === null || (validCount(r.signers) && r.signers >= r.quorum)));
  const complete = readable.filter(r => validCount(r.signers) && r.signerSetComplete === true && new Set(r.signerSet?.map(a => a.toLowerCase())).size === r.signers);
  const sized = readable.filter(r => validCount(r.signers) && r.signers >= r.quorum!);
  const reuse = new Map<string, Set<number>>();
  for (const r of readable) for (const key of r.signerSet ?? []) {
    const k = key.toLowerCase();
    const chains = reuse.get(k) ?? new Set<number>();
    chains.add(r.eid);
    reuse.set(k, chains);
  }
  const assigned = performance && validCount(performance.assigned) ? performance.assigned : null;
  const verified = performance && validCount(performance.verified) && assigned !== null && performance.verified <= assigned ? performance.verified : null;
  const sampleNote = assigned === null ? "No sample for this operator on the selected pathway." : `${verified ?? "?"}/${assigned} configured assignments normally verified in the selected sample.`;
  const reading = (value: number | null, note: string, sample: number | null = null): MetricReading => ({ value, note, sample });
  const disclosureNote = `Public evidence snapshot: ${snapshot}. Unknown policies are not marked as failed.`;
  const readNote = `${readable.length}/${rows.length} collected deployments have a readable valid quorum.`;
  const time = (value: number | null | undefined) => reading(verified !== null && verified > 0 ? seconds(value) : null, sampleNote, verified);
  return {
    id: op.id ?? op.address.toLowerCase(), label: op.label,
    metrics: {
      disclosure: reading(s ? ITEM_KEYS.filter(k => s.items[k]?.status === "disclosed").length / ITEM_KEYS.length * 100 : null, disclosureNote),
      rpcQuorum: reading(flag(s?.interp.rpc3Plus), disclosureNote),
      haltOnFailure: reading(flag(s?.interp.haltOnFailure), disclosureNote),
      clientDiversity: reading(flag(s?.interp.clients2Plus), disclosureNote),
      soloRefusal: reading(flag(s?.interp.soloRefuse), disclosureNote),
      minQuorum: reading(min(readable.map(r => r.quorum!)), readNote),
      offlineTolerance: reading(min(sized.map(r => r.signers! - r.quorum!)), `${sized.length}/${rows.length} deployments have valid signer counts and quorum.`),
      singleKeyShare: reading(percent(readable.filter(r => r.quorum === 1).length, readable.length), readNote),
      keyReuse: reading(reuse.size ? Math.max(...[...reuse.values()].map(chains => chains.size)) : null, `${reuse.size} distinct observed keys; ${complete.length}/${readable.length} signer sets complete.`),
      completion: reading(assigned !== null && verified !== null ? percent(verified, assigned) : null, sampleNote, assigned),
      delayP50: time(performance?.delayMedianSec),
      delayP95: time(performance?.delayP95Sec),
      lagP95: time(performance?.lagP95Sec),
      anomalies: reading(performance && validCount(performance.anomalies) ? performance.anomalies : null, "Collected event count; inspect the pathway record before concluding that an event is malicious.", assigned),
      readCoverage: reading(signer ? percent(readable.length, rows.length) : null, readNote),
      signerCoverage: reading(signer ? percent(complete.length, readable.length) : null, `${complete.length}/${readable.length} readable contracts have fully enumerated signer sets.`),
      sampleSize: reading(assigned, sampleNote, assigned),
    },
  };
}

/** Rank a single metric, with ties sharing rank. Unknown and low-sample results never get a rank. */
export function rankMetric(rows: MetricRow[], definition: MetricDefinition, minSamples: number): { row: MetricRow; rank: number | null; limited: boolean }[] {
  const eligible = (row: MetricRow) => {
    const m = row.metrics[definition.key];
    return m.value !== null && Number.isFinite(m.value) && !(definition.group === "performance" && definition.key !== "anomalies" && (m.sample ?? 0) < minSamples);
  };
  const sorted = [...rows].sort((a, b) => {
    if (eligible(a) !== eligible(b)) return eligible(a) ? -1 : 1;
    if (eligible(a)) {
      const delta = a.metrics[definition.key].value! - b.metrics[definition.key].value!;
      if (delta) return definition.order === "desc" ? -delta : delta;
    }
    return a.label.localeCompare(b.label);
  });
  let rank = 0;
  let previous: number | null = null;
  return sorted.map((row, i) => {
    const m = row.metrics[definition.key];
    if (!eligible(row)) return { row, rank: null, limited: m.value !== null };
    if (m.value !== previous) rank = i + 1;
    previous = m.value;
    return { row, rank, limited: false };
  });
}
