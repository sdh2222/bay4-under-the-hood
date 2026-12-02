// CLI arguments for `collect`. Pure: returns options or throws UsageError, never exits.

import type { NonceSpec } from "./nonces.js";

export const USAGE = `Usage:
  pnpm --filter @bay4/dvn-grade collect --src <chain> --dst <chain> --receiver <dst OApp>
       [--sender <src OApp>] (--nonces a..b | --last N) [--out file.json]
  pnpm --filter @bay4/dvn-grade collect -- --preset kelp [--out file.json]

<chain> is a registry key (ethereum), name (Ethereum), eid (30101) or chain id (1).
Without --sender, the sender is read from receiver.peers(srcEid) on the destination chain.

Options:
  --src-rpc URL, --dst-rpc URL  RPC to use (repeatable; the first is used). Default: the first
                                registry RPC that serves historical eth_call and 100-block eth_getLogs.
  --window-sec N                search window after each send, seconds (default 7200)
  --lookback-sec N              also search N seconds before each send (default 0)
  --late-sec N                  a normal verification later than N seconds after the send is late (default 1800)
  --full-window                 scan each window to its end even after every listed DVN has verified
  --extra-window label=a..b     also scan destination blocks a..b (repeatable)
  --cross-check a..b            compare destination blocks a..b with Etherscan API v2 logs
  --help                        print this text

Read-only. No transaction is sent.`;

export class UsageError extends Error {}

export interface BlockWindow {
  label: string;
  fromBlock: number;
  toBlock: number;
}

export interface CollectArgs {
  mode: "pathway";
  src: string;
  dst: string;
  receiver: `0x${string}`;
  sender: `0x${string}` | null;
  nonces: NonceSpec;
  out: string | null;
  srcRpcs: string[];
  dstRpcs: string[];
  windowSec: number;
  lookbackSec: number;
  lateSec: number;
  fullWindow: boolean;
  extraWindows: BlockWindow[];
  crossCheck: { fromBlock: number; toBlock: number } | null;
}

export interface PresetArgs {
  mode: "preset";
  preset: "kelp";
  out: string | null;
  srcRpcs: string[];
  dstRpcs: string[];
}

export type ParsedArgs = CollectArgs | PresetArgs | { mode: "help" };

export const DEFAULTS = { windowSec: 7200, lookbackSec: 0, lateSec: 1800 } as const;
export const MAX_NONCES = 1000;

const VALUE_FLAGS = new Set([
  "--preset",
  "--src",
  "--dst",
  "--receiver",
  "--sender",
  "--nonces",
  "--last",
  "--out",
  "--src-rpc",
  "--dst-rpc",
  "--window-sec",
  "--lookback-sec",
  "--late-sec",
  "--extra-window",
  "--cross-check",
]);
const BOOL_FLAGS = new Set(["--full-window", "--help", "-h"]);
const REPEATABLE = new Set(["--src-rpc", "--dst-rpc", "--extra-window"]);

const isAddress = (s: string): s is `0x${string}` => /^0x[0-9a-fA-F]{40}$/.test(s);

function intArg(flag: string, v: string, min: number): number {
  if (!/^\d+$/.test(v)) throw new UsageError(`${flag} must be an integer >= ${min}: ${v}`);
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < min) throw new UsageError(`${flag} must be an integer >= ${min}: ${v}`);
  return n;
}

/** "a..b" with a <= b. */
export function parseRange(flag: string, v: string, min = 0): { from: number; to: number } {
  const m = v.match(/^(\d+)\.\.(\d+)$/);
  if (!m) throw new UsageError(`${flag} must have the form a..b: ${v}`);
  const from = intArg(flag, m[1], min);
  const to = intArg(flag, m[2], min);
  if (from > to) throw new UsageError(`${flag} start is greater than end: ${v}`);
  return { from, to };
}

function rpcUrl(flag: string, v: string): string {
  if (!/^https?:\/\/\S+$/.test(v)) throw new UsageError(`${flag} must be an http(s) URL: ${v}`);
  return v;
}

