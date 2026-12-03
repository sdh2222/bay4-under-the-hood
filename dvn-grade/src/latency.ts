// Per-DVN verification delay across several pathway records (the JSON that `collect` writes).
// Absolute delay depends on each pathway's block confirmations, so the comparable number is the lag
// behind the first DVN that verified the same message: every assigned DVN waits for the same confirmations.

import { dvnEntry, type Registry } from "@bay4/lzcheck";

export interface ReportVerification {
  dvn: string;
  name?: string | null;
  time: string;
  classification: string;
}

export interface ReportMessage {
  nonce: number;
  src: { time: string } | null;
  config: { confirmations: number; requiredDVNs: string[]; optionalDVNs: string[] } | null;
  verifications: ReportVerification[];
}

export interface PathwayReport {
  asOf?: string;
  generatedAt?: string;
  pathway: { srcEid: number; dstEid: number; srcChain?: string; dstChain?: string; dstOApp: string };
  messages: ReportMessage[];
  metrics: { dvn: string; name?: string | null; anomalies: unknown[] }[];
}

export interface DvnLatency {
  dvn: string;
  name: string;
  operatorId: string | null;
  assigned: number;
  verified: number;
  /** seconds from the send to this DVN's first normal verification */
  delayMedianSec: number | null;
  delayP95Sec: number | null;
  /** seconds behind the first DVN that verified the same message */
  lagMedianSec: number | null;
  lagP95Sec: number | null;
  /** messages where this DVN verified last among the assigned DVNs that verified */
  lastCount: number;
  anomalies: number;
}

export interface PathwayLatency {
  label: string;
  srcChain: string;
  dstChain: string;
  srcEid: number;
  dstEid: number;
  oapp: string;
  oappName: string | null;
  messages: number;
  confirmations: number[];
  from: string | null;
  to: string | null;
  dvns: DvnLatency[];
}

/** Nearest-rank percentile; null for an empty list. */
export function percentile(xs: number[], p: number): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
}

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const ts = (iso: string) => Date.parse(iso) / 1000;

export function pathwayLatency(r: PathwayReport, reg: Registry, oappName: string | null = null): PathwayLatency {
  const dst = r.pathway.dstEid;
  const per = new Map<string, { name: string; assigned: number; delays: number[]; lags: number[]; last: number }>();
  const slot = (dvn: string, name?: string | null) => {
    const k = dvn.toLowerCase();
    let s = per.get(k);
    if (!s) {
      s = { name: name ?? dvnEntry(reg, dst, k)?.name ?? k, assigned: 0, delays: [], lags: [], last: 0 };
      per.set(k, s);
    }
    if (name && s.name === k) s.name = name;
    return s;
  };
  const confs = new Set<number>();
  const sendTimes: number[] = [];
  for (const m of r.messages) {
    if (!m.config || !m.src) continue;
    confs.add(m.config.confirmations);
    const send = ts(m.src.time);
    sendTimes.push(send);
    const assigned = [...m.config.requiredDVNs, ...m.config.optionalDVNs].map((a) => a.toLowerCase());
    const first = new Map<string, number>();
    for (const v of m.verifications) {
      if (v.classification !== "normal") continue;
      const k = v.dvn.toLowerCase();
      if (!assigned.includes(k)) continue;
      const t = ts(v.time);
      if (!first.has(k) || t < first.get(k)!) first.set(k, t);
      slot(k, v.name);
    }
    for (const a of assigned) slot(a).assigned++;
    if (!first.size) continue;
    const earliest = Math.min(...first.values());
    const latest = Math.max(...first.values());
    for (const [k, t] of first) {
      const s = slot(k);
      s.delays.push(t - send);
      s.lags.push(t - earliest);
      if (first.size > 1 && t === latest && latest > earliest) s.last++;
    }
  }
  const anomalies = new Map(r.metrics.map((mt) => [mt.dvn.toLowerCase(), mt.anomalies.length]));
  const dvns: DvnLatency[] = [...per.entries()]
    .filter(([, s]) => s.assigned > 0)
    .map(([dvn, s]) => ({
      dvn,
      name: s.name,
      operatorId: dvnEntry(reg, dst, dvn)?.id ?? null,
      assigned: s.assigned,
      verified: s.delays.length,
      delayMedianSec: median(s.delays),
      delayP95Sec: percentile(s.delays, 95),
      lagMedianSec: median(s.lags),
      lagP95Sec: percentile(s.lags, 95),
      lastCount: s.last,
      anomalies: anomalies.get(dvn) ?? 0,
    }))
    .sort((a, b) => (a.lagMedianSec ?? Infinity) - (b.lagMedianSec ?? Infinity) || a.name.localeCompare(b.name));
  const chainName = (eid: number, key?: string) => reg.chains.find((c) => c.eid === eid)?.name ?? key ?? String(eid);
  const iso = (t: number) => new Date(t * 1000).toISOString().replace(".000Z", "Z");
  return {
    label: `${oappName ?? "OApp"} · ${chainName(r.pathway.srcEid, r.pathway.srcChain)} → ${chainName(dst, r.pathway.dstChain)}`,
    srcChain: chainName(r.pathway.srcEid, r.pathway.srcChain),
    dstChain: chainName(dst, r.pathway.dstChain),
    srcEid: r.pathway.srcEid,
    dstEid: dst,
    oapp: r.pathway.dstOApp.toLowerCase(),
    oappName,
    messages: sendTimes.length,
    confirmations: [...confs].sort((a, b) => a - b),
    from: sendTimes.length ? iso(Math.min(...sendTimes)) : null,
    to: sendTimes.length ? iso(Math.max(...sendTimes)) : null,
    dvns,
  };
}

