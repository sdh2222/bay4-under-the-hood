# LayerZero V2 DVN on-chain facts (for dvn-grade)

Collected 2026-12-01. Machine-readable version: `onchain.json` in this folder.

How to read this file:
- **Confirmed** means I fetched it from chain or source and the command is listed.
- **Unconfirmed** means I could not check it, or the evidence conflicts.
- RPCs are `https://eth.drpc.org` and `https://unichain.drpc.org`. Etherscan commands use `apikey=$ETHERSCAN_API_KEY`.
- Source is LayerZero-Labs/LayerZero-v2 at commit `9c741e7f9790639537b1710a203bcdfd73b0b9ac` (2026-02-27), under `packages/layerzero-v2/evm/`. Paths below are relative to that folder.

---

## 1. Events and topic0

Each signature was read from source and hashed with `cast keccak "<canonical signature>"`.

None of these events has indexed parameters, so each log has only topic0 and every field is in `data`. The one exception is LzReceiveAlert, whose receiver and executor are indexed.

| Event | Emitter | Canonical signature | topic0 | On-chain check |
|---|---|---|---|---|
| PacketSent | EndpointV2 | `PacketSent(bytes,bytes,address)` | `0x1ab700d4ced0c005b164c0f789fd09fcbb0156d4c2041b8a3bfbcd961cd1567f` | Confirmed, Unichain logs |
| PacketVerified | EndpointV2 | `PacketVerified((uint32,bytes32,uint64),address,bytes32)` | `0x0d87345f3d1c929caba93e1c3821b54ff3512e12b66aa3cfe54b6bcbc17e59b4` | Confirmed |
| PacketDelivered | EndpointV2 | `PacketDelivered((uint32,bytes32,uint64),address)` | `0x3cd5e48f9730b129dc7550f0fcea9c767b7be37837cd10e55eb35f734f4bca04` | Confirmed |
| DVNFeePaid | SendUln302 | `DVNFeePaid(address[],address[],uint256[])` | `0x07ea52d82345d6e838192107d8fd7123d9c2ec8e916cd0aad13fd2b60db24644` | Confirmed, 376 logs decoded |
| PayloadVerified | ReceiveUln302 | `PayloadVerified(address,bytes,uint256,bytes32)` | `0x2cb0eed7538baeae4c6fde038c0fd0384d27de0dd55a228c65847bda6aa1ab56` | Confirmed |
| UlnConfigSet | Send/ReceiveUln302 | `UlnConfigSet(address,uint32,(uint64,uint8,uint8,uint8,address[],address[]))` | `0x82118522aa536ac0e96cc5c689407ae42b89d592aa133890a01f1509842f5081` | Confirmed |
| DefaultUlnConfigsSet | Send/ReceiveUln302 | `DefaultUlnConfigsSet((uint32,(uint64,uint8,uint8,uint8,address[],address[]))[])` | `0xaaf3aaa0c11056e86ac56eb653e25b005ca1a7d4dcd21ba24647f7ab63f3b560` | Confirmed, tx `0x268ba605…` |
| UpdateSigner | DVN (MultiSig) | `UpdateSigner(address,bool)` | `0x863d338cad74814b108a06288ad5e0e80d56495e0332238b1d2cdcfa0ca8e5ce` | Confirmed, LZ Labs DVN |
| UpdateQuorum | DVN (MultiSig) | `UpdateQuorum(uint64)` | `0xb600f3cf7f38a4b49bb0c75f722ef69f7e3e39ef3bb4aa8207fd86e724a23249` | Confirmed, Stargate DVN tx `0xfdf7e9fc…` |
| PacketNilified | EndpointV2 | `PacketNilified(uint32,bytes32,address,uint64,bytes32)` | `0xaf0450c392c4f702515a457a362328c8aa21916048ca6d0419e248b30cb55292` | Confirmed, tx `0x8def6f4e…` |

The JSON also lists PacketBurnt, InboundNonceSkipped, LzReceiveAlert, ExecutorFeePaid, VerifySignaturesFailed, ExecuteFailed, SendLibrarySet, ReceiveLibrarySet and DelegateSet. Those are computed only.

Source locations:
- `protocol/contracts/interfaces/ILayerZeroEndpointV2.sol` (Packet* events)
- `messagelib/contracts/uln/SendUlnBase.sol:16` (DVNFeePaid)
- `messagelib/contracts/uln/ReceiveUlnBase.sol:21` (PayloadVerified)
- `messagelib/contracts/uln/UlnBase.sol:44-45` (config events)
- `messagelib/contracts/uln/dvn/MultiSig.sol:29-30` (UpdateSigner, UpdateQuorum)

