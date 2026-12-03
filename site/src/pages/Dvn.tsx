import type React from "react";
import { Fragment, useState } from "react";
import { Link } from "react-router-dom";
import { useData, short } from "../lib/data";
import { DvnLeaderboard } from "../components/DvnLeaderboard";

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

// ---------------------------------------------------------------- multichain signer requirements

type SignerRow = { eid: number; chain: string; chainName: string; address: string; status: "ok" | "not_multisig" | "no_code" | "unreadable"; quorum: number | null; signers: number | null; why: string | null; history: { kind: "signer" | "quorum"; time: string | null; tx: string }[] | null };
type SignerOp = {
  id: string;
  label: string;
  deployments: number;
  read: number;
  unreadable: number;
  notMultisig: number;
  singleSig: { chain: string }[];
  home: { quorums: number[]; contracts: { address: string; quorum: number; signers: number | null }[] } | null;
  differsFromHome: { chain: string; quorum: number }[];
  history: { chainsRead: number; signerChanges: number; quorumChanges: number; last: { chain: string; kind: string; time: string | null; tx: string } | null };
  keys?: { completeContracts: number; okContracts: number; keys: number; maxChains: number; perKey: { address: string; chains: string[] }[] };
  rows: SignerRow[];
};
type Signers = { asOf: string; generatedAt: string; command: string; candidateSigners?: number; sharedKeys?: { address: string; operators: string[]; chains: number }[]; operators: SignerOp[] };

function KeyCell({ o }: { o: SignerOp }) {
  const k = o.keys;
  if (!k || k.keys === 0) return <span className="mark unk">Not readable</span>;
  // chains where at least one signer address was confirmed; elsewhere the set could not be read
  const chains = new Set(o.rows.filter((r) => r.status === "ok" && (r as SignerRow & { signerSet?: string[] }).signerSet?.length).map((r) => r.chain)).size;
  return (
    <>
      {k.keys} {k.keys === 1 ? "key" : "keys"}
      <div className="muted small">{k.maxChains === chains ? `${k.keys === 1 ? "it signs" : "each of the busiest signs"} on all ${chains} chains read` : `busiest on ${k.maxChains} of ${chains} chains read`}</div>
    </>
  );
}

const EXPLORER: { [k: string]: string } = { ethereum: "https://etherscan.io", arbitrum: "https://arbiscan.io", base: "https://basescan.org", optimism: "https://optimistic.etherscan.io", polygon: "https://polygonscan.com", bsc: "https://bscscan.com", avalanche: "https://snowtrace.io" };
const txLink = (chain: string, tx: string) => `${EXPLORER[chain] ?? "https://etherscan.io"}/tx/${tx}`;

/** "2-of-3" groups, most common first */
function combos(rows: SignerRow[]) {
  const m = new Map<string, { q: number; n: number | null; chains: string[] }>();
  for (const r of rows) {
    if (r.status !== "ok" || r.quorum === null) continue;
    const k = `${r.quorum}-of-${r.signers ?? "?"}`;
    const g = m.get(k) ?? { q: r.quorum, n: r.signers, chains: [] };
    g.chains.push(r.chainName);
    m.set(k, g);
  }
  return [...m.entries()].map(([k, g]) => ({ k, ...g })).sort((a, b) => b.chains.length - a.chains.length);
}

function SignerOpRow({ o, label }: { o: SignerOp; label: string }) {
  const [open, setOpen] = useState(false);
  const groups = combos(o.rows);
  const off = o.rows.filter((r) => r.status !== "ok");
  return (
    <Fragment>
      <tr className={`prow ${open ? "open" : ""}`} onClick={() => setOpen(!open)}>
        <td className="k">
          <button className="disclose" aria-expanded={open} aria-label={`${open ? "Collapse" : "Expand"} ${label}`}>{open ? "−" : "+"}</button>
          {label}
        </td>
        <td className="num">{o.read}/{o.deployments}</td>
        <td>{groups.length ? groups.map((g) => <div key={g.k} className="num">{g.k} <span className="muted">· {g.chains.length}</span></div>) : <span className="muted">–</span>}</td>
        <td className="num">{o.read ? (o.singleSig.length ? <span className="mark no">{o.singleSig.length}</span> : "0") : "–"}</td>
        <td>{o.read === 0 ? <span className="mark unk">–</span> : o.differsFromHome.length === 0 ? <span className="mark yes">All chains</span> : <span className="mark no">{o.differsFromHome.length} differ</span>}</td>
        <td className="num"><KeyCell o={o} /></td>
        <td className="num">{o.history.chainsRead === 0 ? <span className="mark unk">Not read</span> : o.history.last ? <>{utc(o.history.last.time)}<div className="muted small">{cap(o.history.last.chain)} · {o.history.signerChanges + o.history.quorumChanges} events</div></> : <span className="mark unk">None since deploy</span>}</td>
      </tr>
      {open && (
        <tr className="detail">
          <td colSpan={7}>
            <dl className="kv wide">
              {groups.map((g) => (
                <div key={g.k} className="kv-row">
                  <dt>{g.k} · {g.chains.length} chains</dt>
                  <dd className="small">{g.chains.join(", ")}</dd>
                </div>
              ))}
              {off.length > 0 && (
                <div className="kv-row">
                  <dt>Not read · {off.length}</dt>
                  <dd className="small muted">{off.map((r) => `${r.chainName} (${r.status === "unreadable" ? "no working RPC" : r.status === "no_code" ? "no contract" : "not a multisig"})`).join(", ")}</dd>
                </div>
              )}
              {o.keys && o.keys.keys > 0 && (
                <div className="kv-row">
                  <dt>Signing keys · {o.keys.completeContracts}/{o.keys.okContracts} sets complete</dt>
                  <dd className="small">
                    {o.keys.perKey.map((k) => (
                      <div key={k.address}><span className="mono">{short(k.address)}</span> signs on {k.chains.length} chains</div>
                    ))}
                  </dd>
                </div>
              )}
              {o.history.chainsRead > 0 && (
                <div className="kv-row">
                  <dt>Key changes</dt>
                  <dd className="small">
                    {o.history.signerChanges} signer and {o.history.quorumChanges} quorum changes on {o.history.chainsRead} chains (UpdateSigner, UpdateQuorum events).
                    {o.history.last && <> Last: <a className="mono" href={txLink(o.history.last.chain, o.history.last.tx)} target="_blank" rel="noopener">{short(o.history.last.tx)}</a>.</>}
                    {!o.history.last && " The signer set has not changed since the contract was deployed. Signers added at deployment emit no event."}
                  </dd>
                </div>
              )}
            </dl>
          </td>
        </tr>
      )}
    </Fragment>
  );
}

