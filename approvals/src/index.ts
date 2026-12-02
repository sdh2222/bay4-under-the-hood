// @bay4/approvals: read-only audit of the ERC-20 allowances an address has granted.
// This entry is browser-safe: no node: imports and no environment reads. The CLI (src/cli.ts) loads keys.

export { auditApprovals } from "./audit.js";
export { SKIPPED_LIST_MAX } from "./audit.js";
export type { AuditOptions, AuditResult, LiveApproval, SkippedLog, SpenderInfo, TokenInfo, UnreadablePair } from "./audit.js";
export { CHAINS, CHAIN_NAMES, MULTICALL3, isChainName, type ChainInfo, type ChainName } from "./chains.js";
export {
  APPROVAL_TOPIC0,
  dedupePairs,
  dedupeRawLogs,
  parseApprovalLog,
  parseApprovalLogs,
  type ApprovalLog,
  type ApprovalPair,
  type RawLog,
} from "./logs.js";
export {
  computeFlags,
  riskScore,
  sortByRisk,
  FLAGS,
  FLAG_WEIGHT,
  UNLIMITED_THRESHOLD,
  RECENT_SPENDER_SECONDS,
  type Flag,
  type FlagInput,
} from "./flags.js";
export { EtherscanClient, EtherscanError, paginateLogs } from "./etherscan.js";
export { RpcClient, scanLogsInChunks } from "./rpc.js";
export { FLAG_LABELS, formatTable, shortAmount, toJson } from "./format.js";
