import { Link } from "react-router-dom";
import { useData, short } from "../lib/data";

type Check = { kind: "access_control" | "callback" | "approvals"; verdict: "pass" | "fail" | "info"; evidenceTx?: string; balanceDelta?: string; items?: string[] };
type BotCheck = { cases: { name: string; bot: string; forkBlock: number; checks: Check[]; sources: string[] }[] };

const KIND = { access_control: "Access control", callback: "Flash-loan callback", approvals: "Leftover approvals" } as const;
const VERDICT = { pass: "Pass", fail: "Vulnerable", info: "Listed" } as const;

/** Viewer for fork-replay results (bot-check.json) produced by the team's local harness. */
export default function Bot() {
  const data = useData<BotCheck>("bot-check.json");
  return (
    <div className="wrap page tool-page">
      <header className="tool-head">
        <div>
          <div className="eyebrow"><Link to="/approvals">Approval Audit</Link> / Fork checks</div>
          <h1 className="title">Bot fork-replay results</h1>
          <p className="soft">Results from replaying a bot's own past transaction on a local fork with a non-operator caller (access control) and a foreign flash-loan initiator (callback). The harness runs only in the operator's environment; this page displays its output file.</p>
        </div>
      </header>
      {data === null && <p className="muted">Loading…</p>}
      {data === false && <div className="panel soft">No results file yet (bot-check.json).</div>}
      {data && data.cases.map((c) => (
        <section key={c.bot} className="section">
          <h2 className="sec">{c.name}</h2>
          <span className="muted small mono">Bot {short(c.bot)} · fork block {c.forkBlock}</span>
          <div className="tscroll">
            <table className="t">
              <thead><tr><th>Check</th><th>Result</th><th>Evidence</th></tr></thead>
              <tbody>
                {c.checks.map((k, i) => (
                  <tr key={i}>
                    <td className="k">{KIND[k.kind]}</td>
                    <td><span className={k.verdict === "fail" ? "chip on" : "chip off"}>{VERDICT[k.verdict]}</span></td>
                    <td className="small">
                      {k.balanceDelta && <div>Bot balance change: {k.balanceDelta}</div>}
                      {k.evidenceTx && <div className="mono">Replay tx {short(k.evidenceTx)}</div>}
                      {k.items?.map((x, j) => <div key={j} className="mono">{x}</div>)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {c.sources.length > 0 && <p className="source">{c.sources.join(" · ")}</p>}
        </section>
      ))}
      <p className="source">Not covered: functions and paths never called on chain, and flaws in relays or other order-flow infrastructure. No finding does not mean the bot is safe.</p>
    </div>
  );
}
