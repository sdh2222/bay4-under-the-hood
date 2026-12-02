/**
 * Reads one OApp's LayerZero V2 setup on its home chain and on every chain it has a peer on.
 * Read-only: eth_call and eth_getCode through public RPCs. Nothing here signs or sends.
 */

import { ADMIN_ABI, DVN_ABI, ENDPOINT_ABI, OAPP_ABI, ULN_ABI, pool, type Call, type ChainReader, type Result } from "./chain.js";
import {
  ZERO,
  adminFindings,
  codeKind,
  directionFindings,
  fieldSources,
  isZeroPeer,
  peerToAddress,
  worst,
  SEVERITY_ORDER,
  type AdminKind,
  type Dvn,
  type Finding,
  type LibKind,
  type RawUln,
  type Severity,
  type Side,
} from "./findings.js";
import { chainByEid, dvnEntry, type Address, type ChainInfo, type OAppNames, type Registry } from "./registry.js";

export type Direction = { send: Side | null; receive: Side | null; findings: Finding[] };

export type RemoteStatus = "ok" | "skipped" | "no_peer" | "non_evm" | "no_rpc" | "failed" | "bad_peer" | "unknown_eid";

export type PathwayReport = {
  remote: { eid: number; key: string; name: string; type: string };
  peer: `0x${string}`;
  peerAddress: Address | null;
  peerName: string | null;
  remoteStatus: RemoteStatus;
  remoteNote: string | null;
  /** Does the remote peer point back at this OApp? null when not read. */
  linksBack: boolean | null;
  /** remote -> home: messages arriving at this OApp. */
  inbound: Direction;
  /** home -> remote: messages this OApp sends. */
  outbound: Direction;
  findings: Finding[];
  worst: Severity | null;
};

export type OAppReport = {
  checkedAt: string;
  registryDate: string;
  home: { eid: number; key: string; name: string };
  oapp: Address;
  name: string | null;
  block: string | null;
  isContract: boolean | null;
  isOApp: boolean;
  endpoint: Address | null;
  owner: AdminKind | null;
  delegate: AdminKind | null;
  findings: Finding[];
  pathways: PathwayReport[];
  counts: Record<Severity, number>;
};

export type CheckOptions = {
  registry: Registry;
  oappNames?: OAppNames | null;
  home: number;
  oapp: Address;
  readerFor: (chain: ChainInfo) => ChainReader | null;
  /** Check only these remote eids instead of scanning peers(). */
  only?: number[];
  concurrency?: number;
  /** Don't read the remote chains; the string says why (e.g. a past-block check). */
  skipRemote?: string;
  /** Give up on one remote chain after this long (its RPCs may hang). */
  remoteTimeoutMs?: number;
  onStage?: (stage: string) => void;
  onPathway?: (p: PathwayReport, done: number, total: number) => void;
};

const lc = (a: string) => a.toLowerCase() as Address;
const val = <T>(r: Result | undefined): T | null => (r && r.ok ? (r.value as T) : null);

export const STAGE = {
  home: "Reading home chain",
  peers: "Scanning peers",
  config: "Reading home config",
  remote: "Reading remote chains",
} as const;

