// Per-message DVN status and the per-DVN summary. Pure: no chain reads.

import { median, percentileNearestRank, worstClassification, type Classification } from "./classify.js";

export interface SumVerification {
  dvn: string;
  tx: string;
  block: number;
  time: string;
  payloadHash: string;
  classification: Classification;
  /** Seconds from the source PacketSent block to this verification; null unless normal. */
  latencySec: number | null;
  /** Source-chain blocks from the send block to the last source block at or before this verification; null unless normal. */
  latencySrcBlocks: number | null;
  outboundNonce: number;
}

export interface SumMessage {
  nonce: number;
  /** A PacketSent exists on the source chain for this nonce. */
  sent: boolean;
  sourcePayloadHash: string | null;
  /** Receive config in effect at the send; null when not read. */
  config: { requiredDVNs: string[]; optionalDVNs: string[] } | null;
  /** The send window was cut off by the destination chain head, so a missing verification may still come. */
  windowOpen: boolean;
  verifications: SumVerification[];
}

export type DvnRole = "required" | "optional" | "unlisted";
export type DvnStatus = "verified" | "late" | "missing" | "pending";

export interface MessageDvn {
  dvn: string;
  role: DvnRole;
  /** verified/late: has a normal verification (late: its first one came after lateSec). missing: none, window closed. pending: none yet, window still open. */
  status: DvnStatus;
  /** Worst classification among this DVN's verifications of this nonce; null when it posted none. */
  classification: Classification | null;
  /** First normal verification. */
  tx: string | null;
  time: string | null;
  latencySec: number | null;
  latencySrcBlocks: number | null;
}

const lc = (s: string) => s.toLowerCase();

/** The earliest normal verification by `dvn` (by latency, then block). */
export function firstNormal(m: SumMessage, dvn: string): SumVerification | null {
  const xs = m.verifications.filter((v) => lc(v.dvn) === lc(dvn) && v.classification === "normal" && v.latencySec !== null);
  if (!xs.length) return null;
  return xs.reduce((a, b) => (b.latencySec! < a.latencySec! || (b.latencySec === a.latencySec && b.block < a.block) ? b : a));
}

export function dvnRole(m: SumMessage, dvn: string): DvnRole {
  if (m.config?.requiredDVNs.some((d) => lc(d) === lc(dvn))) return "required";
  if (m.config?.optionalDVNs.some((d) => lc(d) === lc(dvn))) return "optional";
  return "unlisted";
}

export function statusOf(m: SumMessage, dvn: string, lateSec: number): DvnStatus {
  const v = firstNormal(m, dvn);
  if (v) return v.latencySec! > lateSec ? "late" : "verified";
  return m.windowOpen ? "pending" : "missing";
}

/** One row per DVN that is in the config or posted a verification for this nonce. Config order first, then the rest by address. */
export function messageDvns(m: SumMessage, lateSec: number): MessageDvn[] {
  if (!m.sent) return [];
  const listed = [...(m.config?.requiredDVNs ?? []), ...(m.config?.optionalDVNs ?? [])].map(lc);
  const others = [...new Set(m.verifications.map((v) => lc(v.dvn)))].filter((d) => !listed.includes(d)).sort();
  return [...new Set(listed), ...others].map((dvn) => {
    const v = firstNormal(m, dvn);
    return {
      dvn,
      role: dvnRole(m, dvn),
      status: statusOf(m, dvn, lateSec),
      classification: worstClassification(m.verifications.filter((x) => lc(x.dvn) === dvn).map((x) => x.classification)),
      tx: v?.tx ?? null,
      time: v?.time ?? null,
      latencySec: v?.latencySec ?? null,
      latencySrcBlocks: v?.latencySrcBlocks ?? null,
    };
  });
}

export interface DvnAnomaly {
  nonce: number;
  kind: Classification;
  tx: string;
  block: number;
  time: string;
  payloadHash: string;
  sourcePayloadHash: string | null;
  outboundNonceAtVerification: number;
}

