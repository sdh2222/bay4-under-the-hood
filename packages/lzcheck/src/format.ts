import type { OAppReport, PathwayReport } from "./check.js";
import { SEVERITY_LABEL, SEVERITY_ORDER, dvnLabel, isClosed, type Dvn, type Finding, type Side } from "./findings.js";

const SRC_LABEL = { default: "default", custom: "custom", none: "none" } as const;

export function dvnText(d: Dvn): string {
  const parts = [dvnLabel(d)];
  if (d.grade) parts.push(`grade ${d.grade.grade}`);
  if (d.quorum !== null) parts.push(`quorum ${d.quorum}/${d.signers ?? "?"}`);
  if (d.deprecated) parts.push("deprecated");
  return parts.length > 1 ? `${parts[0]} (${parts.slice(1).join(", ")})` : parts[0];
}

export function sideText(s: Side | null): string {
  if (!s) return "not read";
  if (s.error) return `unreadable: ${s.error}`;
  if (isClosed(s)) return s.libKind === "blocked" ? "closed (blocked library)" : "closed (dead DVN)";
  const req = s.required.length ? s.required.map(dvnText).join(", ") : "none";
  const opt = s.optional.length ? `${s.threshold} of [${s.optional.map(dvnText).join(", ")}]` : "none";
  const src = s.source ? `DVNs ${SRC_LABEL[s.source.required]}, confirmations ${SRC_LABEL[s.source.confirmations]}` : "";
  return `required ${s.required.length} [${req}] · optional ${opt} · ${s.confirmations} confirmations${src ? ` · ${src}` : ""}`;
}

const tag = (f: Finding) => `[${SEVERITY_LABEL[f.severity]}]`;

export function pathwayText(p: PathwayReport, homeName: string): string {
  const lines: string[] = [];
  const peer = p.peerAddress ?? p.peer;
  lines.push(`${homeName} ↔ ${p.remote.name} (eid ${p.remote.eid})  peer ${peer}${p.peerName ? ` (${p.peerName})` : ""}`);
  lines.push(`  inbound ${p.remote.name}→${homeName}`);
  lines.push(`    send (${p.remote.name}): ${sideText(p.inbound.send)}`);
  lines.push(`    receive (${homeName}): ${sideText(p.inbound.receive)}`);
  lines.push(`  outbound ${homeName}→${p.remote.name}`);
  lines.push(`    send (${homeName}): ${sideText(p.outbound.send)}`);
  lines.push(`    receive (${p.remote.name}): ${sideText(p.outbound.receive)}`);
  const fs = [...p.findings, ...p.inbound.findings, ...p.outbound.findings].sort(
    (a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity),
  );
  for (const f of fs) lines.push(`  ${tag(f)} ${f.text}`);
  return lines.join("\n");
}

/** The same kind of finding across pathways, counted once: [severity, code, count, example]. */
export function groupFindings(r: OAppReport): { severity: Finding["severity"]; code: string; count: number; example: string }[] {
  // count = number of pathways that have the finding (a pathway can have it in both directions)
  const m = new Map<string, { severity: Finding["severity"]; code: string; count: number; example: string }>();
  for (const p of r.pathways) {
    const seen = new Set<string>();
    for (const f of [...p.findings, ...p.inbound.findings, ...p.outbound.findings]) {
      const g = m.get(f.code) ?? { severity: f.severity, code: f.code, count: 0, example: f.text };
      if (!seen.has(f.code)) g.count++;
      seen.add(f.code);
      m.set(f.code, g);
    }
  }
  return [...m.values()].sort(
    (a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) || b.count - a.count,
  );
}

export function reportText(r: OAppReport): string {
  const out: string[] = [];
  out.push(`OApp ${r.oapp}${r.name ? ` (${r.name})` : ""} on ${r.home.name} (eid ${r.home.eid})`);
  out.push(`block ${r.block ?? "?"} · checked ${r.checkedAt} · registry ${r.registryDate.slice(0, 10)}`);
  for (const f of r.findings) out.push(`${tag(f)} ${f.text}`);
  if (r.pathways.length) {
    const checked = r.pathways.filter((p) => p.remoteStatus === "ok").length;
    out.push(`${r.pathways.length} pathways (${checked} remote sides read)`);
    out.push(
      "summary: " +
        SEVERITY_ORDER.filter((s) => r.counts[s])
          .map((s) => `${SEVERITY_LABEL[s]} ${r.counts[s]}`)
          .join(" · "),
    );
    for (const g of groupFindings(r)) {
      out.push(`  [${SEVERITY_LABEL[g.severity]}] ${g.count} pathway${g.count === 1 ? "" : "s"}  e.g. ${g.example}`);
    }
    out.push("");
    for (const p of r.pathways) out.push(pathwayText(p, r.home.name), "");
  }
  return out.join("\n");
}
