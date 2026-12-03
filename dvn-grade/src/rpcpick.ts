// Picks an RPC that can serve this collector: historical eth_call (archive state) and 100-block eth_getLogs.
// Many public RPCs in the registry can do neither, so each registry candidate is probed once, without retries.

import type { Hex } from "viem";
import { RpcClient, MAX_LOG_SPAN, redactKeys } from "./rpc.js";
import { NODIT_HOSTS } from "./signers.js";
import type { EvmChain } from "./registry.js";

/** EndpointV2.eid() */
const EID_SELECTOR = "0x416ecebf" as Hex;

export interface PickedRpc {
  url: string;
  how: "given" | "probed";
  rejected: { url: string; why: string }[];
}

const brief = (e: unknown) => redactKeys((e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ")).slice(0, 140);

export async function probeRpc(chain: EvmChain, url: string): Promise<string | null> {
  const c = new RpcClient(chain.key, url, 100, 0);
  try {
    const latest = await c.blockNumber(0);
    // the nonce search reads state at latest / 2 first, so the RPC must serve state that old
    const old = Math.max(1, Math.floor(latest / 2));
    await c.call(chain.endpointV2, EID_SELECTOR, old, 0);
    const to = Math.max(0, latest - 10);
    await c.getLogs(chain.endpointV2, "0x0000000000000000000000000000000000000000000000000000000000000000" as Hex, Math.max(0, to - c.logSpan + 1), to, 0);
    return null;
  } catch (e) {
    return brief(e);
  }
}

/** Nodit RPC URL for a chain, or null when no key is set or Nodit does not serve the chain. */
export function noditUrl(chain: EvmChain, key: string | null): string | null {
  const host = NODIT_HOSTS[chain.chainId];
  return key && host ? `https://${host}.nodit.io/${key}` : null;
}

/**
 * Given URLs are used as is (first one). Otherwise Nodit first when a key is set (archive state and
 * 1,000-block logs), then the first registry RPC that passes the probe.
 */
export async function pickRpc(chain: EvmChain, given: string[], flag: string, log: (s: string) => void, noditKey: string | null = null): Promise<PickedRpc> {
  if (given.length) return { url: given[0], how: "given", rejected: [] };
  const rejected: PickedRpc["rejected"] = [];
  const nodit = noditUrl(chain, noditKey);
  for (const url of nodit ? [nodit, ...chain.rpcs] : chain.rpcs) {
    const why = await probeRpc(chain, url);
    const shown = redactKeys(url);
    if (why === null) {
      log(`${chain.key}: RPC ${shown} (archive eth_call + ${new RpcClient(chain.key, url).logSpan}-block getLogs ok)`);
      return { url, how: "probed", rejected };
    }
    log(`${chain.key}: RPC ${shown} skipped: ${why}`);
    rejected.push({ url: shown, why });
  }
  throw new Error(
    `${chain.key}: none of the ${chain.rpcs.length} registry RPCs serves both historical eth_call and ${MAX_LOG_SPAN}-block eth_getLogs; ` +
      `pass an archive RPC with ${flag} or set NODIT_API_KEY`,
  );
}