export interface DvnMetric {
  dvn: string;
  /** Sent messages whose config lists this DVN as required. */
  assigned: number;
  /** Sent messages whose config lists this DVN as optional. */
  assignedOptional: number;
  /** Sent messages with at least one normal verification by this DVN (late ones included). */
  verified: number;
  /** Of `verified`, those whose first normal verification came after lateSec. */
  late: number;
  /** Required or optional, no normal verification, window closed. */
  missing: number;
  /** Required or optional, no normal verification yet, window still open. */
  pending: number;
  /** Required messages verified / required messages with a closed window or a verification. null when that is 0. */
  uptime: number | null;
  latencyMedianSec: number | null;
  latencyP90Sec: number | null;
  latencyP95Sec: number | null;
  latencyMedianSrcBlocks: number | null;
  latencyP95SrcBlocks: number | null;
  anomalies: DvnAnomaly[];
  /** Required, no normal verification, window closed. */
  missedAssigned: number[];
  lateNonces: number[];
  pendingNonces: number[];
}

/** DVNs in any message's config or verifications, sorted by address. */
export function dvnSet(messages: SumMessage[]): string[] {
  const s = new Set<string>();
  for (const m of messages) {
    for (const d of m.config?.requiredDVNs ?? []) s.add(lc(d));
    for (const d of m.config?.optionalDVNs ?? []) s.add(lc(d));
    for (const v of m.verifications) s.add(lc(v.dvn));
  }
  return [...s].sort();
}

const round4 = (x: number) => Math.round(x * 10000) / 10000;

export function dvnMetric(messages: SumMessage[], dvn: string, lateSec: number): DvnMetric {
  const d = lc(dvn);
  const sent = messages.filter((m) => m.sent && m.config);
  const required = sent.filter((m) => dvnRole(m, d) === "required");
  const optional = sent.filter((m) => dvnRole(m, d) === "optional");
  const listed = [...required, ...optional];
  // latency stats use every sent message this DVN verified, listed or not
  const verifiedMsgs = messages.filter((m) => m.sent && firstNormal(m, d));
  const firsts = verifiedMsgs.map((m) => firstNormal(m, d)!);
  const latencies = firsts.map((v) => v.latencySec!);
  const blocks = firsts.map((v) => v.latencySrcBlocks).filter((b): b is number => b !== null);
  const st = (m: SumMessage) => statusOf(m, d, lateSec);
  const reqCounted = required.filter((m) => st(m) !== "pending");
  const reqVerified = required.filter((m) => st(m) === "verified" || st(m) === "late");
  return {
    dvn: d,
    assigned: required.length,
    assignedOptional: optional.length,
    verified: verifiedMsgs.length,
    late: verifiedMsgs.filter((m) => st(m) === "late").length,
    missing: listed.filter((m) => st(m) === "missing").length,
    pending: listed.filter((m) => st(m) === "pending").length,
    uptime: reqCounted.length > 0 ? round4(reqVerified.length / reqCounted.length) : null,
    latencyMedianSec: median(latencies),
    latencyP90Sec: percentileNearestRank(latencies, 0.9),
    latencyP95Sec: percentileNearestRank(latencies, 0.95),
    latencyMedianSrcBlocks: median(blocks),
    latencyP95SrcBlocks: percentileNearestRank(blocks, 0.95),
    anomalies: messages.flatMap((m) =>
      m.verifications
        .filter((v) => lc(v.dvn) === d && v.classification !== "normal")
        .map((v) => ({
          nonce: m.nonce,
          kind: v.classification,
          tx: v.tx,
          block: v.block,
          time: v.time,
          payloadHash: v.payloadHash,
          sourcePayloadHash: m.sourcePayloadHash,
          outboundNonceAtVerification: v.outboundNonce,
        })),
    ),
    missedAssigned: required.filter((m) => st(m) === "missing").map((m) => m.nonce),
    lateNonces: verifiedMsgs.filter((m) => st(m) === "late").map((m) => m.nonce),
    pendingNonces: listed.filter((m) => st(m) === "pending").map((m) => m.nonce),
  };
}

export function dvnMetrics(messages: SumMessage[], lateSec: number): DvnMetric[] {
  return dvnSet(messages).map((d) => dvnMetric(messages, d, lateSec));
}
