// Plain-text table and JSON output. Pure functions (browser-safe).

import type { AuditResult, LiveApproval } from "./audit.js";
import { FLAGS, type Flag } from "./flags.js";
import type { SkipReason } from "./logs.js";

/** Display labels for the flag codes. The codes themselves (JSON) do not change. */
export const FLAG_LABELS: Record<Flag, string> = {
  unlimited: "Unlimited",
  spender_unverified: "Unverified spender",
  spender_is_token_contract: "Spender is a token contract",
  recent_spender: "New spender (<30d)",
  token_unverified: "Unverified token",
};

const SKIP_LABELS: Record<SkipReason, string> = {
  not_approval: "other event",
  erc721_shape: "ERC-721",
  bad_shape: "malformed",
  owner_mismatch: "other owner",
  removed: "removed by reorg",
};

const WINDOW_LABELS: Record<AuditResult["logWindow"], string> = {
  full_history: "full history",
  requested: "requested range",
  recent_default: "recent blocks only (partial)",
};

const n = (x: number) => x.toLocaleString("en-US");
const clip = (s: string, max: number) => ([...s].length > max ? [...s].slice(0, max - 1).join("") + "~" : s);

/** Shortens a token amount for the table: 4 decimals, or 4 significant digits below 1. JSON keeps the exact value. */
export function shortAmount(s: string): string {
  const dot = s.indexOf(".");
  if (dot < 0) return s;
  const int = s.slice(0, dot);
  const frac = s.slice(dot + 1);
  const keep = int === "0" ? frac.match(/^0*/)![0].length + 4 : 4;
  return frac.length > keep ? `${int}.${frac.slice(0, keep)}~` : s;
}

function spenderType(a: LiveApproval): string {
  const s = a.spender;
  if (s.kind === "eoa") return s.delegatedTo ? `EOA, 7702 delegate ${s.delegatedTo.slice(0, 10)}` : "EOA";
  const parts = ["Contract", s.verified === null ? "verification unknown" : s.verified ? "verified" : "unverified"];
  if (s.name) parts.push(clip(s.name, 24));
  if (s.ageDays !== null) parts.push(`age ${s.ageDays}d`);
  return parts.join(", ");
}

function table(rows: string[][]): string {
  const widths = rows[0].map((_, c) => Math.max(...rows.map((r) => [...r[c]].length)));
  return rows
    .map((r) =>
      r
        .map((cell, c) => (c === r.length - 1 ? cell : cell + " ".repeat(widths[c] - [...cell].length)))
        .join("  ")
        .trimEnd(),
    )
    .join("\n");
}

export function formatTable(res: AuditResult): string {
  const c = res.counts;
  const skipped = (Object.entries(c.skippedLogs) as [SkipReason, number][])
    .filter(([, k]) => k > 0)
    .map(([r, k]) => `${SKIP_LABELS[r]} ${n(k)}`)
    .join(", ");
  const skippedTotal = Object.values(c.skippedLogs).reduce((a, b) => a + b, 0);
  const summary: [string, string][] = [
    ["Owner", res.owner],
    ["Chain", `${res.chain} (${res.chainId})`],
    ["Log scan", `blocks ${res.fromBlock} to ${res.toBlock} via ${res.logSource === "etherscan" ? "Etherscan" : "RPC"}, ${WINDOW_LABELS[res.logWindow]}`],
    ["Allowances", `read at block ${res.stateBlock}`],
    ["Source data", res.explorerInfo ? "Etherscan verification and deployment age" : "unavailable (no Etherscan data)"],
    ["Approval logs", `${n(c.erc20ApprovalLogs)} used${skippedTotal ? `, ${n(skippedTotal)} skipped (${skipped})` : ""}`],
    ["Pairs", `${n(c.pairs)} token/spender pairs: ${n(c.live)} live, ${n(c.zero)} zero, ${n(c.unreadable)} unreadable`],
    ["EOA spenders", n(c.eoaSpenders)],
    ["Flags", FLAGS.map((f) => `${FLAG_LABELS[f]} ${n(c.flagged[f])}`).join(", ")],
  ];
  const labelWidth = Math.max(...summary.map(([k]) => k.length));
  const lines = summary.map(([k, v]) => `${k.padEnd(labelWidth)}  ${v}`);
  lines.push("");

  if (res.approvals.length === 0) {
    lines.push(
      `No live allowances found in blocks ${res.fromBlock} to ${res.toBlock}.` +
        (res.logWindow === "recent_default" ? " Earlier blocks were not scanned; see Warnings." : ""),
    );
  } else {
    const rows = [["#", "Risk", "Token", "Token address", "Spender", "Spender type", "Allowance", "Last approved", "Flags"]];
    res.approvals.forEach((a, i) =>
      rows.push([
        String(i + 1),
        String(a.riskScore),
        clip(a.token.symbol ?? "?", 12),
        a.token.address,
        a.spender.address,
        spenderType(a),
        a.allowanceDisplay === "unlimited" ? "Unlimited" : clip(shortAmount(a.allowanceDisplay), 24),
        a.lastApproval.time ? a.lastApproval.time.slice(0, 10) : `block ${a.lastApproval.blockNumber}`,
        a.flags.map((f) => FLAG_LABELS[f]).join(", ") || "-",
      ]),
    );
    lines.push(table(rows));
  }
  if (res.unreadable.length) {
    lines.push("", `Not included, allowance could not be read (${n(res.unreadable.length)}):`);
    for (const u of res.unreadable.slice(0, 20)) lines.push(`  Token ${u.token}  Spender ${u.spender}  ${u.reason}`);
    if (res.unreadable.length > 20) lines.push(`  ${n(res.unreadable.length - 20)} more in the JSON output`);
  }
  if (res.warnings.length) {
    lines.push("", "Warnings:");
    for (const w of res.warnings) lines.push(`  ${w}`);
  }
  return lines.join("\n");
}

export function toJson(res: AuditResult): string {
  return JSON.stringify(res, null, 2) + "\n";
}
