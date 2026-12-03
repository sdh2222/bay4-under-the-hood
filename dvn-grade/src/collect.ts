// Generic LayerZero V2 pathway collector (core). Read-only: eth_call, eth_getLogs, eth_getBlockByNumber
// and Etherscan getLogs. Nothing here signs or sends a transaction.
//
// For one pathway (source OApp on chain A -> receiver OApp on chain B) and a nonce range it finds
// each PacketSent on A, every DVN's PayloadVerified on B, the receive config in effect at each send,
// and classifies each verification against the source chain (classify.ts).

import { decodeFunctionResult, encodeFunctionData, parseAbi, type Hex } from "viem";
import { dvnEntry, type Registry } from "@bay4/lzcheck";
import type { BlockWindow } from "./args.js";
import { classifyVerification, worstClassification, type Classification } from "./classify.js";
import { EtherscanClient, loadEtherscanKey } from "./etherscan.js";
import { selectNonces, type NonceSpec } from "./nonces.js";
import {
  PACKET_SENT_TOPIC0,
  PAYLOAD_VERIFIED_TOPIC0,
  addressToBytes32,
  decodeHeader,
  decodePacket,
  decodePacketSentData,
  decodePayloadVerifiedData,
  headerOnPathway,
  type PathwayKey,
} from "./packet.js";
import type { EvmChain } from "./registry.js";
import { MAX_LOG_SPAN, RpcClient, isoUtc, type RpcLog } from "./rpc.js";

export const ABI = parseAbi([
  "function outboundNonce(address _sender, uint32 _dstEid, bytes32 _receiver) view returns (uint64)",
  "function getUlnConfig(address _oapp, uint32 _remoteEid) view returns ((uint64 confirmations, uint8 requiredDVNCount, uint8 optionalDVNCount, uint8 optionalDVNThreshold, address[] requiredDVNs, address[] optionalDVNs))",
  "function getReceiveLibrary(address _receiver, uint32 _eid) view returns (address lib, bool isDefault)",
  "function peers(uint32 _eid) view returns (bytes32)",
]);

// ---------------------------------------------------------------- types

export interface UlnConfig {
  confirmations: number;
  requiredDVNCount: number;
  optionalDVNCount: number;
  optionalThreshold: number;
  requiredDVNs: Hex[];
  optionalDVNs: Hex[];
}

export interface CollectOptions {
  registry: Registry;
  src: EvmChain;
  dst: EvmChain;
  srcRpc: string;
  dstRpc: string;
  receiver: Hex;
  /** null: read it from receiver.peers(srcEid) on the destination chain. */
  sender: Hex | null;
  nonces: NonceSpec;
  windowSec: number;
  lookbackSec: number;
  lateSec: number;
  /** Scan every send window to its end even after every listed DVN has verified. */
  fullWindow: boolean;
  /** Destination block ranges scanned in full for every nonce in range (e.g. an incident). */
  extraWindows: BlockWindow[];
  /** Read getUlnConfig from and scan this library instead of getReceiveLibrary's answer at each block. */
  fixedReceiveLib?: Hex;
  /** Config snapshots to read. Default: each distinct config across the messages, then latest. */
  configPoints?: { label: string; block: number | "latest" }[];
  /** Blocks to read getReceiveLibrary at. Default: the first send's destination block, then latest. */
  receiveLibraryBlocks?: (number | "latest")[];
  /** Destination block range to compare RPC logs with Etherscan (API v2, chainid = dst chain id). */
  crossCheck: { fromBlock: number; toBlock: number } | null;
  log: (s: string) => void;
}

export interface CoreVerification {
  dvn: Hex;
  name: string | null;
  block: number;
  ts: number;
  time: string;
  tx: Hex;
  logIndex: number;
  lib: Hex;
  payloadHash: Hex;
  confirmations: number;
  classification: Classification;
  latencySec: number | null;
  latencySrcBlocks: number | null;
  sourceCheck: { srcBlock: number; srcTime: string; outboundNonce: number };
  foundIn: string[];
}