Notes that matter for a grader:
- **PayloadVerified.dvn** is `msg.sender` of `ReceiveUln302.verify`, which is the DVN contract. The admin EOA that sent the tx is `tx.from`.
- **The fourth field is named `proofHash`** in the source and the Dune table, but `_verify` passes `_payloadHash` into it.
- **ReadLib1002 has a different event with the same name**, `PayloadVerified(address,bytes,bytes32,bytes32)`. It does not collide with the ULN one because the topic0 differs.
- **UlnConfigSet logs the raw parameter as set**, where 0 means use the default. Use `getUlnConfig` for the effective config.
- **The MultiSig constructor adds signers and sets the quorum without emitting events.** Replaying UpdateSigner/UpdateQuorum history cannot rebuild a signer set. Use the getters described in section 2.

Where I found the confirming logs:
- **DVNFeePaid and PayloadVerified.** I ran a 100-block chunked `cast logs` over Ethereum blocks 26533357–26534857 (script `logs.sh`, which runs `cast logs --from-block A --to-block A+99 --address <emitter> <topic0> --rpc-url https://eth.drpc.org --json`).
- **UpdateSigner and UpdateQuorum.** I queried Etherscan: `https://api.etherscan.io/v2/api?chainid=1&module=logs&action=getLogs&address=<dvn>&topic0=<topic0>&fromBlock=0&toBlock=latest&apikey=$ETHERSCAN_API_KEY`.
  - UpdateSigner returned 6 logs for 0x589d…, 11 for 0xa59b… and 4 for 0x8faf… (Stargate).
  - UpdateQuorum returned one log, on Stargate 0x8faf…: tx `0xfdf7e9fc0e68658444af04082405b21a2d6597ecd4f0431dad021b39a401504d`, block 23699243, quorum 2. It returned "No records found" for 0x589d…, 0xa59b…, 0x3802…, 0x0655… and 0x7a23….
  - The calls for Google (0xd56e…) timed out.
- **DefaultUlnConfigsSet.** I binary-searched `getAppUlnConfig(address(0), 30110)` on ReceiveUln302 for the block where it changed. The answer is block 25496488 (2026-07-09), tx `0x268ba605640debf20a58c3d143d486cec15227bcde593737e6098516eb1ba2ad`. The default for eid 30110 went from (20 confirmations, 2 required [LZ Labs, Google]) to (20, 4 required [Horizen, LZ Labs, Canary, 0xa59b…]).

## 2. Functions and the UlnConfig struct

**UlnConfig** (`messagelib/contracts/uln/UlnBase.sol`). Its ABI tuple is `(uint64,uint8,uint8,uint8,address[],address[])`.

```solidity
struct UlnConfig {
    uint64 confirmations;
    uint8 requiredDVNCount;      // 0 = DEFAULT, 255 = NIL (none)
    uint8 optionalDVNCount;      // 0 = DEFAULT, 255 = NIL
    uint8 optionalDVNThreshold;  // (0, optionalDVNCount]
    address[] requiredDVNs;      // sorted ascending, no duplicates
    address[] optionalDVNs;      // sorted ascending, no duplicates
}
```

How the config is resolved:
- For confirmations, 0 means use the default and `type(uint64).max` means 0.
- The default config is stored at `ulnConfigs[address(0)][eid]`.
- `_checkVerifiable` passes when:
  - every required DVN has `hashLookup[headerHash][payloadHash][dvn]` with `submitted` true and `confirmations >= config.confirmations`, and
  - at least `optionalDVNThreshold` optional DVNs have the same.

ULN302 getters. All are on both Ethereum libs unless noted.

| Function | Selector | Notes |
|---|---|---|
| `getUlnConfig(address _oapp, uint32 _remoteEid) returns (UlnConfig)` | `0x43ea4fa9` | Effective config, merged with the default. Called on-chain. |
| `getAppUlnConfig(address,uint32) returns (UlnConfig)` | `0x39e3f938` | Raw custom config. Called on-chain. |
| `getConfig(uint32 eid, address oapp, uint32 configType) returns (bytes)` | `0x9c33abf7` | Type 2 = ULN, type 1 = executor (send side only). Source only. |
| `verify(bytes header, bytes32 payloadHash, uint64 confirmations)` | `0x0223536e` | Receive side; the DVN contract calls it. |
| `commitVerification(bytes header, bytes32 payloadHash)` | `0x0894edf1` | Receive side; anyone may call. Calls `EndpointV2.verify`. |
| `hashLookup(bytes32,bytes32,address) returns (bool,uint64)` | `0x3c782a52` | Receive side. Entries are deleted on commit. |
| `version()` | `0x54fd4d50` | Returns (3,0,2) on both chains. |

