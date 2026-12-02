import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { createPublicClient, fallback, http, isHash, parseAbi, parseEther, parseUnits, type Hex, type PublicClient } from "viem";
import { CHAINS, SUPPORTED_CHAIN_IDS, lossCap, universalRouterVersion } from "@bay4/losscap";
import { readSwapInsightResult, swapScope, type InsightResult, type SwapInsight } from "@bay4/losscap/src/insight";
import { formatAmount, formatBps } from "../lib/format";

/** Must match snap/src/panel.tsx. */
const WARN_BPS = 200;
const SNAP_PACKAGE = "@bay4/losscap-snap";
const LOCAL = location.hostname === "localhost";
/** Build with VITE_SNAP_PUBLISHED=1 once the package is on npm; until then only a local build can be installed. */
const PUBLISHED = import.meta.env.VITE_SNAP_PUBLISHED === "1";
const SNAP_ID = LOCAL ? "local:http://localhost:8080" : `npm:${SNAP_PACKAGE}`;
const CAN_INSTALL = LOCAL || PUBLISHED;

const RPCS: Record<number, string[]> = {
  1: ["https://eth.drpc.org", "https://ethereum-rpc.publicnode.com"],
  8453: ["https://base.drpc.org", "https://base-rpc.publicnode.com", "https://mainnet.base.org"],
  42161: ["https://arbitrum.drpc.org", "https://arbitrum-one-rpc.publicnode.com", "https://arb1.arbitrum.io/rpc"],
  10: ["https://optimism.drpc.org", "https://optimism-rpc.publicnode.com", "https://mainnet.optimism.io"],
  137: ["https://polygon.drpc.org", "https://polygon-bor-rpc.publicnode.com", "https://polygon-rpc.com"],
};
const EXPLORER: Record<number, string> = { 1: "https://etherscan.io", 8453: "https://basescan.org", 42161: "https://arbiscan.io", 10: "https://optimistic.etherscan.io", 137: "https://polygonscan.com" };

const EXAMPLES = [
  { label: "V4 single", hash: "0x2856a46a05b5e4303b08c407392f9d89165796a86e12b8e9da1ad6c3b9c8b58d" },
  { label: "V4 hooked pool", hash: "0xc44b662b7eb28d5eb2d7ac4716e4349de2c97f22399caa6c35f60c1f184ec121" },
  { label: "V3 → V4", hash: "0x6d1e292040fb7d30be6a6e712ad78d812c8b8e7a1c11cebc1c46490d98727ff4" },
  { label: "V3", hash: "0x2d4a106ab10d09bc5f415c535f2407cb8fdc9fa000d21de33546f122301bc460" },
  { label: "V2", hash: "0xe31a890656297f76f45a52e6cf53cb043b4a39cd3d5453f5679990406cc419e1" },
];

const clients = new Map<number, PublicClient>();
function client(chainId: number): PublicClient {
  if (!clients.has(chainId)) {
    clients.set(chainId, createPublicClient({ transport: fallback(RPCS[chainId].map((u) => http(u, { timeout: 20_000 }))) }) as PublicClient);
  }
  return clients.get(chainId)!;
}

type Checked = { insight: SwapInsight | null; failure: InsightResult["failure"] | null; scope: ReturnType<typeof swapScope>; chainId: number; to: string; block: bigint | null; hash: string | null; reverted: boolean };

function routerLabel(chainId: number, to: string, router?: string) {
  const v = universalRouterVersion(chainId, to);
  if (v) return `Universal Router ${v}`;
  return router === "v2-router02" ? "Uniswap V2 Router02" : "–";
}

