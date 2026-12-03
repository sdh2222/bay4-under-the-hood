import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  evaluateMetrics, rankMetric, METRICS, ITEM_KEYS,
  type Snapshot, type OperatorEvidence, type SignerEvidence, type PerformanceEvidence,
  type DisclosureDataset, type SignerDataset, type PerformanceDataset,
} from "../src/index";

const snapshot: Snapshot = {
  items: Object.fromEntries(ITEM_KEYS.map(k => [k, { status: "undisclosed" }])) as Snapshot["items"],
  interp: { rpc3Plus: null, haltOnFailure: true, soloRefuse: false, clients2Plus: null, noAnomaly90d: null }, quorum: null,
};
const op: OperatorEvidence = { id: "test", key: "Test", label: "Test", address: "0xabc", snapshots: { "2026-12-01": snapshot } };
const deployment = (over: Partial<SignerEvidence["rows"][number]> = {}): SignerEvidence["rows"][number] => ({
  eid: 30101, address: "0xabc", status: "ok", quorum: 2, signers: 3,
  signerSet: ["0xA", "0xB", "0xC"], signerSetComplete: true, ...over,
});
const perf: PerformanceEvidence = { dvn: "0xabc", operatorId: "test", assigned: 50, verified: 49, delayMedianSec: 20, delayP95Sec: 60, lagP95Sec: 12, anomalies: 0 };
const evaluate = (signer?: SignerEvidence, performance?: PerformanceEvidence) => evaluateMetrics(op, "2026-12-01", signer, performance);
const definition = (key: string) => METRICS.find(d => d.key === key)!;

describe("multi-dimensional DVN evidence", () => {
  it("keeps unknown policies distinct from a verified negative", () => {
    const m = evaluate().metrics;
    expect(m.rpcQuorum.value).toBeNull();
    expect(m.haltOnFailure.value).toBe(1);
    expect(m.soloRefusal.value).toBe(0);
    expect(m.disclosure.value).toBe(0);
    expect(m.completion.value).toBeNull();
    expect(m.anomalies.value).toBeNull();
    expect(m.keyReuse.value).toBeNull();
  });

  it("does not borrow a later snapshot when historical evidence is absent", () => {
    const m = evaluateMetrics(op, "2026-04-17").metrics;
    expect(m.disclosure.value).toBeNull();
    expect(m.haltOnFailure.value).toBeNull();
  });

  it("compares safety threshold and availability margin separately", () => {
    const m = evaluate({ id: "test", rows: [deployment(), deployment({ eid: 30110, quorum: 1, signers: 2, signerSet: ["0xa", "0xb"] }), deployment({ status: "unreadable", quorum: null, signers: null })] }).metrics;
    expect(m.minQuorum.value).toBe(1);
    expect(m.offlineTolerance.value).toBe(1);
    expect(m.singleKeyShare.value).toBe(50);
    expect(m.readCoverage.value).toBeCloseTo(200 / 3);
    expect(m.signerCoverage.value).toBe(100);
    expect(m.keyReuse.value).toBe(2);
  });

  it("does not count two contracts on the same chain as key reuse on two chains", () => {
    expect(evaluate({ id: "test", rows: [deployment(), deployment({ address: "0xdef" })] }).metrics.keyReuse.value).toBe(1);
  });

  it("does not treat incompatible adapters or missing deployments as single-key DVNs", () => {
    const m = evaluate({ id: "test", rows: [deployment({ status: "not_multisig", quorum: null, signers: null })] }).metrics;
    expect(m.minQuorum.value).toBeNull();
    expect(m.singleKeyShare.value).toBeNull();
    expect(m.readCoverage.value).toBe(0);
    expect(evaluate({ id: "test", rows: [] }).metrics.readCoverage.value).toBeNull();
  });

  it("keeps unknown signer enumeration unknown for key reuse", () => {
    const m = evaluate({ id: "test", rows: [deployment({ signerSet: [], signerSetComplete: false })] }).metrics;
    expect(m.keyReuse.value).toBeNull();
    expect(m.signerCoverage.value).toBe(0);
  });

  it("rejects malformed quorum counts and false completeness claims", () => {
    const m = evaluate({ id: "test", rows: [deployment({ quorum: NaN }), deployment({ quorum: 0 }), deployment({ quorum: 4, signers: 3 }), deployment({ signerSet: ["0xa", "0xA", "0xb"] })] }).metrics;
    expect(m.minQuorum.value).toBe(2);
    expect(m.readCoverage.value).toBe(25);
    expect(m.signerCoverage.value).toBe(0);
  });

  it("uses assigned samples for completion and verified samples for latency", () => {
    const m = evaluate(undefined, perf).metrics;
    expect(m.completion.value).toBe(98);
    expect(m.completion.sample).toBe(50);
    expect(m.delayP95.sample).toBe(49);
    expect(m.delayP95.value).toBe(60);
    expect(m.sampleSize.value).toBe(50);
  });

  it("does not turn empty samples into perfect performance", () => {
    const m = evaluate(undefined, { ...perf, assigned: 0, verified: 0 }).metrics;
    expect(m.completion.value).toBeNull();
    expect(m.delayP50.value).toBeNull();
    expect(m.lagP95.value).toBeNull();
  });

  it("rejects invalid performance counts and timestamps", () => {
    const bad = evaluate(undefined, { ...perf, verified: 51 }).metrics;
    expect(bad.completion.value).toBeNull();
    expect(bad.delayP95.value).toBeNull();
    const times = evaluate(undefined, { ...perf, delayMedianSec: -1, delayP95Sec: NaN, lagP95Sec: Infinity }).metrics;
    expect(times.delayP50.value).toBeNull();
    expect(times.delayP95.value).toBeNull();
    expect(times.lagP95.value).toBeNull();
  });
});

