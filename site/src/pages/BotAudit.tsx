import { useEffect, useState, type FormEvent } from "react";
import "./BotAudit.css";

const MISS_ADDR = "0x000000000000000000000000000000000000bc7d00";
const PROT_ADDR = "0x000000000000000000000000000000000000a11ce";

const GATES_MISS = [
  { t: "플래시론", d: "receiveFlashLoan 패턴이 없습니다. 대출자가 봇을 recipient로 지정하면 잔액이 엎집니다." },
  { t: "개시자", d: "tx.origin을 보지 않습니다. msg.sender만 대해 프로토콜인지 적인지 운영자 구분이 없습니다." },
  { t: "수신자", d: "출금 수신자가 calldata에서 옵니다. External로 우기면 수익이 계약 밖으로 나갑니다." },
  { t: "잔액", d: "실행 후 잔액이 실행 전보다 작아도 되돌리지 않습니다. after ≥ before를 적용하지 않습니다." },
] as const;

const GATES_PROT = [
  { t: "플래시론", d: "receiveFlashLoan 진입을 거부합니다. 대출자가 봇을 recipient로 지정해도 잔액이 엎지지 않습니다." },
  { t: "개시자", d: "tx.origin이 운영자인지 확인합니다. 외부 호출자는 출금을 시작하지 못합니다." },
  { t: "수신자", d: "출금 수신자가 운영자로 고정됩니다. calldata로 External을 넣어도 나가지 않습니다." },
  { t: "잔액", d: "실행 후 잔액이 실행 전보다 작으면 revert합니다. after ≥ before를 강제합니다." },
] as const;

const PAPER_GATES = [
  { n: "1", t: "플래시론 비의존", d: "콜백 함수가 없으면 대출자가 봇을 수령 계약으로 지정해도 잔액을 빼갈 수 없습니다." },
  { n: "2", t: "콜백 개시자 확인", d: "tx.origin이 운영자가 아니면 트랜잭션이 revert합니다." },
  { n: "3", t: "수신자 고정", d: "출금 수신자를 운영자로만 제한하면 External에 도달하지 않습니다." },
  { n: "4", t: "실행 후 잔액", d: "after가 before보다 작으면 트랜잭션을 revert합니다." },
] as const;

type Tab = "arch" | "demo";
type Example = "miss" | "prot" | null;

function isProtected(v: string) {
  return v.toLowerCase().replace(/^0x/, "").includes("a11ce");
}

function tabFromHash(): Tab {
  return location.hash.replace("#", "").startsWith("arch") ? "arch" : "demo";
}

function Hop({ cap, blocked = false }: { cap: string; blocked?: boolean }) {
  return (
    <div className={`ba-hop${blocked ? " ba-blocked" : ""}`}>
      <span className="ba-arr">
        <i className="ba-shaft" />
        <i className="ba-head" />
        <i className="ba-slash" />
      </span>
      <span className="ba-cap">{cap}</span>
    </div>
  );
}

