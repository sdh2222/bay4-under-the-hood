import { useState } from "react";
import {
  METRICS, METRIC_SOURCES, evaluateMetrics, rankMetric,
  type DisclosureDataset, type SignerDataset, type PerformanceDataset,
  type MetricDefinition, type MetricGroup, type MetricReading,
} from "@bay4/dvnrules";
import { useData } from "../lib/data";

const GROUPS: { id: MetricGroup; label: string }[] = [
  { id: "disclosure", label: "Operations & disclosure" },
  { id: "signers", label: "Signer resilience" },
  { id: "performance", label: "Verification performance" },
  { id: "evidence", label: "Evidence coverage" },
];

function display(m: MetricReading, d: MetricDefinition) {
  if (m.value === null) return "Unknown";
  if (d.unit === "boolean") return m.value === 1 ? "Met" : "Not met";
  if (d.unit === "percent") return `${m.value.toFixed(1)}%`;
  if (d.unit === "seconds") return `${m.value.toLocaleString("en-US", { maximumFractionDigits: 1 })}s`;
  return m.value.toLocaleString("en-US");
}

export function DvnLeaderboard() {
  const operators = useData<DisclosureDataset>("dvn-operators.json");
  const signers = useData<SignerDataset>("dvn-signers.json");
  const performance = useData<PerformanceDataset>("dvn-latency.json");
  const [group, setGroup] = useState<MetricGroup>("signers");
  const [metric, setMetric] = useState("minQuorum");
  const [pathIndex, setPathIndex] = useState(0);
  const [minimum, setMinimum] = useState(30);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const columns = METRICS.filter(d => d.group === group);
  const definition = columns.find(d => d.key === metric) ?? columns[0];
  const snapshot = operators ? [...operators.snapshots].sort().at(-1) : undefined;
  const path = performance ? performance.pathways[pathIndex] : undefined;
  const rows = operators && snapshot ? operators.operators.map(op => {
    // Older operator files did not carry registry IDs; resolve by an exact home-chain address.
    const signer = signers ? signers.operators.find(s => op.id ? s.id === op.id : s.rows.some(r => r.eid === 30101 && r.address.toLowerCase() === op.address.toLowerCase())) : undefined;
    const id = op.id ?? signer?.id;
    const matches = path?.dvns.filter(d => id && d.operatorId === id) ?? [];
    // Multiple contracts for one operator cannot be merged from percentile summaries.
    const observation = matches.length === 1 ? matches[0] : undefined;
    return evaluateMetrics({ ...op, id }, snapshot, signer, observation);
  }) : [];
  const ranked = rankMetric(rows, definition, minimum);
  const visible = ranked.filter(({ row }) => row.label.toLowerCase().includes(query.trim().toLowerCase()));
  const detail = rows.find(row => row.id === selected);
  const hasPath = group === "performance" || group === "evidence";
  const dates = [
    ["Disclosures", snapshot ?? "unavailable"],
    ["Signer state", signers ? signers.asOf : "unavailable"],
    ["Performance file", performance ? performance.asOf : "unavailable"],
  ];

  return (
    <section className="section metric-board" aria-labelledby="metrics-title">
      <div className="section-head">
        <div className="eyebrow">A track · 17 measurements</div>
        <h2 className="sec" id="metrics-title">Compare DVNs by metric</h2>
        <p className="soft">Explore operating policies, signer resilience, verification performance and evidence coverage. Each column has its own ordering; these measurements do not form an overall security score.</p>
        <div className="metric-dates">{dates.map(([label, date]) => <span key={label}>{label}: <strong>{date}</strong></span>)}</div>
      </div>

      <div className="seg wrap metric-groups" aria-label="Metric category">
        {GROUPS.map(g => <button key={g.id} aria-pressed={group === g.id} className={group === g.id ? "on" : ""} onClick={() => { setGroup(g.id); setMetric(METRICS.find(d => d.group === g.id)!.key); }}>{g.label}</button>)}
      </div>
      <div className="metric-controls">
        <label className="field">Find operator<input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="Operator name" /></label>
        {hasPath && <label className="field metric-path">Performance pathway
          <select value={pathIndex} onChange={e => setPathIndex(Number(e.target.value))} disabled={!performance || !performance.pathways.length}>
            {performance && performance.pathways.map((p, i) => <option key={i} value={i}>{p.label}</option>)}
            {(!performance || !performance.pathways.length) && <option value={0}>No pathway data</option>}
          </select>
        </label>}
        {group === "performance" && <label className="field">Minimum samples to rank
          <select value={minimum} onChange={e => setMinimum(Number(e.target.value))}>{[10, 30, 50, 100].map(n => <option key={n} value={n}>{n} observations</option>)}</select>
        </label>}
      </div>

      <div className="box metric-method" aria-live="polite">
        <strong>{definition.label}</strong>
        <span className="muted small">Ordered {definition.order === "desc" ? "highest first" : "lowest first"}. Equal values share a position. Unknowns are unranked.</span>
        <p>{definition.formula}</p>
        <p className="soft small">{definition.caveat} <a href={METRIC_SOURCES[definition.source]} target="_blank" rel="noopener noreferrer">Protocol reference</a></p>
        {group === "performance" && <p className="soft small">The minimum sample setting is a project comparison filter, not a statistical confidence guarantee. Anomaly events remain visible regardless of sample size.</p>}
      </div>

      {operators === null && <p role="status">Loading operator evidence…</p>}
      {operators === false && <p className="err" role="alert">Operator evidence could not be loaded.</p>}
      {(group === "signers" || group === "evidence") && signers === null && <p role="status">Loading signer evidence…</p>}
      {(group === "signers" || group === "evidence") && signers === false && <p className="err" role="alert">Signer evidence is unavailable. Its measurements remain unknown.</p>}
      {hasPath && performance === null && <p role="status">Loading pathway evidence…</p>}
      {hasPath && performance === false && <p className="err" role="alert">Pathway evidence is unavailable. Its measurements remain unknown.</p>}
      {hasPath && path && <p className="soft small">Sample sends: {path.from ?? "unknown"} to {path.to ?? "unknown"}. Configured confirmations: {path.confirmations.join(" / ") || "unknown"}. This range does not establish continuous monitoring. Performance is specific to this pathway; signer metrics cover the collected deployments.</p>}

      {operators && <div className="tscroll" tabIndex={0} role="region" aria-label="DVN metric comparison table">
        <table className="t metric-table">
          <caption className="small soft">Select a column to order operators; select an operator for definitions and evidence limits.</caption>
          <thead><tr><th scope="col">Position</th><th scope="col">Operator</th>{columns.map(d => <th key={d.key} scope="col" aria-sort={definition.key === d.key ? (d.order === "desc" ? "descending" : "ascending") : "none"}>
            <button className="metric-sort" onClick={() => setMetric(d.key)} aria-label={`Order by ${d.label}`}>{d.label}{definition.key === d.key && <span className="small"> · selected</span>}</button>
          </th>)}</tr></thead>
          <tbody>{visible.map(({ row, rank, limited }) => <tr key={row.id}>
            <td className="num">{rank ?? "—"}{limited && <span className="muted small metric-sub">Small sample</span>}</td>
            <th scope="row"><button className="metric-operator" aria-expanded={selected === row.id} aria-controls="metric-detail" onClick={() => setSelected(selected === row.id ? null : row.id)}>{row.label.replace("(현재 표시: Twinstake)", "(listed as Twinstake)")}</button></th>
            {columns.map(d => <td key={d.key} className={`num ${definition.key === d.key ? "metric-active" : ""}`} title={row.metrics[d.key].note}>
              <span className={row.metrics[d.key].value === null ? "muted" : d.key === "anomalies" && row.metrics[d.key].value! > 0 ? "mark no" : ""}>{display(row.metrics[d.key], d)}</span>
              {d.group === "performance" && d.key !== "anomalies" && row.metrics[d.key].sample !== null && <span className="muted small metric-sub">n={row.metrics[d.key].sample}{row.metrics[d.key].sample! < minimum ? " · small sample" : ""}</span>}
            </td>)}
          </tr>)}</tbody>
        </table>
        {visible.length === 0 && <p className="muted">No operators match this search.</p>}
      </div>}

      <div id="metric-detail" hidden={!detail} className="box">
        {detail && <><h3>{detail.label.replace("(현재 표시: Twinstake)", "(listed as Twinstake)")}</h3><dl className="kv wide">
          {columns.map(d => <div key={d.key} className="kv-row"><dt>{d.label}: {display(detail.metrics[d.key], d)}</dt><dd><p>{detail.metrics[d.key].note}</p><p className="soft small">{d.formula}. {d.caveat}</p></dd></div>)}
        </dl></>}
      </div>
      <details className="box metric-catalog">
        <summary>Methodology and all 17 metrics</summary>
        <p className="soft">Version 1 · researched December 3, 2026. These are project-defined comparisons informed by LayerZero documentation. The original cumulative 0–2 disclosure grade is shown separately below.</p>
        <ul><li>Unknown values remain unknown; no missing value is replaced by zero.</li><li>Each dataset keeps its own date. This board uses the latest disclosure snapshot; historical grades below do not change current on-chain measurements.</li><li>Latency includes finality and chain inclusion. Relative lag cannot prove equivalent security policies. Multiple contracts for one operator on a pathway require raw-message aggregation and remain unknown here.</li><li>Audit scope, admin controls, fees, independent infrastructure and incident response require additional evidence before they can be scored.</li></ul>
        {GROUPS.map(g => <div key={g.id} className="metric-catalog-group"><h3>{g.label}</h3><dl>{METRICS.filter(d => d.group === g.id).map(d => <div key={d.key}><dt><strong>{d.label}</strong></dt><dd>{d.formula}. {d.caveat} <a href={METRIC_SOURCES[d.source]} target="_blank" rel="noopener noreferrer">Reference</a></dd></div>)}</dl></div>)}
      </details>
      <p className="source">Inputs: <a href="/data/dvn-operators.json">disclosures</a>, <a href="/data/dvn-signers.json">signer state</a>, <a href="/data/dvn-latency.json">pathway observations</a>. Read coverage is visibility into this dataset, not a security or availability rating.</p>
    </section>
  );
}
