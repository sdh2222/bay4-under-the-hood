import { Link } from "react-router-dom";
import { Ledger, Phone, Shield } from "../components/Icons";

const TOOLS = [
  {
    to: "/dvn",
    icon: <Shield size={48} />,
    title: "OApp DVN Audit",
    desc: "Audits the DVN configuration of a LayerZero V2 OApp across every connected chain.",
    input: "Chain + OApp address",
    output: "Per-pathway DVN sets, single-DVN pathways, default inheritance, send/receive mismatches, admin key type",
    cli: "pnpm --filter @bay4/lzcheck check <address> --chain ethereum",
  },
  {
    to: "/snap",
    icon: <Phone size={48} />,
    title: "Loss Cap Snap",
    desc: "MetaMask Snap that shows the maximum sandwich loss allowed by a swap's slippage tolerance, before you sign.",
    input: "Uniswap swap transaction in MetaMask",
    output: "Expected output, minimum output, max loss in tokens; warning above 2%",
    cli: "MetaMask Snap · web calculator included",
  },
  {
    to: "/approvals",
    icon: <Ledger size={48} />,
    title: "Approval Audit",
    desc: "Lists every live ERC-20 allowance granted by a contract, such as a trading bot or vault, and flags risky spenders.",
    input: "Chain + contract address",
    output: "Live allowances with unlimited, unverified-spender and token-as-spender flags",
    cli: "pnpm --filter @bay4/approvals audit <address> --chain ethereum",
  },
];

export default function Home() {
  return (
    <div className="wrap page tool-page">
      <header className="tool-head">
        <div>
          <div className="eyebrow">Under the Hood</div>
          <h1 className="title">On-chain inspection tools</h1>
          <p className="soft">Three tools for cross-chain verifier configuration and MEV exposure. Every check runs against public RPCs. No wallet connection, keys or signatures required.</p>
        </div>
      </header>
      <section className="tool-list">
        {TOOLS.map((t) => (
          <Link key={t.to} to={t.to} className="tool">
            <div className="tool-icon">{t.icon}</div>
            <div className="tool-body">
              <h3>{t.title}</h3>
              <p className="soft">{t.desc}</p>
              <dl className="kv">
                <dt>Input</dt><dd>{t.input}</dd>
                <dt>Output</dt><dd>{t.output}</dd>
                <dt>CLI</dt><dd><code>{t.cli}</code></dd>
              </dl>
            </div>
            <span className="go">Open →</span>
          </Link>
        ))}
      </section>
    </div>
  );
}
