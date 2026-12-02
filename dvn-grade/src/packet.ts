// LayerZero V2 PacketV1Codec and the two events the Kelp collector reads.
// Layout (protocol/contracts/messagelib/libs/PacketV1Codec.sol):
//   0  1  version (=1)
//   1  8  nonce (uint64)
//   9  4  srcEid (uint32)
//  13 32  sender (bytes32)
//  45  4  dstEid (uint32)
//  49 32  receiver (bytes32)
//  81 32  guid
// 113  .. message
// header = [0:81], payload = [81:] = guid ++ message, payloadHash = keccak256(payload).

import { decodeAbiParameters, encodePacked, keccak256, pad, type Hex } from "viem";

export const PACKET_SENT_TOPIC0 =
  "0x1ab700d4ced0c005b164c0f789fd09fcbb0156d4c2041b8a3bfbcd961cd1567f" as const;
export const PAYLOAD_VERIFIED_TOPIC0 =
  "0x2cb0eed7538baeae4c6fde038c0fd0384d27de0dd55a228c65847bda6aa1ab56" as const;

export const HEADER_BYTES = 81;

export interface PacketHeader {
  version: number;
  nonce: bigint;
  srcEid: number;
  sender: Hex; // bytes32, lowercase
  dstEid: number;
  receiver: Hex; // bytes32, lowercase
}

export interface DecodedPacket {
  header: Hex;
  fields: PacketHeader;
  guid: Hex;
  message: Hex;
  payloadHash: Hex;
}

function strip(hex: string): string {
  if (!hex.startsWith("0x")) throw new Error("hex must start with 0x");
  return hex.slice(2).toLowerCase();
}

export function decodeHeader(header: Hex): PacketHeader {
  const h = strip(header);
  if (h.length !== HEADER_BYTES * 2) {
    throw new Error(`header must be ${HEADER_BYTES} bytes, got ${h.length / 2}`);
  }
  return {
    version: parseInt(h.slice(0, 2), 16),
    nonce: BigInt("0x" + h.slice(2, 18)),
    srcEid: parseInt(h.slice(18, 26), 16),
    sender: ("0x" + h.slice(26, 90)) as Hex,
    dstEid: parseInt(h.slice(90, 98), 16),
    receiver: ("0x" + h.slice(98, 162)) as Hex,
  };
}

/** Split an encoded packet (PacketSent.encodedPayload) into header, guid, message and payloadHash. */
export function decodePacket(encoded: Hex): DecodedPacket {
  const h = strip(encoded);
  if (h.length < (HEADER_BYTES + 32) * 2) {
    throw new Error(`packet too short: ${h.length / 2} bytes`);
  }
  const header = ("0x" + h.slice(0, HEADER_BYTES * 2)) as Hex;
  const payload = ("0x" + h.slice(HEADER_BYTES * 2)) as Hex;
  const guid = ("0x" + h.slice(HEADER_BYTES * 2, (HEADER_BYTES + 32) * 2)) as Hex;
  const message = ("0x" + h.slice((HEADER_BYTES + 32) * 2)) as Hex;
  return { header, fields: decodeHeader(header), guid, message, payloadHash: keccak256(payload) };
}

/** payloadHash = keccak256(guid ++ message). */
export function payloadHashOf(guid: Hex, message: Hex): Hex {
  return keccak256(("0x" + strip(guid) + strip(message)) as Hex);
}

/** GUID.generate: keccak256(abi.encodePacked(nonce, srcEid, sender, dstEid, receiver)). */
export function computeGuid(f: Omit<PacketHeader, "version">): Hex {
  return keccak256(
    encodePacked(
      ["uint64", "uint32", "bytes32", "uint32", "bytes32"],
      [f.nonce, f.srcEid, f.sender, f.dstEid, f.receiver],
    ),
  );
}

export function addressToBytes32(addr: Hex): Hex {
  return pad(addr.toLowerCase() as Hex, { size: 32 });
}

/** PacketSent(bytes encodedPayload, bytes options, address sendLibrary); no indexed params. */
export function decodePacketSentData(data: Hex): { encodedPayload: Hex; options: Hex; sendLibrary: Hex } {
  const [encodedPayload, options, sendLibrary] = decodeAbiParameters(
    [{ type: "bytes" }, { type: "bytes" }, { type: "address" }],
    data,
  );
  return { encodedPayload, options, sendLibrary: sendLibrary.toLowerCase() as Hex };
}

/** PayloadVerified(address dvn, bytes header, uint256 confirmations, bytes32 proofHash); no indexed params. */
export function decodePayloadVerifiedData(data: Hex): {
  dvn: Hex;
  header: Hex;
  confirmations: bigint;
  proofHash: Hex;
} {
  const [dvn, header, confirmations, proofHash] = decodeAbiParameters(
    [{ type: "address" }, { type: "bytes" }, { type: "uint256" }, { type: "bytes32" }],
    data,
  );
  return { dvn: dvn.toLowerCase() as Hex, header, confirmations, proofHash: proofHash.toLowerCase() as Hex };
}

export interface PathwayKey {
  srcEid: number;
  sender: Hex; // bytes32
  dstEid: number;
  receiver: Hex; // bytes32
}

/** Full header match against the pathway (version, srcEid, sender, dstEid, receiver). Nonce is checked by the caller. */
export function headerOnPathway(f: PacketHeader, p: PathwayKey): boolean {
  return (
    f.version === 1 &&
    f.srcEid === p.srcEid &&
    f.sender.toLowerCase() === p.sender.toLowerCase() &&
    f.dstEid === p.dstEid &&
    f.receiver.toLowerCase() === p.receiver.toLowerCase()
  );
}