// ---------------------------------------------------------------- verification lag across pathways

type LatDvn = { dvn: string; name: string; operatorId: string | null; assigned: number; verified: number; delayMedianSec: number | null; delayP95Sec: number | null; lagMedianSec: number | null; lagP95Sec: number | null; lastCount: number; anomalies: number };
type LatPath = { label: string; messages: number; confirmations: number[]; from: string | null; to: string | null; dvns: LatDvn[] };
type LatOp = { id: string; label: string; pathways: number; assigned: number; verified: number; lagMedianSec: number | null; lagP95Sec: number | null; lastCount: number };
type Latency = { asOf: string; command: string; pathways: LatPath[]; operators: LatOp[]; skipped?: string[] };

function LatencySection({ labelOf }: { labelOf: (id: string, fallback: string) => string }) {
  const d = useData<Latency>("dvn-latency.json");
  const [pi, setPi] = useState(0);
  if (!d || !d.pathways.length) return null;
  const p = d.pathways[Math.min(pi, d.pathways.length - 1)];
  const total = d.pathways.reduce((n, x) => n + x.messages, 0);
  return (
    <section className="section">
      <div className="section-head">
        <h2 className="sec">Verification lag across pathways</h2>
        <p className="soft small">
          The collected {total} messages on {d.pathways.length} pathways. Lag is measured behind the first assigned DVN that normally verified the same message. It is descriptive: finality policies, chain inclusion and pathway mix can differ. Delay includes confirmation waiting; neither measure alone establishes security or uptime.
        </p>
      </div>
      <div className="tscroll">
        <table className="t">
          <thead><tr><th>Operator</th><th>Pathways</th><th>Verified</th><th>Median lag</th><th>P95 lag</th><th>Verified last</th></tr></thead>
          <tbody>
            {d.operators.map((o) => (
              <tr key={o.id}>
                <td className="k">{labelOf(o.id, o.label)}</td>
                <td className="num">{o.pathways}</td>
                <td className="num">{o.verified}/{o.assigned}</td>
                <td className="num">{secs(o.lagMedianSec)}</td>
                <td className="num">{secs(o.lagP95Sec)}</td>
                <td className="num">{o.lastCount}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="table-head">
        <h3 className="sec-sm">By pathway</h3>
        <div className="seg wrap" role="tablist" aria-label="Pathway">
          {d.pathways.map((x, i) => (
            <button key={x.label} role="tab" aria-selected={i === pi} className={i === pi ? "on" : ""} onClick={() => setPi(i)}>{x.label}</button>
          ))}
        </div>
      </div>
      <p className="soft small">{p.messages} messages, {p.from ? utc(p.from) : "–"} to {p.to ? utc(p.to) : "–"}, {p.confirmations.join(" / ")} confirmations.</p>
      <div className="tscroll">
        <table className="t">
          <thead><tr><th>DVN</th><th>Verified</th><th>Median delay</th><th>P95 delay</th><th>Median lag</th><th>P95 lag</th><th>Verified last</th><th>Anomalies</th></tr></thead>
          <tbody>
            {p.dvns.map((x) => (
              <tr key={x.dvn}>
                <td className="k">{x.name}</td>
                <td className="num">{x.verified}/{x.assigned}</td>
                <td className="num">{secs(x.delayMedianSec)}</td>
                <td className="num">{secs(x.delayP95Sec)}</td>
                <td className="num">{secs(x.lagMedianSec)}</td>
                <td className="num">{secs(x.lagP95Sec)}</td>
                <td className="num">{x.lastCount}</td>
                <td className="num">{x.anomalies ? <span className="mark no">{x.anomalies}</span> : "0"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="source">
        On-chain data as of {d.asOf}, read through Nodit RPCs (archive state, 1,000-block log chunks). Verified last: messages where this DVN was the last assigned DVN to verify.
        {d.skipped && d.skipped.length > 0 && <> Not collected: {d.skipped.join("; ")}.</>}{" "}
        Records: <code>pnpm --filter @bay4/dvn-grade collect … --last 50</code>, pooled with <code>pnpm --filter @bay4/dvn-grade latency</code>
      </p>
    </section>
  );
}

function SignerSection({ labelOf }: { labelOf: (id: string, fallback: string) => string }) {
  const d = useData<Signers>("dvn-signers.json");
  if (!d) return null;
  const ops = d.operators.filter((o) => o.deployments > 0);
  const single = ops.filter((o) => o.read > 0 && o.singleSig.length === o.read);
  const singleContracts = single.reduce((n, o) => n + o.read, 0);
  const chains = new Set(ops.flatMap((o) => o.rows.filter((r) => r.status === "ok").map((r) => r.eid))).size;
  const contracts = ops.reduce((n, o) => n + o.read, 0);
  const historyChains = new Set(ops.flatMap((o) => o.rows.filter((r) => r.history !== null).map((r) => r.chainName)));
  return (
    <section className="section">
      <div className="section-head">
        <h2 className="sec">Signer quorum on every chain</h2>
        <p className="soft small">
          Each operator runs a separate DVN contract on every chain it serves. The grade above reads the Ethereum contract only. Here quorum() and signerSize() are read on {contracts} contracts across {chains} chains, so an app on any chain sees how many keys its DVN needs.
        </p>
        {single.length > 0 && (
          <p className="note">
            {single.map((o) => labelOf(o.id, o.label)).join(", ")} accept one signature on every chain they serve ({singleContracts} contracts). The quorum is the same as on Ethereum, chain by chain.
          </p>
        )}
        {d.candidateSigners !== undefined && (
          <p className="note">
            Observed signer reuse shows which chains share a key; one compromised key may still be insufficient to satisfy the quorum.{" "}
            {d.sharedKeys && d.sharedKeys.length === 0
              ? `No shared key was found among the ${d.candidateSigners} candidate addresses checked. Incomplete signer sets leave other overlap unknown.`
              : `${d.sharedKeys?.length} keys sign for more than one operator.`}
          </p>
        )}
      </div>
      <div className="tscroll">
        <table className="t">
          <thead><tr><th>Operator</th><th>Read</th><th>Signatures needed · chains</th><th>Single-key chains</th><th>Same as Ethereum</th><th>Signing keys</th><th>Last key change</th></tr></thead>
          <tbody>
            {ops.map((o) => <SignerOpRow key={o.id} o={o} label={labelOf(o.id, o.label)} />)}
          </tbody>
        </table>
      </div>
      <p className="source">
        On-chain data as of {d.asOf}, latest block of each chain. Deprecated DVN contracts and inactive chains are left out. Some operators run two DVN contracts per chain.
        {historyChains.size
          ? ` Key-change history (UpdateSigner, UpdateQuorum) from Nodit's indexed event search on ${historyChains.size} chains: ${[...historyChains].join(", ")}.`
          : " Key-change history (UpdateSigner, UpdateQuorum) was not read in this run."}{" "}
        Signer addresses come from getSigners() and UpdateSigner events, then every address is checked with signers(address) on every contract through Multicall3. Signers set at deployment on the older build emit no event and stay unknown, so an operator with neither shows as not readable.{" "}
        Collector: <code>pnpm --filter @bay4/dvn-grade signers</code>
      </p>
    </section>
  );
}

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
          Kelp rsETH, {cap(k.pathway.srcChain ?? "source")} (eid {k.pathway.srcEid}) → {cap(k.pathway.dstChain ?? "destination")} (eid {k.pathway.dstEid}), nonces {Math.min(...nonces)}–{Math.max(...nonces)}. Each PayloadVerified is matched to a PacketSent that existed on the source chain at verification time with the same payload hash. These samples support incident investigation; they do not establish complete 90-day coverage.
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
          <h1 className="title">DVN evaluation leaderboard</h1>
          <p className="soft">Compare DVNs across operating policies, signer structure, observed performance and evidence coverage. Inspect each measurement alongside its sources and limitations.</p>
        </div>
      </header>

      <DvnLeaderboard />

      <section className="section">
        <h2 className="sec">Original disclosure grades</h2>
        <p className="soft">Grades are cumulative: every requirement of a level must hold. Unknown evidence does not satisfy a requirement, but does not establish unsafe operation.</p>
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

      {ops && <SignerSection labelOf={(_id, fallback) => LABEL[fallback] ?? fallback} />}

      {ops && <LatencySection labelOf={(_id, fallback) => LABEL[fallback] ?? fallback} />}

      {ops && <Records ops={ops.operators} />}
    </div>
  );
}
