import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { getAddress, isAddress } from "viem";
import {
  RpcReader,
  SEVERITY_LABEL,
  SEVERITY_ORDER,
  checkOApp,
  dvnLabel,
  groupFindings,
  isClosed,
  jsonReplacer,
  type AdminKind,
  type ChainInfo,
  type Dvn,
  type Finding,
  type OAppNames,
  type OAppReport,
  type PathwayReport,
  type Registry,
  type Severity,
  type Side,
} from "@bay4/lzcheck";
import { short, useData } from "../lib/data";
import { CopyButton, Sev } from "../components/ui";

/** Chains most OApps live on, listed first in the picker. */
const MAIN = [30101, 30110, 30184, 30111, 30102, 30109, 30106, 30320, 30181, 30183, 30214, 30362];

const EXAMPLES = [
  { label: "Kelp rsETH", chain: 30101, oapp: "0x85d456b2dff1fd8245387c0bfb64dfb700e98ef3" },
  { label: "USDT0", chain: 30101, oapp: "0x811ed79db9d34e83bdb73df6c3e07961cfb0d5c0" },
  { label: "Stargate", chain: 30101, oapp: "0x6d6620efa72948c5f68a3c8646d58c00d3f4a980" },
];

/** CORS-friendly RPCs tried before the registry list on the busiest chains. */
const EXTRA_RPCS: Record<number, string[]> = {
  30101: ["https://eth.drpc.org", "https://ethereum-rpc.publicnode.com"],
  30110: ["https://arbitrum.drpc.org"],
  30184: ["https://base.drpc.org"],
  30111: ["https://optimism.drpc.org"],
  30102: ["https://bsc.drpc.org"],
  30109: ["https://polygon.drpc.org"],
};

const STATUS_NOTE: Record<string, string> = {
  skipped: "Remote not read",
  no_peer: "Peer not set",
  non_evm: "Non-EVM remote",
  no_rpc: "No RPC",
  failed: "RPC failed",
  bad_peer: "Invalid peer",
  unknown_eid: "Unknown eid",
};

/** Owner/delegate lines already shown in the admin panel. */
const ADMIN_INFO = new Set(["owner", "delegate", "no_delegate"]);

const explorerAddr = (c: ChainInfo | undefined, a: string) => (c?.explorer ? `${c.explorer.replace(/\/$/, "")}/address/${a}` : null);

function Addr({ a, chain }: { a: string; chain?: ChainInfo }) {
  const href = explorerAddr(chain, a);
  return href ? (
    <a className="mono" href={href} target="_blank" rel="noopener" title={a}>{short(a)}</a>
  ) : (
    <span className="mono" title={a}>{short(a)}</span>
  );
}

function DvnTags({ ds }: { ds: Dvn[] }) {
  if (!ds.length) return <span className="muted">none</span>;
  return (
    <span className="dvns">
      {ds.map((d) => (
        <span key={d.address} className="dvn" title={d.address}>
          {dvnLabel(d)}
          {d.grade ? <span className="g">G{d.grade.grade}</span> : null}
          {d.deprecated && <span className="g">deprecated</span>}
          {!d.id && !d.dead && <span className="g">unlisted</span>}
        </span>
      ))}
    </span>
  );
}

function SideCell({ s }: { s: Side | null }) {
  if (!s) return <span className="muted">Not read</span>;
  if (s.error) return <span className="muted">Unreadable</span>;
  if (isClosed(s)) return <span className="muted">Closed</span>;
  return (
    <div className="side">
      <div>
        <span className="k-label">{s.required.length} req</span>
        <DvnTags ds={s.required} />
      </div>
      {s.optional.length > 0 && (
        <div>
          <span className="k-label">{s.threshold}/{s.optional.length} opt</span>
          <DvnTags ds={s.optional} />
        </div>
      )}
      <div className="muted small num">
        {s.confirmations} conf{s.source?.required === "default" ? " · default DVNs" : ""}
        {s.source?.confirmations === "default" ? " · default conf" : ""}
      </div>
    </div>
  );
}

const srcLabel = (v: string) => (v === "custom" ? "custom" : v === "default" ? "default" : "none");