function AuditFlowchart() {
  return (
    <svg className="ba-svg" viewBox="0 0 440 640" role="img" aria-label="AUDIT 파이프라인: bytecode와 calldata가 네 게이트를 지나 Operator 또는 revert로 갈립니다">
      <defs>
        <marker id="ba-arr-line" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto">
          <path d="M0 1 L10 5 L0 9 z" fill="#4a5a75" />
        </marker>
        <marker id="ba-arr-pass" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto">
          <path d="M0 1 L10 5 L0 9 z" fill="#ffffff" />
        </marker>
        <marker id="ba-arr-fail" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto">
          <path d="M0 1 L10 5 L0 9 z" fill="#129af0" />
        </marker>
      </defs>
      <rect x="48" y="8" width="128" height="40" fill="#1a2333" stroke="#4a5a75" strokeWidth="1.6" />
      <text x="112" y="24" textAnchor="middle" fill="#8fa3bf" fontSize="10" fontWeight="600">bytecode</text>
      <text x="112" y="38" textAnchor="middle" fill="#e6f1fd" fontSize="12" fontWeight="600">봇 소스</text>
      <rect x="184" y="8" width="128" height="40" fill="#1a2333" stroke="#4a5a75" strokeWidth="1.6" />
      <text x="248" y="24" textAnchor="middle" fill="#8fa3bf" fontSize="10" fontWeight="600">calldata</text>
      <text x="248" y="38" textAnchor="middle" fill="#e6f1fd" fontSize="12" fontWeight="600">출금 호출</text>
      <path d="M112 48 V56 H248 V48" fill="none" stroke="#4a5a75" strokeWidth="1.8" />
      <path d="M180 56 V104" fill="none" stroke="#4a5a75" strokeWidth="1.8" markerEnd="url(#ba-arr-line)" />

      <polygon points="180,106 258,142 180,178 102,142" fill="#121212" stroke="#129af0" strokeWidth="1.8" />
      <text x="180" y="136" textAnchor="middle" fill="#129af0" fontSize="10" fontWeight="600">1</text>
      <text x="180" y="152" textAnchor="middle" fill="#e6f1fd" fontSize="12" fontWeight="600">콜백없음</text>
      <path d="M258 142 H308" fill="none" stroke="#129af0" strokeWidth="1.8" markerEnd="url(#ba-arr-fail)" />
      <text x="283" y="134" textAnchor="middle" fill="#129af0" fontSize="9" fontWeight="600">Fail</text>
      <rect x="316" y="126" width="100" height="32" fill="#1a2333" stroke="#129af0" strokeWidth="1.6" />
      <text x="366" y="147" textAnchor="middle" fill="#129af0" fontSize="12" fontWeight="600">revert</text>
      <path d="M180 178 V236" fill="none" stroke="#ffffff" strokeWidth="1.8" markerEnd="url(#ba-arr-pass)" />
      <text x="172" y="210" textAnchor="end" fill="#ffffff" fontSize="9" fontWeight="600">Pass</text>

      <polygon points="180,238 258,274 180,310 102,274" fill="#121212" stroke="#129af0" strokeWidth="1.8" />
      <text x="180" y="268" textAnchor="middle" fill="#129af0" fontSize="10" fontWeight="600">2</text>
      <text x="180" y="284" textAnchor="middle" fill="#e6f1fd" fontSize="12" fontWeight="600">origin</text>
      <path d="M258 274 H308" fill="none" stroke="#129af0" strokeWidth="1.8" markerEnd="url(#ba-arr-fail)" />
      <text x="283" y="266" textAnchor="middle" fill="#129af0" fontSize="9" fontWeight="600">Fail</text>
      <rect x="316" y="258" width="100" height="32" fill="#1a2333" stroke="#129af0" strokeWidth="1.6" />
      <text x="366" y="279" textAnchor="middle" fill="#129af0" fontSize="12" fontWeight="600">revert</text>
      <path d="M180 310 V368" fill="none" stroke="#ffffff" strokeWidth="1.8" markerEnd="url(#ba-arr-pass)" />
      <text x="172" y="342" textAnchor="end" fill="#ffffff" fontSize="9" fontWeight="600">Pass</text>

      <polygon points="180,370 258,406 180,442 102,406" fill="#121212" stroke="#129af0" strokeWidth="1.8" />
      <text x="180" y="400" textAnchor="middle" fill="#129af0" fontSize="10" fontWeight="600">3</text>
      <text x="180" y="416" textAnchor="middle" fill="#e6f1fd" fontSize="12" fontWeight="600">recipient</text>
      <path d="M258 406 H308" fill="none" stroke="#129af0" strokeWidth="1.8" markerEnd="url(#ba-arr-fail)" />
      <text x="283" y="398" textAnchor="middle" fill="#129af0" fontSize="9" fontWeight="600">Fail</text>
      <rect x="316" y="390" width="100" height="32" fill="#1a2333" stroke="#129af0" strokeWidth="1.6" />
      <text x="366" y="411" textAnchor="middle" fill="#129af0" fontSize="12" fontWeight="600">revert</text>
      <path d="M180 442 V500" fill="none" stroke="#ffffff" strokeWidth="1.8" markerEnd="url(#ba-arr-pass)" />
      <text x="172" y="474" textAnchor="end" fill="#ffffff" fontSize="9" fontWeight="600">Pass</text>

      <polygon points="180,502 258,538 180,574 102,538" fill="#121212" stroke="#129af0" strokeWidth="1.8" />
      <text x="180" y="530" textAnchor="middle" fill="#129af0" fontSize="10" fontWeight="600">4</text>
      <text x="180" y="546" textAnchor="middle" fill="#e6f1fd" fontSize="11" fontWeight="600">after≥before</text>
      <path d="M258 538 H308" fill="none" stroke="#129af0" strokeWidth="1.8" markerEnd="url(#ba-arr-fail)" />
      <text x="283" y="530" textAnchor="middle" fill="#129af0" fontSize="9" fontWeight="600">Fail</text>
      <rect x="316" y="522" width="100" height="32" fill="#1a2333" stroke="#129af0" strokeWidth="1.6" />
      <text x="366" y="543" textAnchor="middle" fill="#129af0" fontSize="12" fontWeight="600">revert</text>
      <path d="M180 574 V596" fill="none" stroke="#ffffff" strokeWidth="1.8" markerEnd="url(#ba-arr-pass)" />
      <text x="172" y="590" textAnchor="end" fill="#ffffff" fontSize="9" fontWeight="600">Pass</text>
      <rect x="118" y="598" width="124" height="34" fill="#1a2333" stroke="#ffffff" strokeWidth="1.8" />
      <text x="180" y="620" textAnchor="middle" fill="#ffffff" fontSize="13" fontWeight="600">Operator</text>
    </svg>
  );
}

