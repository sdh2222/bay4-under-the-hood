// API keys from the environment or the repo's .env (never printed or written to output).

import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

export function envKey(name: string, file = resolve(REPO_ROOT, ".env")): string | null {
  if (process.env[name]) return process.env[name]!.trim() || null;
  if (!existsSync(file)) return null;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && m[1] === name) return m[2].replace(/^["']|["']$/g, "").trim() || null;
  }
  return null;
}
