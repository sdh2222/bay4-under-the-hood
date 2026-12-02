// CLI layer only (Node). Reads the Etherscan key and RPC overrides from the environment.
// The library (src/index.ts) never reads the environment; callers pass these values in.

import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ChainName } from "./chains.js";

/**
 * ETHERSCAN_API_KEY from the environment, else the ETHERSCAN_API_KEY line of a local env file
 * (ETHERSCAN_ENV_FILE, default ../scan2026/.env next to this repo). The key is returned, never printed.
 */
export function loadEtherscanKey(): string | null {
  const fromEnv = process.env.ETHERSCAN_API_KEY?.trim();
  if (fromEnv) return fromEnv;
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const file = process.env.ETHERSCAN_ENV_FILE ?? resolve(repoRoot, "..", "scan2026", ".env");
  if (!existsSync(file)) return null;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?ETHERSCAN_API_KEY\s*=\s*(.*?)\s*$/);
    if (m) {
      const v = m[1].replace(/^["']|["']$/g, "").trim();
      return v || null;
    }
  }
  return null;
}

/** RPC_URL_<CHAIN> (for example RPC_URL_BASE), if set. */
export function rpcUrlFromEnv(chain: ChainName): string | undefined {
  return process.env[`RPC_URL_${chain.toUpperCase()}`]?.trim() || undefined;
}