export interface OperatorLatency {
  id: string;
  label: string;
  pathways: number;
  assigned: number;
  verified: number;
  /** median over every message of the lag behind the first DVN */
  lagMedianSec: number | null;
  lagP95Sec: number | null;
  lastCount: number;
}

/** Graded operators only; lags are pooled per message across pathways. */
export function operatorLatency(reports: { r: PathwayReport; p: PathwayLatency }[], reg: Registry): OperatorLatency[] {
  const pool = new Map<string, { pathways: Set<string>; assigned: number; verified: number; lags: number[]; last: number }>();
  for (const { p, r } of reports) {
    for (const d of p.dvns) {
      if (!d.operatorId || !reg.grades[d.operatorId]) continue;
      const s = pool.get(d.operatorId) ?? { pathways: new Set(), assigned: 0, verified: 0, lags: [], last: 0 };
      s.pathways.add(p.label);
      s.assigned += d.assigned;
      s.verified += d.verified;
      s.last += d.lastCount;
      s.lags.push(...lagsOf(r, d.dvn));
      pool.set(d.operatorId, s);
    }
  }
  return [...pool.entries()]
    .map(([id, s]) => ({
      id,
      label: reg.grades[id].label,
      pathways: s.pathways.size,
      assigned: s.assigned,
      verified: s.verified,
      lagMedianSec: median(s.lags),
      lagP95Sec: percentile(s.lags, 95),
      lastCount: s.last,
    }))
    .sort((a, b) => (a.lagMedianSec ?? Infinity) - (b.lagMedianSec ?? Infinity));
}

/** Lags of one DVN on one pathway record (same rule as pathwayLatency). */
function lagsOf(r: PathwayReport, dvn: string): number[] {
  const out: number[] = [];
  for (const m of r.messages) {
    if (!m.config) continue;
    const assigned = [...m.config.requiredDVNs, ...m.config.optionalDVNs].map((a) => a.toLowerCase());
    if (!assigned.includes(dvn)) continue;
    const first = new Map<string, number>();
    for (const v of m.verifications) {
      const k = v.dvn.toLowerCase();
      if (v.classification !== "normal" || !assigned.includes(k)) continue;
      const t = ts(v.time);
      if (!first.has(k) || t < first.get(k)!) first.set(k, t);
    }
    if (first.has(dvn)) out.push(first.get(dvn)! - Math.min(...first.values()));
  }
  return out;
}
