/**
 * Builds site/public/data/dvn-operators.json from the research files and the
 * person-made interpretations. Statuses, sources, dates and quotes come from
 * disclosures.json; Korean summaries and rule readings from interpretations.json.
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ITEM_KEYS, gradeSnapshot, type Item, type ItemKey, type Snapshot } from "../src/index";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..", "..");
const disclosures = JSON.parse(readFileSync(join(repo, "dvn-grade/research/disclosures.json"), "utf8"));
const interp = JSON.parse(readFileSync(join(here, "..", "data/interpretations.json"), "utf8"));
const registry = JSON.parse(readFileSync(join(repo, "packages/lzcheck/data/registry.json"), "utf8"));

const SNAPS = ["2026-04-17", "2026-12-01"] as const;

const operators = interp.operators.map((op: any) => {
  const src = disclosures.operators.find((o: any) => o.name === op.key);
  if (!src) throw new Error("operator missing from disclosures.json: " + op.key);
  const snapshots: Record<string, unknown> = {};
  for (const d of SNAPS) {
    const raw = src.snapshots[d] ?? {};
    const mine = op.snapshots[d];
    const items = {} as Record<ItemKey, Item & { summary?: string; note?: string }>;
    for (const k of ITEM_KEYS) {
      const r = raw[k] ?? {};
      const status = r.status === "disclosed" ? "disclosed" : "undisclosed";
      items[k] = {
        status,
        summary: status === "disclosed" ? mine.summary?.[k] ?? null : null,
        note: mine.notes?.[k] ?? null,
        source: status === "disclosed" ? r.source ?? null : null,
        date: status === "disclosed" ? r.date ?? null : null,
        quote: status === "disclosed" ? r.quote ?? null : null,
      } as any;
      if (status === "disclosed" && !items[k].summary) throw new Error(`no Korean summary for ${op.key} ${d} ${k}`);
    }
    const snapshot: Snapshot = { items, interp: mine.interp, quorum: mine.quorum ?? null };
    const result = gradeSnapshot(snapshot);
    snapshots[d] = {
      items,
      interp: mine.interp,
      interpNotes: mine.interpNotes ?? {},
      quorum: mine.quorum ?? null,
      signers: mine.signers ?? null,
      quorumNote: mine.quorumNote ?? null,
      grade: result.grade,
      unmet: result.unmet,
      disclosedCount: ITEM_KEYS.filter((k) => items[k].status === "disclosed").length,
    };
  }
  const id = registry.dvns["30101"]?.[op.address.toLowerCase()]?.id;
  if (!id) throw new Error("operator missing from Ethereum registry: " + op.key);
  return { id, key: op.key, label: op.label, address: op.address.toLowerCase(), snapshots };
});

const out = {
  asOf: "2026-12-01",
  snapshots: SNAPS,
  checklist: {
    source: "https://docs.layerzero.network/v2/workers/off-chain/gasolina-implementation",
    note: "LayerZero 운영 점검표(Production hardening checklist). 4월 17일에는 없었고 5월 18일 처음 보관본이 나온다.",
  },
  sources: [
    "https://layerzero.network/publications/kelpdao-incident-report.pdf",
    "https://layerzero.network/blog/kelpdao-incident-statement",
    "https://layerzero.network/blog/ongoing-security-updates",
  ],
  operators,
};
const target = join(repo, "site/public/data/dvn-operators.json");
mkdirSync(dirname(target), { recursive: true });
writeFileSync(target, JSON.stringify(out, null, 2) + "\n");
console.log("wrote", target, operators.map((o: any) => `${o.label}: ${o.snapshots["2026-04-17"].grade}/${o.snapshots["2026-12-01"].grade}`).join(", "));
