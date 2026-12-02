import { describe, expect, it } from "vitest";
import {
  addressToBytes32,
  computeGuid,
  decodePacket,
  decodePacketSentData,
  decodePayloadVerifiedData,
  headerOnPathway,
  payloadHashOf,
} from "../src/packet.js";
import { classifyVerification, median, percentileNearestRank, worstClassification } from "../src/classify.js";

// Real PacketSent for Kelp rsETH nonce 308 on Unichain EndpointV2 0x6f47…dd5b.
// Unichain block 45830866, tx 0x28fa5d1cc4ebcd87e8a15336636841e93d94bb9b9f4e5f76469c07ee49d4e4ea, logIndex 0xd.
// Fetched with eth_getLogs from https://unichain.drpc.org on 2026-12-02.
const REAL_308_PACKET_SENT_DATA =
  "0x00000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000000120000000000000000000000000c39161c743d0307eb9bcc9fef03eeb9dc4802de7000000000000000000000000000000000000000000000000000000000000009901000000000000013400007670000000000000000000000000c3eacf0612346366db554c991d7858716db09f580000759500000000000000000000000085d456b2dff1fd8245387c0bfb64dfb700e98ef33f4510d855cf3a805fec59daafae640d290749b7bf1e5450f91b5fb0018b3b4e000000000000000000000000f5445c0e1b54ce6f6be135ccbef3fb0d77c6241b00000000000003e800000000000000000000000000000000000000000000000000000000000000000000000000001600030100110100000000000000000000000000030d4000000000000000000000" as const;

// Forged PayloadVerified for nonce 308 on Ethereum ReceiveUln302 0xc02a…24c2.
// Block 24908275, tx 0xfe575668f895e10f8496fca3bb928fa53bebbea3e1de567d61bcd12d935f0d6f, logIndex 0x178.
const FORGED_308_PAYLOAD_VERIFIED_DATA =
  "0x000000000000000000000000589dedbd617e0cbcb916a9223f4d1300c294236b0000000000000000000000000000000000000000000000000000000000000080000000000000000000000000000000000000000000000000000000000000002af79a27bb975e38a484124e6f31aad957397b6760a15e522241cd4c372663fef4000000000000000000000000000000000000000000000000000000000000005101000000000000013400007670000000000000000000000000c3eacf0612346366db554c991d7858716db09f580000759500000000000000000000000085d456b2dff1fd8245387c0bfb64dfb700e98ef3000000000000000000000000000000" as const;

// Expected values from dvn-grade/research/onchain.md and onchain.json.
const KELP_HEADER_308 =
  "0x01000000000000013400007670000000000000000000000000c3eacf0612346366db554c991d7858716db09f580000759500000000000000000000000085d456b2dff1fd8245387c0bfb64dfb700e98ef3";
const GUID_308 = "0x3f4510d855cf3a805fec59daafae640d290749b7bf1e5450f91b5fb0018b3b4e";
const REAL_308_PAYLOAD_HASH = "0x53f5bc447777a9eb1481e9817a5a2d44d8b944140cda4b62625121e06ab609d7";
const FORGED_308_PAYLOAD_HASH = "0xf79a27bb975e38a484124e6f31aad957397b6760a15e522241cd4c372663fef4";
const FORGED_308_MESSAGE = "0x0000000000000000000000008b1b6c9a6db1304000412dd21ae6a70a82d60d3b0000001b1ff0ed00";

const PATHWAY = {
  srcEid: 30320,
  sender: addressToBytes32("0xc3eacf0612346366db554c991d7858716db09f58"),
  dstEid: 30101,
  receiver: addressToBytes32("0x85d456b2dff1fd8245387c0bfb64dfb700e98ef3"),
};

