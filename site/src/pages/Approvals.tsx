import { useEffect, useMemo, useRef, useState } from "react";
import { Link as RLink, useSearchParams } from "react-router-dom";
import { encodeFunctionData, getAddress, isAddress, parseAbi } from "viem";
import {
  CHAINS,
  CHAIN_NAMES,
  FLAGS,
  FLAG_LABELS,
  auditApprovals,
  type AuditResult,
  type ChainName,
  type LiveApproval,
} from "@bay4/approvals";
import { short } from "../lib/data";
import { CopyButton } from "../components/ui";

const LABEL: Record<ChainName, string> = { ethereum: "Ethereum", base: "Base", arbitrum: "Arbitrum", optimism: "Optimism", polygon: "Polygon", bsc: "BNB Chain" };
const EXPLORER: Record<ChainName, string> = {
  ethereum: "https://etherscan.io",
  base: "https://basescan.org",
  arbitrum: "https://arbiscan.io",
  optimism: "https://optimistic.etherscan.io",
  polygon: "https://polygonscan.com",
  bsc: "https://bscscan.com",
};
const WINDOW: Record<AuditResult["logWindow"], string> = { full_history: "Full history", requested: "Requested range", recent_default: "Recent blocks only" };
const ERC20 = parseAbi(["function approve(address spender, uint256 amount) returns (bool)"]);
const PAGE = 50;

/** Decimal string with thousands separators; 4 decimals, or 4 significant digits below 1. */
function fmtDec(v: string): string {
  const [i, f = ""] = v.split(".");
  const int = i.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  if (!f) return int;
  const keep = i === "0" ? (f.match(/^0*/)?.[0].length ?? 0) + 4 : 4;
  const frac = f.slice(0, keep).replace(/0+$/, "");
  return frac ? `${int}.${frac}` : int;
}

type FlagFilter = (typeof FLAGS)[number] | "all" | "eoa";

function Link2({ chain, a, kind = "address", label }: { chain: ChainName; a: string; kind?: "address" | "tx"; label?: string }) {
  return <a className="mono" href={`${EXPLORER[chain]}/${kind}/${a}`} target="_blank" rel="noopener" title={a}>{label ?? short(a)}</a>;
}

function spenderLine(a: LiveApproval) {
  const s = a.spender;
  if (s.kind === "eoa") return s.delegatedTo ? `EOA · EIP-7702 → ${short(s.delegatedTo)}` : "EOA";
  const parts = [s.verified === null ? "Contract" : s.verified ? "Verified contract" : "Unverified contract"];
  if (s.proxy) parts.push("proxy");
  if (s.ageDays !== null) parts.push(`${s.ageDays}d old`);
  return parts.join(" · ");
}

function Row({ a, chain }: { a: LiveApproval; chain: ChainName }) {
  const revoke = encodeFunctionData({ abi: ERC20, functionName: "approve", args: [a.spender.address, 0n] });
  return (
    <tr>
      <td className="num"><span className={`risk ${a.riskScore >= 40 ? "hi" : a.riskScore >= 25 ? "mid" : ""}`}>{a.riskScore}</span></td>
      <td className="k">
        {a.token.symbol ?? "Unknown"}
        <div><Link2 chain={chain} a={a.token.address} /></div>
      </td>
      <td>
        <span className="k">{a.spender.name ?? spenderLine(a)}</span>
        <div className="muted small">{a.spender.name ? spenderLine(a) : null} <Link2 chain={chain} a={a.spender.address} /></div>
      </td>
      <td className="num">{a.allowanceDisplay === "unlimited" ? <span className="mark no">Unlimited</span> : fmtDec(a.allowanceDisplay)}</td>
      <td className="num small">
        {a.lastApproval.time ? a.lastApproval.time.slice(0, 10) : `block ${a.lastApproval.blockNumber}`}
        <div><Link2 chain={chain} a={a.lastApproval.txHash} kind="tx" /></div>
      </td>
      <td>
        <div className="flags">{a.flags.length ? a.flags.map((f) => <span key={f} className="chip off">{FLAG_LABELS[f]}</span>) : <span className="muted small">–</span>}</div>
      </td>
      <td><CopyButton text={revoke} label="Revoke data" /></td>
    </tr>
  );
}

