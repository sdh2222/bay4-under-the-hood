// dvn-grade signers: signer requirements of every graded DVN operator on every active EVM chain.
// Usage:
//   pnpm --filter @bay4/dvn-grade signers [--ids layerzero-labs,canary] [--out file.json] [--no-history]
// Env: NODIT_API_KEY (optional, also read from the repo's .env). With it, Nodit RPCs are tried first where
// Nodit serves the chain, and UpdateSigner/UpdateQuorum history comes from Nodit searchEvents. Read-only.

import { mkdirSync, writeFileSync } from "node:fs";
import { envKey } from "./env.js";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadRegistry } from "./registry.js";
import type { Hex } from "viem";
import { RpcClient } from "./rpc.js";
import {
  NODIT_DATA_NETWORKS,
  checkSigners,
  deploymentsFor,
  noditHistory,
  operatorKeys,
  sharedKeys,
  signerCandidates,
  probeChainId,
  readDeployment,
  rpcCandidates,
  summarize,
  type Deployment,
  type DeploymentRead,
  type RpcCandidate,
} from "./signers.js";

const here = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(here, "..", "..");
export const SIGNERS_OUT = resolve(REPO_ROOT, "site", "public", "data", "dvn-signers.json");
const log = (s: string) => console.error(`[signers] ${s}`);
const userPath = (p: string) => resolve(process.env.INIT_CWD ?? process.cwd(), p);

function flag(argv: string[], name: string): string | null {
  const i = argv.findIndex((a) => a === name || a.startsWith(name + "="));
  if (i < 0) return null;
  return argv[i].includes("=") ? argv[i].split("=").slice(1).join("=") : argv[i + 1] ?? null;
}

async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

