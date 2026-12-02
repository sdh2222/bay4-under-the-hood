/**
 * Pure rules: given what was read from chain, say what can go wrong. No I/O here.
 *
 * Sources for each rule (LayerZero-v2, packages/layerzero-v2/evm/messagelib/contracts/uln):
 * - UlnBase.getUlnConfig: each of confirmations / requiredDVNs / optionalDVNs falls back to the
 *   default on its own when the app value is 0 (DEFAULT); NIL (uint8.max, uint64.max) means "none".
 * - ReceiveUlnBase._verified: a DVN's verification counts only if the confirmations it submitted
 *   are >= the receive config's confirmations. DVNs submit the send side's confirmations.
 */

import type { Address, OperatorGrade } from "./registry.js";

export const NIL_DVN_COUNT = 255;
export const NIL_CONFIRMATIONS = 2n ** 64n - 1n;

export type RawUln = {
  confirmations: bigint;
  requiredDVNCount: number;
  optionalDVNCount: number;
  optionalDVNThreshold: number;
  requiredDVNs: readonly Address[];
  optionalDVNs: readonly Address[];
};

export type FieldSource = "default" | "custom" | "none";
export type Sources = { confirmations: FieldSource; required: FieldSource; optional: FieldSource };

/** Reads which fields of the effective config come from LayerZero's default (getAppUlnConfig). */
export function fieldSources(app: RawUln): Sources {
  const count = (n: number): FieldSource => (n === 0 ? "default" : n === NIL_DVN_COUNT ? "none" : "custom");
  return {
    confirmations: app.confirmations === 0n ? "default" : app.confirmations === NIL_CONFIRMATIONS ? "none" : "custom",
    required: count(app.requiredDVNCount),
    optional: count(app.optionalDVNCount),
  };
}

export type Dvn = {
  address: Address;
  name: string | null;
  id: string | null;
  deprecated: boolean;
  dead: boolean;
  quorum: number | null;
  signers: number | null;
  grade: OperatorGrade | null;
};

export type LibKind = "uln302" | "blocked" | "other";

/** One side of a pathway: the send config on the source chain, or the receive config on the destination. */
export type Side = {
  chainEid: number;
  lib: Address | null;
  libKind: LibKind | null;
  libDefault: boolean | null;
  confirmations: number | null;
  required: Dvn[];
  optional: Dvn[];
  threshold: number;
  source: Sources | null;
  /** Set when the config could not be read. */
  error: string | null;
};

export type Severity = "high" | "unknown" | "medium" | "low" | "info";
export const SEVERITY_ORDER: Severity[] = ["high", "unknown", "medium", "low", "info"];
export const SEVERITY_LABEL: Record<Severity, string> = {
  high: "High",
  unknown: "Unchecked",
  medium: "Medium",
  low: "Low",
  info: "Info",
};

export type Finding = { severity: Severity; code: string; text: string };

export const worst = (fs: Finding[]): Severity | null =>
  SEVERITY_ORDER.find((s) => fs.some((f) => f.severity === s)) ?? null;

export const dvnLabel = (d: Dvn) => d.name ?? `${d.address.slice(0, 6)}…${d.address.slice(-4)}`;
const list = (ds: Dvn[]) => ds.map(dvnLabel).join(", ");

export function isClosed(s: Side | null): boolean {
  return !!s && (s.libKind === "blocked" || s.required.some((d) => d.dead));
}

/**
 * Findings for one direction of a pathway. `send` is the source chain's send config,
 * `receive` the destination chain's receive config. A null side was not read (reported elsewhere).
 */