function SideDetail({ title, s, chain }: { title: string; s: Side | null; chain: ChainInfo | undefined }) {
  return (
    <div className="detail-side">
      <h4>{title}</h4>
      {!s ? (
        <span className="muted small">Not read</span>
      ) : s.error ? (
        <span className="muted small">{s.error}</span>
      ) : (
        <dl className="kv">
          <dt>Library</dt>
          <dd>
            {s.lib ? <Addr a={s.lib} chain={chain} /> : "–"}
            {s.libKind === "blocked" ? " · blocked" : s.libKind === "other" ? " · not in registry" : ""}
            {s.libDefault ? " · default" : " · pinned"}
          </dd>
          <dt>Confirmations</dt>
          <dd className="num">{s.confirmations}</dd>
          {[...s.required.map((d) => ({ d, kind: "Required" })), ...s.optional.map((d) => ({ d, kind: `Optional (${s.threshold} of ${s.optional.length})` }))].map(({ d, kind }) => (
            <div key={kind + d.address} className="kv-row">
              <dt>{kind}</dt>
              <dd>
                {dvnLabel(d)} <Addr a={d.address} chain={chain} />
                <span className="muted">
                  {d.quorum !== null ? ` · signer quorum ${d.quorum}/${d.signers ?? "?"}` : ""}
                  {d.grade ? ` · grade ${d.grade.grade}` : d.id ? " · not graded" : ""}
                </span>
              </dd>
            </div>
          ))}
          {s.source && (
            <>
              <dt>Source</dt>
              <dd className="muted">
                required {srcLabel(s.source.required)} · optional {srcLabel(s.source.optional)} · confirmations {srcLabel(s.source.confirmations)}
              </dd>
            </>
          )}
        </dl>
      )}
    </div>
  );
}

function FindingList({ fs }: { fs: Finding[] }) {
  if (!fs.length) return <p className="muted small">No findings.</p>;
  const sorted = [...fs].sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity));
  return (
    <ul className="findings">
      {sorted.map((f, i) => (
        <li key={i}>
          <Sev s={f.severity} />
          <span>{f.text}</span>
        </li>
      ))}
    </ul>
  );
}

function PathRow({ p, home, homeChain, reg }: { p: PathwayReport; home: string; homeChain?: ChainInfo; reg: Registry }) {
  const [open, setOpen] = useState(false);
  const all = [...p.findings, ...p.inbound.findings, ...p.outbound.findings];
  const remote = reg.chains.find((c) => c.eid === p.remote.eid);
  return (
    <>
      <tr className={`prow ${open ? "open" : ""}`} onClick={() => setOpen(!open)}>
        <td className="k">
          <button className="disclose" aria-expanded={open} aria-label={`${open ? "Collapse" : "Expand"} ${p.remote.name}`}>{open ? "−" : "+"}</button>
          {p.remote.name}
          <div className="muted small num">eid {p.remote.eid}{p.remoteStatus !== "ok" ? ` · ${STATUS_NOTE[p.remoteStatus] ?? p.remoteStatus}` : ""}</div>
        </td>
        <td><SideCell s={p.inbound.receive} /></td>
        <td><SideCell s={p.outbound.receive} /></td>
        <td><Sev s={p.worst} /></td>
        <td className="num muted">{all.length || "–"}</td>
      </tr>
      {open && (
        <tr className="detail">
          <td colSpan={5}>
            <div className="detail-grid">
              <SideDetail title={`${p.remote.name} → ${home} · send (${p.remote.name})`} s={p.inbound.send} chain={remote} />
              <SideDetail title={`${p.remote.name} → ${home} · receive (${home})`} s={p.inbound.receive} chain={homeChain} />
              <SideDetail title={`${home} → ${p.remote.name} · send (${home})`} s={p.outbound.send} chain={homeChain} />
              <SideDetail title={`${home} → ${p.remote.name} · receive (${p.remote.name})`} s={p.outbound.receive} chain={remote} />
            </div>
            <div className="muted small">
              Peer {p.peerAddress ? <Addr a={p.peerAddress} chain={remote} /> : <span className="mono">{p.peer}</span>}
              {p.peerName ? ` · ${p.peerName}` : ""}
              {p.linksBack === true ? " · links back" : p.linksBack === false ? " · does not link back" : ""}
            </div>
            <FindingList fs={all} />
          </td>
        </tr>
      )}
    </>
  );
}

function adminText(a: AdminKind | null): string {
  if (!a) return "–";
  switch (a.kind) {
    case "multisig": return `${a.threshold}/${a.owners} ${a.flavor ?? "multisig"}`;
    case "timelock": return `Timelock, ${Math.round((a.delaySec ?? 0) / 86400)}d delay`;
    case "eoa": return "EOA";
    case "eoa7702": return "EIP-7702 EOA";
    case "contract": return "Unidentified contract";
    case "zero": return "None";
    default: return "Unreadable";
  }
}