/** The insight panel as MetaMask renders it, with the same strings as the Snap. */
function PanelPreview({ i }: { i: SwapInsight }) {
  const out = (v: bigint) => `${formatAmount(v, i.tokenOut.decimals)} ${i.tokenOut.symbol}`;
  const warn = i.capBps >= WARN_BPS;
  return (
    <div className="mm">
      <div className="mm-top"><span>Loss Cap</span><span className="muted small">Insights</span></div>
      {warn && <div className="mm-warn">Signing warning: max loss is {formatBps(i.capBps)} of output (threshold {formatBps(WARN_BPS)})</div>}
      <div className="mm-body">
        <h4>Sandwich loss cap</h4>
        <dl>
          <dt>Slippage tolerance</dt><dd>{formatBps(i.capBps)}</dd>
          <dt>Expected output</dt><dd>{out(i.expectedOut)}</dd>
          <dt>Minimum output</dt><dd>{out(i.amountOutMin)}</dd>
          <dt>Max loss</dt><dd><strong>{out(i.capOut)}</strong><span className="muted"> ≈ {formatAmount(i.capInInput, i.tokenIn.decimals)} {i.tokenIn.symbol}</span></dd>
        </dl>
        {i.hooks && <p className="small">Pool has hooks; quote includes hook effects.</p>}
        <p className="muted small">Lower the slippage tolerance or use a private RPC to reduce exposure.</p>
      </div>
    </div>
  );
}

function ScopeLine({ c }: { c: Checked }) {
  const text =
    c.reverted ? "Transaction reverted. Nothing to price." :
    c.scope === "universal-router-unsupported" ? "Universal Router route not supported (exact output or unknown command). Loss cap not shown." :
    c.failure === "hook-quote-failed" ? "Quote failed on a pool with hooks. Loss cap unavailable." :
    c.scope ? "Supported swap, but pool data could not be read. Loss cap unavailable." :
    "Not a supported Uniswap swap. Loss cap not shown.";
  return <div className="mm"><div className="mm-top"><span>Loss Cap</span></div><div className="mm-body"><p>{text}</p></div></div>;
}

