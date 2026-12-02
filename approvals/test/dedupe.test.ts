import { describe, expect, it } from "vitest";
import { paginateLogs, type PageFetcher } from "../src/etherscan.js";
import { dedupePairs, dedupeRawLogs, hexToNum, parseApprovalLogs, type RawLog } from "../src/logs.js";
import { scanLogsInChunks } from "../src/rpc.js";
import { etherscanRows, ROUTER02 } from "./fixtures.js";

const ASKO = "0xeEEE2a622330E6d2036691e983DEe87330588603";

const sortedRows = [...etherscanRows].sort(
  (a, b) => hexToNum(a.blockNumber) - hexToNum(b.blockNumber) || hexToNum(a.logIndex) - hexToNum(b.logIndex),
);

describe("dedupePairs on recorded rows", () => {
  const { logs } = parseApprovalLogs(etherscanRows, ROUTER02);
  const pairs = dedupePairs(logs);

  it("reduces 31 logs to 8 (token, spender) pairs", () => {
    expect(pairs).toHaveLength(8);
    expect(pairs.reduce((s, p) => s + p.events, 0)).toBe(31);
  });

  it("keeps the latest event of a repeated pair", () => {
    const asko = pairs.find((p) => p.token === ASKO)!;
    expect(asko.spender).toBe(ROUTER02);
    expect(asko.events).toBe(24);
    expect(asko.last.blockNumber).toBe(10382615);
    expect(asko.last.logIndex).toBe(0x41);
    expect(asko.last.timestamp).toBe(1593728379);
  });

  it("does not depend on input order", () => {
    const reversed = dedupePairs([...logs].reverse());
    expect(reversed).toEqual(pairs);
  });

  it("breaks a same-block tie by logIndex", () => {
    // block 10382481 holds 4 ASKO approvals; keep only those, the last must be the highest logIndex
    const sameBlock = logs.filter((l) => l.blockNumber === 10382481);
    expect(sameBlock).toHaveLength(4);
    const [p] = dedupePairs([...sameBlock].reverse());
    expect(p.last.logIndex).toBe(Math.max(...sameBlock.map((l) => l.logIndex)));
  });

  it("keys pairs case-insensitively", () => {
    const lower = parseApprovalLogs(
      etherscanRows.map((r) => ({ ...r, address: r.address.toLowerCase() })),
      ROUTER02.toLowerCase(),
    ).logs;
    expect(dedupePairs(lower)).toHaveLength(8);
  });
});

describe("dedupeRawLogs", () => {
  it("drops rows repeated by page overlap", () => {
    expect(dedupeRawLogs([...etherscanRows, ...etherscanRows.slice(5, 12)])).toHaveLength(31);
  });
});

/** Etherscan stand-in over the recorded rows: ascending, page x offset capped at `window`. */
function fakeEtherscan(rows: RawLog[], window: number): { fetch: PageFetcher; calls: { from: number; page: number }[] } {
  const calls: { from: number; page: number }[] = [];
  return {
    calls,
    fetch: async (from, to, page, offset) => {
      calls.push({ from, page });
      if (page * offset > window) throw new Error("Result window is too large");
      return sortedRows
        .filter((r) => hexToNum(r.blockNumber) >= from && hexToNum(r.blockNumber) <= to)
        .slice((page - 1) * offset, page * offset);
    },
  };
}

describe("paginateLogs (Etherscan paging)", () => {
  it("returns every row once when it fits in one window", async () => {
    const { fetch } = fakeEtherscan(sortedRows, 10_000);
    const out = await paginateLogs(fetch, 0, 30_000_000);
    expect(out).toHaveLength(31);
  });

  it("moves the window to the last block when all pages are full, without losing or repeating rows", async () => {
    const { fetch, calls } = fakeEtherscan(sortedRows, 8);
    const out = await paginateLogs(fetch, 0, 30_000_000, { pageSize: 4, window: 8 });
    expect(out.map((r) => `${r.transactionHash}:${r.logIndex}`)).toEqual(sortedRows.map((r) => `${r.transactionHash}:${r.logIndex}`));
    // windows restart at a later block, never past the last block seen
    const restarts = calls.filter((c) => c.page === 1).map((c) => c.from);
    expect(restarts.length).toBeGreaterThan(2);
    expect(restarts).toEqual([...restarts].sort((a, b) => a - b));
  });

  it("fails loudly when one block holds more rows than a window", async () => {
    // block 10382481 has 4 rows; a 2-row window cannot get past it
    const { fetch } = fakeEtherscan(sortedRows, 2);
    await expect(paginateLogs(fetch, 10382481, 10382481, { pageSize: 1, window: 2 })).rejects.toThrow(/cannot page further/);
  });
});

describe("scanLogsInChunks (RPC fallback)", () => {
  it("halves the span on provider errors and still returns every row once", async () => {
    const refused: number[] = [];
    const served: [number, number][] = [];
    const LIMIT = 1_000_000; // this fake provider refuses wider ranges
    const fetchRange = async (from: number, to: number) => {
      if (to - from + 1 > LIMIT) {
        refused.push(to - from + 1);
        throw new Error("query exceeds max block range");
      }
      served.push([from, to]);
      return sortedRows.filter((r) => hexToNum(r.blockNumber) >= from && hexToNum(r.blockNumber) <= to);
    };
    const out = await scanLogsInChunks(fetchRange, 10_000_000, 18_200_000, { maxSpan: 4_000_000, minSpan: 100 });
    expect(out).toHaveLength(31);
    expect(refused.length).toBeGreaterThan(0);
    // served ranges tile [from, to] exactly: no gap, no overlap
    expect(served[0][0]).toBe(10_000_000);
    expect(served[served.length - 1][1]).toBe(18_200_000);
    for (let i = 1; i < served.length; i++) expect(served[i][0]).toBe(served[i - 1][1] + 1);
  });

  it("gives up at the smallest span", async () => {
    const fetchRange = async () => {
      throw new Error("Please specify an address in your request");
    };
    await expect(scanLogsInChunks(fetchRange, 0, 1000, { maxSpan: 400, minSpan: 100 })).rejects.toThrow(/smallest span/);
  });
});
