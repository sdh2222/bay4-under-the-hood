import { useState } from "react";
import { decodeFunctionResult, encodeFunctionData, formatUnits, parseEther, toHex } from "viem";
import { ROUTER02, ROUTER02_ABI } from "@bay4/losscap";

const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const SNAP_ID = "local:http://localhost:8080";

type Eth = { request: (a: { method: string; params?: unknown[] | Record<string, unknown> }) => Promise<any> };
const provider = (): Eth | null => ((window as any).ethereum ?? null);

export default function SnapDemo() {
  const [account, setAccount] = useState<string | null>(null);
  const [chain, setChain] = useState<string | null>(null);
  const [snapOk, setSnapOk] = useState(false);
  const [amount, setAmount] = useState("10");
  const [slip, setSlip] = useState(1);
  const [log, setLog] = useState<string[]>([]);
  const say = (s: string) => setLog((l) => [s, ...l].slice(0, 8));

  const connect = async () => {
    const p = provider();
    if (!p) { say("No injected wallet found. Install MetaMask Flask."); return; }
    try {
      const [a] = await p.request({ method: "eth_requestAccounts" });
      setAccount(a); setChain(await p.request({ method: "eth_chainId" }));
      say("Wallet connected");
    } catch (e: any) { say("Connection rejected: " + (e?.message ?? "")); }
  };
  const installSnap = async () => {
    const p = provider(); if (!p) return;
    try { await p.request({ method: "wallet_requestSnaps", params: { [SNAP_ID]: {} } }); setSnapOk(true); say("Snap installed"); }
    catch (e: any) { say("Snap install failed: " + (e?.message ?? "") + " (is `mm-snap serve` running on :8080?)"); }
  };
  const swap = async () => {
    const p = provider(); if (!p || !account) return;
    try {
      const value = parseEther(amount || "0");
      const q = await p.request({ method: "eth_call", params: [{ to: ROUTER02, data: encodeFunctionData({ abi: ROUTER02_ABI, functionName: "getAmountsOut", args: [value, [WETH, USDC]] }) }, "latest"] });
      const amounts = decodeFunctionResult({ abi: ROUTER02_ABI, functionName: "getAmountsOut", data: q }) as readonly bigint[];
      const expected = amounts[amounts.length - 1];
      const min = (expected * BigInt(Math.round((100 - slip) * 100))) / 10000n;
      say(`Quote ${Number(formatUnits(expected, 6)).toLocaleString("en-US")} USDC, minimum ${Number(formatUnits(min, 6)).toLocaleString("en-US")} USDC (slippage ${slip}%)`);
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 60 * 20);
      const data = encodeFunctionData({ abi: ROUTER02_ABI, functionName: "swapExactETHForTokens", args: [min, [WETH, USDC], account as `0x${string}`, deadline] });
      const hash = await p.request({ method: "eth_sendTransaction", params: [{ from: account, to: ROUTER02, data, value: toHex(value) }] });
      say("Sent: " + hash);
    } catch (e: any) { say("Aborted: " + (e?.message ?? "")); }
  };

  return (
    <div className="wrap page tool-page">
      <header className="tool-head">
        <div>
          <div className="eyebrow"><a href="/snap">Swap Loss Cap</a> / Test bench</div>
          <h1 className="title">Local fork test bench</h1>
          <p className="soft">Sends a Uniswap V2 Router02 ETH → USDC swap to a local Anvil fork so the Snap panel can be checked end to end. Requires MetaMask Flask, the Snap served on localhost:8080 and a mainnet fork on 127.0.0.1:8545 (chain id 1).</p>
        </div>
      </header>
      <section className="section">
        <div className="grid3">
          <div className="panel">
            <span className="k-label">Step 1</span><h3>Connect wallet</h3>
            <span className="soft small">Point Flask at the fork RPC http://127.0.0.1:8545.</span>
            <button className="btn" onClick={connect}>{account ? "Connected" : "Connect"}</button>
            {account && <span className="muted small mono">{account} · chain {chain}</span>}
          </div>
          <div className="panel">
            <span className="k-label">Step 2</span><h3>Install Snap</h3>
            <span className="soft small">Run <code>pnpm --filter ./snap start</code> first.</span>
            <button className="btn" onClick={installSnap} disabled={!account}>{snapOk ? "Installed" : "Install"}</button>
          </div>
          <div className="panel">
            <span className="k-label">Step 3</span><h3>Swap ETH → USDC</h3>
            <label className="field">Amount (ETH)<input value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))} /></label>
            <div className="seg">{[0.5, 1, 3, 5].map((s) => <button key={s} className={slip === s ? "on" : ""} onClick={() => setSlip(s)}>{s}%</button>)}</div>
            <button className="btn" onClick={swap} disabled={!account}>Request signature</button>
          </div>
        </div>
        <div className="panel small mono" aria-live="polite">{log.length ? log.map((l, i) => <div key={i} className={i ? "muted" : ""}>{l}</div>) : <span className="muted">Log output appears here.</span>}</div>
        <p className="source">Expected: at 1% slippage the panel only; at 3% or 5% the pre-sign warning as well (threshold 2%).</p>
      </section>
    </div>
  );
}
