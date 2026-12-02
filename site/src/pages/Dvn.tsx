import type React from "react";
import { Fragment, useState } from "react";
import { Link } from "react-router-dom";
import { useData, short } from "../lib/data";

type ItemKey = "rpcProviders" | "failover" | "keyCustody" | "client" | "cloudRegion" | "soloPolicy";
type Item = { status: "disclosed" | "undisclosed"; source: string | null; date: string | null; quote?: string | null };
type Interp = { rpc3Plus: boolean | null; haltOnFailure: boolean | null; soloRefuse: boolean | null; clients2Plus: boolean | null; noAnomaly90d: boolean | null };
type Snap = { items: Record<ItemKey, Item>; interp: Interp; grade: 0 | 1 | 2; quorum: number | null; signers: number | null; disclosedCount: number };
type Operator = { key: string; label: string; address: string; snapshots: Record<string, Snap> };
type Operators = { asOf: string; snapshots: string[]; operators: Operator[]; checklist: { source: string }; sources: string[] };

type Metric = { dvn: string; name: string; assigned: number; verified: number; latencyMedianSec: number | null; latencyP90Sec: number | null; anomalies: { nonce: number; kind: string; tx: string; time: string }[] };
type Kelp = {
  asOf: string;
  pathway: { srcEid: number; dstEid: number; srcChain?: string; dstChain?: string; srcOApp: string; dstOApp: string };
  configHistory: { label: string; block: number | string; time: string | null; confirmations: number | null; requiredDVNs: string[]; optionalDVNs: string[]; optionalThreshold: number | null }[];
  messages: { nonce: number }[];
  metrics: Metric[];
};

const ITEMS: { key: ItemKey; label: string; core?: boolean }[] = [
  { key: "rpcProviders", label: "RPC providers and consensus", core: true },
  { key: "failover", label: "Behavior on RPC failure", core: true },
  { key: "keyCustody", label: "Signing key custody", core: true },
  { key: "client", label: "Client implementation" },
  { key: "cloudRegion", label: "Cloud and region" },
  { key: "soloPolicy", label: "Sole-DVN policy" },
];

type Cell = boolean | null;
const RULES: { key: string; level: 1 | 2; label: string; short: string; get: (s: Snap) => Cell }[] = [
  { key: "core", level: 1, label: "Core operations disclosed: RPC sources, failure behavior, key custody", short: "Core disclosed", get: (s) => ITEMS.filter((i) => i.core).every((i) => s.items[i.key].status === "disclosed") },
  { key: "rpc3Plus", level: 1, label: "Reads security data through a quorum of 3+ independent RPC providers", short: "RPC quorum ≥3", get: (s) => s.interp.rpc3Plus },
  { key: "haltOnFailure", level: 1, label: "Halts verification when the RPC quorum fails", short: "Halts on failure", get: (s) => s.interp.haltOnFailure },
  { key: "quorum", level: 1, label: "DVN contract requires 2+ signatures", short: "Signer quorum ≥2", get: (s) => (s.quorum === null ? null : s.quorum >= 2) },
  { key: "soloRefuse", level: 2, label: "Refuses to verify as the only required DVN", short: "Refuses sole role", get: (s) => s.interp.soloRefuse },
  { key: "clients2Plus", level: 2, label: "Runs 2+ independent client implementations", short: "Clients ≥2", get: (s) => s.interp.clients2Plus },
  { key: "noAnomaly90d", level: 2, label: "No anomalous verification in the last 90 days", short: "No anomaly 90d", get: (s) => s.interp.noAnomaly90d },
];

const HISTORY_LABEL: { [k: string]: string } = { "기본값": "Default", "1/1 설정": "Set to 1/1", "사고 당시": "At incident", "사고 후 변경": "Post-incident change", "현재": "Current" };
const KIND: { [k: string]: string } = { no_source: "Packet absent on source chain", hash_mismatch: "Payload hash mismatch" };
const DEAD: { [k: string]: string } = { "0x747c741496a507e4b404b50463e691a8d692f6ac": "Dead DVN" };

/** Dataset labels carry Korean notes in parentheses; show the English name only. */
const LABEL: { [k: string]: string } = { "Nethermind (현재 표시: Twinstake)": "Nethermind (listed as Twinstake)" };
const opLabel = (o: Operator) => LABEL[o.label] ?? o.label;

