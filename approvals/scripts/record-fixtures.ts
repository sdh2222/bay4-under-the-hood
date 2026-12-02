// Records the test fixtures in test/fixtures/ from live sources. Read-only.
// Stores response bodies only (never URLs, never the key).
//
// Run: pnpm --filter @bay4/approvals run record-fixtures <audit.json>
//   <audit.json> is the --json output of a live audit; a few of its live approvals become flag fixtures.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { AuditResult, LiveApproval } from "../src/audit.js";
import { CHAINS } from "../src/chains.js";
import { EtherscanClient } from "../src/etherscan.js";
import { APPROVAL_TOPIC0, ownerTopic, type RawLog } from "../src/logs.js";
import { aggregate3, allowanceCall, balanceOfCall, decimalsCall, symbolCall, totalSupplyCall } from "../src/multicall.js";
import { loadEtherscanKey } from "../src/cli-env.js";
import { RpcClient } from "../src/rpc.js";

const ROUTER02 = "0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D";
const BAYC = "0xBC4CA0EdA7647A8aB7C2061c2E118A18a936f13D"; // ERC-721; its Approval has 4 topics
const MKR = "0x9f8F72aA9304c8B593d555F12eF6589cC3A579A2"; // symbol() returns bytes32
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"; // symbol() returns string
const UNI_V2_USDC_WETH = "0xB4e16d0168e52d35CaCD2c6185b44281Ec28C9Dc"; // token check: is a token (LP token)
const PERMIT2 = "0x000000000022D473030F116dDEE9F6B43aC78BA3"; // token check: not a token

const here = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(here, "..", "test", "fixtures");

async function main() {
  const auditPath = process.argv[2];
  if (!auditPath) throw new Error("usage: record-fixtures <audit.json>");
  const audit = JSON.parse(readFileSync(resolve(process.env.INIT_CWD ?? process.cwd(), auditPath), "utf8")) as AuditResult;
  const key = loadEtherscanKey();
  if (!key) throw new Error("no ETHERSCAN_API_KEY");
  const es = new EtherscanClient({ apiKey: key, chainId: 1 });
  const rpcUrl = process.env.RPC_URL_ETHEREUM ?? CHAINS.ethereum.rpcUrl;
  const rpc = new RpcClient(rpcUrl);
  mkdirSync(outDir, { recursive: true });
  const recordedAt = new Date().toISOString();

  // 1. Etherscan getLogs rows for Router02: the first 25 (one pair repeated) plus the rows of the blocks
  //    holding the last approval of six live pairs (distinct pairs).
  const logs = async (params: Record<string, string>) => (await es.get({ module: "logs", action: "getLogs", ...params })) as RawLog[];
  const common = { topic0: APPROVAL_TOPIC0, topic1: ownerTopic(ROUTER02), topic0_1_opr: "and" };
  const first = await logs({ ...common, fromBlock: "0", toBlock: String(audit.toBlock), page: "1", offset: "25" });
  const picked = audit.approvals.slice(0, 6).map((a) => a.lastApproval.blockNumber);
  const extra: RawLog[] = [];
  for (const b of picked) extra.push(...(await logs({ ...common, fromBlock: String(b), toBlock: String(b), page: "1", offset: "20" })));
  writeFileSync(
    resolve(outDir, "etherscan-logs-router02.json"),
    JSON.stringify({ source: "etherscan v2 getLogs, chainid 1, topic0=Approval, topic1=Router02", recordedAt, rows: [...first, ...extra] }, null, 1),
  );

  // 2. One real ERC-721 Approval (same topic0, 4 topics)
  const nft = await logs({ address: BAYC, topic0: APPROVAL_TOPIC0, fromBlock: "0", toBlock: "latest", page: "1", offset: "1" });
  writeFileSync(
    resolve(outDir, "etherscan-erc721-approval.json"),
    JSON.stringify({ source: "etherscan v2 getLogs, chainid 1, BAYC Approval", recordedAt, rows: nft }, null, 1),
  );

  // 3. The same kind of rows from JSON-RPC eth_getLogs (hex fields, optional blockTimestamp)
  const b0 = picked[0];
  const rpcRows = await rpc.getApprovalLogs(ROUTER02, b0, b0);
  writeFileSync(
    resolve(outDir, "rpc-logs-router02.json"),
    JSON.stringify({ source: `eth_getLogs topics [Approval, Router02] block ${b0}`, recordedAt, rows: rpcRows }, null, 1),
  );

  // 4. Raw aggregate3 results: allowance, symbol (string and bytes32), decimals, token check
  const block = await rpc.blockNumber();
  const live = audit.approvals[0];
  const calls = [
    allowanceCall(live.token.address, ROUTER02, live.spender.address),
    symbolCall(USDC),
    symbolCall(MKR),
    decimalsCall(USDC),
    totalSupplyCall(UNI_V2_USDC_WETH),
    balanceOfCall(UNI_V2_USDC_WETH, ROUTER02),
    decimalsCall(UNI_V2_USDC_WETH),
    totalSupplyCall(PERMIT2),
    balanceOfCall(PERMIT2, ROUTER02),
    decimalsCall(PERMIT2),
  ];
  const results = await aggregate3((to, data, b) => rpc.call(to, data, b), calls, block);
  const labels = [
    `allowance(${live.token.symbol}, Router02, ${live.spender.address})`,
    "USDC.symbol()",
    "MKR.symbol()",
    "USDC.decimals()",
    "UNI-V2 USDC/WETH.totalSupply()",
    "UNI-V2 USDC/WETH.balanceOf(Router02)",
    "UNI-V2 USDC/WETH.decimals()",
    "Permit2.totalSupply()",
    "Permit2.balanceOf(Router02)",
    "Permit2.decimals()",
  ];
  writeFileSync(
    resolve(outDir, "multicall-results.json"),
    JSON.stringify(
      { source: `multicall3 aggregate3 on ethereum at block ${block}`, recordedAt, results: results.map((r, i) => ({ label: labels[i], ...r })) },
      null,
      1,
    ),
  );

  // 5. Live approvals from the audit, one per pattern, as flag inputs
  const pick = (pred: (a: LiveApproval) => boolean) => audit.approvals.find(pred);
  const cases = [
    pick((a) => a.spender.kind === "eoa"),
    pick((a) => a.spender.isToken),
    pick((a) => a.spender.kind === "contract" && a.spender.verified === false && !a.spender.isToken),
    pick((a) => a.spender.kind === "contract" && a.spender.verified === true && a.flags.length === 0),
    pick((a) => a.flags.includes("token_unverified")),
    pick((a) => a.flags.includes("recent_spender")),
    pick((a) => a.allowanceDisplay !== "unlimited"),
  ].filter((a, i, xs): a is LiveApproval => !!a && xs.indexOf(a) === i);
  writeFileSync(
    resolve(outDir, "live-approvals-router02.json"),
    JSON.stringify(
      { source: `audit of Router02 on ethereum, state block ${audit.stateBlock}`, generatedAt: audit.generatedAt, approvals: cases },
      null,
      1,
    ),
  );
  process.stderr.write(`recorded ${first.length + extra.length} etherscan rows, ${nft.length} erc721, ${rpcRows.length} rpc rows, ${results.length} call results, ${cases.length} approvals\n`);
}

main().catch((e) => {
  process.stderr.write(`error: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});

