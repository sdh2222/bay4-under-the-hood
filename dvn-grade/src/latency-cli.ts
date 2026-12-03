// dvn-grade latency: pool several pathway records (from `collect`) into per-DVN delay and lag.
// Usage: pnpm --filter @bay4/dvn-grade latency <record.json> [<record.json> ...] [--out file.json] [--skipped "<pathway>: <reason>"]
// Reads local files only; no RPC calls.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadRegistry } from "./registry.js";
import { operatorLatency, pathwayLatency, type PathwayReport } from "./latency.js";

const here = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(here, "..", "..");
export const LATENCY_OUT = resolve(REPO_ROOT, "site", "public", "data", "dvn-latency.json");
const userPath = (p: string) => resolve(process.env.INIT_CWD ?? process.cwd(), p);

export function main(argv: string[]): number {
  const args = argv.filter((a) => a !== "--");
  const oi = args.indexOf("--out");
  const out = oi >= 0 ? userPath(args[oi + 1]) : LATENCY_OUT;
  // --skipped "<pathway>: <reason>" (repeatable): pathways tried but not collected, shown on the page
  const skipped = args.flatMap((a, i) => (a === "--skipped" && args[i + 1] ? [args[i + 1]] : []));
  const valueAt = new Set(args.flatMap((a, i) => (a === "--out" || a === "--skipped" ? [i + 1] : [])));
  const files = args.filter((a, i) => !a.startsWith("--") && !valueAt.has(i));
  if (!files.length) {
    console.error("usage: latency <record.json> [<record.json> ...] [--out file.json]");
    return 2;
  }
  const reg = loadRegistry();
  const oappsFile = resolve(dirname(createRequire(import.meta.url).resolve("@bay4/lzcheck/package.json")), "data", "oapps.json");
  const oapps = JSON.parse(readFileSync(oappsFile, "utf8")) as Record<string, Record<string, string>>;
  const reports = files.map((f) => {
    const r = JSON.parse(readFileSync(userPath(f), "utf8")) as PathwayReport;
    const name = oapps[String(r.pathway.dstEid)]?.[r.pathway.dstOApp.toLowerCase()] ?? null;
    return { r, p: pathwayLatency(r, reg, name), file: f };
  });
  const json = {
    asOf: new Date().toISOString().slice(0, 10),
    note:
      "Delay: seconds from the send on the source chain to the DVN's PayloadVerified on the destination chain. " +
      "Lag: seconds behind the first assigned DVN that verified the same message. Every assigned DVN waits for the same block " +
      "confirmations, so lag compares operators on equal terms; delay mostly reflects the pathway's confirmation setting.",
    command: `pnpm --filter @bay4/dvn-grade latency ${files.map((f) => basename(f)).join(" ")}`,
    pathways: reports.map((x) => x.p),
    skipped,
    operators: operatorLatency(reports, reg),
  };
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(json, null, 2) + "\n");
  console.error(`[latency] wrote ${out}`);
  for (const p of json.pathways) {
    console.error(`[latency] ${p.label}: ${p.messages} messages, confirmations ${p.confirmations.join("/")}`);
    for (const d of p.dvns) {
      console.error(`           ${d.name.padEnd(22)} ${d.verified}/${d.assigned} delay p50 ${d.delayMedianSec}s p95 ${d.delayP95Sec}s · lag p50 ${d.lagMedianSec}s p95 ${d.lagP95Sec}s · last ${d.lastCount}`);
    }
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