function Checker() {
  const [mode, setMode] = useState<"hash" | "raw">("hash");
  const [chainId, setChainId] = useState(1);
  const [hash, setHash] = useState("");
  const [to, setTo] = useState("");
  const [value, setValue] = useState("0");
  const [data, setData] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [res, setRes] = useState<Checked | null>(null);

  const price = async (tx: { to: string; data: Hex; value: bigint; from?: string }, cid: number, block: bigint | null, h: string | null, reverted = false) => {
    const c = client(cid);
    // Same as the Snap: the signer goes in as `from`, since some V4 hooks check who is swapping.
    const from = tx.from as `0x${string}` | undefined;
    const ethCall = async (target: `0x${string}`, d: Hex) =>
      ((await c.call({ to: target, data: d, ...(from ? { account: from } : {}), ...(block !== null ? { blockNumber: block } : {}) })).data ?? "0x") as Hex;
    const scope = swapScope(tx, cid);
    const r = scope && scope !== "universal-router-unsupported" && !reverted ? await readSwapInsightResult(tx, ethCall, cid) : null;
    setRes({ insight: r?.insight ?? null, failure: r?.failure ?? null, scope, chainId: cid, to: tx.to, block, hash: h, reverted });
  };

  const run = async (h = hash, cid = chainId) => {
    setErr(null); setRes(null); setBusy(true);
    try {
      if (mode === "hash" || h !== hash) {
        if (!isHash(h.trim())) throw new Error("Enter a 32-byte transaction hash (0x + 64 hex characters).");
        const c = client(cid);
        const tx = await c.getTransaction({ hash: h.trim() as Hex }).catch(() => null);
        if (!tx) throw new Error(`Transaction not found on ${CHAINS[cid].name}.`);
        if (!tx.to) throw new Error("Contract creation, not a swap.");
        const receipt = tx.blockNumber ? await c.getTransactionReceipt({ hash: tx.hash }).catch(() => null) : null;
        // Price against the state just before the transaction's block.
        const block = tx.blockNumber ? tx.blockNumber - 1n : null;
        await price({ to: tx.to, data: tx.input, value: tx.value, from: tx.from }, cid, block, tx.hash, receipt?.status === "reverted");
      } else {
        if (!/^0x[0-9a-fA-F]{40}$/.test(to.trim())) throw new Error("Enter the router address the transaction is sent to.");
        if (!/^0x[0-9a-fA-F]*$/.test(data.trim()) || data.trim().length < 10) throw new Error("Enter the transaction's hex data (starts with 0x).");
        await price({ to: to.trim(), data: data.trim() as Hex, value: parseEther(value || "0") }, cid, null, null);
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message.split("\n")[0] : String(e));
    } finally {
      setBusy(false);
    }
  };

  const i = res?.insight ?? null;
  const ex = res ? EXPLORER[res.chainId] : "";
  return (
    <section className="panel">
      <div className="table-head">
        <h2 className="sec">Check a swap</h2>
        <div className="seg" role="tablist" aria-label="Input">
          <button role="tab" aria-selected={mode === "hash"} className={mode === "hash" ? "on" : ""} onClick={() => setMode("hash")}>Transaction hash</button>
          <button role="tab" aria-selected={mode === "raw"} className={mode === "raw" ? "on" : ""} onClick={() => setMode("raw")}>Unsigned calldata</button>
        </div>
      </div>
      <form className="row" onSubmit={(e) => { e.preventDefault(); run(); }}>
        <label className="field" style={{ flex: "1 1 160px" }}>
          Chain
          <select value={chainId} onChange={(e) => setChainId(Number(e.target.value))}>
            {SUPPORTED_CHAIN_IDS.map((c) => <option key={c} value={c}>{CHAINS[c].name}</option>)}
          </select>
        </label>
        {mode === "hash" ? (
          <label className="field" style={{ flex: "4 1 420px" }}>
            Transaction hash
            <input value={hash} onChange={(e) => setHash(e.target.value)} placeholder="0x…" spellCheck={false} autoComplete="off" />
          </label>
        ) : (
          <>
            <label className="field" style={{ flex: "2 1 300px" }}>
              To (router)
              <input value={to} onChange={(e) => setTo(e.target.value)} placeholder="0x…" spellCheck={false} />
            </label>
            <label className="field" style={{ flex: "1 1 120px" }}>
              Value ({CHAINS[chainId].nativeSymbol})
              <input value={value} onChange={(e) => setValue(e.target.value.replace(/[^0-9.]/g, ""))} inputMode="decimal" />
            </label>
          </>
        )}
        <button className="btn" type="submit" disabled={busy}>{busy ? "Checking…" : "Check"}</button>
      </form>
      {mode === "raw" && (
        <label className="field">
          Hex data (MetaMask: transaction details → Hex)
          <textarea value={data} onChange={(e) => setData(e.target.value)} rows={4} spellCheck={false} placeholder="0x3593564c…" />
        </label>
      )}
      {mode === "hash" && (
        <div className="picks">
          <span className="muted small">Ethereum examples</span>
          {EXAMPLES.map((x) => (
            <button key={x.hash} type="button" className="chip" disabled={busy} onClick={() => { setChainId(1); setHash(x.hash); run(x.hash, 1); }}>{x.label}</button>
          ))}
        </div>
      )}
      {err && <div className="err" role="alert">{err}</div>}
      {res && (
        <div className="check-result">
          {i ? <PanelPreview i={i} /> : <ScopeLine c={res} />}
          <dl className="kv">
            <dt>Chain</dt><dd>{CHAINS[res.chainId].name}</dd>
            <dt>Router</dt><dd>{routerLabel(res.chainId, res.to, i?.router)}</dd>
            {i && <><dt>Function</dt><dd className="mono">{i.fn}</dd></>}
            {i && <><dt>Input</dt><dd className="num">{formatAmount(i.amountIn, i.tokenIn.decimals)} {i.tokenIn.symbol}</dd></>}
            {i && <><dt>Max loss</dt><dd className="num">{formatBps(i.capBps)} of expected output{i.capBps >= WARN_BPS ? " · above warning threshold" : ""}</dd></>}
            <dt>Priced at</dt><dd className="num">{res.block !== null ? `block ${res.block} (state before the tx)` : "latest block"}</dd>
            {res.hash && <><dt>Transaction</dt><dd><a className="mono" href={`${ex}/tx/${res.hash}`} target="_blank" rel="noopener">{res.hash.slice(0, 10)}…{res.hash.slice(-6)}</a></dd></>}
          </dl>
        </div>
      )}
    </section>
  );
}