/** Reads send and receive configs of `oapp` on `chain` toward each eid, in three batched rounds. */
async function readSides(
  reg: Registry,
  reader: ChainReader,
  chain: ChainInfo,
  oapp: Address,
  eids: number[],
): Promise<Map<number, { send: Side; receive: Side }>> {
  const endpoint = chain.endpointV2!;
  // round 1: which libraries
  const r1 = await reader.read(
    eids.flatMap((eid) => [
      { address: endpoint, abi: ENDPOINT_ABI, functionName: "getSendLibrary", args: [oapp, eid] },
      { address: endpoint, abi: ENDPOINT_ABI, functionName: "isDefaultSendLibrary", args: [oapp, eid] },
      { address: endpoint, abi: ENDPOINT_ABI, functionName: "getReceiveLibrary", args: [oapp, eid] },
    ] as Call[]),
  );
  type Lib = { lib: Address | null; isDefault: boolean | null; kind: LibKind | null; error: string | null };
  const kindOf = (lib: Address | null, uln: Address | null): LibKind | null =>
    !lib ? null : lib === chain.blockedMessageLib ? "blocked" : lib === uln ? "uln302" : "other";
  const libs = eids.map((_, i) => {
    const sl = r1[i * 3], sd = r1[i * 3 + 1], rl = r1[i * 3 + 2];
    const sendLib = sl.ok ? lc(sl.value as string) : null;
    const recv = rl.ok ? (rl.value as [string, boolean]) : null;
    const send: Lib = { lib: sendLib, isDefault: val<boolean>(sd), kind: kindOf(sendLib, chain.sendUln302), error: sl.ok ? null : sl.error };
    const receive: Lib = {
      lib: recv ? lc(recv[0]) : null,
      isDefault: recv ? recv[1] : null,
      kind: recv ? kindOf(lc(recv[0]), chain.receiveUln302) : null,
      error: rl.ok ? null : rl.error,
    };
    return { send, receive };
  });

  // round 2: effective config and the app's own config, on the library the endpoint returned
  const calls: Call[] = [];
  const at: { eid: number; dir: "send" | "receive"; i: number }[] = [];
  eids.forEach((eid, k) => {
    for (const dir of ["send", "receive"] as const) {
      const l = libs[k][dir];
      if (!l.lib || l.kind === "blocked" || l.lib === ZERO) continue;
      at.push({ eid, dir, i: calls.length });
      calls.push({ address: l.lib, abi: ULN_ABI, functionName: "getUlnConfig", args: [oapp, eid] });
      calls.push({ address: l.lib, abi: ULN_ABI, functionName: "getAppUlnConfig", args: [oapp, eid] });
    }
  });
  const r2 = await reader.read(calls);
  const cfg = new Map<string, { eff: Result; app: Result }>();
  for (const a of at) cfg.set(`${a.eid}:${a.dir}`, { eff: r2[a.i], app: r2[a.i + 1] });

  // round 3: each DVN contract's own signing quorum
  const dvnAddrs = new Set<Address>();
  for (const { eff } of cfg.values()) {
    const c = val<RawUln>(eff);
    if (c) [...c.requiredDVNs, ...c.optionalDVNs].forEach((d) => dvnAddrs.add(lc(d)));
  }
  const dvnList = [...dvnAddrs];
  const r3 = await reader.read(
    dvnList.flatMap((d) => [
      { address: d, abi: DVN_ABI, functionName: "quorum" },
      { address: d, abi: DVN_ABI, functionName: "signerSize" },
    ] as Call[]),
  );
  const dvnInfo = new Map<Address, { quorum: number | null; signers: number | null }>();
  dvnList.forEach((d, i) => {
    const q = val<bigint>(r3[i * 2]), s = val<bigint>(r3[i * 2 + 1]);
    dvnInfo.set(d, { quorum: q === null ? null : Number(q), signers: s === null ? null : Number(s) });
  });
  const toDvn = (address: string): Dvn => {
    const a = lc(address);
    const e = dvnEntry(reg, chain.eid, a);
    return {
      address: a,
      name: a === chain.deadDVN ? "Dead DVN" : (e?.name ?? null),
      id: e?.id ?? null,
      deprecated: !!e?.deprecated,
      dead: a === chain.deadDVN,
      quorum: dvnInfo.get(a)?.quorum ?? null,
      signers: dvnInfo.get(a)?.signers ?? null,
      grade: e ? (reg.grades[e.id] ?? null) : null,
    };
  };

  const out = new Map<number, { send: Side; receive: Side }>();
  eids.forEach((eid, k) => {
    const side = (dir: "send" | "receive"): Side => {
      const l = libs[k][dir];
      const base: Side = {
        chainEid: chain.eid,
        lib: l.lib,
        libKind: l.kind,
        libDefault: l.isDefault,
        confirmations: null,
        required: [],
        optional: [],
        threshold: 0,
        source: null,
        error: null,
      };
      if (l.error) return { ...base, error: `library unreadable (${l.error})` };
      if (l.kind === "blocked") return base;
      const c = cfg.get(`${eid}:${dir}`);
      const eff = c ? val<RawUln>(c.eff) : null;
      if (!eff) return { ...base, error: `no valid config, or read failed${c && !c.eff.ok ? ` (${c.eff.error})` : ""}` };
      const app = c ? val<RawUln>(c.app) : null;
      return {
        ...base,
        confirmations: Number(eff.confirmations),
        required: eff.requiredDVNs.map(toDvn),
        optional: eff.optionalDVNs.map(toDvn),
        threshold: eff.optionalDVNThreshold,
        source: app ? fieldSources(app) : null,
      };
    };
    out.set(eid, { send: side("send"), receive: side("receive") });
  });
  return out;
}