EndpointV2 has the same view through `getConfig(address oapp, address lib, uint32 eid, uint32 configType)` (`0x2b3197b9`). Other EndpointV2 getters I called on-chain:
- `outboundNonce`, `inboundNonce`, `lazyInboundNonce`
- `inboundPayloadHash`, where 0x0 means empty or cleared and 0xff…ff means nilified
- `delegates`, `getReceiveLibrary`, `defaultSendLibrary`, `defaultReceiveLibrary`, `isRegisteredLibrary`, `eid`

Selectors for all of these are in the JSON.

**DVN multisig getters** (`messagelib/contracts/uln/dvn/MultiSig.sol`, `DVN.sol`):

| Function | Selector | Current source | Deployed reality |
|---|---|---|---|
| `quorum() returns (uint64)` | `0x1703a018` | yes | Works on every multisig DVN tested |
| `signerSize() returns (uint256)` | `0xfd62e750` | yes | Works on every multisig DVN tested |
| `signers(address) returns (bool)` | `0x736c0d5b` | Compatibility wrapper | Works on the older build |
| `getSigners() returns (address[])` | `0x94cf795e` | yes | **Reverts with empty data on the older build (17973/17173-byte bytecode), including LayerZero Labs.** Works on the 20004-byte build. |
| `isSigner(address)` | `0x7df73e27` | yes | Reverts on the older build |
| `vid() returns (uint32)` | `0xcf34c768` | yes | 101 on all Ethereum multisig DVNs tested |
| `execute((uint32,address,bytes,uint256,bytes)[])` | `0xb143044b` | onlyRole(ADMIN) | This is the tx that leads to PayloadVerified |
| `hashCallData(uint32,address,bytes,uint256)` | `0xf010cb23` | `keccak256(abi.encodePacked(vid, target, expiration, callData))` | Matched on-chain (section 5) |

I checked the revert directly with `cast call 0x589dedbd617e0cbcb916a9223f4d1300c294236b 'getSigners()(address[])' --rpc-url https://eth.drpc.org`, which returns `execution reverted, data: "0x"`. That is a missing function, not an RPC error. On the older build, to list signers:
1. Collect candidate addresses from UpdateSigner events.
2. Check each one with `signers(addr)`.
3. Get the original constructor set from the deploy tx, which I did not check.

How `execute` checks signatures:
- It needs exactly `quorum` 65-byte signatures.
- Each signature is over `"\x19Ethereum Signed Message:\n32" ‖ hash`.
- The recovered signers must be strictly ascending and registered.
- For `ReceiveUln302.verify` (`0x0223536e`) it skips the replay check on `usedHashes`.

## 3. PacketV1Codec and how a send links to a verify

Source: `protocol/contracts/messagelib/libs/PacketV1Codec.sol` and `protocol/contracts/libs/GUID.sol`.

```
offset  len  field
0       1    version (=1)
1       8    nonce (uint64)
9       4    srcEid (uint32)
13      32   sender (bytes32)
45      4    dstEid (uint32)
49      32   receiver (bytes32)
81      32   guid
113     ...  message
```

- **header** = bytes [0:81]. `ReceiveUln302._assertHeader` requires length 81, version 1 and `dstEid == localEid`.
- **payload** = bytes [81:] = `guid ‖ message`. **payloadHash** = `keccak256(payload)`.
- **guid** = `keccak256(abi.encodePacked(nonce, srcEid, sender(bytes32), dstEid, receiver))`. It depends only on the nonce and the path, not on the message.
- **SendUln302** builds `encodedPacket = header ‖ payload` and assigns DVN jobs with `(dstEid, header, payloadHash, confirmations, sender)`. EndpointV2 emits `PacketSent(encodedPacket, options, sendLib)`.
- **On the destination**:
  1. Each DVN calls `ReceiveUln302.verify(header, payloadHash, confs)`, which emits `PayloadVerified(dvn, header, confs, payloadHash)`.
  2. `commitVerification` calls `EndpointV2.verify(origin, receiver, payloadHash)`, which emits `PacketVerified`.
  3. `lzReceive` emits `PacketDelivered(origin, receiver)`.

**Link rule.** A PayloadVerified is backed by a real send only when all three hold:
- `PacketSent.encodedPayload[0:81] == PayloadVerified.header`
- `keccak256(PacketSent.encodedPayload[81:]) == PayloadVerified.proofHash`
- the PacketSent happened before the PayloadVerified

PacketVerified matches on `(origin.srcEid, origin.sender, origin.nonce, receiver, payloadHash)`.

