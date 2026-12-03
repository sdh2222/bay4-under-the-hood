// Generic JSON report for one pathway. Same shape as dvn-kelp.json where it makes sense, with
// chain-neutral names (srcBlock, dstBlock) and the per-DVN status and summary added.

import { PACKET_SENT_TOPIC0, PAYLOAD_VERIFIED_TOPIC0 } from "./packet.js";
import { chainLabel } from "./registry.js";
import { isoUtc, logSpanFor } from "./rpc.js";
import type { CoreMessage, CoreResult } from "./collect.js";
import { dvnMetrics, messageDvns, type SumMessage } from "./summary.js";
import { dvnEntry, type Registry } from "@bay4/lzcheck";

export function toSumMessages(r: CoreResult): SumMessage[] {
  return r.messages.map((m) => ({
    nonce: m.nonce,
    sent: m.src !== null,
    sourcePayloadHash: m.src?.payloadHash ?? null,
    config: m.config ? { requiredDVNs: m.config.requiredDVNs, optionalDVNs: m.config.optionalDVNs } : null,
    windowOpen: m.windowOpen,
    verifications: m.verifications.map((v) => ({
      dvn: v.dvn,
      tx: v.tx,
      block: v.block,
      time: v.time,
      payloadHash: v.payloadHash,
      classification: v.classification,
      latencySec: v.latencySec,
      latencySrcBlocks: v.latencySrcBlocks,
      outboundNonce: v.sourceCheck.outboundNonce,
    })),
  }));
}

const dur = (s: number) => (s % 3600 === 0 ? `${s / 3600}h` : s % 60 === 0 ? `${s / 60}m` : `${s}s`);

