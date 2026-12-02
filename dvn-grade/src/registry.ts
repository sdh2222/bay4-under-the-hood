// The LayerZero registry from @bay4/lzcheck (packages/lzcheck/data/registry.json).

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { findChain, prettyName, type ChainInfo, type Registry } from "@bay4/lzcheck";
import { UsageError } from "./args.js";

export const REGISTRY_FILE = resolve(
  dirname(createRequire(import.meta.url).resolve("@bay4/lzcheck/package.json")),
  "data",
  "registry.json",
);

export function loadRegistry(file = REGISTRY_FILE): Registry {
  return JSON.parse(readFileSync(file, "utf8")) as Registry;
}

export interface EvmChain extends ChainInfo {
  endpointV2: `0x${string}`;
  receiveUln302: `0x${string}`;
  chainId: number;
}

/** A chain the collector can read: EVM, with EndpointV2 and ReceiveUln302 in the registry. */
export function resolveEvmChain(reg: Registry, q: string, flag: string): EvmChain {
  const c = findChain(reg, q);
  if (!c) throw new UsageError(`${flag}: chain not in the registry: ${q}`);
  if (c.type !== "evm") throw new UsageError(`${flag}: ${c.key} (eid ${c.eid}) is not an EVM chain (${c.type}); not supported`);
  if (!c.endpointV2 || !c.receiveUln302 || c.chainId === null) {
    throw new UsageError(`${flag}: ${c.key} (eid ${c.eid}) has no EndpointV2 or ReceiveUln302 in the registry`);
  }
  return c as EvmChain;
}

export function resolvePathway(reg: Registry, src: string, dst: string): { src: EvmChain; dst: EvmChain } {
  const s = resolveEvmChain(reg, src, "--src");
  const d = resolveEvmChain(reg, dst, "--dst");
  if (s.eid === d.eid) throw new UsageError(`--src and --dst are the same chain (eid ${s.eid})`);
  return { src: s, dst: d };
}

export const chainLabel = (c: ChainInfo) => prettyName(c.name);
