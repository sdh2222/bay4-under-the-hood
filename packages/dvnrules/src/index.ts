/**
 * Verifier (DVN) grade rules, as written in the article's 4.1.3 ⑤.
 * Grades are steps: every requirement of a level must hold to reach it.
 * An unknown (null) reading never counts as met.
 */

export type ItemKey = "rpcProviders" | "failover" | "keyCustody" | "client" | "cloudRegion" | "soloPolicy";

export const ITEM_KEYS: ItemKey[] = ["rpcProviders", "failover", "keyCustody", "client", "cloudRegion", "soloPolicy"];
export const CORE_ITEMS: ItemKey[] = ["rpcProviders", "failover", "keyCustody"];

export const ITEM_LABEL: Record<ItemKey, string> = {
  rpcProviders: "RPC 업체와 합의 방식",
  failover: "합의 실패 시 동작",
  keyCustody: "서명 키 보관",
  client: "클라이언트",
  cloudRegion: "클라우드와 운영 지역",
  soloPolicy: "단독 검증 정책",
};

export type Item = {
  status: "disclosed" | "undisclosed";
  value?: string | null;
  source?: string | null;
  date?: string | null;
  quote?: string | null;
};

/** Readings a person took from the disclosed sentences (never guessed by code). */
export type Interp = {
  rpc3Plus: boolean | null;
  haltOnFailure: boolean | null;
  soloRefuse: boolean | null;
  clients2Plus: boolean | null;
  noAnomaly90d: boolean | null;
};

export type Snapshot = {
  items: Record<ItemKey, Item>;
  interp: Interp;
  /** Required signatures on the DVN contract; null when it could not be read. */
  quorum: number | null;
};

export type Rule = "core" | "rpc3Plus" | "haltOnFailure" | "quorum" | "soloRefuse" | "clients2Plus" | "noAnomaly90d";

export type Unmet = { level: 1 | 2; rule: Rule; item?: ItemKey; why: string };

export type GradeResult = { grade: 0 | 1 | 2; unmet: Unmet[] };

export const RULE_LABEL: Record<Rule, string> = {
  core: "핵심 운영 항목 공개",
  rpc3Plus: "서로 다른 업체 RPC 3곳 이상의 합의",
  haltOnFailure: "합의 실패 시 확인 중단",
  quorum: "필요 서명 수 2 이상",
  soloRefuse: "단독 필수 검증 거부",
  clients2Plus: "클라이언트 2종 이상",
  noAnomaly90d: "최근 90일 이상 확인 없음",
};

const WHY_FALSE: Record<Exclude<Rule, "core" | "quorum">, string> = {
  rpc3Plus: "3곳 미만",
  haltOnFailure: "중단하지 않음",
  soloRefuse: "단독 검증 참여",
  clients2Plus: "1종",
  noAnomaly90d: "이상 확인 있음",
};

function check(level: 1 | 2, rule: Exclude<Rule, "core" | "quorum">, v: boolean | null, out: Unmet[]) {
  if (v === true) return;
  out.push({ level, rule, why: v === null ? "확인 불가" : WHY_FALSE[rule] });
}

export function gradeSnapshot(s: Snapshot): GradeResult {
  const unmet: Unmet[] = [];
  for (const k of CORE_ITEMS) {
    if (s.items[k]?.status !== "disclosed") unmet.push({ level: 1, rule: "core", item: k, why: "미공개" });
  }
  check(1, "rpc3Plus", s.interp.rpc3Plus, unmet);
  check(1, "haltOnFailure", s.interp.haltOnFailure, unmet);
  if (s.quorum === null) unmet.push({ level: 1, rule: "quorum", why: "확인 불가" });
  else if (s.quorum < 2) unmet.push({ level: 1, rule: "quorum", why: `필요 서명 수 ${s.quorum}` });
  check(2, "soloRefuse", s.interp.soloRefuse, unmet);
  check(2, "clients2Plus", s.interp.clients2Plus, unmet);
  check(2, "noAnomaly90d", s.interp.noAnomaly90d, unmet);
  const grade = unmet.some((u) => u.level === 1) ? 0 : unmet.some((u) => u.level === 2) ? 1 : 2;
  return { grade, unmet };
}

export * from "./metrics";
