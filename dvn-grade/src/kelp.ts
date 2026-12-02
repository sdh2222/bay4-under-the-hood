// Kelp rsETH preset: Unichain (eid 30320) -> Ethereum (eid 30101), nonces 290-309 (SPEC A4).
// Runs the generic collector with the Kelp inputs, then writes the dvn-kelp.json shape the site reads
// (legacy field names, Korean config labels, research anchors and the incident-window cross-check).

import type { Hex } from "viem";
import { dvnEntry, type Registry } from "@bay4/lzcheck";
import { collectPathway, type CoreResult } from "./collect.js";
import { PACKET_SENT_TOPIC0, PAYLOAD_VERIFIED_TOPIC0 } from "./packet.js";
import { resolvePathway } from "./registry.js";
import { isoUtc } from "./rpc.js";
import { dvnMetrics } from "./summary.js";
import { toSumMessages } from "./report.js";

export const KELP = {
  src: "30320",
  dst: "30101",
  srcRpc: "https://unichain.drpc.org",
  dstRpc: "https://eth.drpc.org",
  sender: "0xc3eacf0612346366db554c991d7858716db09f58" as Hex, // Unichain rsETH OFT
  receiver: "0x85d456b2dff1fd8245387c0bfb64dfb700e98ef3" as Hex, // Ethereum rsETH OFT adapter
  nonceFrom: 290,
  nonceTo: 309,
  windowSec: 2 * 60 * 60,
  incident: { fromBlock: 24907812, toBlock: 24908556 },
  configPoints: [
    { label: "기본값", block: 22179963 },
    { label: "1/1 설정", block: 22179964 },
    { label: "사고 당시", block: 24908274 },
    { label: "사고 후 변경", block: 24941884 },
    { label: "현재", block: "latest" },
  ] as { label: string; block: number | "latest" }[],
  receiveLibraryBlocks: [24908274, "latest"] as (number | "latest")[],
} as const;

export const KELP_COMMAND = "pnpm --filter @bay4/dvn-grade collect -- --preset kelp";

export async function runKelp(
  registry: Registry,
  rpcs: { src: string[]; dst: string[] },
  log: (s: string) => void,
): Promise<{ json: Record<string, unknown>; anchorsOk: boolean }> {
  const { src, dst } = resolvePathway(registry, KELP.src, KELP.dst);
  const r = await collectPathway({
    registry,
    src,
    dst,
    srcRpc: rpcs.src[0] ?? KELP.srcRpc,
    dstRpc: rpcs.dst[0] ?? KELP.dstRpc,
    receiver: KELP.receiver,
    sender: KELP.sender,
    nonces: { kind: "range", from: KELP.nonceFrom, to: KELP.nonceTo },
    windowSec: KELP.windowSec,
    lookbackSec: 0,
    lateSec: 1800,
    fullWindow: true,
    extraWindows: [{ label: "incident", ...KELP.incident }],
    // SPEC A4 reads getUlnConfig and PayloadVerified on Ethereum's ReceiveUln302 itself.
    fixedReceiveLib: dst.receiveUln302,
    configPoints: KELP.configPoints,
    receiveLibraryBlocks: KELP.receiveLibraryBlocks,
    crossCheck: KELP.incident,
    log,
  });
  return kelpJson(r, registry);
}