type Run = { report: OAppReport | null; pathways: PathwayReport[]; stage: string; done: number; total: number; error: string | null; busy: boolean };
const IDLE: Run = { report: null, pathways: [], stage: "", done: 0, total: 0, error: null, busy: false };

export default function DvnCheck() {
  const reg = useData<Registry>("lz-registry.json");
  const [params, setParams] = useSearchParams();
  const [chain, setChain] = useState<number>(Number(params.get("chain")) || 30101);
  const [input, setInput] = useState(params.get("oapp") ?? "");
  const [rpcText, setRpcText] = useState("");
  const [run, setRun] = useState<Run>(IDLE);
  const [names, setNames] = useState<OAppNames | null>(null);
  const [filter, setFilter] = useState<Severity | "all">("all");
  const runId = useRef(0);

  const chains = useMemo(() => {
    if (!reg) return { main: [] as ChainInfo[], rest: [] as ChainInfo[] };
    const evm = reg.chains.filter((c) => c.type === "evm" && c.endpointV2 && (c.rpcs.length || EXTRA_RPCS[c.eid]));
    return {
      main: MAIN.map((e) => evm.find((c) => c.eid === e)).filter((c): c is ChainInfo => !!c),
      rest: evm.filter((c) => !MAIN.includes(c.eid)).sort((a, b) => a.name.localeCompare(b.name)),
    };
  }, [reg]);

  // Project-name search loads the OApp name index only when a name is typed.
  const query = input.trim();
  const byName = !query.startsWith("0x") && query.length >= 2;
  useEffect(() => {
    if (byName && !names) fetch("/data/lz-oapps.json").then((r) => r.json()).then(setNames).catch(() => setNames({}));
  }, [byName, names]);
  const matches = useMemo(() => {
    if (!byName || !names) return [];
    const q = query.toLowerCase();
    return Object.entries(names[String(chain)] ?? {}).filter(([, n]) => n.toLowerCase().includes(q)).slice(0, 12);
  }, [byName, names, query, chain]);

  const start = async (eid = chain, addr = input) => {
    if (!reg) return;
    if (!isAddress(addr.trim())) {
      setRun({ ...IDLE, error: "Enter a 0x-prefixed contract address, or search by project name and pick a result." });
      return;
    }
    const oapp = getAddress(addr.trim());
    setParams({ chain: String(eid), oapp }, { replace: true });
    setFilter("all");
    const id = ++runId.current;
    const live = () => id === runId.current;
    setRun({ ...IDLE, busy: true, stage: "Starting" });
    const own = new Map<number, string[]>();
    for (const line of rpcText.split(/\n|,/)) {
      const m = line.trim().match(/^(\d+)\s*=\s*(https:\/\/\S+)$/);
      if (m) own.set(Number(m[1]), [...(own.get(Number(m[1])) ?? []), m[2]]);
    }
    const readers = new Map<number, RpcReader | null>();
    const readerFor = (c: ChainInfo) => {
      if (!readers.has(c.eid)) {
        const rpcs = [...(own.get(c.eid) ?? []), ...(EXTRA_RPCS[c.eid] ?? []), ...c.rpcs];
        readers.set(c.eid, rpcs.length ? new RpcReader(c, rpcs) : null);
      }
      return readers.get(c.eid)!;
    };
    try {
      let nm = names;
      if (!nm) {
        nm = await fetch("/data/lz-oapps.json").then((x) => (x.ok ? (x.json() as Promise<OAppNames>) : null)).catch(() => null);
        if (nm) setNames(nm);
      }
      const report = await checkOApp({
        registry: reg,
        oappNames: nm,
        home: eid,
        oapp: oapp.toLowerCase() as `0x${string}`,
        readerFor,
        onStage: (stage) => live() && setRun((r) => ({ ...r, stage })),
        onPathway: (p, done, total) => live() && setRun((r) => ({ ...r, pathways: [...r.pathways, p], done, total })),
      });
      if (live()) setRun((r) => ({ ...r, report, pathways: report.pathways, busy: false, stage: "" }));
    } catch (e) {
      if (live()) setRun((r) => ({ ...r, busy: false, error: e instanceof Error ? e.message : String(e) }));
    }
  };

  // A shared link (?chain=…&oapp=…) runs on open.
  const auto = useRef(false);
  useEffect(() => {
    if (reg && !auto.current && params.get("oapp")) {
      auto.current = true;
      start(chain, params.get("oapp")!);
    }
  }, [reg]); // eslint-disable-line react-hooks/exhaustive-deps

  const r = run.report;
  const homeChain = reg ? reg.chains.find((c) => c.eid === (r?.home.eid ?? chain)) : undefined;
  const homeName = homeChain?.name ?? "";
  const rows = run.pathways.filter((p) => filter === "all" || p.worst === filter);
  const groups = r ? groupFindings(r) : [];

  const exportJson = () => {
    if (!r) return;
    const blob = new Blob([JSON.stringify(r, jsonReplacer, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `lzcheck-${r.home.key}-${r.oapp}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div className="wrap page tool-page">
      <header className="tool-head">
        <div>
          <div className="eyebrow">LayerZero V2</div>
          <h1 className="title">OApp DVN Audit</h1>
          <p className="soft">Reads the send and receive ULN config for every peer of an OApp and flags DVN setups that weaken or break message verification.</p>
        </div>
        <span className="chip off">Read-only</span>
      </header>

      {reg === null && <p className="muted">Loading registry…</p>}
      {reg === false && <div className="err">Registry file (lz-registry.json) not found.</div>}
      {reg && (
        <section className="panel">
          <form className="row" onSubmit={(e) => { e.preventDefault(); start(); }}>
            <label className="field" style={{ flex: "1 1 200px" }}>
              Chain
              <select value={chain} onChange={(e) => setChain(Number(e.target.value))}>
                <optgroup label="Popular">
                  {chains.main.map((c) => <option key={c.eid} value={c.eid}>{c.name} · {c.eid}</option>)}
                </optgroup>
                <optgroup label="All chains">
                  {chains.rest.map((c) => <option key={c.eid} value={c.eid}>{c.name} · {c.eid}</option>)}
                </optgroup>
              </select>
            </label>
            <label className="field" style={{ flex: "3 1 380px" }}>
              OApp address or project name
              <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="0x… or Stargate, USDT0, Kelp" spellCheck={false} autoComplete="off" />
            </label>
            <button className="btn" type="submit" disabled={run.busy}>{run.busy ? "Running…" : "Run audit"}</button>
          </form>
          {byName && (
            <div className="picks" role="listbox" aria-label="Matching OApps">
              {!names && <span className="muted small">Loading OApp index…</span>}
              {names && !matches.length && <span className="muted small">No OApp named “{query}” on this chain.</span>}
              {matches.map(([a, n]) => (
                <button key={a} type="button" className="chip" onClick={() => { setInput(a); start(chain, a); }}>
                  {n} <span className="mono">{short(a)}</span>
                </button>
              ))}
            </div>
          )}
          <div className="panel-foot">
            <div className="picks">
              <span className="muted small">Examples</span>
              {EXAMPLES.map((x) => (
                <button key={x.oapp} type="button" className="chip" disabled={run.busy} onClick={() => { setChain(x.chain); setInput(x.oapp); start(x.chain, x.oapp); }}>
                  {x.label}
                </button>
              ))}
            </div>
            <details className="small">
              <summary className="muted">Custom RPCs</summary>
              <label className="field" style={{ marginTop: 8 }}>
                One per line as eid=URL. RPCs that report a different chain id are ignored.
                <textarea value={rpcText} onChange={(e) => setRpcText(e.target.value)} rows={3} spellCheck={false} placeholder="30380=https://…" />
              </label>
            </details>
          </div>
          {run.error && <div className="err" role="alert">{run.error}</div>}
          {run.busy && (
            <div className="progress" aria-live="polite">
              <div className="bar"><span style={{ width: run.total ? `${(run.done / run.total) * 100}%` : "8%" }} /></div>
              <span className="muted small num">{run.stage}{run.total ? ` · ${run.done}/${run.total} pathways` : ""}</span>
            </div>
          )}
        </section>
      )}

      {reg && r && (
        <section className="section">
          <div className="result-head">
            <div>
              <h2 className="sec">{r.name ?? "Unnamed OApp"} <span className="muted">on {r.home.name}</span></h2>
              <div className="addr-line">
                <Addr a={r.oapp} chain={homeChain} />
                <CopyButton text={r.oapp} label="Copy address" />
              </div>
            </div>
            <div className="actions">
              <CopyButton text={window.location.href} label="Copy link" />
              <button className="btn ghost small" onClick={exportJson}>Export JSON</button>
            </div>
          </div>
          <div className="stats">
            <div><span className="k-label">Pathways</span><span className="stat num">{r.pathways.length}</span></div>
            <div><span className="k-label">Remote read</span><span className="stat num">{r.pathways.filter((p) => p.remoteStatus === "ok").length}</span></div>
            {SEVERITY_ORDER.filter((s) => s !== "info").map((s) => {
              // Pathways with at least one finding of this severity, plus OApp-level findings.
              const n = r.pathways.filter((p) => [...p.findings, ...p.inbound.findings, ...p.outbound.findings].some((f) => f.severity === s)).length + r.findings.filter((f) => f.severity === s).length;
              return <div key={s}><span className="k-label">{SEVERITY_LABEL[s]}</span><span className={`stat num ${s === "high" && n ? "hot" : ""}`}>{n}</span></div>;
            })}
          </div>
          <div className="admin">
            {([["Owner", r.owner, "Can change peers and the delegate"], ["Delegate", r.delegate, "Can change DVN config"]] as const).map(([label, a, hint]) => (
              <div key={label}>
                <span className="k-label">{label}</span>
                <span className="stat-sm">{adminText(a)}</span>
                {a && a.kind !== "zero" && a.kind !== "unread" && <Addr a={a.address} chain={homeChain} />}
                <span className="muted small">{hint}</span>
              </div>
            ))}
          </div>
          <span className="muted small num">Block {r.block ?? "?"} · {r.checkedAt.replace("T", " ").slice(0, 16)} UTC · Registry {r.registryDate.slice(0, 10)}</span>
          {(r.findings.some((f) => !ADMIN_INFO.has(f.code)) || groups.length > 0) && (
            <div className="tscroll">
              <table className="t">
                <thead><tr><th style={{ width: 110 }}>Severity</th><th>Finding</th><th style={{ width: 110 }}>Pathways</th></tr></thead>
                <tbody>
                  {[...r.findings.filter((f) => !ADMIN_INFO.has(f.code)).map((f) => ({ severity: f.severity, code: f.code, count: null as number | null, example: f.text })), ...groups]
                    .sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity))
                    .map((g, i) => (
                      <tr key={g.code + i}>
                        <td><Sev s={g.severity} /></td>
                        <td>{g.example}{g.count !== null && g.count > 1 ? <span className="muted"> (+{g.count - 1} similar)</span> : null}</td>
                        <td className="num">{g.count ?? "OApp"}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {reg && run.pathways.length > 0 && (
        <section className="section">
          <div className="table-head">
            <h2 className="sec">Pathways</h2>
            <div className="seg" role="tablist" aria-label="Filter by severity">
              {(["all", ...SEVERITY_ORDER] as const).map((s) => {
                const n = s === "all" ? run.pathways.length : run.pathways.filter((p) => p.worst === s).length;
                if (s !== "all" && !n) return null;
                return (
                  <button key={s} role="tab" aria-selected={filter === s} className={filter === s ? "on" : ""} onClick={() => setFilter(s)}>
                    {s === "all" ? "All" : SEVERITY_LABEL[s]} <span className="num">{n}</span>
                  </button>
                );
              })}
            </div>
          </div>
          <div className="tscroll">
            <table className="t paths">
              <thead>
                <tr>
                  <th>Remote chain</th>
                  <th>Inbound · verified on {homeName}</th>
                  <th>Outbound · verified on remote</th>
                  <th>Worst</th>
                  <th>Findings</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => <PathRow key={p.remote.eid} p={p} home={homeName} homeChain={homeChain} reg={reg} />)}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {reg && (
        <footer className="source">
          Chains, contracts, public RPCs and DVN names: <a href={reg.source} target="_blank" rel="noopener">LayerZero metadata API</a>, snapshot {reg.generatedAt.slice(0, 10)}.
          {" "}DVN grades from operator disclosures as of {reg.gradesAsOf ?? "–"} (7 operators graded) · <Link to="/dvn/grades">Grading criteria</Link>.
          {" "}CLI: <code>pnpm --filter @bay4/lzcheck check &lt;address&gt; --chain ethereum</code>
        </footer>
      )}
    </div>
  );
}