const utc = (iso: string | null | undefined) => (iso ? iso.replace("T", " ").slice(0, 16) + " UTC" : "–");
const secs = (s: number | null | undefined) => (s === null || s === undefined ? "–" : s < 120 ? `${Math.round(s)}s` : `${Math.round(s / 60)}m`);
const dateLabel = (d: string) => new Date(d + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

function Mark({ v }: { v: Cell }) {
  if (v === true) return <span className="mark yes">Met</span>;
  if (v === false) return <span className="mark no">Not met</span>;
  return <span className="mark unk">Unknown</span>;
}

function OperatorRow({ op, snap }: { op: Operator; snap: string }) {
  const [open, setOpen] = useState(false);
  const s = op.snapshots[snap];
  if (!s) return null;
  return (
    <Fragment>
      <tr className={`prow ${open ? "open" : ""}`} onClick={() => setOpen(!open)}>
        <td className="k">
          <button className="disclose" aria-expanded={open} aria-label={`${open ? "Collapse" : "Expand"} ${opLabel(op)}`}>{open ? "−" : "+"}</button>
          {opLabel(op)}
          <div className="muted small mono">{short(op.address)}</div>
        </td>
        <td className="num"><span className="grade">{s.grade}</span></td>
        <td className="num">{s.disclosedCount}/6</td>
        <td className="num">{s.quorum !== null ? `${s.quorum}/${s.signers ?? "?"}` : "–"}</td>
        {RULES.map((r) => <td key={r.key}><Mark v={r.get(s)} /></td>)}
      </tr>
      {open && (
        <tr className="detail">
          <td colSpan={4 + RULES.length}>
            <dl className="kv wide">
              {ITEMS.map((i) => {
                const it = s.items[i.key];
                return (
                  <div key={i.key} className="kv-row">
                    <dt>{i.label}{i.core ? " · core" : ""}</dt>
                    <dd>
                      {it.status === "disclosed" ? <span className="mark yes">Disclosed</span> : <span className="mark unk">Undisclosed</span>}
                      {it.quote && <q className="quote">{it.quote}</q>}
                      {it.source && <a className="small" href={it.source} target="_blank" rel="noopener"> Source{it.date ? `, ${it.date}` : ""}</a>}
                    </dd>
                  </div>
                );
              })}
            </dl>
          </td>
        </tr>
      )}
    </Fragment>
  );
}

const cap = (x: string) => x.charAt(0).toUpperCase() + x.slice(1);

const RECORDS = [
  { file: "dvn-kelp.json", label: "Unichain → Ethereum · incident" },
  { file: "dvn-kelp-arbitrum.json", label: "Arbitrum → Ethereum · latest 10" },
];

function Records({ ops }: { ops: Operator[] }) {
  const [file, setFile] = useState(RECORDS[0].file);
  const k = useData<Kelp>(file);
  const picker = (
    <div className="seg" role="tablist" aria-label="Pathway">
      {RECORDS.map((r) => (
        <button key={r.file} role="tab" aria-selected={r.file === file} className={r.file === file ? "on" : ""} onClick={() => setFile(r.file)}>{r.label}</button>
      ))}
    </div>
  );
  if (!k) return null;
  return <PathRecord k={k} ops={ops} picker={picker} />;
}

function PathRecord({ k, ops, picker }: { k: Kelp; ops: Operator[]; picker: React.ReactNode }) {
  const name = (a: string) => { const o = ops.find((x) => x.address === a.toLowerCase()); return o ? opLabel(o) : DEAD[a.toLowerCase()] ?? short(a); };
  const nonces = k.messages.map((m) => m.nonce);
  const anomalies = k.metrics.flatMap((m) => m.anomalies.map((a) => ({ ...a, dvn: m.name })));
  return (
    <section className="section">
      <div className="section-head">
        <div className="table-head">
          <h2 className="sec">Verification record</h2>
          {picker}
        </div>
        <p className="soft small">
          Kelp rsETH, {cap(k.pathway.srcChain ?? "source")} (eid {k.pathway.srcEid}) → {cap(k.pathway.dstChain ?? "destination")} (eid {k.pathway.dstEid}), nonces {Math.min(...nonces)}–{Math.max(...nonces)}. Each PayloadVerified is matched to a PacketSent that existed on the source chain at verification time with the same payload hash. This record feeds the "No anomaly 90d" criterion.
        </p>
      </div>
      <div className="tscroll">
        <table className="t">
          <thead><tr><th>Config point</th><th>Block</th><th>Time</th><th>Required DVNs</th><th>Optional</th><th>Confirmations</th></tr></thead>
          <tbody>
            {k.configHistory.map((c, i) => (
              <tr key={i}>
                <td className="k">{HISTORY_LABEL[c.label] ?? c.label}</td>
                <td className="num">{String(c.block)}</td>
                <td className="num">{utc(c.time)}</td>
                <td>{c.requiredDVNs.length ? c.requiredDVNs.map(name).join(", ") : <span className="muted">none</span>}</td>
                <td className="num">{c.optionalDVNs.length ? `${c.optionalThreshold}/${c.optionalDVNs.length}` : "–"}</td>
                <td className="num">{c.confirmations ?? "–"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="tscroll">
        <table className="t">
          <thead><tr><th>DVN</th><th>Assigned</th><th>Verified</th><th>Median delay</th><th>P90 delay</th><th>Anomalies</th></tr></thead>
          <tbody>
            {k.metrics.map((m) => (
              <tr key={m.dvn}>
                <td className="k">{name(m.dvn)}</td>
                <td className="num">{m.assigned}</td>
                <td className="num">{m.verified}</td>
                <td className="num">{secs(m.latencyMedianSec)}</td>
                <td className="num">{secs(m.latencyP90Sec)}</td>
                <td className="num">{m.anomalies.length ? <span className="mark no">{m.anomalies.length}</span> : "0"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {anomalies.length > 0 && (
        <div className="tscroll">
          <table className="t">
            <thead><tr><th>Nonce</th><th>DVN</th><th>Anomaly</th><th>Verified at</th><th>Transaction</th></tr></thead>
            <tbody>
              {anomalies.map((a) => (
                <tr key={a.tx}>
                  <td className="k num">{a.nonce}</td>
                  <td>{a.dvn}</td>
                  <td>{KIND[a.kind] ?? a.kind}</td>
                  <td className="num">{utc(a.time)}</td>
                  <td><a className="mono" href={`https://etherscan.io/tx/${a.tx}`} target="_blank" rel="noopener">{short(a.tx)}</a></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="source">On-chain data as of {k.asOf}. Collector: <code>pnpm --filter @bay4/dvn-grade collect</code></p>
    </section>
  );
}

export default function Dvn() {
  const ops = useData<Operators>("dvn-operators.json");
  const snaps = ops ? [...ops.snapshots].sort().reverse() : [];
  const [snap, setSnap] = useState<string | null>(null);
  const cur = snap ?? snaps[0] ?? null;
  return (
    <div className="wrap page tool-page">
      <header className="tool-head">
        <div>
          <div className="eyebrow"><Link to="/dvn">OApp DVN Audit</Link> / Grades</div>
          <h1 className="title">DVN grading criteria</h1>
          <p className="soft">Operators are graded on what they publicly disclose about how they run their DVN. Grades are cumulative: every requirement of a level must hold. Undisclosed or unverifiable items count as not met.</p>
        </div>
      </header>

      <section className="section">
        <div className="tscroll">
          <table className="t">
            <thead><tr><th style={{ width: 90 }}>Level</th><th>Requirement</th></tr></thead>
            <tbody>
              {RULES.map((r) => (
                <tr key={r.key}><td className="num">Grade {r.level}</td><td>{r.label}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {ops === null && <p className="muted">Loading…</p>}
      {ops === false && <div className="err">Operator dataset (dvn-operators.json) not found.</div>}
      {ops && cur && (
        <section className="section">
          <div className="table-head">
            <h2 className="sec">Operators</h2>
            <div className="seg" role="tablist" aria-label="Snapshot">
              {snaps.map((d) => (
                <button key={d} role="tab" aria-selected={d === cur} className={d === cur ? "on" : ""} onClick={() => setSnap(d)}>
                  {dateLabel(d)}{d === "2026-04-17" ? " · pre-incident" : ""}
                </button>
              ))}
            </div>
          </div>
          <div className="tscroll">
            <table className="t matrix">
              <thead>
                <tr>
                  <th>Operator</th><th>Grade</th><th>Disclosed</th><th>Signers</th>
                  {RULES.map((r) => <th key={r.key} title={r.label}>{r.short}</th>)}
                </tr>
              </thead>
              <tbody>
                {ops.operators.map((o) => <OperatorRow key={o.key} op={o} snap={cur} />)}
              </tbody>
            </table>
          </div>
          <p className="source">
            Sources: LayerZero incident report (2026-05-18), LayerZero blog posts, operator documentation and Wayback Machine archives.{" "}
            <a href={ops.checklist.source} target="_blank" rel="noopener">LayerZero production hardening checklist</a>. Signer quorum read on Ethereum.
          </p>
        </section>
      )}

      {ops && <Records ops={ops.operators} />}
    </div>
  );
}
