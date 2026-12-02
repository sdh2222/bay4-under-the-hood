// Approval log parsing and dedupe. Pure functions, no I/O.
//
// ERC-20 and ERC-721 share the Approval topic0. Shapes handled:
// - 3 topics (owner, spender indexed), value in data: standard ERC-20. If data is not one word, the pair is
//   still kept (liveness comes from allowance(), not the logged value); the value is the first word or null.
// - 2 topics (only owner indexed), data = spender word + value word: a real ERC-20 variant (seen on mainnet).
// - 4 topics: ERC-721 (tokenId indexed). Skipped.
// Everything skipped is counted by reason.

import { getAddress, toEventSelector, type Address, type Hex } from "viem";

export const APPROVAL_TOPIC0: Hex = toEventSelector("Approval(address,address,uint256)");

/** A log as Etherscan (timeStamp) or JSON-RPC (blockTimestamp, optional) returns it. */
export interface RawLog {
  address: string;
  topics: string[];
  data: string;
  blockNumber: string;
  transactionHash: string;
  logIndex: string;
  timeStamp?: string;
  blockTimestamp?: string;
  removed?: boolean;
}

export interface ApprovalLog {
  token: Address;
  owner: Address;
  spender: Address;
  /** Logged value; null when the log carried no value word. */
  value: bigint | null;
  blockNumber: number;
  /** Unix seconds, or null when the source did not include it. */
  timestamp: number | null;
  txHash: Hex;
  logIndex: number;
}

export type SkipReason = "not_approval" | "erc721_shape" | "bad_shape" | "owner_mismatch" | "removed";

export type ParseResult = { ok: true; log: ApprovalLog } | { ok: false; reason: SkipReason };

// Etherscan returns "0x" for zero (logIndex 0, for example).
export function hexToNum(h: string | undefined): number {
  if (h === undefined || h === "" || h === "0x") return 0;
  return Number(BigInt(h));
}

const WORD = /^0x[0-9a-fA-F]{64}$/;
const HEX = /^0x(?:[0-9a-fA-F]{2})*$/;

/** Address from a 32-byte topic. Rejects topics whose upper 12 bytes are not zero. */
export function topicToAddress(topic: string): Address | null {
  if (!WORD.test(topic)) return null;
  if (!/^0x0{24}/.test(topic)) return null;
  return getAddress("0x" + topic.slice(26));
}

export function parseApprovalLog(raw: RawLog, owner?: string): ParseResult {
  if (raw.removed) return { ok: false, reason: "removed" };
  const t0 = raw.topics[0]?.toLowerCase();
  if (t0 !== APPROVAL_TOPIC0) return { ok: false, reason: "not_approval" };
  if (raw.topics.length === 4) return { ok: false, reason: "erc721_shape" };
  if (!HEX.test(raw.data)) return { ok: false, reason: "bad_shape" };
  const words = (raw.data.length - 2) / 64;
  const word = (i: number) => "0x" + raw.data.slice(2 + 64 * i, 2 + 64 * (i + 1));
  let spender: Address | null;
  let value: bigint | null;
  if (raw.topics.length === 3) {
    spender = topicToAddress(raw.topics[2]);
    value = words >= 1 ? BigInt(word(0)) : null;
  } else if (raw.topics.length === 2 && words >= 2) {
    spender = topicToAddress(word(0));
    value = BigInt(word(1));
  } else {
    return { ok: false, reason: "bad_shape" };
  }
  const logOwner = topicToAddress(raw.topics[1]);
  if (!logOwner || !spender) return { ok: false, reason: "bad_shape" };
  if (owner && logOwner.toLowerCase() !== owner.toLowerCase()) return { ok: false, reason: "owner_mismatch" };
  const ts = raw.timeStamp ?? raw.blockTimestamp;
  return {
    ok: true,
    log: {
      token: getAddress(raw.address),
      owner: logOwner,
      spender,
      value,
      blockNumber: hexToNum(raw.blockNumber),
      timestamp: ts === undefined ? null : hexToNum(ts),
      txHash: raw.transactionHash.toLowerCase() as Hex,
      logIndex: hexToNum(raw.logIndex),
    },
  };
}

export interface ParsedLogs {
  logs: ApprovalLog[];
  skipped: Record<SkipReason, number>;
  skippedRows: { raw: RawLog; reason: SkipReason }[];
}

export function parseApprovalLogs(raws: RawLog[], owner?: string): ParsedLogs {
  const skipped: Record<SkipReason, number> = {
    not_approval: 0,
    erc721_shape: 0,
    bad_shape: 0,
    owner_mismatch: 0,
    removed: 0,
  };
  const logs: ApprovalLog[] = [];
  const skippedRows: ParsedLogs["skippedRows"] = [];
  for (const raw of raws) {
    const r = parseApprovalLog(raw, owner);
    if (r.ok) {
      logs.push(r.log);
    } else {
      skipped[r.reason]++;
      skippedRows.push({ raw, reason: r.reason });
    }
  }
  return { logs, skipped, skippedRows };
}

/** Drops repeated (txHash, logIndex) rows, which page and chunk overlaps produce. Keeps first-seen order. */
export function dedupeRawLogs(raws: RawLog[]): RawLog[] {
  const seen = new Set<string>();
  const out: RawLog[] = [];
  for (const r of raws) {
    const k = `${r.transactionHash.toLowerCase()}:${hexToNum(r.logIndex)}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(r);
  }
  return out;
}

export interface ApprovalPair {
  token: Address;
  spender: Address;
  /** Number of Approval events seen for this pair. */
  events: number;
  /** The latest Approval event by (block, logIndex). */
  last: ApprovalLog;
}

export const pairKey = (token: string, spender: string) => `${token.toLowerCase()}:${spender.toLowerCase()}`;

const isLater = (a: ApprovalLog, b: ApprovalLog) =>
  a.blockNumber > b.blockNumber || (a.blockNumber === b.blockNumber && a.logIndex > b.logIndex);

/** One entry per (token, spender), keeping the latest event. Output is sorted by token, then spender. */
export function dedupePairs(logs: ApprovalLog[]): ApprovalPair[] {
  const byKey = new Map<string, ApprovalPair>();
  for (const log of logs) {
    const k = pairKey(log.token, log.spender);
    const cur = byKey.get(k);
    if (!cur) {
      byKey.set(k, { token: log.token, spender: log.spender, events: 1, last: log });
    } else {
      cur.events++;
      if (isLater(log, cur.last)) cur.last = log;
    }
  }
  return [...byKey.values()].sort((a, b) =>
    a.token.toLowerCase() === b.token.toLowerCase()
      ? a.spender.toLowerCase().localeCompare(b.spender.toLowerCase())
      : a.token.toLowerCase().localeCompare(b.token.toLowerCase()),
  );
}

/** topic1 filter value for an owner address. */
export function ownerTopic(owner: string): Hex {
  return ("0x" + owner.toLowerCase().replace(/^0x/, "").padStart(64, "0")) as Hex;
}
