import { createPublicClient, fallback, http, parseAbi, type Address } from "viem";
import { mainnet } from "viem/chains";

/** Read-only Ethereum client from the browser. Several public RPCs, first that answers wins. */
export const eth = createPublicClient({
  chain: mainnet,
  transport: fallback([
    http("https://eth.drpc.org"),
    http("https://ethereum-rpc.publicnode.com"),
    http("https://cloudflare-eth.com"),
  ]),
});

export const ENDPOINT_V2: Address = "0x1a44076050125825900e736c501f859c50fe728c";
export const RECEIVE_ULN302: Address = "0xc02ab410f0734efa3f14628780e6e695156024c2";

export const ENDPOINT_ABI = parseAbi([
  "function getReceiveLibrary(address receiver, uint32 srcEid) view returns (address lib, bool isDefault)",
]);
export const ULN_ABI = parseAbi([
  "struct UlnConfig { uint64 confirmations; uint8 requiredDVNCount; uint8 optionalDVNCount; uint8 optionalDVNThreshold; address[] requiredDVNs; address[] optionalDVNs; }",
  "function getUlnConfig(address oapp, uint32 remoteEid) view returns (UlnConfig)",
]);

export const SRC_CHAINS = [
  { eid: 30320, name: "Unichain" },
  { eid: 30110, name: "Arbitrum" },
  { eid: 30184, name: "Base" },
  { eid: 30111, name: "Optimism" },
  { eid: 30102, name: "BNB Chain" },
  { eid: 30109, name: "Polygon" },
];

export type ReceiveConfig = {
  block: bigint;
  lib: Address;
  isDefaultLib: boolean;
  confirmations: bigint;
  requiredDVNs: Address[];
  optionalDVNs: Address[];
  optionalThreshold: number;
};

export async function readReceiveConfig(oapp: Address, srcEid: number): Promise<ReceiveConfig> {
  const block = await eth.getBlockNumber();
  const [lib, isDefaultLib] = await eth.readContract({ address: ENDPOINT_V2, abi: ENDPOINT_ABI, functionName: "getReceiveLibrary", args: [oapp, srcEid], blockNumber: block });
  const c = await eth.readContract({ address: lib, abi: ULN_ABI, functionName: "getUlnConfig", args: [oapp, srcEid], blockNumber: block });
  return {
    block, lib, isDefaultLib,
    confirmations: c.confirmations,
    requiredDVNs: [...c.requiredDVNs],
    optionalDVNs: [...c.optionalDVNs],
    optionalThreshold: c.optionalDVNThreshold,
  };
}