export function parseArgs(argv: string[]): ParsedArgs {
  const values = new Map<string, string[]>();
  const bools = new Set<string>();
  const args = argv.filter((a) => a !== "--");
  for (let i = 0; i < args.length; i++) {
    let a = args[i];
    let inline: string | undefined;
    const eq = a.indexOf("=");
    if (a.startsWith("--") && eq > 0) {
      inline = a.slice(eq + 1);
      a = a.slice(0, eq);
    }
    if (BOOL_FLAGS.has(a)) {
      if (inline !== undefined) throw new UsageError(`${a} takes no value`);
      bools.add(a);
      continue;
    }
    if (!VALUE_FLAGS.has(a)) throw new UsageError(`unknown argument: ${args[i]}`);
    const v = inline ?? args[++i];
    if (v === undefined || (inline === undefined && v.startsWith("--"))) throw new UsageError(`${a} needs a value`);
    if (values.has(a) && !REPEATABLE.has(a)) throw new UsageError(`${a} given more than once`);
    values.set(a, [...(values.get(a) ?? []), v]);
  }
  const one = (f: string) => values.get(f)?.[0];
  const many = (f: string) => values.get(f) ?? [];

  if (bools.has("--help") || bools.has("-h")) return { mode: "help" };

  const srcRpcs = many("--src-rpc").map((v) => rpcUrl("--src-rpc", v));
  const dstRpcs = many("--dst-rpc").map((v) => rpcUrl("--dst-rpc", v));
  const out = one("--out") ?? null;

  const preset = one("--preset");
  if (preset !== undefined) {
    if (preset !== "kelp") throw new UsageError(`unknown preset: ${preset} (available: kelp)`);
    const allowed = new Set(["--preset", "--out", "--src-rpc", "--dst-rpc"]);
    const extra = [...values.keys(), ...bools].filter((f) => !allowed.has(f));
    if (extra.length) throw new UsageError(`not allowed with --preset: ${extra.join(", ")}`);
    return { mode: "preset", preset: "kelp", out, srcRpcs, dstRpcs };
  }

  const src = one("--src");
  const dst = one("--dst");
  const receiver = one("--receiver");
  if (!src) throw new UsageError("--src is required");
  if (!dst) throw new UsageError("--dst is required");
  if (!receiver) throw new UsageError("--receiver is required");
  if (!isAddress(receiver)) throw new UsageError(`--receiver must be a 20-byte 0x address: ${receiver}`);
  const senderArg = one("--sender");
  if (senderArg !== undefined && !isAddress(senderArg)) {
    throw new UsageError(`--sender must be a 20-byte 0x address: ${senderArg}`);
  }

  const noncesArg = one("--nonces");
  const lastArg = one("--last");
  if (noncesArg !== undefined && lastArg !== undefined) throw new UsageError("--nonces and --last are mutually exclusive");
  let nonces: NonceSpec;
  if (noncesArg !== undefined) {
    const r = parseRange("--nonces", noncesArg, 1);
    if (r.to - r.from + 1 > MAX_NONCES) throw new UsageError(`--nonces covers at most ${MAX_NONCES} nonces`);
    nonces = { kind: "range", from: r.from, to: r.to };
  } else if (lastArg !== undefined) {
    const n = intArg("--last", lastArg, 1);
    if (n > MAX_NONCES) throw new UsageError(`--last must be <= ${MAX_NONCES}`);
    nonces = { kind: "last", n };
  } else {
    throw new UsageError("one of --nonces a..b or --last N is required");
  }

  const windowSec = one("--window-sec") !== undefined ? intArg("--window-sec", one("--window-sec")!, 1) : DEFAULTS.windowSec;
  const lookbackSec = one("--lookback-sec") !== undefined ? intArg("--lookback-sec", one("--lookback-sec")!, 0) : DEFAULTS.lookbackSec;
  const lateSec = one("--late-sec") !== undefined ? intArg("--late-sec", one("--late-sec")!, 1) : DEFAULTS.lateSec;
  if (lateSec >= windowSec) throw new UsageError(`--late-sec (${lateSec}) must be less than --window-sec (${windowSec})`);

  const extraWindows = many("--extra-window").map((v) => {
    const m = v.match(/^([^=\s]+)=(.+)$/);
    if (!m) throw new UsageError(`--extra-window must have the form label=a..b: ${v}`);
    const r = parseRange("--extra-window", m[2]);
    return { label: m[1], fromBlock: r.from, toBlock: r.to };
  });
  const cc = one("--cross-check");
  const crossCheck = cc !== undefined ? (({ from, to }) => ({ fromBlock: from, toBlock: to }))(parseRange("--cross-check", cc)) : null;

  return {
    mode: "pathway",
    src,
    dst,
    receiver: receiver.toLowerCase() as `0x${string}`,
    sender: senderArg ? (senderArg.toLowerCase() as `0x${string}`) : null,
    nonces,
    out,
    srcRpcs,
    dstRpcs,
    windowSec,
    lookbackSec,
    lateSec,
    fullWindow: bools.has("--full-window"),
    extraWindows,
    crossCheck,
  };
}