async function readAdmin(reader: ChainReader, address: Address | null): Promise<AdminKind | null> {
  if (!address) return null;
  if (address === ZERO) return { address, kind: "zero" };
  const code = await reader.code(address);
  if (!code.ok) return { address, kind: "unread", error: code.error };
  const k = codeKind(code.value);
  if (k !== "contract") return { address, kind: k };
  const [th, owners, delay, th2, signers] = await reader.read([
    { address, abi: ADMIN_ABI, functionName: "getThreshold" },
    { address, abi: ADMIN_ABI, functionName: "getOwners" },
    { address, abi: ADMIN_ABI, functionName: "getMinDelay" },
    { address, abi: ADMIN_ABI, functionName: "threshold" },
    { address, abi: ADMIN_ABI, functionName: "getSigners" },
  ]);
  if (th.ok && owners.ok)
    return { address, kind: "multisig", flavor: "Safe", threshold: Number(th.value), owners: (owners.value as unknown[]).length };
  if (th2.ok && signers.ok)
    return { address, kind: "multisig", flavor: "OneSig", threshold: Number(th2.value), owners: (signers.value as unknown[]).length };
  if (delay.ok) return { address, kind: "timelock", delaySec: Number(delay.value) };
  return { address, kind: "contract" };
}

function countBy(fs: Finding[]): Record<Severity, number> {
  const c = Object.fromEntries(SEVERITY_ORDER.map((s) => [s, 0])) as Record<Severity, number>;
  for (const f of fs) c[f.severity]++;
  return c;
}

