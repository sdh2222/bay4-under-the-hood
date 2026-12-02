import { describe, expect, it } from "vitest";
import { gradeSnapshot, type Snapshot } from "../src/index";

const disclosed = { status: "disclosed" as const, value: "x", source: "https://example.org", date: "2026-05-18" };
const hidden = { status: "undisclosed" as const };

function snap(over: Partial<Snapshot> = {}): Snapshot {
  return {
    items: {
      rpcProviders: disclosed, failover: disclosed, keyCustody: disclosed,
      client: disclosed, cloudRegion: disclosed, soloPolicy: disclosed,
    },
    interp: { rpc3Plus: true, haltOnFailure: true, soloRefuse: true, clients2Plus: true, noAnomaly90d: true },
    quorum: 2,
    ...over,
  };
}

describe("gradeSnapshot (원고 4.1.3 ⑤)", () => {
  it("gives grade 2 when every requirement is met", () => {
    const r = gradeSnapshot(snap());
    expect(r.grade).toBe(2);
    expect(r.unmet).toEqual([]);
  });

  it("stays at grade 1 when only a grade-2 requirement fails", () => {
    const r = gradeSnapshot(snap({ interp: { rpc3Plus: true, haltOnFailure: true, soloRefuse: true, clients2Plus: false, noAnomaly90d: true } }));
    expect(r.grade).toBe(1);
    expect(r.unmet.map((u) => u.rule)).toEqual(["clients2Plus"]);
    expect(r.unmet[0].level).toBe(2);
  });

  it("is grade 0 when a core item is undisclosed", () => {
    const s = snap();
    s.items.failover = hidden;
    const r = gradeSnapshot(s);
    expect(r.grade).toBe(0);
    expect(r.unmet).toContainEqual(expect.objectContaining({ rule: "core", item: "failover", level: 1 }));
  });

  it("is grade 0 when the required signature count is 1", () => {
    const r = gradeSnapshot(snap({ quorum: 1 }));
    expect(r.grade).toBe(0);
    expect(r.unmet).toContainEqual(expect.objectContaining({ rule: "quorum", level: 1 }));
  });

  it("treats an unknown interpretation as unmet, not as met", () => {
    const r = gradeSnapshot(snap({ interp: { rpc3Plus: null, haltOnFailure: true, soloRefuse: true, clients2Plus: true, noAnomaly90d: true } }));
    expect(r.grade).toBe(0);
    const u = r.unmet.find((x) => x.rule === "rpc3Plus");
    expect(u?.why).toBe("확인 불가");
  });

  it("matches the 4/17 LayerZero Labs case: everything hidden, solo verification on", () => {
    const s: Snapshot = {
      items: {
        rpcProviders: hidden, failover: hidden, keyCustody: hidden,
        client: hidden, cloudRegion: hidden, soloPolicy: hidden,
      },
      interp: { rpc3Plus: null, haltOnFailure: null, soloRefuse: false, clients2Plus: null, noAnomaly90d: null },
      quorum: 2,
    };
    const r = gradeSnapshot(s);
    expect(r.grade).toBe(0);
    const core = r.unmet.filter((u) => u.rule === "core").map((u) => u.item);
    expect(core).toEqual(["rpcProviders", "failover", "keyCustody"]);
    expect(r.unmet.find((u) => u.rule === "soloRefuse")?.why).toBe("단독 검증 참여");
  });
});