**A join on header, GUID or nonce alone gives false matches.** In the KelpDAO case, real packets with the same nonce, header and GUID were sent hours after the forged verification. Only the payloadHash differs.

I checked the formulas with `cast keccak` against live data:
- GUID of Unichain nonce 308 = `0x3f4510d855cf3a805fec59daafae640d290749b7bf1e5450f91b5fb0018b3b4e`, the same as in the on-chain PacketSent.
- keccak(guid ‖ forged message) = `0xf79a27bb…`, the same as the forged PayloadVerified.proofHash.

## 4. Addresses

The address list comes from LayerZero's metadata API: `https://metadata.layerzero-api.com/v1/metadata/deployments` (key `ethereum-mainnet`, `unichain-mainnet`) and `https://metadata.layerzero-api.com/v1/metadata/dvns` (key `ethereum`).

| Chain | eid | EndpointV2 | SendUln302 | ReceiveUln302 | Verified |
|---|---|---|---|---|---|
| Ethereum (1) | 30101 | `0x1a44076050125825900e736c501f859c50fe728c` | `0xbb2ea70c9e858123480642cf96acbcce1372dce1` | `0xc02ab410f0734efa3f14628780e6e695156024c2` | Yes |
| Unichain (130) | 30320 | `0x6f475642a6e85809b1c36fa62763669b1b48dd5b` | `0xc39161c743d0307eb9bcc9fef03eeb9dc4802de7` | `0xe1844c5d63a9543023008d332bd3d2e6f1fe1043` | Yes |
| Arbitrum (42161) | 30110 | `0x1a44076050125825900e736c501f859c50fe728c` | `0x975bcd720be66659e3eb3c0e4f1866a3020e493a` | `0x7b9e184e07a6ee1ac23eae0fe8d6be2f663f05e6` | **Unconfirmed**, metadata only |

What I ran on Ethereum:
- `cast call <ep> 'eid()(uint32)'` returned 30101.
- `version()` on both libs returned 3,0,2.
- `isRegisteredLibrary(lib)` returned true for both.
- `defaultSendLibrary`/`defaultReceiveLibrary` for eids 30110, 30184, 30102 and 30111 returned these two libs.
- `endpoint()` on the libs reverts because it is `internal immutable`, so I could not read it.

On Unichain, `eid()` returned 30320, the endpoint's default libs for eid 30101 are the two listed, `version()` returned 3,0,2, and the SendUln302 address appears as `sendLibrary` in the real PacketSent.

### DVNs on Ethereum

Signer count is `signerSize()` and quorum is `quorum()`, both read at the latest block. Usage counts come from a sample of 1500 Ethereum blocks (26533357–26534857, about 5 hours today): `PV` counts the `dvn` field of PayloadVerified (1738 logs) and `Fee` counts appearances in DVNFeePaid (376 logs). This is a snapshot, not a long-run ranking.

| Name (metadata) | Address | Build | Signers | Quorum | PV | Fee |
|---|---|---|---|---|---|---|
| LayerZero Labs | `0x589dedbd617e0cbcb916a9223f4d1300c294236b` | old (17973 B) | 3 | 2 | 457 | 340 |
| Twinstake (id `nethermind`) | `0xa59ba433ac34d2927232918ef5b2eaafcf130ba5` | old | 2 | 1 | 299 | 196 |
| Canary | `0xa4fe5a5b9a846458a70cd0748228aed3bf65c2cd` | new (20004 B) | 1 | 1 | 192 | 147 |
| Horizen | `0x380275805876ff19055ea900cdb2b46a94ecf20d` | old | 2 | 2 | 189 | 120 |
| Canary Sponsored | `0xf9d2c0915cac4c75b7ae359089333c8ac258e12c` | new | 1 | 1 | 172 | 86 |
| USDT0 | `0x3b0531eb02ab4ad72e7a531180beef9493a00dd2` | new | 2 | 1 | 148 | 135 |
| Google | `0xd56e4eab23cb81f43168f9f45211eb027b9ac7cc` | old (17173 B) | 3 | 2 | 72 | 39 |
| Deutsche Telekom | `0x373a6e5c0c4e89e24819f00aa37ea370917aaff4` | new | 1 | 1 | 28 | 51 |
| P2P | `0x06559ee34d85a88317bf0bfe307444116c631b67` | old | 1 | 1 | 24 | 43 |
| Nansen | `0x3a4636e9ab975d28d3af808b4e1c9fd936374e30` | new | 1 | 1 | 10 | 38 |
| BitGo (deprecated) | `0xc9ca319f6da263910fd9b037ec3d817a814ef3d8` | new | 3 | 3 | 73 | 26 |
| Stargate (deprecated) | `0x8fafae7dd957044088b3d0f67359c327c6200d18` | old | 3 | 2 | – | 23 |
| BWare (deprecated) | `0x7a23612f07d81f16b26cf0b5a4c3eca0e8668df2` | old | 1 | 1 | – | – |
| Polyhedra zkBridge v2 (deprecated) | `0x8ddf05f9a5c488b4973897e278b58895bf87cb24` | EIP-1967 proxy → `0xdff54e8d2b31a197dc5859739e7177aa31fc3390` | n/a | n/a | – | – |
| Chainlink CCIP | `0x771d10d0c86e26ea8d3b778ad4d31b30533b9cbf` | adapter (16168 B) | n/a | n/a | 22 | 13 |