/** dvn-kelp.json, field for field and in the same key order as the original collect-kelp.ts. */
export async function kelpJson(r: CoreResult, reg: Registry): Promise<{ json: Record<string, unknown>; anchorsOk: boolean }> {
  const SRC_EID = r.src.eid;
  const DST_EID = r.dst.eid;
  const SRC_OAPP = r.sender;
  const DST_OAPP = r.receiver;
  const UNI_RPC = r.srcRpc;
  const ETH_RPC = r.dstRpc;
  const UNI_ENDPOINT = r.src.endpointV2;
  const ETH_ENDPOINT = r.dst.endpointV2;
  const RECEIVE_ULN302 = r.scanLibs[0];
  const INCIDENT = KELP.incident;
  const NONCE_FROM = r.nonceFrom;
  const NONCE_TO = r.nonceTo;
  const ethLatest = r.latest.dst.block;
  const notes: string[] = [];

  const messages = r.messages.map((m) => {
    const out: Record<string, unknown> = {
      nonce: m.nonce,
      guid: m.guid,
      src: m.src
        ? {
            chain: r.src.key,
            block: m.src.block,
            time: m.src.time,
            tx: m.src.tx,
            logIndex: m.src.logIndex,
            payloadHash: m.src.payloadHash,
            sendLibrary: m.src.sendLibrary,
          }
        : null,
      config: m.config
        ? {
            ethBlock: m.config.dstBlock,
            ethTime: m.config.dstTime,
            confirmations: m.config.confirmations,
            requiredDVNCount: m.config.requiredDVNCount,
            optionalDVNCount: m.config.optionalDVNCount,
            optionalThreshold: m.config.optionalThreshold,
            requiredDVNs: m.config.requiredDVNs,
            optionalDVNs: m.config.optionalDVNs,
          }
        : null,
      searchWindows: m.searchWindows.map((w) => ({ label: w.label, fromBlock: w.fromBlock, toBlock: w.toBlock })),
      verifications: m.verifications.map((v) => ({
        dvn: v.dvn,
        name: v.name,
        block: v.block,
        time: v.time,
        tx: v.tx,
        logIndex: v.logIndex,
        payloadHash: v.payloadHash,
        confirmations: v.confirmations,
        classification: v.classification,
        latencySec: v.latencySec,
        sourceCheck: { unichainBlock: v.sourceCheck.srcBlock, unichainTime: v.sourceCheck.srcTime, outboundNonce: v.sourceCheck.outboundNonce },
        foundIn: v.foundIn,
      })),
      classification: m.classification,
    };
    if (!m.src) out.note = "not sent on Unichain as of the latest block";
    if (m.src && m.verifications.length === 0) {
      out.note = "no PayloadVerified for this nonce in the searched windows";
      notes.push(`nonce ${m.nonce}: no PayloadVerified found in its send +2h window or the incident window; classification left null.`);
    } else if (m.src && !m.verifications.some((v) => v.classification === "normal")) {
      out.note = "no verification of the real packet (matching payloadHash) in the searched windows; only anomalous verifications were found";
      notes.push(
        `nonce ${m.nonce}: the real packet (sent ${m.src.time}, payloadHash ${m.src.payloadHash}) has no matching PayloadVerified in its send +2h window; the verifications found are ${m.verifications.map((v) => `${v.classification} at ${v.time}`).join(", ")}. It counts as assigned but not verified. Whether it was verified later, outside the windows, was not checked.`,
      );
    }
    return out;
  });

  const configHistory = r.configHistory.map((c) => ({
    label: c.label,
    block: c.block,
    time: c.time,
    confirmations: c.confirmations,
    requiredDVNCount: c.requiredDVNCount,
    optionalDVNCount: c.optionalDVNCount,
    optionalThreshold: c.optionalThreshold,
    requiredDVNs: c.requiredDVNs,
    optionalDVNs: c.optionalDVNs,
  }));

  const dvnName = (a: string) => dvnEntry(reg, DST_EID, a)?.name ?? null;
  const metrics = dvnMetrics(toSumMessages(r), r.lateSec).map((mt) => ({
    dvn: mt.dvn,
    name: dvnName(mt.dvn),
    assigned: mt.assigned,
    verified: mt.verified,
    uptime: mt.uptime,
    latencyMedianSec: mt.latencyMedianSec,
    latencyP90Sec: mt.latencyP90Sec,
    anomalies: mt.anomalies,
    missedAssigned: mt.missedAssigned,
  }));
  for (const mt of metrics) {
    if (mt.uptime === null) notes.push(`${mt.name ?? mt.dvn}: uptime null because it was not a required DVN for any message in ${NONCE_FROM}-${NONCE_TO}.`);
    if (mt.latencyMedianSec === null) notes.push(`${mt.name ?? mt.dvn}: latency null because it has no normal verification in the searched windows.`);
  }

  // incident-window cross-check, legacy names (drpc / kelpLogs)
  let crossCheck: Record<string, unknown>;
  const cc = r.crossCheck!;
  const drpc = { logs: cc.rpc.logs, kelpLogs: cc.rpc.pathwayLogs };
  if (cc.keyMissing) {
    crossCheck = { window: INCIDENT, drpc, etherscan: null, agree: null };
    notes.push("Etherscan key not found at runtime; the incident-window two-source cross-check was not run.");
  } else if (cc.error !== null || !cc.etherscan) {
    crossCheck = { window: INCIDENT, drpc, etherscan: null, agree: null, error: cc.error };
    notes.push(`Etherscan cross-check failed: ${cc.error}`);
  } else {
    crossCheck = {
      window: INCIDENT,
      event: "ReceiveUln302 PayloadVerified (address + topic0)",
      drpc,
      etherscan: { logs: cc.etherscan.logs, kelpLogs: cc.etherscan.pathwayLogs, calls: cc.etherscan.calls },
      agree: cc.agree,
      kelpAgree: cc.pathwayAgree,
      onlyInDrpc: cc.onlyInRpc,
      onlyInEtherscan: cc.onlyInEtherscan,
      dataMismatch: cc.dataMismatch,
      matchedOn: "transactionHash:logIndex and full data",
    };
    notes.push(
      cc.agree
        ? `Two-source cross-check: drpc and Etherscan returned the same ${cc.rpc.logs} PayloadVerified logs in Ethereum blocks ${INCIDENT.fromBlock}-${INCIDENT.toBlock}, including the same ${cc.rpc.pathwayLogs.length} Kelp-pathway logs, matched on tx:logIndex and data.`
        : `Two-source cross-check DISAGREES in blocks ${INCIDENT.fromBlock}-${INCIDENT.toBlock}: only drpc ${cc.onlyInRpc.length}, only Etherscan ${cc.onlyInEtherscan.length}, data mismatch ${cc.dataMismatch.length}. See crossCheck.`,
    );
  }

  // research anchors (checks only)
  const byNonce = new Map(r.messages.map((m) => [m.nonce, m]));
  const anchor = (name: string, ok: boolean, got: unknown) => ({ name, ok, got });
  const m = (n: number) => byNonce.get(n);
  const forgedTxs = new Set(r.messages.flatMap((x) => x.verifications.filter((v) => v.classification === "no_source").map((v) => v.tx)));
  const anchors = [
    anchor("nonce 307 sent at unichain block 45603960", m(307)?.src?.block === 45603960, m(307)?.src?.block),
    anchor("real nonce 308 at unichain block 45830866", m(308)?.src?.block === 45830866, m(308)?.src?.block),
    anchor("real nonce 309 at unichain block 45889207", m(309)?.src?.block === 45889207, m(309)?.src?.block),
    anchor("forged 308 verify tx 0xfe57… is no_source", forgedTxs.has("0xfe575668f895e10f8496fca3bb928fa53bebbea3e1de567d61bcd12d935f0d6f"), [...forgedTxs]),
    anchor("forged 309 verify tx 0xa3e6… is no_source", forgedTxs.has("0xa3e663b98704def447350b7960d3824340e5c3bad538da529c3a7d21b48836b7"), [...forgedTxs]),
    anchor("outboundNonce = 307 at unichain block 45785352", (await r.outbound(45785352)) === 307n, Number(await r.outbound(45785352))),
  ];
  for (const a of anchors) console.error(`[collect] anchor ${a.ok ? "ok  " : "FAIL"} ${a.name} (got ${JSON.stringify(a.got)})`);
  const anchorsOk = anchors.filter((a) => a.ok).length;
  notes.push(
    `Research anchors from dvn-grade/research/onchain.md re-checked against this run: ${anchorsOk}/${anchors.length} matched${anchorsOk === anchors.length ? "" : " (see console output)"}.`,
  );

  notes.unshift(
    "All times are ISO 8601 UTC from block timestamps. All block numbers, hashes, counts and latencies come from the chain reads listed in sources.",
    "DVN names come from the @bay4/lzcheck registry (packages/lzcheck/data/registry.json, LayerZero metadata API), not from chain reads.",
    `Verification search: Ethereum ReceiveUln302 PayloadVerified, filtered by address + topic0 and the full header (version 1, srcEid ${SRC_EID}, sender ${SRC_OAPP}, dstEid ${DST_EID}, receiver ${DST_OAPP}, nonce). Windows: each nonce's send time to +2h, plus the incident window ${INCIDENT.fromBlock}-${INCIDENT.toBlock}. A verification outside these windows is not in this file.`,
    "Message-level classification is the worst of its verifications (no_source > hash_mismatch > normal). Nonces 308 and 309 can carry both a forged verification and a later one for the real packet.",
  );

  const calls = r.calls();
  const json = {
    asOf: isoUtc(r.latest.dst.ts).slice(0, 10),
    generatedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    latest: {
      [r.dst.key]: { block: ethLatest, time: isoUtc(r.latest.dst.ts) },
      [r.src.key]: { block: r.latest.src.block, time: isoUtc(r.latest.src.ts), outboundNonce: r.latest.src.outboundNonce },
    },
    pathway: {
      srcEid: SRC_EID,
      dstEid: DST_EID,
      srcChain: r.src.key,
      dstChain: r.dst.key,
      srcOApp: SRC_OAPP,
      dstOApp: DST_OAPP,
      srcEndpoint: UNI_ENDPOINT,
      dstEndpoint: ETH_ENDPOINT,
      receiveLib: r.receiveLibrary[0].lib,
      receiveLibrary: r.receiveLibrary,
    },
    configHistory,
    messages,
    metrics,
    crossCheck,
    definitions: {
      classification: {
        no_source: "Unichain EndpointV2.outboundNonce(srcOApp, 30101, dstOApp) at the last Unichain block at or before the verification time is below the nonce.",
        hash_mismatch: "A send with this nonce exists by then, but its payloadHash differs from PayloadVerified.proofHash.",
        normal: "A send exists and keccak256(guid ++ message) equals PayloadVerified.proofHash.",
      },
      assigned: "Messages (nonces 290-309 with a real send) whose receive-side config, getUlnConfig(dstOApp, 30320) at the first Ethereum block at or after the send, lists this DVN as required.",
      verified: "Messages with at least one normal verification by this DVN in the searched windows.",
      uptime: "Assigned messages with a normal verification by this DVN / assigned. null when assigned is 0.",
      latency: "Seconds from the Unichain PacketSent block time to the DVN's first normal PayloadVerified block time. Median; p90 by nearest rank.",
      anomalies: "Verifications by this DVN classified no_source or hash_mismatch.",
    },
    notes,
    sources: [
      `${UNI_RPC} eth_call EndpointV2(${UNI_ENDPOINT}).outboundNonce(${SRC_OAPP}, ${DST_EID}, ${r.pathway.receiver}) at historical blocks (binary search and verification-time checks)`,
      `${UNI_RPC} eth_getLogs address=${UNI_ENDPOINT} topic0=${PACKET_SENT_TOPIC0} (PacketSent) at each send block`,
      `${UNI_RPC} and ${ETH_RPC} eth_getBlockByNumber for block timestamps`,
      `${ETH_RPC} eth_getLogs address=${RECEIVE_ULN302} topic0=${PAYLOAD_VERIFIED_TOPIC0} (PayloadVerified) in 100-block chunks`,
      `${ETH_RPC} eth_call ReceiveUln302(${RECEIVE_ULN302}).getUlnConfig(${DST_OAPP}, ${SRC_EID}) at ${KELP.configPoints.map((p) => (p.block === "latest" ? `latest (${ethLatest})` : p.block)).join(", ")} and at each message's send block`,
      `${ETH_RPC} eth_call EndpointV2(${ETH_ENDPOINT}).getReceiveLibrary(${DST_OAPP}, ${SRC_EID})`,
      `https://api.etherscan.io/v2/api?chainid=${r.dst.chainId}&module=logs&action=getLogs&address=${RECEIVE_ULN302}&topic0=${PAYLOAD_VERIFIED_TOPIC0}&fromBlock=${INCIDENT.fromBlock}&toBlock=${INCIDENT.toBlock}&page=1&offset=1000&apikey=$ETHERSCAN_API_KEY (in 100-block ranges)`,
      `Collector: dvn-grade/src/cli.ts --preset kelp (${KELP_COMMAND})`,
    ],
    rpcCalls: { [r.dst.key]: calls.dst, [r.src.key]: calls.src },
  };
  return { json, anchorsOk: anchorsOk === anchors.length };
}
