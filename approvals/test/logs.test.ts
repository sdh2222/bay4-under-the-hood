import { describe, expect, it } from "vitest";
import { APPROVAL_TOPIC0, parseApprovalLog, parseApprovalLogs, topicToAddress, type RawLog } from "../src/logs.js";
import { erc721Row, etherscanRows, ROUTER02, rpcRow, spenderInDataRows } from "./fixtures.js";

const ASKO = "0xeEEE2a622330E6d2036691e983DEe87330588603";
const FINER = "0xd312ff83CCB352Ae000ecca6ef1976FEbaC59f9E";

describe("Approval topic0", () => {
  it("is keccak256 of Approval(address,address,uint256)", () => {
    expect(APPROVAL_TOPIC0).toBe("0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925");
  });
});

describe("parseApprovalLog on recorded Etherscan rows", () => {
  it("parses all 31 rows as ERC-20 approvals by Router02", () => {
    const { logs, skipped } = parseApprovalLogs(etherscanRows, ROUTER02);
    expect(logs).toHaveLength(31);
    expect(Object.values(skipped).every((n) => n === 0)).toBe(true);
    expect(logs.every((l) => l.owner === ROUTER02)).toBe(true);
    expect(logs.every((l) => l.timestamp !== null)).toBe(true);
  });

  it("decodes the first row field by field", () => {
    const r = parseApprovalLog(etherscanRows[0], ROUTER02);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.log).toEqual({
      token: "0x0e511Aa1a137AaD267dfe3a6bFCa0b856C1a3682",
      owner: ROUTER02,
      spender: "0xA8EfB2C276Dd9175FB34728fE9dD7139a4e3d0C2",
      value: 0n,
      blockNumber: 10355810,
      timestamp: 1593367418,
      txHash: "0x27446219d9abdc1982a908a439b954ca68951143d84dc7d6a7d3f00797749d5b",
      logIndex: 0x56,
    });
  });

  it("reads zero and unlimited values from data", () => {
    const asko = etherscanRows.filter((x) => x.address.toLowerCase() === ASKO.toLowerCase());
    const first = parseApprovalLog(asko[0], ROUTER02);
    expect(first.ok && first.log.value).toBe(0n);
    // the second event is a max approval already spent down by 100,000 tokens (1e23 base units):
    // the reason "unlimited" starts at 2^255 rather than at exactly 2^256 - 1
    const r = parseApprovalLog(asko[1], ROUTER02);
    expect(r.ok && r.log.value).toBe(2n ** 256n - 1n - 10n ** 23n);
    expect(r.ok && r.log.value !== null && r.log.value >= 2n ** 255n).toBe(true);
    expect(r.ok && r.log.spender).toBe(ROUTER02);
  });

  it("treats Etherscan's '0x' logIndex as 0", () => {
    const r = parseApprovalLog({ ...etherscanRows[0], logIndex: "0x" }, ROUTER02);
    expect(r.ok && r.log.logIndex).toBe(0);
  });
});

describe("parseApprovalLog on other shapes", () => {
  it("skips the ERC-721 Approval (4 topics, same topic0)", () => {
    expect(erc721Row.topics[0]).toBe(APPROVAL_TOPIC0);
    expect(parseApprovalLog(erc721Row)).toEqual({ ok: false, reason: "erc721_shape" });
    expect(parseApprovalLogs([...etherscanRows, erc721Row]).skipped.erc721_shape).toBe(1);
  });

  it("parses the JSON-RPC row and matches the Etherscan row for the same log", () => {
    const fromRpc = parseApprovalLog(rpcRow, ROUTER02);
    const esRow = etherscanRows.find((x) => x.transactionHash === rpcRow.transactionHash && x.logIndex === rpcRow.logIndex)!;
    const fromEs = parseApprovalLog(esRow, ROUTER02);
    expect(fromRpc.ok && fromEs.ok).toBe(true);
    expect(fromRpc).toEqual(fromEs);
    expect(fromRpc.ok && fromRpc.log.token).toBe(FINER);
    expect(fromRpc.ok && fromRpc.log.value).toBe(0x2cca8918fea476b52fec0n);
    expect(fromRpc.ok && fromRpc.log.timestamp).toBe(0x650459ff);
  });

  it("parses the real variant that indexes only the owner (spender and value in data)", () => {
    expect(spenderInDataRows.every((r) => r.topics.length === 2 && r.data.length === 2 + 128)).toBe(true);
    const { logs, skipped } = parseApprovalLogs(spenderInDataRows, ROUTER02);
    expect(logs).toHaveLength(4);
    expect(Object.values(skipped).every((k) => k === 0)).toBe(true);
    expect(logs[0].token.toLowerCase()).toBe("0x6e4706ae0d4e88fd35a684d9d30d24bbfec38467");
    expect(logs[0].spender.toLowerCase()).toBe("0x6e4e8e29ac7640a6c8862c127727eb10c3b4dc43");
    expect(logs[0].value).toBe(0x878678326eac900000n);
    expect(logs[1].value).toBe(2n ** 256n - 1n);
  });

  // Rows below are recorded rows with one field changed, to hit each path.
  const base = etherscanRows[0];
  it("keeps a 3-topic row with extra data words (value = first word)", () => {
    const r = parseApprovalLog({ ...base, data: "0x" + "0".repeat(63) + "5" + "f".repeat(64) }, ROUTER02);
    expect(r.ok && r.log.value).toBe(5n);
  });
  it("keeps a 3-topic row with empty data (value unknown; liveness comes from allowance())", () => {
    const r = parseApprovalLog({ ...base, data: "0x" }, ROUTER02);
    expect(r.ok && r.log.value).toBeNull();
    expect(r.ok && r.log.spender).toBe("0xA8EfB2C276Dd9175FB34728fE9dD7139a4e3d0C2");
  });
  const variants: [string, RawLog, string][] = [
    ["another topic0 (Transfer)", { ...base, topics: ["0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef", ...base.topics.slice(1)] }, "not_approval"],
    ["2 topics with one data word", { ...base, topics: base.topics.slice(0, 2) }, "bad_shape"],
    ["1 topic", { ...base, topics: base.topics.slice(0, 1) }, "bad_shape"],
    ["odd-length data", { ...base, data: base.data + "0" }, "bad_shape"],
    ["dirty upper bytes in the spender topic", { ...base, topics: [base.topics[0], base.topics[1], "0xff" + base.topics[2].slice(4)] }, "bad_shape"],
    ["removed (reorged) log", { ...base, removed: true }, "removed"],
  ];
  for (const [name, row, reason] of variants) {
    it(`rejects ${name}`, () => {
      expect(parseApprovalLog(row, ROUTER02)).toEqual({ ok: false, reason });
    });
  }

  it("rejects a row for another owner when an owner is given", () => {
    expect(parseApprovalLog(etherscanRows[0], "0x0000000000000000000000000000000000000001")).toEqual({
      ok: false,
      reason: "owner_mismatch",
    });
  });

  it("topicToAddress checksums and rejects short topics", () => {
    expect(topicToAddress(base.topics[1])).toBe(ROUTER02);
    expect(topicToAddress("0x1234")).toBeNull();
  });
});