Commands: `cast call <dvn> 'quorum()(uint64)'`, `'signerSize()(uint256)'`, `'getSigners()(address[])'`, `'vid()(uint32)'`, and `cast codesize <dvn>`.

Observations:
- **Canary and Canary Sponsored share one signer key**, `0x6a2fd45c6d6070ed25e5cd7d7142b9a54afeba5a`. They are two contracts with one point of failure.
- **0xa59b… is labelled Twinstake with id `nethermind` in metadata.** Who operates it today is unconfirmed.
- **Polyhedra and CCIP are not MultiSig DVNs.** `quorum()` and `vid()` revert on them, so their signer model is unconfirmed.
- **Several DVNs run 1-of-1 internally**: Canary, Canary Sponsored, Deutsche Telekom, P2P, Nansen and BWare. Twinstake and USDT0 run quorum 1 of 2 signers. For a 1-of-1 DVN, one signer key is the whole attestation.

**LayerZero Labs DVN signer history.** Etherscan getLogs for UpdateSigner returned 6 logs, all on 2026-05-08:
- Blocks 25047062–25047068 added three signers: `0x03429038953855beec609022284894049746c164`, `0x9b16cf4574c8e1084a3b38c9d8da3631bb200190` and `0x238fc6e3ffa0615925c96b23633f446881978ab5`.
- Blocks 25047345–25047352 removed three: `0x5ab40527aa622960e26a171c58011de58dfa5be9`, `0x7e1879a1fba74d8107e2e3ee42f5fea5e6500f5b` and `0xe4059e1b02d8d74fc82d27bd5006ecc3605d9cec`.

At exploit block 24908274, `signers(addr)` was true for the three removed ones. `quorum()` = 2 and `signerSize()` = 3 at 24908274, the same as now.

**The Stargate DVN shares those keys.** On 2025-10-31 (blocks 23699125–23699280), Stargate DVN `0x8fafae7dd957044088b3d0f67359c327c6200d18` added the same three addresses (`0x5ab4…`, `0x7e18…`, `0xe405…`), removed `0x2f9e5630e7532aa293a0c83b6158b1e39ab2a438`, and set quorum 2.
- `signers(addr)` is true for all three at block 24908274 and still true today.
- So at the exploit, LayerZero Labs and Stargate were two DVN contracts with one key set. Choosing both would not have given two independent verifiers.
- Two of these keys signed the forged attestation (section 5). LayerZero Labs rotated its keys on 2026-05-08. Stargate, marked deprecated in metadata but still in 23 DVNFeePaid logs of the sample, still runs on the old keys.
- A grader should compare signer sets across DVN contracts, not only contract addresses.

**Twinstake (0xa59b…) signer history.** I rebuilt it from the 11 UpdateSigner logs and checked each address with `signers(addr)`.
- The current set is `0x86f0f839417da25586832187967fb830b9bc1d75` and `0x598ca3934788fdf2e8dc31a749a45609c54e64f7`, both added 2026-10-14.
- That set is 2 addresses, matching `signerSize()` = 2.
- The set also changed on 2026-04-23, five days after the incident.

## 5. The KelpDAO incident on-chain

I read the report PDF; it is dated 2026-05-18. It gives the Ethereum endpoint, the LZ Labs DVN, a delegate address and one tx link (the "modified" link). It does not give the exploit tx, the OApp address or the source chain. I traced those as follows.

**Pathway.**
- Source: Unichain, eid 30320. The OApp is `0xc3eacf0612346366db554c991d7858716db09f58`, an OFT whose `token()` returns itself.
- Destination: Ethereum, eid 30101. The OApp is `0x85d456b2dff1fd8245387c0bfb64dfb700e98ef3`, an OFT adapter.
  - `token()` = rsETH `0xa1290d69c65a6fe4df752f95823fae25cb99e5a7`, `sharedDecimals()` = 6.
  - `peers(30320)` was `bytes32(0xc3ea…)` at block 24908274. It is 0 now.