describe("metric ordering", () => {
  it("gives ties the same position and excludes unknown or small samples", () => {
    const row = (label: string, p?: PerformanceEvidence) => ({ ...evaluate(undefined, p), id: label, label });
    const rows = [row("Missing"), row("Small", { ...perf, assigned: 10, verified: 10 }), row("B", perf), row("A", perf), row("Slow", { ...perf, delayP95Sec: 120 })];
    const ranked = rankMetric(rows, definition("delayP95"), 30);
    expect(ranked.map(x => [x.row.label, x.rank])).toEqual([["A", 1], ["B", 1], ["Slow", 3], ["Missing", null], ["Small", null]]);
    expect(ranked.at(-1)?.limited).toBe(true);
    expect(rows[0].label).toBe("Missing");
  });

  it("does not hide an anomaly in a small sample", () => {
    const rows = [evaluate(undefined, { ...perf, assigned: 1, verified: 0, anomalies: 1 })];
    expect(rankMetric(rows, definition("anomalies"), 100)[0].rank).toBe(1);
    expect(rankMetric(rows, definition("completion"), 100)[0].rank).toBeNull();
  });

  it("keeps zero-valued policies eligible and ranks higher values first", () => {
    const met = evaluateMetrics({ ...op, label: "Met", snapshots: { now: { ...snapshot, interp: { ...snapshot.interp, soloRefuse: true } } } }, "now");
    const ranked = rankMetric([evaluate(), met], definition("soloRefusal"), 100);
    expect(ranked.map(x => x.rank)).toEqual([1, 2]);
    expect(ranked[0].row.label).toBe("Met");
  });
});

describe("checked-in dataset integration", () => {
  const data = (name: string) => JSON.parse(readFileSync(new URL(`../../../site/public/data/${name}.json`, import.meta.url), "utf8"));
  it("joins every operator using a registry ID and emits finite or unknown measurements", () => {
    const operators = data("dvn-operators") as DisclosureDataset;
    const signers = data("dvn-signers") as SignerDataset;
    const performance = data("dvn-latency") as PerformanceDataset;
    const latest = [...operators.snapshots].sort().at(-1)!;
    for (const op of operators.operators) {
      expect(op.id).toBeTruthy();
      const signer = signers.operators.find(s => s.id === op.id);
      expect(signer).toBeDefined();
      for (const p of performance.pathways) {
        const row = evaluateMetrics(op, latest, signer, p.dvns.find(d => d.operatorId === op.id));
        expect(Object.keys(row.metrics)).toHaveLength(METRICS.length);
        for (const m of Object.values(row.metrics)) expect(m.value === null || Number.isFinite(m.value)).toBe(true);
      }
    }
  });
});