function Architecture() {
  return (
    <>
      <section className="ba-block">
        <p className="ba-kicker">01</p>
        <h2>샌드위치 공격</h2>
        <p className="ba-lede">봇이 피해자 스왑을 앞뒤로 감싸 차익을 실현합니다.</p>
        <div className="ba-sand">
          <article className="ba-cell bot">
            <header>봇 매도</header>
            <dl>
              <div><dt>ETH in</dt><dd>10</dd></div>
              <div><dt>USDC out</dt><dd>20,880</dd></div>
              <div><dt>slip</dt><dd>0.12%</dd></div>
            </dl>
          </article>
          <article className="ba-cell victim">
            <header>피해자 스왑</header>
            <dl>
              <div><dt>ETH in</dt><dd>5</dd></div>
              <div><dt>USDC out</dt><dd>9,720</dd></div>
              <div><dt>slip</dt><dd>3.40%</dd></div>
            </dl>
          </article>
          <article className="ba-cell bot">
            <header>봇 매수</header>
            <dl>
              <div><dt>ETH in</dt><dd>10</dd></div>
              <div><dt>USDC out</dt><dd>20,400</dd></div>
              <div><dt>slip</dt><dd>0.12%</dd></div>
            </dl>
          </article>
        </div>
      </section>

      <section className="ba-block">
        <p className="ba-kicker">02</p>
        <h2>수익은 봇 계약에 남습니다</h2>
        <p className="ba-lede">USDC 20,880이 계약에 쌓인 뒤 External로 빠져나갑니다.</p>
        <div className="ba-flow">
          <article className="ba-box bot"><header>Bot 계약</header><p>USDC 20,880</p></article>
          <Hop cap="20,880" />
          <article className="ba-box ext"><header>External</header><p>USDC 20,880</p></article>
        </div>
      </section>

      <section className="ba-block">
        <p className="ba-kicker">03</p>
        <h2>AUDIT</h2>
        <p className="ba-lede">각 Fail은 revert, 전부 Pass는 Operator입니다.</p>
        <div className="ba-fig">
          <AuditFlowchart />
        </div>
        <ul className="ba-gates-legend">
          {PAPER_GATES.map((g) => (
            <li key={g.n}>
              <b>{g.n}</b>
              <div>
                <strong>{g.t}</strong>
                <p>{g.d}</p>
              </div>
            </li>
          ))}
        </ul>
        <p className="source">Pengfei Li et al., IMC 2026, When Hunters Are Hunted, §6.</p>
      </section>
    </>
  );
}

