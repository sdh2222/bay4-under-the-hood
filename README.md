# Under the Hood

Read-only on-chain inspection tools from chapter 4 of the BAY research article "Under the Hood: Infra & Bots". Nothing here signs or sends a transaction.

Live site: https://under-the-hood-bay.vercel.app

| Tool | What it does | Web | CLI / package |
| --- | --- | --- | --- |
| OApp DVN Audit | Reads a LayerZero V2 OApp's send and receive DVN config on every connected chain. Flags single-DVN pathways, default inheritance, send/receive mismatches and single-key admins. | `/dvn` | `packages/lzcheck` |
| DVN evaluation | Compares 17 metrics across disclosures, signer resilience, pathway performance and evidence coverage. Supports metric ordering, pathway selection and sample thresholds alongside the original disclosure grades. | `/dvn/grades` | `packages/dvnrules`, `dvn-grade` |
| Swap Loss Cap | MetaMask Snap that shows the maximum sandwich loss allowed by a Uniswap swap's slippage before signing. Covers Router02 and Universal Router V2/V3/V4 on 5 chains. | `/snap` | `packages/losscap`, `snap` |
| Approval Audit | Lists live ERC-20 allowances granted by any contract, such as a bot, vault or router, ranked by spender risk. | `/approvals` | `approvals` |

## Setup

Requires Node 24+ and pnpm 10.

```bash
pnpm install
pnpm test                      # all packages
pnpm --filter site dev         # site on http://localhost:5173
```

## CLI

```bash
# OApp DVN audit. Exit code 1 on high-severity findings.
pnpm --filter @bay4/lzcheck check 0x85d456b2dff1fd8245387c0bfb64dfb700e98ef3 --chain ethereum

# Same OApp at a past block (home chain only)
pnpm --filter @bay4/lzcheck check 0x85d456b2dff1fd8245387c0bfb64dfb700e98ef3 --chain ethereum --only unichain --block 24908274

# Pathway verification record (with NODIT_API_KEY set, Nodit RPCs are picked first and logs are read in 1,000-block chunks)
pnpm --filter @bay4/dvn-grade collect --src arbitrum --dst ethereum --receiver 0x85d456b2dff1fd8245387c0bfb64dfb700e98ef3 --last 10

# Signer quorum of every graded DVN operator on every active EVM chain -> site/public/data/dvn-signers.json
# Optional NODIT_API_KEY (env or .env) adds Nodit RPCs and the UpdateSigner/UpdateQuorum history.
pnpm --filter @bay4/dvn-grade signers

# Pool pathway records into per-DVN delay and lag -> site/public/data/dvn-latency.json
pnpm --filter @bay4/dvn-grade latency rec-a.json rec-b.json

# Approval audit. Set ETHERSCAN_API_KEY for full history.
pnpm --filter @bay4/approvals run audit 0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D --chain ethereum --json out.json
```

## Snap

```bash
pnpm --filter ./snap start     # serves the Snap on http://localhost:8080
```

To install it, open `http://localhost:5173/snap` in a browser with MetaMask Flask and click **Install Snap**. The insight panel also shows in regular MetaMask. The pre-sign warning modal currently shows in Flask only. The npm release is pending. See `snap/README.md` for local fork testing and publishing.

## Deploy

The site is a static Vite build on Vercel: project `under-the-hood-bay`, team `bay`. The exact redeploy commands are in `docs/SPEC.md`, section D.

## Contributing

Open a pull request against `main`; direct pushes are blocked. CI (`test`: all package tests plus the site build) must pass before merge. PRs are squash-merged. Team members have write access and can push branches here; anyone else can fork.

## Docs

- `dvn-grade/research/metrics.md`: DVN metric definitions, official references, comparison limits and next collection steps
- `docs/SPEC.md`: scope and acceptance rows, including open items for the team
- `docs/PLAN.md`: build order
- `docs/screens/`: page captures. `live/` holds captures taken from the deployed site.