describe("PacketSent decoder (real nonce 308)", () => {
  const sent = decodePacketSentData(REAL_308_PACKET_SENT_DATA);
  const pkt = decodePacket(sent.encodedPayload);

  it("reads the send library", () => {
    expect(sent.sendLibrary).toBe("0xc39161c743d0307eb9bcc9fef03eeb9dc4802de7");
  });

  it("decodes the header fields", () => {
    expect(pkt.header).toBe(KELP_HEADER_308);
    expect(pkt.fields.version).toBe(1);
    expect(pkt.fields.nonce).toBe(308n);
    expect(pkt.fields.srcEid).toBe(30320);
    expect(pkt.fields.dstEid).toBe(30101);
    expect(pkt.fields.sender).toBe(PATHWAY.sender);
    expect(pkt.fields.receiver).toBe(PATHWAY.receiver);
    expect(headerOnPathway(pkt.fields, PATHWAY)).toBe(true);
  });

  it("splits guid and computes payloadHash = keccak256(guid ++ message)", () => {
    expect(pkt.guid).toBe(GUID_308);
    expect(computeGuid(pkt.fields)).toBe(GUID_308);
    expect(pkt.payloadHash).toBe(REAL_308_PAYLOAD_HASH);
    expect(payloadHashOf(pkt.guid, pkt.message)).toBe(REAL_308_PAYLOAD_HASH);
  });

  it("rejects a header from another source eid", () => {
    expect(headerOnPathway({ ...pkt.fields, srcEid: 30110 }, PATHWAY)).toBe(false);
  });
});

describe("PayloadVerified decoder (forged nonce 308)", () => {
  const pv = decodePayloadVerifiedData(FORGED_308_PAYLOAD_VERIFIED_DATA);

  it("decodes dvn, header, confirmations and proofHash", () => {
    expect(pv.dvn).toBe("0x589dedbd617e0cbcb916a9223f4d1300c294236b");
    expect(pv.header).toBe(KELP_HEADER_308);
    expect(pv.confirmations).toBe(42n);
    expect(pv.proofHash).toBe(FORGED_308_PAYLOAD_HASH);
  });

  it("forged message hashes to the forged proofHash", () => {
    expect(payloadHashOf(GUID_308, FORGED_308_MESSAGE)).toBe(FORGED_308_PAYLOAD_HASH);
  });

  it("shares the header with the real send but not the payloadHash", () => {
    const real = decodePacket(decodePacketSentData(REAL_308_PACKET_SENT_DATA).encodedPayload);
    expect(pv.header).toBe(real.header);
    expect(pv.proofHash).not.toBe(real.payloadHash);
  });
});

describe("classifyVerification", () => {
  it("no_source when the source had not sent the nonce yet", () => {
    expect(
      classifyVerification({
        nonce: 308n,
        outboundNonceAtVerification: 307n,
        sourcePayloadHash: REAL_308_PAYLOAD_HASH,
        verifiedPayloadHash: FORGED_308_PAYLOAD_HASH,
      }),
    ).toBe("no_source");
  });

  it("hash_mismatch when a source exists with another payloadHash", () => {
    expect(
      classifyVerification({
        nonce: 308n,
        outboundNonceAtVerification: 308n,
        sourcePayloadHash: REAL_308_PAYLOAD_HASH,
        verifiedPayloadHash: FORGED_308_PAYLOAD_HASH,
      }),
    ).toBe("hash_mismatch");
  });

  it("normal when the payloadHash matches", () => {
    expect(
      classifyVerification({
        nonce: 308n,
        outboundNonceAtVerification: 309n,
        sourcePayloadHash: REAL_308_PAYLOAD_HASH,
        verifiedPayloadHash: REAL_308_PAYLOAD_HASH,
      }),
    ).toBe("normal");
  });

  it("message level takes the worst", () => {
    expect(worstClassification(["normal", "no_source"])).toBe("no_source");
    expect(worstClassification(["normal", "hash_mismatch"])).toBe("hash_mismatch");
    expect(worstClassification([])).toBeNull();
  });
});

describe("stats", () => {
  it("median and nearest-rank p90", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(percentileNearestRank([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9)).toBe(9);
    expect(percentileNearestRank([5], 0.9)).toBe(5);
    expect(median([])).toBeNull();
  });
});