function Demo() {
  const [addr, setAddr] = useState("");
  const [example, setExample] = useState<Example>(null);
  const [ran, setRan] = useState(false);
  const ok = isProtected(addr);
  const rows = ok ? GATES_PROT : GATES_MISS;

  const loadExample = (prot: boolean) => {
    setAddr(prot ? PROT_ADDR : MISS_ADDR);
    setExample(prot ? "prot" : "miss");
    setRan(false);
  };

  const run = (e?: FormEvent) => {
    e?.preventDefault();
    const v = addr.trim();
    if (!v) {
      setRan(false);
      setExample(null);
      return;
    }
    setAddr(v);
    setExample(isProtected(v) ? "prot" : "miss");
    setRan(true);
  };

  return (
    <>
      <header className="tool-head ba-hero">
        <div>
          <div className="eyebrow">Access control</div>
          <h1 className="title">Bot Defense Audit</h1>
          <p className="soft">MEV 봇 계약에서 논문 §6의 네 게이트를 읽습니다.</p>
        </div>
        <span className="chip off">Read-only</span>
      </header>

      <section className="panel">
        <form className="row" onSubmit={run}>
          <label className="field" style={{ flex: "1 1 160px" }}>
            Chain
            <select defaultValue="1">
              <option value="1">Ethereum · 1</option>
            </select>
          </label>
          <label className="field" style={{ flex: "3 1 380px" }}>
            Bot address
            <input
              value={addr}
              onChange={(e) => { setAddr(e.target.value); setRan(false); }}
              placeholder="0x… 봇 계약 주소"
              spellCheck={false}
              autoComplete="off"
            />
          </label>
          <button className="btn" type="submit">Run audit</button>
        </form>
        <div className="ba-ex">
          <span className="muted small">Example</span>
          <button type="button" className={`chip${example === "miss" ? " on" : ""}`} onClick={() => loadExample(false)}>Missing 0/4</button>
          <button type="button" className={`chip${example === "prot" ? " on" : ""}`} onClick={() => loadExample(true)}>Protected 4/4</button>
        </div>
      </section>

      {ran && (
        <section className="section">
          <div className={`ba-outcome ${ok ? "prot" : "miss"}`}>
            <div className="ba-outcome-head">
              <p className="ba-outcome-tag">{ok ? "revert · 잔액 유지" : "출금 성공"}</p>
              <span className="ba-score">{ok ? "4/4" : "0/4"}</span>
            </div>
            <div className="ba-flow">
              <article className="ba-box bot">
                <header>Bot 계약</header>
                <p>USDC {ok ? "20,880" : "0"}</p>
              </article>
              <Hop cap="20,880" blocked={ok} />
              <article className="ba-box ext">
                <header>External</header>
                <p>USDC {ok ? "0" : "20,880"}</p>
              </article>
            </div>
          </div>
          <div className="ba-gate-list">
            {rows.map((r) => (
              <article key={r.t} className="ba-gate">
                <span className={ok ? "chip accent" : "chip on"}>{ok ? "통과" : "실패"}</span>
                <div>
                  <h3>{r.t}</h3>
                  <p>{r.d}</p>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}
    </>
  );
}

export default function BotAudit() {
  const [tab, setTab] = useState<Tab>(tabFromHash);

  useEffect(() => {
    const onHash = () => setTab(tabFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const go = (next: Tab) => {
    setTab(next);
    if (location.hash.replace("#", "") !== next) location.hash = next;
    window.scrollTo(0, 0);
  };

  return (
    <div className="wrap page tool-page ba-page">
      <div className="ba-modes" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "arch"} className={tab === "arch" ? "on" : ""} onClick={() => go("arch")}>아키텍처</button>
        <button type="button" role="tab" aria-selected={tab === "demo"} className={tab === "demo" ? "on" : ""} onClick={() => go("demo")}>데모</button>
      </div>
      <div className={tab === "arch" ? undefined : "ba-off"}><Architecture /></div>
      <div className={tab === "demo" ? undefined : "ba-off"}><Demo /></div>
    </div>
  );
}