How I found it:
1. Decoded the report's linked tx `0x2d48d9331d96c46f8b4a9f7a7bdcf256d2034dadb42f039d27dc28077d520592` with `cast decode-calldata "setConfig(address,address,(uint32,uint32,bytes)[])"`. It is `setConfig(0x85d4…, ReceiveUln302, [{eid 30320, type 2, (42, 1, 0, 0, [0x589d…], [])}])`.
2. Fetched PacketVerified logs on Ethereum from 16:00 to 18:30 UTC on 2026-04-18 (blocks 24907812–24908556, from `cast find-block`) and kept those whose receiver is `0x85d4…`. The drpc and Etherscan pulls both returned 242 logs.

**Forged message 1 (nonce 308): delivered, 116,500 rsETH out.**

| Step | Tx | Block | UTC | From → To |
|---|---|---|---|---|
| DVN `execute` → `ReceiveUln302.verify` (PayloadVerified) | `0xfe575668f895e10f8496fca3bb928fa53bebbea3e1de567d61bcd12d935f0d6f` | 24908275 | 17:33:35 | `0xd95d7761a585bbc1b59b4b6f441b9edc2878dade` → LZ Labs DVN `0x589d…` |
| `commitVerification` (PacketVerified) | `0x68eb14e2d0ea9eca0f6277b6e4242c898a08d83a9ffe322dd875e69112e3b564` | 24908283 | 17:35:11 | `0x4966260619701a80637cdbdac6a6ce0131f8575e` → ReceiveUln302 |
| `lzReceive` (PacketDelivered, rsETH Transfer) | `0x1ae232da212c45f35c1525f851e4c41d529bf18af862d9ce9fd40bf709db4222` | 24908285 | 17:35:35 | `0x4966…` → EndpointV2 |

- The PayloadVerified log has `dvn` = `0x589dedbd617e0cbcb916a9223f4d1300c294236b` (LayerZero Labs) and confirmations = 42.
- The header is `0x01|0000000000000134|00007670|…c3eacf…|00007595|…85d456…`, which is nonce 308, src 30320, dst 30101.
- The payloadHash is `0xf79a27bb975e38a484124e6f31aad957397b6760a15e522241cd4c372663fef4`.
- `lzReceive` decodes to guid `0x3f4510d8…` and message `0x…8b1b6c9a6db1304000412dd21ae6a70a82d60d3b 0000001b1ff0ed00`. That is OFT `sendTo` = `0x8b1b6c9a6db1304000412dd21ae6a70a82d60d3b` and `amountSD` = 116,500,000,000, i.e. 116,500 rsETH.
- The receipt has an rsETH Transfer of `116500000000000000000000` from `0x85d4…` to `0x8b1b…`. This matches the report's 116,500 rsETH and its 17:35 exploit time.
- The report's 17:35 is the commit and deliver time. The DVN attestation landed at 17:33:35.
- **Who signed it.** I decoded the `execute` calldata: vid 101, target ReceiveUln302, expiration 1776555214, two signatures.
  - `hashCallData` recomputed locally and on-chain both give `0xfa94130990e9ae3f7539a4a0a72d47b59d67dd94586dcf675f1c724a1d3ef2af`.
  - ecrecover (via the `0x01` precompile) on the EIP-191 digest gives `0x5ab40527…` and `0x7e1879a1…`. Both were registered signers at the time, and they meet quorum 2 of 3.
  - This matches the report: the keys were valid and were fed false source data.
- The role of `0x4966…`, which committed and delivered, is unconfirmed. It is probably an executor or committer EOA.

**Forged message 2 (nonce 309): verified, never delivered, later nilified.**
- PayloadVerified by `0x589d…`: tx `0xa3e663b98704def447350b7960d3824340e5c3bad538da529c3a7d21b48836b7`, block 24908535, 18:25:47 UTC. Sent from `0xd3a227725c3eae3681eb2817ef6c09200ba46a3f`. Confirmations 42, payloadHash `0xbf86af6f10782715c263b7c76c86e7a965b29f2a0119806ea4eb108d197e0c7e`.
- PacketVerified (commit): tx `0xea851cd85ca45d7ca7012df929e4ef1c602d9a3de5ec93746aa8f24ccafb58aa`, block 24908538.
- No PacketDelivered for nonce 309 appeared in blocks 24908275–24908800. `inboundNonce` stayed at 309 and `lazyInboundNonce` at 308 at block 24908800.
- Nilified at block 25095008 (2026-05-14T17:56:11Z), tx `0x8def6f4e123da22e9397c7f8e600c9c19446b171b440b25796ef8d7be81ba4f1`, with a PacketNilified log carrying the forged hash. `inboundPayloadHash(…, 309)` is now `0xff…ff`.
- The report does not mention this second attestation. Its message body is not on-chain, so its content is unconfirmed.