export async function main(argv: string[]): Promise<number> {
  const reg = loadRegistry();
  const ids = (flag(argv, "--ids") ?? Object.keys(reg.grades).join(",")).split(",").map((s) => s.trim()).filter(Boolean);
  const out = flag(argv, "--out") ? userPath(flag(argv, "--out")!) : SIGNERS_OUT;
  const noditKey = envKey("NODIT_API_KEY");
  const wantHistory = !argv.includes("--no-history");
  const deployments = deploymentsFor(reg, ids);
  log(`${deployments.length} DVN contracts of ${ids.length} operators on ${new Set(deployments.map((d) => d.eid)).size} chains; Nodit ${noditKey ? "on" : "off"}`);

  const byChain = new Map<number, Deployment[]>();
  for (const d of deployments) byChain.set(d.eid, [...(byChain.get(d.eid) ?? []), d]);

  const rpcUsed: Record<string, { rpc: string | null; block: number | null; rejected: { rpc: string; why: string }[] }> = {};
  const clients = new Map<number, { client: RpcClient; block: number }>();
  const results = await pool([...byChain.entries()], 16, async ([eid, ds]): Promise<DeploymentRead[]> => {
    const chain = reg.chains.find((c) => c.eid === eid)!;
    const rejected: { rpc: string; why: string }[] = [];
    const candidates = rpcCandidates(chain, noditKey);
    // a candidate is usable once eth_chainId matches and eth_blockNumber answers
    const usable: { cand: RpcCandidate; client: RpcClient; block: number }[] = [];
    let tried = 0;
    const nextUsable = async (i: number) => {
      while (usable.length <= i && tried < candidates.length) {
        const cand = candidates[tried++];
        const why = await probeChainId(cand.url, chain.chainId!);
        if (why !== null) {
          rejected.push({ rpc: cand.name, why });
          continue;
        }
        const client = new RpcClient(chain.key, cand.url, 120, 2);
        try {
          usable.push({ cand, client, block: await client.blockNumber(1) });
        } catch {
          rejected.push({ rpc: cand.name, why: "eth_blockNumber failed" });
        }
      }
      return usable[i] ?? null;
    };
    const net = noditKey && wantHistory ? NODIT_DATA_NETWORKS[chain.chainId!] : undefined;
    const history = net ? noditHistory(noditKey!, net) : null;
    const rows: DeploymentRead[] = [];
    let at = 0;
    const used = new Set<string>();
    for (const d of ds) {
      let row: DeploymentRead | null = null;
      for (let i = at; ; i++) {
        const u = await nextUsable(i);
        if (!u) break;
        const r = await readDeployment(u.client, d, u.block, { history });
        row = { ...r, rpc: u.cand.name } as DeploymentRead;
        if (r.status !== "unreadable") {
          at = i; // keep using the RPC that worked
          used.add(u.cand.name);
          break;
        }
        rejected.push({ rpc: u.cand.name, why: r.why ?? "unreadable" });
      }
      rows.push(row ?? { ...d, status: "unreadable", quorum: null, signers: null, why: "no working RPC for this chain", history: null, block: null });
    }
    rpcUsed[chain.key] = { rpc: [...used].join(", ") || null, block: usable[at]?.block ?? null, rejected };
    if (usable[at]) clients.set(eid, { client: usable[at].client, block: usable[at].block });
    const picked = { name: [...used].join(",") || "-" };
    log(`${chain.key.padEnd(14)} ${picked.name.padEnd(28)} ` + rows.map((r) => `${r.id}:${r.status === "ok" ? `${r.quorum}/${r.signers}` : r.status}`).join(" "));
    return rows;
  });
  const rows = results.flat();

  // Signer sets: every address seen anywhere (getSigners, UpdateSigner adds) is checked with signers(addr) on
  // every readable contract, one Multicall3 batch per chain. This is how a key reused across chains or
  // across operators shows up even on the older build where getSigners() reverts.
  const cands = signerCandidates(rows);
  log(`checking ${cands.length} candidate signer addresses on every contract`);
  await pool([...clients.entries()], 16, async ([eid, { client, block }]) => {
    const here = rows.filter((r) => r.eid === eid && r.status === "ok");
    const pairs = here.flatMap((r) => cands.map((signer) => ({ contract: r.address, signer, r })));
    const res = await checkSigners(client, block, pairs);
    for (const r of here) {
      const set = new Set<string>((r.signerList ?? []).map((a) => a.toLowerCase()));
      pairs.forEach((p, i) => {
        if (p.r === r && res[i] === true) set.add(p.signer);
      });
      r.signerSet = [...set].sort() as Hex[];
      r.signerSetComplete = r.signers !== null && r.signerSet.length === r.signers;
    }
  });

  const operators = ids.map((id) => {
    const label = reg.grades[id]?.label ?? id;
    return {
      ...summarize(id, label, rows),
      keys: (({ perKey, ...k }) => ({ ...k, perKey: perKey.slice(0, 12) }))(operatorKeys(id, rows)),
      rows: rows
        .filter((r) => r.id === id)
        .map(({ id: _id, label: _l, ...r }) => r),
    };
  });
  const now = new Date();
  const json = {
    asOf: now.toISOString().slice(0, 10),
    generatedAt: now.toISOString().replace(/\.\d{3}Z$/, "Z"),
    command: `pnpm --filter @bay4/dvn-grade signers${argv.length ? " " + argv.join(" ") : ""}`,
    note:
      "Each DVN contract read at the latest block of its chain. quorum() is the number of signatures the contract needs; " +
      "signerSize() is the number of registered signers. Deprecated DVN entries and non-active chains are left out.",
    registry: { source: reg.source, generatedAt: reg.generatedAt },
    rpcs: rpcUsed,
    candidateSigners: cands.length,
    sharedKeys: sharedKeys(rows),
    operators,
  };
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(json, null, 2) + "\n");
  log(`wrote ${out}`);
  log(`keys shared across operators: ${json.sharedKeys.length}`);
  for (const o of operators) {
    log(
      `${o.label.padEnd(28)} read ${o.read}/${o.deployments}, quorum ${JSON.stringify(o.quorumDist)}, single-sig ${o.singleSig.length}, ` +
        `differs from Ethereum ${o.differsFromHome.length}, history chains ${o.history.chainsRead}, ` +
        `keys ${o.keys.keys} (max ${o.keys.maxChains} chains), complete sets ${o.keys.completeContracts}/${o.keys.okContracts}`,
    );
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then(
    (code) => (process.exitCode = code),
    (e) => {
      console.error(`[signers] failed: ${e instanceof Error ? e.message : String(e)}`);
      process.exitCode = 1;
    },
  );
}