export async function checkOApp(opts: CheckOptions): Promise<OAppReport> {
  const { registry: reg } = opts;
  const oapp = lc(opts.oapp);
  const home = chainByEid(reg, opts.home);
  if (!home) throw new Error(`eid ${opts.home} is not in the registry`);
  if (home.type !== "evm" || !home.endpointV2) throw new Error(`${home.name} is not an EVM chain`);
  const reader = opts.readerFor(home);
  if (!reader) throw new Error(`No RPC for ${home.name}; pass --rpc ${home.eid}=URL`);
  const nameOf = (eid: number, a: string | null) => (a ? (opts.oappNames?.[String(eid)]?.[a.toLowerCase()] ?? null) : null);

  const report: OAppReport = {
    checkedAt: new Date().toISOString(),
    registryDate: reg.generatedAt,
    home: { eid: home.eid, key: home.key, name: home.name },
    oapp,
    name: nameOf(home.eid, oapp),
    block: null,
    isContract: null,
    isOApp: false,
    endpoint: null,
    owner: null,
    delegate: null,
    findings: [],
    pathways: [],
    counts: countBy([]),
  };

  opts.onStage?.(STAGE.home);
  const [block, code] = await Promise.all([reader.blockNumber(), reader.code(oapp)]);
  report.block = block === null ? null : block.toString();
  if (!code.ok) throw new Error(`${home.name} RPC not responding: ${code.error}`);
  report.isContract = codeKind(code.value) === "contract";
  if (!report.isContract) {
    report.findings.push({ severity: "info", code: "not_contract", text: `${oapp} has no contract code on ${home.name}` });
    report.counts = countBy(report.findings);
    return report;
  }

  // peers(eid) over every mainnet eid, EVM or not, so a Solana or Aptos peer still shows up.
  opts.onStage?.(STAGE.peers);
  const candidates = (opts.only?.length ? opts.only : reg.chains.map((c) => c.eid)).filter((e) => e !== home.eid);
  const head = await reader.read([
    { address: oapp, abi: OAPP_ABI, functionName: "endpoint" },
    { address: oapp, abi: OAPP_ABI, functionName: "owner" },
    { address: home.endpointV2, abi: ENDPOINT_ABI, functionName: "delegates", args: [oapp] },
    ...candidates.map((eid) => ({ address: oapp, abi: OAPP_ABI, functionName: "peers", args: [eid] }) as Call),
  ]);
  const [epR, ownerR, delegateR, ...peerR] = head;
  report.endpoint = epR.ok ? lc(epR.value as string) : null;
  report.isOApp = peerR.some((r) => r.ok);
  if (report.isOApp) {
    // peers(eid) never reverts on an OApp, so a failure here is the RPC. Try those once more.
    const retry = candidates.flatMap((eid, i) => (peerR[i].ok ? [] : [i]));
    if (retry.length) {
      const again = await reader.read(retry.map((i) => ({ address: oapp, abi: OAPP_ABI, functionName: "peers", args: [candidates[i]] }) as Call));
      retry.forEach((i, k) => (peerR[i] = again[k]));
      const still = retry.filter((i) => !peerR[i].ok);
      if (still.length) {
        report.findings.push({
          severity: "unknown",
          code: "peers_partial",
          text: `peers() failed for ${still.length} eids (RPC error); some pathways may be missing`,
        });
      }
    }
  }
  if (report.endpoint && report.endpoint !== home.endpointV2) {
    report.findings.push({
      severity: "unknown",
      code: "endpoint_mismatch",
      text: `OApp endpoint ${report.endpoint} differs from ${home.name} EndpointV2 ${home.endpointV2}`,
    });
  }
  const [owner, delegate] = await Promise.all([
    readAdmin(reader, ownerR.ok ? lc(ownerR.value as string) : null).then((a) => a ?? (ownerR.ok ? null : ({ address: ZERO, kind: "unread" } as AdminKind))),
    readAdmin(reader, delegateR.ok ? lc(delegateR.value as string) : null),
  ]);
  report.owner = owner;
  report.delegate = delegate;
  report.findings.push(...adminFindings(owner, delegate));

  if (!report.isOApp) {
    report.findings.push({
      severity: "unknown",
      code: "not_oapp",
      text: "peers(eid) not readable; address is not a LayerZero V2 OApp",
    });
    report.counts = countBy(report.findings);
    return report;
  }
  // With --only, a pathway is checked even when its peer is unset: the config can still be read on this side.
  const peers = candidates
    .map((eid, i) => ({ eid, peer: val<`0x${string}`>(peerR[i]) }))
    .filter((p): p is { eid: number; peer: `0x${string}` } => !!p.peer && (!!opts.only?.length || !isZeroPeer(p.peer)));
  if (!peers.length) {
    report.findings.push({ severity: "info", code: "no_peers", text: "No peers set" });
    report.counts = countBy(report.findings);
    return report;
  }

  opts.onStage?.(STAGE.config);
  const homeSides = await readSides(reg, reader, home, oapp, peers.map((p) => p.eid));

  opts.onStage?.(STAGE.remote);
  let done = 0;
  const pathways = await pool(peers, opts.concurrency ?? 4, async ({ eid, peer }): Promise<PathwayReport> => {
    const remote = chainByEid(reg, eid);
    const hs = homeSides.get(eid)!;
    const p: PathwayReport = {
      remote: { eid, key: remote?.key ?? String(eid), name: remote?.name ?? `eid ${eid}`, type: remote?.type ?? "unknown" },
      peer,
      peerAddress: null,
      peerName: null,
      remoteStatus: "ok",
      remoteNote: null,
      linksBack: null,
      inbound: { send: null, receive: hs.receive, findings: [] },
      outbound: { send: hs.send, receive: null, findings: [] },
      findings: [],
      worst: null,
    };
    if (opts.skipRemote) {
      p.remoteStatus = "skipped";
      p.remoteNote = opts.skipRemote;
      p.peerAddress = peerToAddress(peer);
    } else if (isZeroPeer(peer)) {
      p.remoteStatus = "no_peer";
      p.remoteNote = "peer not set; pathway inactive";
    } else if (!remote) {
      p.remoteStatus = "unknown_eid";
      p.remoteNote = "eid not in registry";
    } else if (remote.type !== "evm" || !remote.endpointV2) {
      p.remoteStatus = "non_evm";
      p.remoteNote = "non-EVM chain";
    } else if (!(p.peerAddress = peerToAddress(peer))) {
      p.remoteStatus = "bad_peer";
      p.remoteNote = "peer is not a 20-byte address";
    } else {
      p.peerName = nameOf(eid, p.peerAddress);
      const rr = opts.readerFor(remote);
      if (!rr) {
        p.remoteStatus = "no_rpc";
        p.remoteNote = `no public RPC for ${remote.name}`;
      } else {
        try {
          const deadline = opts.remoteTimeoutMs ?? 45_000;
          let timer: ReturnType<typeof setTimeout> | undefined;
          const [back, sides] = await Promise.race([
            Promise.all([
              rr.read([{ address: p.peerAddress, abi: OAPP_ABI, functionName: "peers", args: [home.eid] }]),
              readSides(reg, rr, remote, p.peerAddress, [home.eid]),
            ]),
            new Promise<never>((_, rej) => (timer = setTimeout(() => rej(new Error(`no response within ${deadline / 1000}s`)), deadline))),
          ]).finally(() => clearTimeout(timer));
          const s = sides.get(home.eid)!;
          const allFailed = !!s.send.error && !!s.receive.error && !back[0].ok;
          if (allFailed) {
            p.remoteStatus = "failed";
            p.remoteNote = s.send.error;
          } else {
            p.inbound.send = s.send;
            p.outbound.receive = s.receive;
            const b = val<string>(back[0]);
            p.linksBack = b === null ? null : peerToAddress(b) === oapp;
          }
        } catch (e) {
          p.remoteStatus = "failed";
          p.remoteNote = e instanceof Error ? e.message.split("\n")[0] : String(e);
        }
      }
    }
    if (p.remoteStatus === "no_peer" || p.remoteStatus === "skipped") {
      p.findings.push({ severity: "info", code: p.remoteStatus, text: `${p.remote.name}: ${p.remoteNote}` });
    } else if (p.remoteStatus !== "ok") {
      p.findings.push({
        severity: p.remoteStatus === "non_evm" ? "info" : "unknown",
        code: `remote_${p.remoteStatus}`,
        text: `${p.remote.name}: remote side not read. Reason: ${p.remoteNote}. Missing: ${home.name}→${p.remote.name} receive config, ${p.remote.name}→${home.name} send config`,
      });
    }
    if (p.linksBack === false) {
      p.findings.push({
        severity: "medium",
        code: "peer_not_linked_back",
        text: `${p.remote.name}: peer does not point back to this OApp (one-way link)`,
      });
    }
    p.inbound.findings = directionFindings(p.inbound.send, p.inbound.receive, p.remote.name, home.name);
    p.outbound.findings = directionFindings(p.outbound.send, p.outbound.receive, home.name, p.remote.name);
    p.worst = worst([...p.findings, ...p.inbound.findings, ...p.outbound.findings]);
    opts.onPathway?.(p, ++done, peers.length);
    return p;
  });

  const rank = (s: Severity | null) => (s === null ? 99 : SEVERITY_ORDER.indexOf(s));
  report.pathways = pathways.sort((a, b) => rank(a.worst) - rank(b.worst) || a.remote.eid - b.remote.eid);
  report.counts = countBy([
    ...report.findings,
    ...report.pathways.flatMap((p) => [...p.findings, ...p.inbound.findings, ...p.outbound.findings]),
  ]);
  return report;
}

/** JSON.stringify replacer for reports (bigints become strings). */
export const jsonReplacer = (_k: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v);