**Was there a matching PacketSent on Unichain? Not at verification time.**
- `cast call 0x6f47… 'outboundNonce(address,uint32,bytes32)(uint64)' 0xc3ea… 30101 0x…85d4… --block 45785352` returned **307**. Unichain block 45785352 is at 2026-04-18T17:35:11Z by `cast find-block`.
- A binary search on outboundNonce found nonce 307 sent at Unichain block 45603960 (2026-04-16T15:11:59Z).
- Real nonces 308 and 309 were sent **later**:
  - Nonce 308 at block 45830866 (2026-04-19T06:13:45Z), tx `0x28fa5d1cc4ebcd87e8a15336636841e93d94bb9b9f4e5f76469c07ee49d4e4ea`. payloadHash `0x53f5bc447777a9eb1481e9817a5a2d44d8b944140cda4b62625121e06ab609d7`.
  - Nonce 309 at block 45889207 (2026-04-19T22:26:06Z), tx `0x8536b8ea3ff1164a4a36470d0700389e459f54e4cead29f9b5199a19e11cb7dd`. payloadHash `0x8dfd13ed57cc6aa5636ef52d2ed1506d79b9f54d5633b150128e4125ec25247b`.
- These real packets have the same header and GUID as the forged ones but a **different payloadHash**. This is the false-match trap described in section 3.

**Pathway UlnConfig: before and after.** All values are `getUlnConfig(0x85d4…, 30320)` on Ethereum ReceiveUln302, read with `cast call --block`.

| When | Block | Effective config (conf, req, opt, thr, required) |
|---|---|---|
| Before the 2025 setConfig | 22179963 | (20, 1, 0, 0, [LZDeadDVN `0x747c741496a507e4b404b50463e691a8d692f6ac`]). App config is all zeros, so this is the default. |
| After tx `0x2d48…` (2025-04-02) | 22179964 | (42, 1, 0, 0, [`0x589d…`]) |
| At the exploit | 24908274 and 24908538 | (42, 1, 0, 0, [`0x589d…`]). The receive lib was the default (`isDefault` = true). |
| First change after the exploit | 24941884 (2026-04-23T09:55:23Z) | (64, 4, 0, 0, [Horizen `0x3802…`, LZ Labs `0x589d…`, Canary `0xa4fe…`, `0xa59b…`]) |
| Latest (2026-12-01) | latest | Same 4-of-4, 64 confirmations. The receive lib is now pinned (`isDefault` = false). |

- **The remediation tx** is `0xde7aa019a29b999606335c16e60d445cfa3d25a2b9d4f565db5aed5eb1a5a240`. It was sent by `0xfcc1c98f887c93c38deb5e38a6fb820ad3fb9dfd` to Safe `0xcbcdd778aa25476f203814214dd3e9b9c46829a1`. In one tx it emitted 25 UlnConfigSet logs, setting the same 4-of-4 config for 25 source eids.
- **Other pathways were 1/1 too.** At block 24908274, eids 30110, 30111 and 30184 on the same OApp were also (42, 1/1, LZ Labs).
- **The Unichain send side was 1/1.** At Unichain block 45785352, SendUln302 `getUlnConfig(0xc3ea…, 30101)` = (42, 1, 0, 0, [`0x282b3386571f7f794450d5789911a9804fa346b4`]), the LZ Labs DVN on Unichain per metadata.

**Who held control.**
- `EndpointV2.delegates(0x85d4…)`:
  - `0xcf7bf9d3a485b9c4d4a38d65e4d68e081a585662` at block 22179964, which is also the sender of tx `0x2d48…`
  - `0xcbcdd778…` (Safe, 3 of 6 owners at block 24908274) at the exploit
  - `0x49bd9989e31ad35b0a62c20be86335196a3135b1` now
- On Unichain, the delegate and owner at the exploit was `0x9fc47d6a2f5a1efd8baf475e1873c76d9b28ddfd`.