export interface CoreWindow {
  label: string;
  fromBlock: number;
  toBlock: number;
  /** Last block actually scanned (< toBlock when the scan stopped early because every listed DVN had verified). */
  scannedToBlock: number;
  /** The window end time is past the destination head, so toBlock is the head. */
  cutAtHead: boolean;
}

export interface CoreMessage {
  nonce: number;
  guid: Hex | null;
  src: {
    block: number;
    ts: number;
    time: string;
    tx: Hex;
    logIndex: number;
    payloadHash: Hex;
    sendLibrary: Hex;
  } | null;
  config: (UlnConfig & { dstBlock: number; dstTime: string; receiveLibrary: Hex; isDefaultLibrary: boolean | null }) | null;
  configError: string | null;
  searchWindows: CoreWindow[];
  verifications: CoreVerification[];
  classification: Classification | null;
  /** The send window reaches past the destination head: a missing verification may still come. */
  windowOpen: boolean;
}

export interface ConfigPoint extends UlnConfig {
  label: string;
  block: number;
  time: string;
  receiveLibrary: Hex;
  isDefaultLibrary: boolean | null;
}

export interface CrossCheckCore {
  window: { fromBlock: number; toBlock: number };
  address: Hex;
  rpc: { logs: number; pathwayLogs: string[]; keys: string[]; data: Map<string, string> };
  etherscan: { logs: number; pathwayLogs: string[]; calls: number } | null;
  agree: boolean | null;
  pathwayAgree: boolean | null;
  onlyInRpc: string[];
  onlyInEtherscan: string[];
  dataMismatch: string[];
  keyMissing: boolean;
  error: string | null;
}

export interface CoreResult {
  src: EvmChain;
  dst: EvmChain;
  srcRpc: string;
  dstRpc: string;
  sender: Hex;
  senderFrom: "arg" | "peers";
  receiver: Hex;
  pathway: PathwayKey;
  latest: { src: { block: number; ts: number; outboundNonce: number }; dst: { block: number; ts: number } };
  nonceFrom: number;
  nonceTo: number;
  messages: CoreMessage[];
  scanLibs: Hex[];
  configHistory: ConfigPoint[];
  receiveLibrary: { block: number; lib: Hex; isDefault: boolean }[];
  crossCheck: CrossCheckCore | null;
  windowSec: number;
  lookbackSec: number;
  lateSec: number;
  fullWindow: boolean;
  extraWindows: BlockWindow[];
  scannedLogs: number;
  calls: () => { src: number; dst: number };
  /** For post-run checks (presets): outboundNonce at a source block, cached. */
  outbound: (block: number) => Promise<bigint>;
}

// ---------------------------------------------------------------- helpers

export function decodeUln(raw: Hex): UlnConfig {
  const c = decodeFunctionResult({ abi: ABI, functionName: "getUlnConfig", data: raw });
  return {
    confirmations: Number(c.confirmations),
    requiredDVNCount: c.requiredDVNCount,
    optionalDVNCount: c.optionalDVNCount,
    optionalThreshold: c.optionalDVNThreshold,
    requiredDVNs: c.requiredDVNs.map((a) => a.toLowerCase() as Hex),
    optionalDVNs: c.optionalDVNs.map((a) => a.toLowerCase() as Hex),
  };
}

/** bytes32 peer -> EVM address, or null when it is zero or not a left-padded 20-byte address. */
export function peerToEvmAddress(peer: Hex): Hex | null {
  const h = peer.toLowerCase();
  if (!/^0x[0-9a-f]{64}$/.test(h)) return null;
  if (!/^0x0{24}/.test(h) || /^0x0{64}$/.test(h)) return null;
  return ("0x" + h.slice(26)) as Hex;
}