export function directionFindings(send: Side | null, receive: Side | null, from: string, to: string): Finding[] {
  if (isClosed(send) || isClosed(receive)) {
    return [{ severity: "info", code: "closed", text: `${from}→${to}: pathway closed (blocked library or dead DVN)` }];
  }
  const out: Finding[] = [];
  if (receive?.error) out.push({ severity: "unknown", code: "receive_unread", text: `${to}: receive config unreadable: ${receive.error}` });
  if (send?.error) out.push({ severity: "unknown", code: "send_unread", text: `${from}: send config unreadable: ${send.error}` });

  const r = receive && !receive.error ? receive : null;
  const s = send && !send.error ? send : null;

  if (r) {
    const n = r.required.length + r.threshold;
    if (n === 1) {
      const only = r.required[0] ?? r.optional[0];
      out.push({
        severity: "high",
        code: "single_verifier",
        text: `${from}→${to}: a single DVN${only ? ` (${dvnLabel(only)})` : ""} can verify messages alone`,
      });
    }
    // Optional left at default only matters when the default actually holds optional DVNs today.
    if (r.source && (r.source.required === "default" || (r.source.optional === "default" && r.optional.length > 0))) {
      out.push({
        severity: "medium",
        code: "inherits_default",
        text: `${from}→${to}: DVN set inherits the LayerZero default and changes whenever the default changes`,
      });
    }
    if (r.source?.confirmations === "default") {
      out.push({ severity: "low", code: "default_confirmations", text: `${from}→${to}: block confirmations inherit the default` });
    }
    if (r.libDefault) {
      out.push({ severity: "low", code: "default_library", text: `${to}: receive library not pinned (uses default)` });
    }
    if (r.libKind === "other") {
      out.push({ severity: "unknown", code: "other_library", text: `${to}: receive library ${r.lib} is not the registry ReceiveUln302` });
    }
    const all = [...r.required, ...r.optional];
    const deprecated = all.filter((d) => d.deprecated);
    if (deprecated.length) {
      out.push({ severity: "medium", code: "deprecated_dvn", text: `${to}: deprecated DVN in use: ${list(deprecated)}` });
    }
    const unlisted = all.filter((d) => !d.id && !d.dead);
    if (unlisted.length) {
      out.push({ severity: "low", code: "unlisted_dvn", text: `${to}: DVN not in the LayerZero registry (self-run or unlisted): ${list(unlisted)}` });
    }
  }

  if (r && s) {
    const sendAll = [...s.required, ...s.optional];
    const sendIds = new Set(sendAll.map((d) => d.id).filter(Boolean) as string[]);
    const sendHasUnlisted = sendAll.some((d) => !d.id);
    const missing = r.required.filter((d) => d.id && !sendIds.has(d.id));
    const unmatchable = r.required.filter((d) => !d.id);
    if (missing.length) {
      out.push({
        severity: sendHasUnlisted ? "unknown" : "high",
        code: "dvn_not_on_send",
        text: `${from}→${to}: required DVN ${list(missing)} missing from the send config; messages will not verify`,
      });
    }
    if (unmatchable.length) {
      out.push({ severity: "unknown", code: "dvn_unmatched", text: `${from}→${to}: unlisted DVN ${list(unmatchable)} cannot be matched against the send config` });
    }
    if (r.threshold > 0) {
      const matched = r.optional.filter((d) => d.id && sendIds.has(d.id)).length;
      if (matched < r.threshold) {
        out.push({
          severity: sendHasUnlisted ? "unknown" : "high",
          code: "optional_short_on_send",
          text: `${from}→${to}: receive requires ${r.threshold} optional DVNs; send config pays only ${matched}`,
        });
      }
    }
    if (s.confirmations !== null && r.confirmations !== null && s.confirmations < r.confirmations) {
      out.push({
        severity: "high",
        code: "confirmations_short",
        text: `${from}→${to}: send confirmations (${s.confirmations}) below the receive requirement (${r.confirmations}); messages will not verify`,
      });
    }
    const recvIds = new Set([...r.required, ...r.optional].map((d) => d.id).filter(Boolean) as string[]);
    const extra = sendAll.filter((d) => d.id && !recvIds.has(d.id) && !d.dead);
    if (extra.length) {
      out.push({ severity: "low", code: "extra_send_dvn", text: `${from}→${to}: send config pays DVNs not required on receive: ${list(extra)}` });
    }
  }
  return out;
}

