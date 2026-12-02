// CLI: pnpm --filter @bay4/approvals run audit <address> --chain ethereum [--json [file]]
// Status lines go to stderr; the table or JSON goes to stdout (or to the --json file).
// This is the only layer that reads the environment (Etherscan key, RPC overrides).

import { writeFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { auditApprovals } from "./audit.js";
import { CHAIN_NAMES, isChainName, type ChainName } from "./chains.js";
import { loadEtherscanKey, rpcUrlFromEnv } from "./cli-env.js";
import { formatTable, toJson } from "./format.js";

const USAGE = `Usage: audit <address> [options]

Lists the ERC-20 allowances an address has granted that are still above zero. Read-only.

Options:
  --chain <name>     ${CHAIN_NAMES.join(", ")} (default: ethereum)
  --json [file]      Output JSON instead of the table. With a file name, write JSON to that file.
  --from-block <n>   First block of the log scan (default: 0 with Etherscan, recent blocks with RPC)
  --to-block <n>     Last block of the log scan (default: latest)
  --rpc <url>        JSON-RPC endpoint for all reads (default: RPC_URL_<CHAIN>, then public endpoints)
  --no-etherscan     Do not use Etherscan, even if an API key is set
  -h, --help         Show this help

Environment:
  ETHERSCAN_API_KEY  Etherscan API v2 key. Local fallback: ETHERSCAN_API_KEY line in ETHERSCAN_ENV_FILE
                     (default ../scan2026/.env next to this repository).
  RPC_URL_<CHAIN>    JSON-RPC endpoint per chain, for example RPC_URL_BASE.`;

interface Args {
  owner: string;
  chain: ChainName;
  json: boolean;
  jsonFile: string | null;
  fromBlock?: number;
  toBlock?: number;
  rpc?: string;
  noEtherscan: boolean;
}

function fail(msg: string): never {
  process.stderr.write(`Error: ${msg}\n\n${USAGE}\n`);
  process.exit(2);
}

function parseBlock(flag: string, v: string | undefined): number {
  if (!v || !/^\d+$/.test(v)) fail(`${flag} requires a block number`);
  return Number(v);
}

function parseArgs(argv: string[]): Args {
  let owner: string | null = null;
  let chain: ChainName = "ethereum";
  const out: Partial<Args> = { json: false, jsonFile: null, noEtherscan: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") {
      process.stdout.write(USAGE + "\n");
      process.exit(0);
    } else if (a === "--chain") {
      const v = argv[++i];
      if (!v || !isChainName(v)) fail(`--chain must be one of: ${CHAIN_NAMES.join(", ")}`);
      chain = v;
    } else if (a === "--json") {
      out.json = true;
      const next = argv[i + 1];
      if (next && !next.startsWith("--") && !/^0x[0-9a-fA-F]{40}$/.test(next)) out.jsonFile = argv[++i];
    } else if (a === "--from-block") {
      out.fromBlock = parseBlock(a, argv[++i]);
    } else if (a === "--to-block") {
      out.toBlock = parseBlock(a, argv[++i]);
    } else if (a === "--rpc") {
      out.rpc = argv[++i];
      if (!out.rpc) fail("--rpc requires a URL");
    } else if (a === "--no-etherscan") {
      out.noEtherscan = true;
    } else if (a.startsWith("--")) {
      fail(`unknown option ${a}`);
    } else if (owner === null) {
      owner = a;
    } else {
      fail(`unexpected argument ${a}`);
    }
  }
  if (!owner) fail("missing <address>");
  if (!/^0x[0-9a-fA-F]{40}$/.test(owner)) fail(`invalid address: ${owner}`);
  return { ...(out as Args), owner, chain };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const key = args.noEtherscan ? null : loadEtherscanKey();
  const keyState = args.noEtherscan ? "disabled" : key ? "found" : "not set";
  process.stderr.write(`Auditing ${args.owner} on ${args.chain}. Etherscan API key: ${keyState}.\n`);
  const res = await auditApprovals({
    chain: args.chain,
    owner: args.owner,
    fromBlock: args.fromBlock,
    toBlock: args.toBlock,
    rpcUrl: args.rpc ?? rpcUrlFromEnv(args.chain),
    etherscanApiKey: key,
    onProgress: (m) => process.stderr.write(`  ${m}\n`),
  });
  if (args.json && args.jsonFile) {
    // pnpm runs scripts in the package folder; resolve relative paths against where pnpm was started
    const base = process.env.INIT_CWD ?? process.cwd();
    const file = isAbsolute(args.jsonFile) ? args.jsonFile : resolve(base, args.jsonFile);
    writeFileSync(file, toJson(res));
    process.stderr.write(`Wrote ${file}\n`);
  } else if (args.json) {
    process.stdout.write(toJson(res));
  } else {
    process.stdout.write(formatTable(res) + "\n");
  }
  process.stderr.write(`Requests: Etherscan ${res.requests.etherscan}, RPC ${res.requests.rpc}\n`);
}

main().catch((e) => {
  process.stderr.write(`Error: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