export const logKey = (tx: string, logIndex: number) => `${tx.toLowerCase()}:${logIndex}`;

/** "+2h", "-30m..+2h" */
export function windowLabel(nonce: number, windowSec: number, lookbackSec: number): string {
  const d = (s: number) => (s % 3600 === 0 ? `${s / 3600}h` : s % 60 === 0 ? `${s / 60}m` : `${s}s`);
  return lookbackSec > 0 ? `nonce ${nonce} send -${d(lookbackSec)}..+${d(windowSec)}` : `nonce ${nonce} send +${d(windowSec)}`;
}

const sameConfig = (a: UlnConfig, b: UlnConfig) =>
  a.confirmations === b.confirmations &&
  a.optionalThreshold === b.optionalThreshold &&
  a.requiredDVNs.join() === b.requiredDVNs.join() &&
  a.optionalDVNs.join() === b.optionalDVNs.join();

// ---------------------------------------------------------------- main

export async function collectPathway(o: CollectOptions): Promise<CoreResult> {
  const { log } = o;
  const src = new RpcClient(o.src.key, o.srcRpc);
  const dst = new RpcClient(o.dst.key, o.dstRpc);
  // chunk size for destination log scans: 100 blocks on free public RPCs, 1,000 on Nodit
  const SPAN = dst.logSpan;
  const srcEid = o.src.eid;
  const dstEid = o.dst.eid;

  const dstLatest = await dst.blockNumber();
  const srcLatest = await src.blockNumber();
  const dstLatestTs = await dst.blockTimestamp(dstLatest);
  const srcLatestTs = await src.blockTimestamp(srcLatest);
  log(`latest: ${o.dst.key} ${dstLatest} (${isoUtc(dstLatestTs)}), ${o.src.key} ${srcLatest} (${isoUtc(srcLatestTs)})`);

  // ---- sender
  let sender: Hex;
  let senderFrom: "arg" | "peers";
  if (o.sender) {
    sender = o.sender.toLowerCase() as Hex;
    senderFrom = "arg";
  } else {
    const data = encodeFunctionData({ abi: ABI, functionName: "peers", args: [srcEid] });
    let raw: Hex;
    try {
      raw = await dst.call(o.receiver, data, dstLatest, 2);
    } catch (e) {
      throw new Error(`cannot read ${o.receiver}.peers(${srcEid}) on ${o.dst.key}; pass --sender (${e instanceof Error ? e.message : e})`);
    }
    if (raw === "0x") throw new Error(`no contract code at ${o.receiver} on ${o.dst.key}; check --receiver`);
    const peer = decodeFunctionResult({ abi: ABI, functionName: "peers", data: raw }) as Hex;
    const a = peerToEvmAddress(peer);
    if (!a) {
      throw new Error(
        /^0x0*$/.test(peer)
          ? `${o.receiver}.peers(${srcEid}) is zero on ${o.dst.key} at block ${dstLatest} (no peer set now); pass --sender`
          : `${o.receiver}.peers(${srcEid}) = ${peer} is not an EVM address; pass --sender`,
      );
    }
    sender = a;
    senderFrom = "peers";
    log(`sender from ${o.receiver}.peers(${srcEid}) on ${o.dst.key}: ${sender}`);
  }
  const receiver = o.receiver.toLowerCase() as Hex;
  const pathway: PathwayKey = { srcEid, sender: addressToBytes32(sender), dstEid, receiver: addressToBytes32(receiver) };

  // ---- outboundNonce on the source endpoint, cached per block
  const outboundCache = new Map<number, bigint>();
  const outboundData = encodeFunctionData({ abi: ABI, functionName: "outboundNonce", args: [sender, dstEid, pathway.receiver] });
  async function outbound(block: number): Promise<bigint> {
    const c = outboundCache.get(block);
    if (c !== undefined) return c;
    const raw = await src.call(o.src.endpointV2, outboundData, block);
    // "0x" = endpoint had no code yet at that block
    const v = raw === "0x" ? 0n : decodeFunctionResult({ abi: ABI, functionName: "outboundNonce", data: raw });
    outboundCache.set(block, v);
    return v;
  }

  // ---- receive library and ULN config on the destination, cached per block
  const libCache = new Map<number, { lib: Hex; isDefault: boolean }>();
  const recvLibData = encodeFunctionData({ abi: ABI, functionName: "getReceiveLibrary", args: [receiver, srcEid] });
  async function receiveLibAt(block: number): Promise<{ lib: Hex; isDefault: boolean }> {
    const c = libCache.get(block);
    if (c) return c;
    const raw = await dst.call(o.dst.endpointV2, recvLibData, block);
    if (raw === "0x") throw new Error(`${o.dst.key} EndpointV2 had no code at block ${block}`);
    const [lib, isDefault] = decodeFunctionResult({ abi: ABI, functionName: "getReceiveLibrary", data: raw });
    const v = { lib: lib.toLowerCase() as Hex, isDefault };
    libCache.set(block, v);
    return v;
  }
  const ulnCache = new Map<string, UlnConfig>();
  const ulnData = encodeFunctionData({ abi: ABI, functionName: "getUlnConfig", args: [receiver, srcEid] });
  async function ulnConfigAt(lib: Hex, block: number): Promise<UlnConfig> {
    const k = `${lib}:${block}`;
    const c = ulnCache.get(k);
    if (c) return c;
    const raw = await dst.call(lib, ulnData, block);
    if (raw === "0x") throw new Error(`getUlnConfig returned no data at ${block} (library ${lib})`);
    const v = decodeUln(raw);
    ulnCache.set(k, v);
    return v;
  }
  async function libAt(block: number): Promise<{ lib: Hex; isDefault: boolean | null }> {
    return o.fixedReceiveLib ? { lib: o.fixedReceiveLib, isDefault: null } : receiveLibAt(block);
  }

  const dvnName = (a: string) => dvnEntry(o.registry, dstEid, a)?.name ?? null;

  // ======================================================= 1. source side
  const nonceNow = await outbound(srcLatest);
  log(`outboundNonce at ${o.src.key} latest = ${nonceNow}`);
  const sel = selectNonces(o.nonces, Number(nonceNow));
  log(`nonces ${sel.from}-${sel.to}${sel.unsent.length ? ` (${sel.unsent.length} not sent yet)` : ""}`);
  const messages: CoreMessage[] = [];
  let lo = 0;
  for (let n = sel.from; n <= sel.to; n++) {
    const nb = BigInt(n);
    const base = { configError: null, searchWindows: [], verifications: [], classification: null, windowOpen: false };
    if (nonceNow < nb) {
      messages.push({ nonce: n, guid: null, src: null, config: null, ...base });
      continue;
    }
    let block: number;
    // block 0 is never read: no endpoint exists at genesis, and some chains (Arbitrum) reject state calls there
    if (lo > 0 && (await outbound(lo)) >= nb) {
      block = lo; // same block as the previous nonce
    } else {
      let l = lo;
      let h = srcLatest;
      while (h - l > 1) {
        const mid = l + Math.floor((h - l) / 2);
        if ((await outbound(mid)) >= nb) h = mid;
        else l = mid;
      }
      block = h;
    }
    lo = block;

    const logs = await src.getLogs(o.src.endpointV2, PACKET_SENT_TOPIC0, block, block);
    const hits = logs
      .map((l) => ({ l, sent: decodePacketSentData(l.data) }))
      .map((x) => ({ ...x, pkt: decodePacket(x.sent.encodedPayload) }))
      .filter((x) => headerOnPathway(x.pkt.fields, pathway) && x.pkt.fields.nonce === nb);
    if (hits.length !== 1) {
      throw new Error(`nonce ${n}: expected 1 PacketSent in ${o.src.key} block ${block}, found ${hits.length}`);
    }
    const h = hits[0];
    const ts = h.l.blockTimestamp ? Number(BigInt(h.l.blockTimestamp)) : await src.blockTimestamp(block);
    messages.push({
      nonce: n,
      guid: h.pkt.guid,
      src: {
        block,
        ts,
        time: isoUtc(ts),
        tx: h.l.transactionHash.toLowerCase() as Hex,
        logIndex: Number(BigInt(h.l.logIndex)),
        payloadHash: h.pkt.payloadHash,
        sendLibrary: h.sent.sendLibrary,
      },
      config: null,
      ...base,
    });
    log(`nonce ${n}: ${o.src.key} block ${block} ${isoUtc(ts)} payloadHash ${h.pkt.payloadHash.slice(0, 12)}…`);
  }

  // ======================================================= 2. destination: windows and config in effect
  const windows: { label: string; fromBlock: number; toBlock: number; nonce?: number }[] = [];
  for (const m of messages) {
    if (!m.src) continue;
    const t = m.src.ts;
    const atSend = Math.min(await dst.blockAtOrAfter(t, dstLatest), dstLatest);
    const fromBlock = o.lookbackSec > 0 ? Math.min(await dst.blockAtOrAfter(t - o.lookbackSec, dstLatest), atSend) : atSend;
    const toBlock = Math.max(fromBlock, await dst.blockAtOrBefore(Math.min(t + o.windowSec, dstLatestTs), dstLatest));
    const cutAtHead = t + o.windowSec > dstLatestTs;
    m.windowOpen = cutAtHead;
    const w = { label: windowLabel(m.nonce, o.windowSec, o.lookbackSec), fromBlock, toBlock, nonce: m.nonce };
    windows.push(w);
    m.searchWindows.push({ label: w.label, fromBlock, toBlock, scannedToBlock: toBlock, cutAtHead });
    // config in force when the message was sent: first destination block at or after the send
    const { lib, isDefault } = await libAt(atSend);
    try {
      const cfg = await ulnConfigAt(lib, atSend);
      m.config = { dstBlock: atSend, dstTime: isoUtc(await dst.blockTimestamp(atSend)), ...cfg, receiveLibrary: lib, isDefaultLibrary: isDefault };
    } catch (e) {
      m.configError = `getUlnConfig on ${lib} at ${atSend}: ${e instanceof Error ? e.message : String(e)}`;
      log(`nonce ${m.nonce}: ${m.configError}`);
    }
  }
  for (const w of o.extraWindows) {
    windows.push({ ...w });
    for (const m of messages) m.searchWindows.push({ ...w, scannedToBlock: w.toBlock, cutAtHead: false });
  }

  const scanLibs: Hex[] = o.fixedReceiveLib
    ? [o.fixedReceiveLib]
    : [...new Set(messages.flatMap((m) => (m.config ? [m.config.receiveLibrary] : [])))];
  if (!scanLibs.length) scanLibs.push(o.dst.receiveUln302);
  for (const lib of scanLibs) {
    if (lib !== o.dst.receiveUln302) log(`note: receive library ${lib} is not the registry ReceiveUln302 ${o.dst.receiveUln302}`);
  }

  // ======================================================= 3. destination: PayloadVerified
  const chunkCache = new Map<string, RpcLog[]>();
  async function chunkLogs(lib: Hex, c: number): Promise<RpcLog[]> {
    const k = `${lib}:${c}`;
    let chunk = chunkCache.get(k);
    if (!chunk) {
      chunk = await dst.getLogs(lib, PAYLOAD_VERIFIED_TOPIC0, c, Math.min(c + SPAN - 1, dstLatest));
      chunkCache.set(k, chunk);
    }
    return chunk;
  }
  async function payloadVerified(lib: Hex, fromBlock: number, toBlock: number): Promise<RpcLog[]> {
    const out: RpcLog[] = [];
    for (let c = Math.floor(fromBlock / SPAN) * SPAN; c <= toBlock; c += SPAN) {
      for (const l of await chunkLogs(lib, c)) {
        const b = Number(BigInt(l.blockNumber));
        if (b >= fromBlock && b <= toBlock && !l.removed) out.push(l);
      }
    }
    return out;
  }

  const found = new Map<string, { l: RpcLog; lib: Hex; foundIn: Set<string> }>();
  let scanned = 0;
  function take(lib: Hex, logs: RpcLog[], label: string) {
    scanned += logs.length;
    for (const l of logs) {
      try {
        const f = decodeHeader(decodePayloadVerifiedData(l.data).header);
        if (!headerOnPathway(f, pathway)) continue;
        if (f.nonce < BigInt(sel.from) || f.nonce > BigInt(sel.to)) continue;
      } catch {
        continue;
      }
      const k = logKey(l.transactionHash, Number(BigInt(l.logIndex)));
      const e = found.get(k) ?? { l, lib, foundIn: new Set<string>() };
      e.foundIn.add(label);
      found.set(k, e);
    }
  }
  /** Every DVN listed for m has a PayloadVerified with the real payloadHash at or after the send. */
  function allListedVerified(m: CoreMessage): boolean {
    if (!m.config || !m.src) return false;
    const listed = [...m.config.requiredDVNs, ...m.config.optionalDVNs];
    const ok = new Set<string>();
    for (const { l } of found.values()) {
      if (Number(BigInt(l.blockNumber)) < m.config.dstBlock) continue;
      const pv = decodePayloadVerifiedData(l.data);
      if (decodeHeader(pv.header).nonce !== BigInt(m.nonce) || pv.proofHash !== m.src.payloadHash) continue;
      ok.add(pv.dvn);
    }
    return listed.every((d) => ok.has(d));
  }

  const byNonce = new Map(messages.map((m) => [m.nonce, m]));
  for (const w of windows) {
    const m = w.nonce !== undefined ? byNonce.get(w.nonce)! : null;
    let count = 0;
    if (o.fullWindow || !m) {
      for (const lib of scanLibs) {
        const logs = await payloadVerified(lib, w.fromBlock, w.toBlock);
        count += logs.length;
        take(lib, logs, w.label);
      }
    } else {
      // chunk by chunk; stop once every listed DVN has verified the real packet
      let c = Math.floor(w.fromBlock / SPAN) * SPAN;
      for (; c <= w.toBlock; c += SPAN) {
        const end = Math.min(c + SPAN - 1, w.toBlock);
        for (const lib of scanLibs) {
          const logs = await payloadVerified(lib, Math.max(c, w.fromBlock), end);
          count += logs.length;
          take(lib, logs, w.label);
        }
        if (allListedVerified(m)) {
          const sw = m.searchWindows.find((s) => s.label === w.label)!;
          sw.scannedToBlock = end;
          break;
        }
      }
    }
    const sw = m?.searchWindows.find((s) => s.label === w.label);
    const stopped = sw && sw.scannedToBlock < sw.toBlock ? ` (stopped at ${sw.scannedToBlock}: every listed DVN verified)` : "";
    log(`window ${w.label} [${w.fromBlock}-${w.toBlock}]: ${count} PayloadVerified logs${stopped}`);
  }
  log(`pathway PayloadVerified logs for nonces ${sel.from}-${sel.to}: ${found.size} (scanned ${scanned} incl. overlaps)`);

  // ======================================================= 4. classify
  for (const { l, lib, foundIn } of found.values()) {
    const pv = decodePayloadVerifiedData(l.data);
    const f = decodeHeader(pv.header);
    const nonce = Number(f.nonce);
    const m = byNonce.get(nonce)!;
    const block = Number(BigInt(l.blockNumber));
    const ts = l.blockTimestamp ? Number(BigInt(l.blockTimestamp)) : await dst.blockTimestamp(block);
    const srcBlock = await src.blockAtOrBefore(ts, srcLatest);
    const srcTs = await src.blockTimestamp(srcBlock);
    const ob = await outbound(srcBlock);
    const classification = classifyVerification({
      nonce: f.nonce,
      outboundNonceAtVerification: ob,
      sourcePayloadHash: m.src?.payloadHash ?? null,
      verifiedPayloadHash: pv.proofHash,
    });
    const normal = classification === "normal" && m.src !== null;
    m.verifications.push({
      dvn: pv.dvn,
      name: dvnName(pv.dvn),
      block,
      ts,
      time: isoUtc(ts),
      tx: l.transactionHash.toLowerCase() as Hex,
      logIndex: Number(BigInt(l.logIndex)),
      lib,
      payloadHash: pv.proofHash,
      confirmations: Number(pv.confirmations),
      classification,
      latencySec: normal ? ts - m.src!.ts : null,
      latencySrcBlocks: normal ? srcBlock - m.src!.block : null,
      sourceCheck: { srcBlock, srcTime: isoUtc(srcTs), outboundNonce: Number(ob) },
      foundIn: [...foundIn].sort(),
    });
  }
  for (const m of messages) {
    m.verifications.sort((a, b) => a.block - b.block || a.logIndex - b.logIndex);
    m.classification = worstClassification(m.verifications.map((v) => v.classification));
    for (const v of m.verifications) {
      if (v.classification !== "normal") {
        log(`nonce ${m.nonce}: ${v.classification} by ${v.dvn} tx ${v.tx} block ${v.block} (outboundNonce ${v.sourceCheck.outboundNonce} at ${o.src.key} ${v.sourceCheck.srcBlock})`);
      }
    }
  }

  // ======================================================= 5. config history and receive library
  const configHistory: ConfigPoint[] = [];
  async function configPoint(label: string, block: number): Promise<ConfigPoint> {
    const { lib, isDefault } = await libAt(block);
    const cfg = await ulnConfigAt(lib, block);
    return { label, block, time: isoUtc(await dst.blockTimestamp(block)), ...cfg, receiveLibrary: lib, isDefaultLibrary: isDefault };
  }
  if (o.configPoints) {
    for (const p of o.configPoints) {
      configHistory.push(await configPoint(p.label, p.block === "latest" ? dstLatest : p.block));
    }
  } else {
    let prev: (UlnConfig & { receiveLibrary: Hex }) | null = null;
    for (const m of messages) {
      if (!m.config) continue;
      if (!prev || !sameConfig(prev, m.config) || prev.receiveLibrary !== m.config.receiveLibrary) {
        configHistory.push(await configPoint(`nonce ${m.nonce}`, m.config.dstBlock));
        prev = m.config;
      }
    }
    try {
      configHistory.push(await configPoint("latest", dstLatest));
    } catch (e) {
      log(`config at latest not read: ${e instanceof Error ? e.message : e}`);
    }
  }
  for (const c of configHistory) {
    log(`config ${c.label} @${c.block}: conf ${c.confirmations}, required ${c.requiredDVNs.length}, optional ${c.optionalDVNs.length}/${c.optionalThreshold}`);
  }

  const firstSent = messages.find((m) => m.config);
  const libBlocks = o.receiveLibraryBlocks ?? [...(firstSent ? [firstSent.config!.dstBlock] : []), "latest" as const];
  const receiveLibrary: CoreResult["receiveLibrary"] = [];
  for (const b of libBlocks) {
    const block = b === "latest" ? dstLatest : b;
    const r = await receiveLibAt(block);
    receiveLibrary.push({ block, lib: r.lib, isDefault: r.isDefault });
  }

  // ======================================================= 6. two-source cross-check (optional)
  let crossCheck: CrossCheckCore | null = null;
  if (o.crossCheck) {
    const win = o.crossCheck;
    const address = scanLibs.includes(o.dst.receiveUln302) ? o.dst.receiveUln302 : scanLibs[0];
    const rpcLogs = await payloadVerified(address, win.fromBlock, win.toBlock);
    const onPath = (data: Hex) => {
      try {
        return headerOnPathway(decodeHeader(decodePayloadVerifiedData(data).header), pathway);
      } catch {
        return false;
      }
    };
    const rpcMap = new Map(rpcLogs.map((l) => [logKey(l.transactionHash, Number(BigInt(l.logIndex))), l.data.toLowerCase()]));
    const rpcPath = [...rpcMap.entries()].filter(([, d]) => onPath(d as Hex)).map(([k]) => k).sort();
    const cc: CrossCheckCore = {
      window: win,
      address,
      rpc: { logs: rpcMap.size, pathwayLogs: rpcPath, keys: [...rpcMap.keys()], data: rpcMap },
      etherscan: null,
      agree: null,
      pathwayAgree: null,
      onlyInRpc: [],
      onlyInEtherscan: [],
      dataMismatch: [],
      keyMissing: false,
      error: null,
    };
    const key = loadEtherscanKey();
    if (!key) {
      cc.keyMissing = true;
    } else {
      try {
        const es = new EtherscanClient(key, o.dst.chainId);
        const esLogs = [];
        for (let b = win.fromBlock; b <= win.toBlock; b += MAX_LOG_SPAN) {
          esLogs.push(...(await es.getLogs(address, PAYLOAD_VERIFIED_TOPIC0, b, Math.min(b + MAX_LOG_SPAN - 1, win.toBlock))));
        }
        const esMap = new Map(esLogs.map((l) => [logKey(l.transactionHash, l.logIndex), l.data.toLowerCase()]));
        const esPath = [...esMap.entries()].filter(([, d]) => onPath(d as Hex)).map(([k]) => k).sort();
        cc.onlyInRpc = [...rpcMap.keys()].filter((k) => !esMap.has(k));
        cc.onlyInEtherscan = [...esMap.keys()].filter((k) => !rpcMap.has(k));
        cc.dataMismatch = [...rpcMap.keys()].filter((k) => esMap.has(k) && esMap.get(k) !== rpcMap.get(k));
        cc.agree = cc.onlyInRpc.length === 0 && cc.onlyInEtherscan.length === 0 && cc.dataMismatch.length === 0;
        cc.pathwayAgree = JSON.stringify(rpcPath) === JSON.stringify(esPath);
        cc.etherscan = { logs: esMap.size, pathwayLogs: esPath, calls: es.calls };
        log(`cross-check [${win.fromBlock}-${win.toBlock}]: rpc ${rpcMap.size} logs (pathway ${rpcPath.length}), etherscan ${esMap.size} logs (pathway ${esPath.length}), agree=${cc.agree}`);
      } catch (e) {
        cc.error = (e instanceof Error ? e.message : String(e)).split(key).join("***");
        log(`cross-check failed: ${cc.error}`);
      }
    }
    crossCheck = cc;
  }

  return {
    src: o.src,
    dst: o.dst,
    srcRpc: o.srcRpc,
    dstRpc: o.dstRpc,
    sender,
    senderFrom,
    receiver,
    pathway,
    latest: { src: { block: srcLatest, ts: srcLatestTs, outboundNonce: Number(nonceNow) }, dst: { block: dstLatest, ts: dstLatestTs } },
    nonceFrom: sel.from,
    nonceTo: sel.to,
    messages,
    scanLibs,
    configHistory,
    receiveLibrary,
    crossCheck,
    windowSec: o.windowSec,
    lookbackSec: o.lookbackSec,
    lateSec: o.lateSec,
    fullWindow: o.fullWindow,
    extraWindows: o.extraWindows,
    scannedLogs: scanned,
    calls: () => ({ src: src.calls, dst: dst.calls }),
    outbound,
  };
}