export function buildReport(r: CoreResult, reg: Registry, command: string) {
  const SRC = chainLabel(r.src);
  const DST = chainLabel(r.dst);
  const name = (a: string) => dvnEntry(reg, r.dst.eid, a)?.name ?? null;
  const sum = toSumMessages(r);
  const notes: string[] = [];

  const messages = r.messages.map((m: CoreMessage, i) => {
    const dvns = messageDvns(sum[i], r.lateSec).map(({ dvn, ...rest }) => ({ dvn, name: name(dvn), ...rest }));
    const out: Record<string, unknown> = {
      nonce: m.nonce,
      guid: m.guid,
      src: m.src
        ? { chain: r.src.key, block: m.src.block, time: m.src.time, tx: m.src.tx, logIndex: m.src.logIndex, payloadHash: m.src.payloadHash, sendLibrary: m.src.sendLibrary }
        : null,
      config: m.config
        ? {
            dstBlock: m.config.dstBlock,
            dstTime: m.config.dstTime,
            receiveLibrary: m.config.receiveLibrary,
            isDefaultLibrary: m.config.isDefaultLibrary,
            confirmations: m.config.confirmations,
            requiredDVNCount: m.config.requiredDVNCount,
            optionalDVNCount: m.config.optionalDVNCount,
            optionalThreshold: m.config.optionalThreshold,
            requiredDVNs: m.config.requiredDVNs,
            optionalDVNs: m.config.optionalDVNs,
          }
        : null,
      ...(m.configError ? { configError: m.configError } : {}),
      searchWindows: m.searchWindows,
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
        latencySrcBlocks: v.latencySrcBlocks,
        sourceCheck: v.sourceCheck,
        foundIn: v.foundIn,
      })),
      classification: m.classification,
      pending: m.src !== null && dvns.some((d) => d.status === "pending"),
      dvns,
    };
    if (!m.src) {
      out.note = `not sent on ${SRC} as of the latest block`;
    } else if (m.verifications.length === 0) {
      out.note = m.windowOpen
        ? "no PayloadVerified yet; the send window reaches past the destination head"
        : "no PayloadVerified for this nonce in the searched windows";
      if (!m.windowOpen) notes.push(`nonce ${m.nonce}: no PayloadVerified found in the searched windows; classification left null.`);
    } else if (!m.verifications.some((v) => v.classification === "normal")) {
      out.note = "no verification of the real packet (matching payloadHash) in the searched windows; only anomalous verifications were found";
      notes.push(
        `nonce ${m.nonce}: the real packet (sent ${m.src.time}, payloadHash ${m.src.payloadHash}) has no matching PayloadVerified in the searched windows; the verifications found are ${m.verifications.map((v) => `${v.classification} at ${v.time}`).join(", ")}.`,
      );
    }
    return out;
  });

  const metrics = dvnMetrics(sum, r.lateSec).map(({ dvn, ...rest }) => ({ dvn, name: name(dvn), ...rest }));
  for (const mt of metrics) {
    const who = mt.name ?? mt.dvn;
    if (mt.uptime === null) notes.push(`${who}: uptime null because it was not a required DVN for any closed-window message in ${r.nonceFrom}-${r.nonceTo}.`);
    if (mt.latencyMedianSec === null) notes.push(`${who}: latency null because it has no normal verification in the searched windows.`);
    if (mt.pending) notes.push(`${who}: ${mt.pending} message(s) still pending (nonce ${mt.pendingNonces.join(", ")}); they are left out of missing and uptime.`);
  }

  // cross-check
  let crossCheck: Record<string, unknown> | null = null;
  const cc = r.crossCheck;
  if (cc) {
    crossCheck = {
      window: cc.window,
      event: "ReceiveUln302 PayloadVerified (address + topic0)",
      address: cc.address,
      rpc: { url: r.dstRpc, logs: cc.rpc.logs, pathwayLogs: cc.rpc.pathwayLogs },
      etherscan: cc.etherscan ? { chainId: r.dst.chainId, ...cc.etherscan } : null,
      agree: cc.agree,
      pathwayAgree: cc.pathwayAgree,
      onlyInRpc: cc.onlyInRpc,
      onlyInEtherscan: cc.onlyInEtherscan,
      dataMismatch: cc.dataMismatch,
      matchedOn: "transactionHash:logIndex and full data",
      ...(cc.error ? { error: cc.error } : {}),
    };
    if (cc.keyMissing) notes.push("Etherscan key not found at runtime; the two-source cross-check was not run.");
    else if (cc.error) notes.push(`Etherscan cross-check failed: ${cc.error}`);
    else
      notes.push(
        cc.agree
          ? `Two-source cross-check: the RPC and Etherscan returned the same ${cc.rpc.logs} PayloadVerified logs in ${DST} blocks ${cc.window.fromBlock}-${cc.window.toBlock}, including the same ${cc.rpc.pathwayLogs.length} pathway logs, matched on tx:logIndex and data.`
          : `Two-source cross-check DISAGREES in ${DST} blocks ${cc.window.fromBlock}-${cc.window.toBlock}: only RPC ${cc.onlyInRpc.length}, only Etherscan ${cc.onlyInEtherscan.length}, data mismatch ${cc.dataMismatch.length}. See crossCheck.`,
      );
  }

  const winText =
    (r.lookbackSec > 0 ? `each nonce's send time -${dur(r.lookbackSec)} to +${dur(r.windowSec)}` : `each nonce's send time to +${dur(r.windowSec)}`) +
    (r.fullWindow ? "" : ", stopping early once every DVN in the receive config has verified the real packet (scannedToBlock)") +
    (r.extraWindows.length ? `, plus ${r.extraWindows.map((w) => `${w.label} ${w.fromBlock}-${w.toBlock}`).join(", ")}` : "");
  const pendingCount = messages.filter((m) => m.pending).length;
  notes.unshift(
    "All times are ISO 8601 UTC from block timestamps. All block numbers, hashes, counts and latencies come from the chain reads listed in sources.",
    "DVN names come from the @bay4/lzcheck registry (packages/lzcheck/data/registry.json, LayerZero metadata API), not from chain reads.",
    `Verification search: ${DST} ${r.scanLibs.join(", ")} PayloadVerified, filtered by address + topic0 and the full header (version 1, srcEid ${r.src.eid}, sender ${r.sender}, dstEid ${r.dst.eid}, receiver ${r.receiver}, nonce). Windows: ${winText}. A verification outside these windows is not in this file.`,
    r.lookbackSec === 0 && r.extraWindows.length === 0
      ? "Coverage: windows start at the send, and a no_source verification (one made before the source sent the nonce) always comes before the send, so this run cannot find one. Use --lookback-sec or --extra-window to search before the send."
      : "Coverage: a no_source verification comes before the send, so it is found only inside the look-back or extra windows above.",
    "Message-level classification is the worst of its verifications (no_source > hash_mismatch > normal).",
    `late: the DVN's first normal verification came more than ${r.lateSec}s after the source PacketSent block.`,
    ...(r.senderFrom === "peers" ? [`Sender read from ${r.receiver}.peers(${r.src.eid}) on ${DST} at block ${r.latest.dst.block}.`] : []),
    ...r.scanLibs.filter((l) => l !== r.dst.receiveUln302).map((l) => `Receive library ${l} is not the registry ReceiveUln302 ${r.dst.receiveUln302}.`),
    ...(pendingCount ? [`${pendingCount} message(s) are pending: their send window reaches past the ${DST} head at ${isoUtc(r.latest.dst.ts)}.`] : []),
  );

  const nonceSpec = `${r.nonceFrom}..${r.nonceTo}`;
  return {
    asOf: isoUtc(r.latest.dst.ts).slice(0, 10),
    generatedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    latest: {
      src: { chain: r.src.key, block: r.latest.src.block, time: isoUtc(r.latest.src.ts), outboundNonce: r.latest.src.outboundNonce },
      dst: { chain: r.dst.key, block: r.latest.dst.block, time: isoUtc(r.latest.dst.ts) },
    },
    pathway: {
      srcEid: r.src.eid,
      dstEid: r.dst.eid,
      srcChain: r.src.key,
      dstChain: r.dst.key,
      srcOApp: r.sender,
      dstOApp: r.receiver,
      senderFrom: r.senderFrom,
      srcEndpoint: r.src.endpointV2,
      dstEndpoint: r.dst.endpointV2,
      receiveLib: r.receiveLibrary[0]?.lib ?? null,
      receiveLibrary: r.receiveLibrary,
      registryReceiveUln302: r.dst.receiveUln302,
    },
    params: {
      nonces: nonceSpec,
      windowSec: r.windowSec,
      lookbackSec: r.lookbackSec,
      lateSec: r.lateSec,
      fullWindow: r.fullWindow,
      extraWindows: r.extraWindows,
      crossCheck: r.crossCheck?.window ?? null,
    },
    configHistory: r.configHistory,
    messages,
    metrics,
    crossCheck,
    definitions: {
      classification: {
        no_source: `${SRC} EndpointV2.outboundNonce(srcOApp, ${r.dst.eid}, dstOApp) at the last ${SRC} block at or before the verification time is below the nonce.`,
        hash_mismatch: "A send with this nonce exists by then, but its payloadHash differs from PayloadVerified.proofHash.",
        normal: "A send exists and keccak256(guid ++ message) equals PayloadVerified.proofHash.",
      },
      dvnStatus: {
        verified: `Has a normal verification of the message, the first within ${r.lateSec}s of the send.`,
        late: `Has a normal verification, but the first one came more than ${r.lateSec}s after the send.`,
        missing: "Listed in the receive config (required or optional), no normal verification in the searched windows, and the send window is closed.",
        pending: "Listed, no normal verification yet, and the send window reaches past the destination head.",
      },
      role: "required / optional: listed in the receive config in effect at the send. unlisted: posted a verification without being listed.",
      assigned: `Sent messages in ${nonceSpec} whose receive config, getUlnConfig(dstOApp, ${r.src.eid}) on the receive library in effect at the first ${DST} block at or after the send, lists this DVN as required. assignedOptional: the same for optional.`,
      verified: "Messages with at least one normal verification by this DVN in the searched windows (late ones included).",
      uptime: "Required messages verified by this DVN / required messages that are not pending. null when that is 0.",
      latency: `Seconds from the ${SRC} PacketSent block time to the DVN's first normal PayloadVerified block time. Median; p90 and p95 by nearest rank.`,
      latencySrcBlocks: `${SRC} blocks from the send block to the last ${SRC} block at or before the verification time.`,
      anomalies: "Verifications by this DVN classified no_source or hash_mismatch.",
    },
    notes,
    sources: [
      `${r.srcRpc} eth_call EndpointV2(${r.src.endpointV2}).outboundNonce(${r.sender}, ${r.dst.eid}, ${r.pathway.receiver}) at historical blocks (binary search and verification-time checks)`,
      `${r.srcRpc} eth_getLogs address=${r.src.endpointV2} topic0=${PACKET_SENT_TOPIC0} (PacketSent) at each send block`,
      `${r.srcRpc} and ${r.dstRpc} eth_getBlockByNumber for block timestamps`,
      ...(r.senderFrom === "peers" ? [`${r.dstRpc} eth_call OApp(${r.receiver}).peers(${r.src.eid})`] : []),
      `${r.dstRpc} eth_call EndpointV2(${r.dst.endpointV2}).getReceiveLibrary(${r.receiver}, ${r.src.eid})`,
      `${r.dstRpc} eth_call ReceiveLib.getUlnConfig(${r.receiver}, ${r.src.eid}) at each message's send block and the configHistory blocks`,
      `${r.dstRpc} eth_getLogs address=${r.scanLibs.join("|")} topic0=${PAYLOAD_VERIFIED_TOPIC0} (PayloadVerified) in ${logSpanFor(r.dstRpc)}-block chunks`,
      ...(cc && !cc.keyMissing
        ? [`https://api.etherscan.io/v2/api?chainid=${r.dst.chainId}&module=logs&action=getLogs&address=${cc.address}&topic0=${PAYLOAD_VERIFIED_TOPIC0}&fromBlock=${cc.window.fromBlock}&toBlock=${cc.window.toBlock}&page=1&offset=1000&apikey=$ETHERSCAN_API_KEY (in 100-block ranges)`]
        : []),
      `Registry: packages/lzcheck/data/registry.json (generated ${reg.generatedAt})`,
      `Collector: dvn-grade/src/cli.ts (${command})`,
    ],
    rpc: { src: r.srcRpc, dst: r.dstRpc },
    rpcCalls: r.calls(),
  };
}