**Conflicts with the report (unconfirmed):**
1. **The 2-of-2.** The report says a previous 2-of-2 config was modified to 1-of-1 and links tx `0x2d48…`. On-chain, that tx moved the eid-30320 receive config from no custom config (default LZDeadDVN, 20 confirmations) to 1/1. I did not find where the 2-of-2 was. It could be another pathway, the send side, or an earlier config I did not trace.
2. **The delegate.** The report names delegate EOA `0x1f7a03b70c5448dfd0a2c5a7865169253c2c769b`, which has no code and nonce 781. It does not match `delegates()` at any of the three blocks I sampled, or on Unichain at the exploit. Its role is unconfirmed.

## 6. Dune (catalog search only, no queries executed)

I used `searchTables` and `searchTablesByContractAddress` on the four Ethereum contract addresses and on schemas `lzv2_ethereum`, `layerzero_ethereum`, `layerzero_multichain` and `layerzero_unichain`.

| Event | Ethereum table | Other chains |
|---|---|---|
| PacketSent | `lzv2_ethereum.endpointv2_evt_packetsent` | `layerzero_unichain.endpointv2_evt_packetsent` |
| PacketVerified | `lzv2_ethereum.endpointv2_evt_packetverified` (origin is varchar) | `layerzero_multichain.endpointv2_evt_packetverified` (32 chains incl. unichain, arbitrum) |
| PacketDelivered | `lzv2_ethereum.endpointv2_evt_packetdelivered` | `layerzero_unichain.endpointv2_evt_packetdelivered` |
| PacketNilified | `lzv2_ethereum.endpointv2_evt_packetnilified` | |
| PayloadVerified | `layerzero_ethereum.receiveuln302_evt_payloadverified` (dvn, header, confirmations, proofHash) | `layerzero_multichain.receiveuln302_evt_payloadverified` (apechain, ethereum, hyperevm, tezos_evm only) |
| DVNFeePaid | `layerzero_ethereum.senduln302_evt_dvnfeepaid` | `layerzero_multichain.senduln302_evt_dvnfeepaid` (34 chains, no unichain) |
| UlnConfigSet | `layerzero_ethereum.receiveuln302_evt_ulnconfigset`, `layerzero_ethereum.senduln302_evt_ulnconfigset` | `layerzero_multichain.*_evt_ulnconfigset` |
| DefaultUlnConfigsSet | `layerzero_ethereum.receiveuln302_evt_defaultulnconfigsset`, `layerzero_ethereum.senduln302_evt_defaultulnconfigsset` | |
| UpdateSigner | `layerzero_ethereum.dvn_eth_layerzero_evt_updatesigner` (LZ Labs DVN), `layerzero_ethereum.dvn_evt_updatesigner` | `layerzero_multichain.dvn_evt_updatesigner` (blast, ethereum) |
| UpdateQuorum | | `layerzero_multichain.dvn_evt_updatequorum` (blast, ethereum) |
| Raw logs | `ethereum.logs` | `unichain.logs` |

Partition columns:
- `searchTables` returned `partition_columns` only for canonical tables. `ethereum.logs` and `unichain.logs` are partitioned by `block_date`; `ethereum.logs_decoded` by `contract_name, namespace`.
- For the decoded `lzv2_*` and `layerzero_*` tables, partition columns were **not reported**. They have `evt_block_date` / `call_block_date` columns, but I did not confirm those are partitions.

Gaps:
- **Schema split.** Ethereum EndpointV2 is in `lzv2_ethereum`, while ULN302 and DVN are in `layerzero_ethereum`.
- **Unichain ULN302 is not decoded.** `layerzero_unichain` has only EndpointV2 and SendUln301 tables. For Unichain DVNFeePaid, use `unichain.logs` with the topic0 from section 1.
- **No LayerZero spell table surfaced** for query `layerzero` with `categories=["spell"]`. That does not prove none exists.

## Unconfirmed / open

- **The report's "2-of-2 before" claim and its delegate address.** Both conflict with chain state; see section 5.
- **Arbitrum lib addresses** come from metadata only.
- **Signer addresses for older-build DVNs.** `getSigners()` is absent on them, so listing signers needs the constructor args plus UpdateSigner history. I did this for LayerZero Labs, Twinstake and Stargate. Counts for all of them come from `signerSize()`.
- **Signer model of Polyhedra (proxy) and CCIP (adapter).**
- **The Etherscan UpdateSigner/UpdateQuorum pull for Google** timed out. P2P, BWare and Horizen returned "No records found", so Etherscan shows no signer changes since deploy for them.
- **The content of forged nonce 309** is not on-chain.
- **Roles of `0x4966…`** (commit and deliver), the DVN admin EOAs `0xd95d…` and `0xd3a2…`, and the recipient `0x8b1b…`. I made no attribution beyond what the chain shows.
- **The "most-used DVN" ranking** is one 1500-block sample on Ethereum.