/** Rough estimate from a Uniswap V2 pool when there is no transaction yet. */
function Estimate() {
  const PAIR = "0xB4e16d0168e52d35CaCD2c6185b44281Ec28C9Dc" as const; // Uniswap V2 USDC/WETH, token0 USDC
  const [res, setRes] = useState<{ usdc: bigint; weth: bigint; block: bigint } | null>(null);
  const [failed, setFailed] = useState(false);
  const [dir, setDir] = useState<"eth2usdc" | "usdc2eth">("eth2usdc");
  const [amount, setAmount] = useState("10");
  const [slip, setSlip] = useState(1);
  useEffect(() => {
    (async () => {
      try {
        const c = client(1);
        const block = await c.getBlockNumber();
        const [r0, r1] = await c.readContract({ address: PAIR, abi: parseAbi(["function getReserves() view returns (uint112, uint112, uint32)"]), functionName: "getReserves", blockNumber: block });
        setRes({ usdc: r0, weth: r1, block });
      } catch { setFailed(true); }
    })();
  }, []);
  const inDec = dir === "usdc2eth" ? 6 : 18, outDec = dir === "usdc2eth" ? 18 : 6;
  const inSym = dir === "usdc2eth" ? "USDC" : "ETH", outSym = dir === "usdc2eth" ? "ETH" : "USDC";
  const r = useMemo(() => {
    if (!res) return null;
    let amountIn: bigint;
    try { amountIn = parseUnits(amount || "0", inDec); } catch { return null; }
    if (amountIn <= 0n) return null;
    const hop = dir === "usdc2eth" ? { reserveIn: res.usdc, reserveOut: res.weth } : { reserveIn: res.weth, reserveOut: res.usdc };
    const expected = lossCap({ amountIn, amountOutMin: 0n, hops: [hop], feeBps: 30 }).expectedOut;
    const amountOutMin = (expected * BigInt(Math.round((100 - slip) * 100))) / 10000n;
    return lossCap({ amountIn, amountOutMin, hops: [hop], feeBps: 30 });
  }, [res, amount, slip, dir, inDec]);
  return (
    <details className="panel">
      <summary><span className="sec-sm">Estimate without a transaction</span> <span className="muted small">Uniswap V2 USDC/WETH, live reserves</span></summary>
      {failed && <div className="err">Could not read pool reserves.</div>}
      <div className="row" style={{ marginTop: 12 }}>
        <label className="field" style={{ flex: "1 1 180px" }}>Direction
          <select value={dir} onChange={(e) => { const d = e.target.value as typeof dir; setDir(d); setAmount(d === "usdc2eth" ? "30000" : "10"); }}>
            <option value="eth2usdc">ETH → USDC</option>
            <option value="usdc2eth">USDC → ETH</option>
          </select>
        </label>
        <label className="field" style={{ flex: "1 1 160px" }}>Amount in ({inSym})
          <input value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))} inputMode="decimal" />
        </label>
        <div className="field">Slippage tolerance
          <div className="seg">{[0.5, 1, 3, 5].map((s) => <button key={s} type="button" className={slip === s ? "on" : ""} onClick={() => setSlip(s)}>{s}%</button>)}</div>
        </div>
      </div>
      {r && (
        <dl className="kv" style={{ marginTop: 12 }}>
          <dt>Expected output</dt><dd className="num">{formatAmount(r.expectedOut, outDec)} {outSym}</dd>
          <dt>Minimum output</dt><dd className="num">{formatAmount(r.amountOutMin, outDec)} {outSym}</dd>
          <dt>Max loss</dt><dd className="num"><strong>{formatAmount(r.capOut, outDec)} {outSym}</strong> ≈ {formatAmount(r.capInInput, inDec)} {inSym}</dd>
          <dt>Pool</dt><dd className="num">{formatAmount(res!.usdc, 6)} USDC · {formatAmount(res!.weth, 18)} ETH · block {res!.block.toString()}</dd>
        </dl>
      )}
    </details>
  );
}

