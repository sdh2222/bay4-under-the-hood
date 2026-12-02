// lzcheck: read a LayerZero V2 OApp's DVN setup on every chain it is connected to.
//
//   pnpm --filter @bay4/lzcheck check <oapp> --chain <key|eid|chainId>
//        [--only 30110,30184]       check these remote eids only (skips the peers() scan)
//        [--rpc 30101=https://...]  use this RPC for an eid (repeatable; tried before the registry's)
//        [--json out.json]          also write the full report as JSON
//        [--live-registry]          fetch LayerZero's metadata now instead of data/registry.json
//        [--block N]                read the home chain at block N (archive RPC); remote chains are skipped
//
// Read-only. Exit code: 0 no high findings, 1 at least one high finding, 2 usage or RPC error.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { RpcReader } from "./chain.js";
import { checkOApp, jsonReplacer } from "./check.js";
import { SEVERITY_LABEL } from "./findings.js";
import { pathwayText, reportText } from "./format.js";
import {
  METADATA_URL,
  buildChains,
  buildDvns,
  buildOAppNames,
  findChain,
  type Address,
  type OAppNames,
  type Registry,
} from "./registry.js";

const here = dirname(fileURLToPath(import.meta.url));
const DATA = resolve(here, "..", "data");

function usage(msg?: string): never {
  if (msg) console.error(msg);
  console.error("usage: check <oapp address> --chain <ethereum|30101|1> [--only eids] [--rpc eid=url] [--json file] [--live-registry] [--block N]");
  process.exit(2);
}

const args = process.argv.slice(2).filter((a) => a !== "--");
const flag = (name: string) => args.includes(name);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const opts = (name: string) => args.flatMap((a, i) => (a === name && args[i + 1] ? [args[i + 1]] : []));

const oapp = args.find((a) => /^0x[0-9a-fA-F]{40}$/.test(a)) as Address | undefined;
if (!oapp) usage("missing OApp address");
const chainArg = opt("--chain");
if (!chainArg) usage("missing --chain");

let registry: Registry;
let oappNames: OAppNames | null = null;
if (flag("--live-registry")) {
  const raw = await (await fetch(METADATA_URL, { signal: AbortSignal.timeout(60_000) })).json();
  const chains = buildChains(raw as any);
  const fileReg = JSON.parse(readFileSync(resolve(DATA, "registry.json"), "utf8")) as Registry;
  registry = {
    generatedAt: new Date().toISOString(),
    source: METADATA_URL,
    chains,
    dvns: buildDvns(raw as any, chains),
    grades: fileReg.grades,
    gradesAsOf: fileReg.gradesAsOf,
  };
  oappNames = buildOAppNames(raw as any, chains);
} else {
  registry = JSON.parse(readFileSync(resolve(DATA, "registry.json"), "utf8"));
  try {
    oappNames = JSON.parse(readFileSync(resolve(DATA, "oapps.json"), "utf8"));
  } catch {
    oappNames = null;
  }
}

const home = findChain(registry, chainArg);
if (!home) usage(`unknown chain: ${chainArg}`);

const overrides = new Map<number, string[]>();
for (const r of opts("--rpc")) {
  const m = r.match(/^(\d+)=(https?:\/\/.+)$/);
  if (!m) usage(`--rpc expects eid=URL: ${r}`);
  overrides.set(Number(m[1]), [...(overrides.get(Number(m[1])) ?? []), m[2]]);
}
const only = opt("--only")
  ?.split(",")
  .map((s) => findChain(registry, s)?.eid ?? Number(s))
  .filter((n) => Number.isInteger(n));

const blockArg = opt("--block");
if (blockArg !== undefined && !/^\d+$/.test(blockArg)) usage(`--block expects a block number: ${blockArg}`);
const atBlock = blockArg ? BigInt(blockArg) : null;

const readers = new Map<number, RpcReader | null>();
const readerFor = (c: (typeof registry.chains)[number]) => {
  if (!readers.has(c.eid)) {
    const rpcs = [...(overrides.get(c.eid) ?? []), ...c.rpcs];
    readers.set(c.eid, rpcs.length ? new RpcReader(c, rpcs, 20_000, c.eid === home.eid ? atBlock : null) : null);
  }
  return readers.get(c.eid)!;
};

const t0 = Date.now();
try {
  const report = await checkOApp({
    registry,
    oappNames,
    home: home.eid,
    oapp,
    readerFor,
    only,
    skipRemote: atBlock !== null ? `historical check at block ${atBlock}; remote chains not read` : undefined,
    onStage: (s) => console.error(`… ${s}`),
    onPathway: (p, done, total) =>
      console.error(`  ${done}/${total} ${p.remote.name}${p.worst ? ` [${SEVERITY_LABEL[p.worst]}]` : ""}`),
  });
  void pathwayText;
  console.log(reportText(report));
  console.error(`done in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  const out = opt("--json");
  if (out) {
    writeFileSync(out, JSON.stringify(report, jsonReplacer, 2));
    console.error(`JSON: ${out}`);
  }
  process.exit(report.counts.high > 0 ? 1 : 0);
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(2);
}