export default function Approvals() {
  const [params, setParams] = useSearchParams();
  const initialChain = (params.get("chain") as ChainName) ?? "ethereum";
  const [chain, setChain] = useState<ChainName>(CHAIN_NAMES.includes(initialChain) ? initialChain : "ethereum");
  const [owner, setOwner] = useState(params.get("address") ?? "");
  const [range, setRange] = useState<"recent" | "from">("recent");
  const [fromBlock, setFromBlock] = useState("");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [res, setRes] = useState<AuditResult | null>(null);
  const [filter, setFilter] = useState<FlagFilter>("all");
  const [shown, setShown] = useState(PAGE);
  const fileRef = useRef<HTMLInputElement>(null);

  const show = (r: AuditResult) => { setRes(r); setFilter("all"); setShown(PAGE); };

  const run = async (c = chain, o = owner) => {
    setErr(null); setRes(null); setProgress([]);
    if (!isAddress(o.trim())) { setErr("Enter a 0x-prefixed contract address."); return; }
    const addr = getAddress(o.trim());
    if (range === "from" && !/^\d+$/.test(fromBlock)) { setErr("Start block must be a block number."); return; }
    setParams({ chain: c, address: addr }, { replace: true });
    setBusy(true);
    try {
      const r = await auditApprovals({
        chain: c,
        owner: addr,
        fromBlock: range === "from" ? Number(fromBlock) : undefined,
        etherscanApiKey: key.trim() || null,
        onProgress: (m) => setProgress((p) => [...p.slice(-3), m]),
      });
      show(r);
    } catch (e) {
      setErr(e instanceof Error ? e.message.split("\n")[0] : String(e));
    } finally {
      setBusy(false);
    }
  };

  const loadExample = async () => {
    setErr(null);
    const r = await fetch("/data/approvals-example.json").then((x) => (x.ok ? x.json() : null)).catch(() => null);
    if (!r) { setErr("Example report not found."); return; }
    setChain(r.chain); setOwner(r.owner); show(r);
  };

  const loadFile = async (f: File | undefined) => {
    if (!f) return;
    try {
      const r = JSON.parse(await f.text()) as AuditResult;
      if (!r.approvals || !r.chain) throw new Error("not an approvals report");
      setChain(r.chain); setOwner(r.owner); show(r);
    } catch {
      setErr("That file is not a JSON report from `approvals audit --json`.");
    }
  };

  const auto = useRef(false);
  useEffect(() => {
    if (!auto.current && params.get("address")) { auto.current = true; run(chain, params.get("address")!); }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const rows = useMemo(() => {
    if (!res) return [];
    if (filter === "all") return res.approvals;
    if (filter === "eoa") return res.approvals.filter((a) => a.spender.kind === "eoa");
    return res.approvals.filter((a) => a.flags.includes(filter));
  }, [res, filter]);

  const exportJson = () => {
    if (!res) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(res, null, 2)], { type: "application/json" }));
    a.download = `approvals-${res.chain}-${res.owner}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const c = res?.counts;
  return (
    <div className="wrap page tool-page">
      <header className="tool-head">
        <div>
          <div className="eyebrow">ERC-20</div>
          <h1 className="title">Approval Audit</h1>
          <p className="soft">Lists every live ERC-20 allowance a contract has granted, such as a trading bot, vault or router, and ranks spenders by risk. Leftover allowances let the spender move the contract's tokens at any time.</p>
        </div>
        <span className="chip off">Read-only</span>
      </header>

      <section className="panel">
        <form className="row" onSubmit={(e) => { e.preventDefault(); run(); }}>
          <label className="field" style={{ flex: "1 1 160px" }}>
            Chain
            <select value={chain} onChange={(e) => setChain(e.target.value as ChainName)}>
              {CHAIN_NAMES.map((n) => <option key={n} value={n}>{LABEL[n]} · {CHAINS[n].chainId}</option>)}
            </select>
          </label>
          <label className="field" style={{ flex: "3 1 380px" }}>
            Owner address
            <input value={owner} onChange={(e) => setOwner(e.target.value)} placeholder="0x… contract that granted the allowances" spellCheck={false} autoComplete="off" />
          </label>
          <button className="btn" type="submit" disabled={busy}>{busy ? "Scanning…" : "Run audit"}</button>
        </form>
        <div className="row">
          <div className="field">
            Log scan
            <div className="seg">
              <button type="button" className={range === "recent" ? "on" : ""} onClick={() => setRange("recent")}>Default range</button>
              <button type="button" className={range === "from" ? "on" : ""} onClick={() => setRange("from")}>From block</button>
            </div>
          </div>
          {range === "from" && (
            <label className="field" style={{ flex: "0 1 180px" }}>
              Start block
              <input value={fromBlock} onChange={(e) => setFromBlock(e.target.value.replace(/\D/g, ""))} inputMode="numeric" placeholder="0" />
            </label>
          )}
          <label className="field" style={{ flex: "1 1 280px" }}>
            Etherscan API key (optional)
            <input type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder="Full history and source verification" autoComplete="off" />
          </label>
        </div>
        <p className="muted small" style={{ margin: 0 }}>
          Without a key, logs come from public RPCs and only recent blocks are scanned. A key enables full history on Ethereum, Arbitrum and Polygon (free plan) and adds source verification and deployment age. The key is sent from this tab to api.etherscan.io only and is not stored.
        </p>
        <div className="panel-foot">
          <div className="picks">
            <span className="muted small">Example report</span>
            <button type="button" className="chip" onClick={loadExample} data-capture-example>Uniswap V2 Router02 · Ethereum</button>
          </div>
          <div className="picks">
            <button type="button" className="btn ghost small" onClick={() => fileRef.current?.click()}>Open CLI report (.json)</button>
            <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={(e) => loadFile(e.target.files?.[0])} />
          </div>
        </div>
        {err && <div className="err" role="alert">{err}</div>}
        {busy && (
          <div className="progress" aria-live="polite">
            <div className="bar indeterminate"><span /></div>
            {progress.map((m, i) => <span key={i} className={`small ${i === progress.length - 1 ? "soft" : "muted"}`}>{m}</span>)}
          </div>
        )}
      </section>

      {res && c && (
        <section className="section" data-capture-done>
          <div className="result-head">
            <div>
              <h2 className="sec">Allowances granted by <span className="mono">{short(res.owner)}</span> <span className="muted">on {LABEL[res.chain]}</span></h2>
              <div className="addr-line"><Link2 chain={res.chain} a={res.owner} label={res.owner} /><CopyButton text={res.owner} label="Copy" /></div>
            </div>
            <div className="actions"><button className="btn ghost small" onClick={exportJson}>Export JSON</button></div>
          </div>
          {res.logWindow === "recent_default" && (
            <div className="err">
              Partial scan: blocks {res.fromBlock.toLocaleString("en-US")} to {res.toBlock.toLocaleString("en-US")} only. Approvals granted earlier are not listed. Add an Etherscan API key or set a start block for full history.
            </div>
          )}
          <div className="stats">
            <div><span className="k-label">Live allowances</span><span className={`stat num ${c.live ? "hot" : ""}`}>{c.live.toLocaleString("en-US")}</span></div>
            <div><span className="k-label">Unlimited</span><span className="stat num">{c.flagged.unlimited.toLocaleString("en-US")}</span></div>
            <div><span className="k-label">Token-contract spenders</span><span className="stat num">{c.flagged.spender_is_token_contract.toLocaleString("en-US")}</span></div>
            <div><span className="k-label">Unverified spenders</span><span className="stat num">{c.flagged.spender_unverified.toLocaleString("en-US")}</span></div>
            <div><span className="k-label">EOA spenders</span><span className="stat num">{c.eoaSpenders.toLocaleString("en-US")}</span></div>
            <div><span className="k-label">Pairs seen</span><span className="stat num">{c.pairs.toLocaleString("en-US")}</span></div>
          </div>
          <span className="muted small num">
            {WINDOW[res.logWindow]} · blocks {res.fromBlock}–{res.toBlock} via {res.logSource === "etherscan" ? "Etherscan" : "RPC"} · {c.erc20ApprovalLogs.toLocaleString("en-US")} Approval logs · allowances read at block {res.stateBlock} · {res.generatedAt.replace("T", " ").slice(0, 16)} UTC
            {!res.explorerInfo ? " · source verification unavailable" : ""}
          </span>

          <div className="table-head">
            <div className="seg" role="tablist" aria-label="Filter">
              {(["all", ...FLAGS, "eoa"] as FlagFilter[]).map((f) => {
                const n = f === "all" ? res.approvals.length : f === "eoa" ? res.approvals.filter((a) => a.spender.kind === "eoa").length : res.approvals.filter((a) => a.flags.includes(f)).length;
                if (f !== "all" && !n) return null;
                return (
                  <button key={f} role="tab" aria-selected={filter === f} className={filter === f ? "on" : ""} onClick={() => { setFilter(f); setShown(PAGE); }}>
                    {f === "all" ? "All" : f === "eoa" ? "EOA spender" : FLAG_LABELS[f]} <span className="num">{n}</span>
                  </button>
                );
              })}
            </div>
          </div>
          {rows.length ? (
            <div className="tscroll">
              <table className="t approvals">
                <thead><tr><th>Risk</th><th>Token</th><th>Spender</th><th>Allowance</th><th>Last approved</th><th>Flags</th><th></th></tr></thead>
                <tbody>{rows.slice(0, shown).map((a) => <Row key={a.token.address + a.spender.address} a={a} chain={res.chain} />)}</tbody>
              </table>
            </div>
          ) : (
            <p className="muted">No live allowances {res.logWindow === "recent_default" ? "in the scanned range" : "found"}.</p>
          )}
          {rows.length > shown && <button className="btn ghost" onClick={() => setShown(shown + PAGE)}>Show {Math.min(PAGE, rows.length - shown)} more of {rows.length - shown}</button>}
          {res.unreadable.length > 0 && <p className="muted small">{res.unreadable.length} pairs not listed: allowance() could not be read.</p>}
          {/* The partial-scan warning is already the banner above. */}
          {res.warnings.filter((w) => !w.startsWith("Partial log scan")).length > 0 && (
            <ul className="findings">{res.warnings.filter((w) => !w.startsWith("Partial log scan")).map((w, i) => <li key={i}><span className="chip accent">Warning</span><span>{w}</span></li>)}</ul>
          )}
          <p className="source">
            Risk score: token-contract spender 40, unverified spender 30, new spender (&lt;30d) 20, unlimited 10, unverified token 5, EOA spender 25. "Revoke data" copies <code>approve(spender, 0)</code> calldata for the token; send it from the owner contract's admin path.
            {" "}CLI: <code>pnpm --filter @bay4/approvals run audit &lt;address&gt; --chain ethereum --json out.json</code>. Fork-replay results for access control and callbacks: <RLink to="/approvals/fork-checks">Fork checks</RLink>.
          </p>
        </section>
      )}
    </div>
  );
}