// ---------------------------------------------------------------- who can change the config

export type AdminKind = {
  address: Address;
  kind: "zero" | "eoa" | "eoa7702" | "multisig" | "timelock" | "contract" | "unread";
  /** "Safe" (getThreshold/getOwners) or "OneSig" (threshold/getSigners) */
  flavor?: string;
  threshold?: number;
  owners?: number;
  delaySec?: number;
  error?: string;
};

export const ZERO: Address = "0x0000000000000000000000000000000000000000";

/** EOA, EIP-7702 delegated EOA (code 0xef0100 + 20 bytes), or contract. */
export function codeKind(code: string): "eoa" | "eoa7702" | "contract" {
  const c = code.toLowerCase();
  if (c === "0x" || c === "") return "eoa";
  if (c.startsWith("0xef0100") && c.length === 2 + 46) return "eoa7702";
  return "contract";
}

function describeAdmin(a: AdminKind): string {
  switch (a.kind) {
    case "eoa":
      return `EOA ${a.address}`;
    case "eoa7702":
      return `EIP-7702 EOA ${a.address}`;
    case "multisig":
      return `${a.threshold}/${a.owners} ${a.flavor ?? "multisig"} ${a.address}`;
    case "timelock":
      return `timelock, ${fmtDelay(a.delaySec ?? 0)} delay, ${a.address}`;
    case "contract":
      return `unidentified contract ${a.address}`;
    case "zero":
      return "none";
    default:
      return `unreadable${a.error ? ` (${a.error})` : ""}`;
  }
}

export function fmtDelay(sec: number): string {
  if (sec >= 86400) return `${+(sec / 86400).toFixed(1)}d`;
  if (sec >= 3600) return `${+(sec / 3600).toFixed(1)}h`;
  return `${sec}s`;
}

export function adminFindings(owner: AdminKind | null, delegate: AdminKind | null): Finding[] {
  const out: Finding[] = [];
  const single = (a: AdminKind) => a.kind === "eoa" || a.kind === "eoa7702" || (a.kind === "multisig" && a.threshold === 1);
  if (delegate) {
    if (delegate.kind === "zero") {
      out.push({ severity: "info", code: "no_delegate", text: "No delegate set; only the OApp contract itself can change its config" });
    } else if (single(delegate)) {
      out.push({ severity: "high", code: "delegate_single_key", text: `Delegate is a single key (${describeAdmin(delegate)}); it can change DVN config alone` });
    } else if (delegate.kind === "contract" || delegate.kind === "unread") {
      out.push({ severity: "unknown", code: "delegate_unknown", text: `Delegate: ${describeAdmin(delegate)}` });
    } else {
      out.push({ severity: "info", code: "delegate", text: `Delegate: ${describeAdmin(delegate)}` });
    }
  }
  if (owner) {
    if (owner.kind === "unread") {
      out.push({ severity: "info", code: "owner_unread", text: "owner() not readable" });
    } else if (owner.kind === "zero") {
      out.push({ severity: "info", code: "owner_renounced", text: "Ownership renounced (owner = 0); peers and delegate are frozen" });
    } else if (single(owner)) {
      out.push({ severity: "high", code: "owner_single_key", text: `Owner is a single key (${describeAdmin(owner)}); it can change peers and the delegate` });
    } else if (owner.kind === "contract") {
      out.push({ severity: "unknown", code: "owner_unknown", text: `Owner: ${describeAdmin(owner)}` });
    } else {
      out.push({ severity: "info", code: "owner", text: `Owner: ${describeAdmin(owner)}` });
    }
  }
  return out;
}

/** bytes32 peer -> EVM address, or null when the upper 12 bytes are not zero. */
export function peerToAddress(peer: string): Address | null {
  const h = peer.toLowerCase().replace(/^0x/, "").padStart(64, "0");
  if (!/^0{24}/.test(h)) return null;
  return `0x${h.slice(24)}` as Address;
}

export const isZeroPeer = (peer: string) => /^0x0*$/.test(peer);