function Install() {
  const [state, setState] = useState<"idle" | "busy" | "ok" | "err">("idle");
  const [msg, setMsg] = useState("");
  const eth = (window as any).ethereum as { request: (a: { method: string; params?: unknown }) => Promise<any> } | undefined;
  const install = async () => {
    if (!eth) { setState("err"); setMsg("No injected wallet found. Install MetaMask first."); return; }
    setState("busy");
    try {
      await eth.request({ method: "wallet_requestSnaps", params: { [SNAP_ID]: {} } });
      setState("ok"); setMsg("Installed. Open any Uniswap swap in MetaMask to see the panel.");
    } catch (e: any) {
      setState("err"); setMsg(e?.message ?? "Install rejected.");
    }
  };
  return (
    <section className="panel install">
      <div>
        <h2 className="sec">Install</h2>
        <p className="soft small">Requires the MetaMask browser extension. Permissions: transaction insight and read-only Ethereum provider. No network access outside your wallet's RPC, no signing.</p>
        <p className="muted small">The insight panel shows in MetaMask and MetaMask Flask. The pre-sign warning modal currently shows in Flask only.</p>
      </div>
      <div className="install-act">
        <button className="btn" onClick={install} disabled={!CAN_INSTALL || state === "busy"}>{state === "busy" ? "Waiting for MetaMask…" : state === "ok" ? "Installed" : "Install Snap"}</button>
        <code className="small">{SNAP_ID}</code>
        {!CAN_INSTALL && <span className="muted small">npm release pending. To try it now, run <code>pnpm --filter ./snap start</code> and open this page on localhost.</span>}
        {msg && <span className={state === "err" ? "err small" : "soft small"}>{msg}</span>}
      </div>
    </section>
  );
}

export default function Snap() {
  return (
    <div className="wrap page tool-page">
      <header className="tool-head">
        <div>
          <div className="eyebrow">MetaMask Snap</div>
          <h1 className="title">Swap Loss Cap</h1>
          <p className="soft">Shows the maximum a sandwich attack can take from a Uniswap swap, computed from its slippage tolerance, in the MetaMask confirmation before you sign. Warns at {formatBps(WARN_BPS)} or more.</p>
        </div>
        <span className="chip off">Read-only</span>
      </header>
      <Install />
      <Checker />
      <section className="section">
        <h2 className="sec">Coverage</h2>
        <div className="tscroll">
          <table className="t">
            <thead><tr><th>Chain</th><th>V2 Router02</th><th>Universal Router · V2, V3, V4 exact-in</th><th>Exact-out</th></tr></thead>
            <tbody>
              {SUPPORTED_CHAIN_IDS.map((c) => (
                <tr key={c}>
                  <td className="k">{CHAINS[c].name}</td>
                  <td><span className="mark yes">Supported</span></td>
                  <td><span className="mark yes">Supported</span> <span className="muted small">UR {Object.keys(CHAINS[c].universalRouters).join(", ")}</span></td>
                  <td><span className="mark unk">Not supported</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="source">
          Expected output comes from Uniswap's on-chain quoters (Router02 getAmountsOut, QuoterV2, V4Quoter) through the wallet's RPC. Mainnet replay of 393 recent Universal Router transactions: 344 priced; where the swap was first on its pools in the block, 230 of 231 matched the amount received to the wei. Max loss = expected output − minimum output.
          The figure is an upper bound on what a sandwich can extract; it does not predict whether one will happen. Fee-on-transfer tokens overstate it.
        </p>
      </section>
      <Estimate />
      <p className="source">Test bench for a local Anvil fork: <Link to="/snap/demo">/snap/demo</Link></p>
    </div>
  );
}
