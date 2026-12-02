// Loads the recorded fixtures (see scripts/record-fixtures.ts). Recorded 2026-12-01 UTC from
// Etherscan API v2 (chainid 1), https://eth.drpc.org and a live audit of Uniswap V2 Router02.

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { LiveApproval } from "../src/audit.js";
import type { RawLog } from "../src/logs.js";
import type { CallResult } from "../src/multicall.js";

const dir = resolve(dirname(fileURLToPath(import.meta.url)), "fixtures");
const load = <T>(f: string): T => JSON.parse(readFileSync(resolve(dir, f), "utf8")) as T;

export const ROUTER02 = "0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D";

/** 31 Etherscan getLogs rows with topic1 = Router02: the first 25 of all time, plus 6 later ones. */
export const etherscanRows = load<{ rows: RawLog[] }>("etherscan-logs-router02.json").rows;
/** The 4 real rows (of 38,238) where the token indexes only the owner and puts [spender, value] in data. */
export const spenderInDataRows = load<{ rows: RawLog[] }>("etherscan-logs-router02-spender-in-data.json").rows;
/** One real BAYC (ERC-721) Approval row: same topic0, 4 topics, empty data. */
export const erc721Row = load<{ rows: RawLog[] }>("etherscan-erc721-approval.json").rows[0];
/** One eth_getLogs row (JSON-RPC shape, with blockTimestamp) for Router02 at block 18141874. */
export const rpcRow = load<{ rows: RawLog[] }>("rpc-logs-router02.json").rows[0];
/** Raw aggregate3 results, labelled. */
export const callResults = load<{ results: (CallResult & { label: string })[] }>("multicall-results.json").results;
/** Four live approvals from the Router02 audit (state block 26538458). */
export const liveFixture = load<{ generatedAt: string; approvals: LiveApproval[] }>("live-approvals-router02.json");

export const callResult = (label: string): CallResult => {
  const r = callResults.find((x) => x.label.startsWith(label));
  if (!r) throw new Error(`no fixture result ${label}`);
  return { success: r.success, returnData: r.returnData };
};
