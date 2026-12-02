# lzcheck

DVN configuration audit for LayerZero V2 OApps. Give it one OApp address. It finds every peer, reads the send and receive ULN config on both sides of each pathway, and flags configurations that weaken or break message verification.

Read-only. It makes only `eth_call` and `eth_getCode` requests over public RPCs, and never signs or sends anything.

## Usage

```bash
pnpm --filter @bay4/lzcheck check 0x85d456b2dff1fd8245387c0bfb64dfb700e98ef3 --chain ethereum
```

| Flag | Description |
| --- | --- |
| `--chain` | Home chain of the OApp. Accepts a chain key (`ethereum`), an eid (`30101`) or a chain id (`1`). |
| `--only 30110,base` | Check only these remote eids and skip the peer scan. The local config is read even if the peer is unset. |
| `--rpc 30101=https://…` | RPC to try first for an eid. Repeatable. |
| `--json out.json` | Write the full report as JSON. |
| `--live-registry` | Fetch the LayerZero metadata now instead of using `data/registry.json`. |
| `--block N` | Read the home chain at block N. Needs an archive RPC. Remote chains are skipped. |

| Exit code | Meaning |
| --- | --- |
| `0` | No high-severity findings |
| `1` | At least one high-severity finding. Use this to gate config changes in CI. |
| `2` | Usage or RPC error |

The web UI at `/dvn` runs the same engine in the browser. A URL like `/dvn?chain=30101&oapp=0x…` runs the check on load.

Historical example: the Kelp rsETH adapter at the April 2026 incident block. Unichain→Ethereum is flagged High because a single DVN (LayerZero Labs) could verify messages alone. The command exits with code 1.

```bash
pnpm --filter @bay4/lzcheck check 0x85d456b2dff1fd8245387c0bfb64dfb700e98ef3 --chain ethereum --only unichain --block 24908274 --rpc 30101=https://eth.drpc.org
```

## Checks

| Severity | Finding |
| --- | --- |
| High | Single DVN can verify alone. This means required count + optional threshold = 1. |
| High | A required DVN on receive is missing from the send config, or the send config cannot meet the optional threshold. Messages will not verify. |
| High | Send confirmations are below the receive requirement. `ReceiveUlnBase._verified` rejects these verifications. |
| High | The delegate or owner is a single key: EOA, EIP-7702 EOA, or 1/n multisig. |
| Medium | The DVN set inherits the LayerZero default. |
| Medium | A deprecated DVN is in use. |
| Medium | The remote peer does not point back to this OApp. |
| Unchecked | The remote side was not read: no RPC, no response, wrong chain id, or a non-EVM chain. |
| Unchecked | An unlisted DVN cannot be matched against the other side. |
| Low | Block confirmations or the receive library inherit the default. |
| Low | The send config pays DVNs that receive does not require. |

Unchecked never means clean. The report states which side of which pathway is missing.

## Data

- **Chains, contract addresses, public RPCs and DVN names** come from the LayerZero metadata API (`https://metadata.layerzero-api.com/v1/metadata`). `pnpm --filter @bay4/lzcheck registry` rebuilds `data/registry.json` and `data/oapps.json` and copies them to the site.
- **RPC chain id.** Every RPC's `eth_chainId` is verified before use, because some metadata RPCs point at testnets (Somnia at the time of writing).
- **DVN grades** come from the operator disclosure dataset in `packages/dvnrules`. Seven operators are graded. "Not graded" is not grade 0.

## Not covered

- Config on non-EVM remote chains: Solana, Aptos, TON and others. The pathway is listed, and the local side is read.
- Executor config and message options.
- How a DVN actually operates in practice. Grades reflect public disclosures only.
- Remote-side config at a past block. `--block` applies to the home chain only.
