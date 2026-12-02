// Trims LayerZero's metadata (4-5 MB) into the registry this tool reads.
// Writes packages/lzcheck/data/{registry,oapps}.json and copies both to site/public/data/.
//
// Run: pnpm --filter @bay4/lzcheck registry
//      pnpm --filter @bay4/lzcheck registry -- --from path/to/metadata.json   (offline)

import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { METADATA_URL, buildChains, buildDvns, buildOAppNames, type OperatorGrade, type Registry } from "../src/registry.js";

const here = dirname(fileURLToPath(import.meta.url));
const PKG = resolve(here, "..");
const REPO = resolve(PKG, "..", "..");
const OPERATORS = resolve(REPO, "site", "public", "data", "dvn-operators.json");

async function loadRaw(): Promise<Record<string, any>> {
  const i = process.argv.indexOf("--from");
  if (i > 0 && process.argv[i + 1]) return JSON.parse(readFileSync(process.argv[i + 1], "utf8"));
  const res = await fetch(METADATA_URL, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`metadata HTTP ${res.status}`);
  return (await res.json()) as Record<string, any>;
}

/**
 * Grades come from the disclosure dataset (packages/dvnrules -> site/public/data/dvn-operators.json).
 * Each operator is matched to a registry DVN id through its Ethereum DVN address, never by name.
 */
function loadGrades(dvns: Registry["dvns"]): { grades: Record<string, OperatorGrade>; asOf: string | null } {
  let data: any;
  try {
    data = JSON.parse(readFileSync(OPERATORS, "utf8"));
  } catch {
    console.warn("[registry] no dvn-operators.json; grades left empty");
    return { grades: {}, asOf: null };
  }
  const eth = dvns["30101"] ?? {};
  const grades: Record<string, OperatorGrade> = {};
  for (const op of data.operators ?? []) {
    const entry = eth[String(op.address ?? "").toLowerCase()];
    if (!entry) {
      console.warn(`[registry] operator ${op.key} (${op.address}) not in the Ethereum DVN list; skipped`);
      continue;
    }
    const snap = op.snapshots?.[data.asOf];
    if (!snap || typeof snap.grade !== "number") continue;
    grades[entry.id] = {
      label: op.label ?? op.key,
      grade: snap.grade,
      asOf: data.asOf,
      unmet: (snap.unmet ?? []).map((u: any) => ({ level: u.level, rule: u.rule, ...(u.item ? { item: u.item } : {}), why: u.why })),
    };
  }
  return { grades, asOf: data.asOf ?? null };
}

const raw = await loadRaw();
const chains = buildChains(raw);
const dvns = buildDvns(raw, chains);
const { grades, asOf } = loadGrades(dvns);
const registry: Registry = {
  generatedAt: new Date().toISOString(),
  source: METADATA_URL,
  chains,
  dvns,
  grades,
  gradesAsOf: asOf,
};
const oapps = buildOAppNames(raw, chains);

mkdirSync(resolve(PKG, "data"), { recursive: true });
const regFile = resolve(PKG, "data", "registry.json");
const oappFile = resolve(PKG, "data", "oapps.json");
writeFileSync(regFile, JSON.stringify(registry));
writeFileSync(oappFile, JSON.stringify(oapps));
const siteData = resolve(REPO, "site", "public", "data");
mkdirSync(siteData, { recursive: true });
copyFileSync(regFile, resolve(siteData, "lz-registry.json"));
copyFileSync(oappFile, resolve(siteData, "lz-oapps.json"));

const evm = chains.filter((c) => c.type === "evm");
console.log(
  `[registry] ${chains.length} mainnet eids (${evm.length} EVM, ${evm.filter((c) => c.rpcs.length).length} with RPCs), ` +
    `${Object.values(dvns).reduce((n, m) => n + Object.keys(m).length, 0)} DVN entries, ` +
    `${Object.keys(grades).length} graded operators (${Object.keys(grades).join(", ")}), ` +
    `${Object.values(oapps).reduce((n, m) => n + Object.keys(m).length, 0)} named OApps`,
);
