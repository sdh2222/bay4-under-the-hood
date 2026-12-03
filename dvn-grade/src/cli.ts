// dvn-grade collect: DVN verification record for any LayerZero V2 pathway between two EVM chains.
// Usage: see USAGE in args.ts. Read-only; nothing here signs or sends a transaction.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { USAGE, UsageError, parseArgs, type CollectArgs } from "./args.js";
import { collectPathway } from "./collect.js";
import { KELP_COMMAND, runKelp } from "./kelp.js";
import { loadRegistry, resolvePathway } from "./registry.js";
import { buildReport } from "./report.js";
import { pickRpc } from "./rpcpick.js";
import { envKey } from "./env.js";
import { redactKeys } from "./rpc.js";

const here = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = resolve(here, "..");
const REPO_ROOT = resolve(PKG_ROOT, "..");
export const KELP_OUT = resolve(REPO_ROOT, "site", "public", "data", "dvn-kelp.json");

const log = (s: string) => console.error(`[collect] ${redactKeys(s)}`);
/** pnpm runs the script from dvn-grade/; resolve user paths against where the command was typed. */
const userPath = (p: string) => resolve(process.env.INIT_CWD ?? process.cwd(), p);

function write(file: string, json: unknown) {
  mkdirSync(dirname(file), { recursive: true });
  // RPC URLs land in the record (rpc, sources); keys in them are replaced before writing
  writeFileSync(file, redactKeys(JSON.stringify(json, null, 2)) + "\n");
  log(`wrote ${file}`);
}

function commandLine(a: CollectArgs): string {
  const parts = ["pnpm --filter @bay4/dvn-grade collect", `--src ${a.src}`, `--dst ${a.dst}`, `--receiver ${a.receiver}`];
  if (a.sender) parts.push(`--sender ${a.sender}`);
  parts.push(a.nonces.kind === "range" ? `--nonces ${a.nonces.from}..${a.nonces.to}` : `--last ${a.nonces.n}`);
  return parts.join(" ");
}

export async function main(argv: string[]): Promise<number> {
  let args;
  try {
    args = parseArgs(argv);
  } catch (e) {
    if (e instanceof UsageError) {
      console.error(e.message + "\n\n" + USAGE);
      return 2;
    }
    throw e;
  }
  if (args.mode === "help") {
    console.log(USAGE);
    return 0;
  }

  try {
    const registry = loadRegistry();
    if (args.mode === "preset") {
      const { json, anchorsOk } = await runKelp(registry, { src: args.srcRpcs, dst: args.dstRpcs }, log);
      write(args.out ? userPath(args.out) : KELP_OUT, json);
      log(`${KELP_COMMAND}: anchors ${anchorsOk ? "all matched" : "FAILED"}`);
      return anchorsOk ? 0 : 2;
    }

    const { src, dst } = resolvePathway(registry, args.src, args.dst);
    log(`pathway ${src.key} (eid ${src.eid}) -> ${dst.key} (eid ${dst.eid}), receiver ${args.receiver}`);
    const noditKey = envKey("NODIT_API_KEY");
    const srcRpc = await pickRpc(src, args.srcRpcs, "--src-rpc", log, noditKey);
    const dstRpc = await pickRpc(dst, args.dstRpcs, "--dst-rpc", log, noditKey);
    const r = await collectPathway({
      registry,
      src,
      dst,
      srcRpc: srcRpc.url,
      dstRpc: dstRpc.url,
      receiver: args.receiver,
      sender: args.sender,
      nonces: args.nonces,
      windowSec: args.windowSec,
      lookbackSec: args.lookbackSec,
      lateSec: args.lateSec,
      fullWindow: args.fullWindow,
      extraWindows: args.extraWindows,
      crossCheck: args.crossCheck,
      log,
    });
    const report = buildReport(r, registry, commandLine(args));
    const out = userPath(args.out ?? `dvn-${src.key}-${dst.key}-${args.receiver.slice(0, 10)}.json`);
    write(out, report);
    for (const mt of report.metrics) {
      log(
        `${(mt.name ?? mt.dvn).padEnd(16)} verified ${mt.verified}, late ${mt.late}, missing ${mt.missing}, pending ${mt.pending}, ` +
          `median ${mt.latencyMedianSec ?? "-"}s, p95 ${mt.latencyP95Sec ?? "-"}s, anomalies ${mt.anomalies.length}`,
      );
    }
    return 0;
  } catch (e) {
    if (e instanceof UsageError) {
      console.error(e.message + "\n\n" + USAGE);
      return 2;
    }
    console.error(`[collect] failed: ${redactKeys(e instanceof Error ? e.message : String(e))}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
