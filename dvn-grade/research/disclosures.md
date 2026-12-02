# DVN disclosures: research notes

Compiled 2026-12-01. The data lives in `disclosures.json`; this page explains it.

Two snapshots per operator:

- **2026-04-17**, the day before the KelpDAO exploit. Only sources published (or archived on the Wayback Machine) on or before that date count.
- **2026-12-01**, today. Includes the LayerZero incident report (2026-05-18) and later posts.

Rules I followed:

- A value is filled only when a public source states it. LayerZero's guidance to DVN operators is never copied into an operator's own record.
- "Signer threshold" is an extra field. It isn't one of the six items, but the grade-0 rule needs it. It comes from an on-chain read (`quorum()` and `signerSize()` on each operator's Ethereum DVN contract), and only for today. Public RPCs refused archive reads for April, so the April snapshots don't have the field at all.
- In the JSON, `value` is always a string or null. For rpcProviders, `parts` says separately whether the provider list, the consensus method and the agreement count are disclosed.

## LayerZero Labs DVN

**Before the exploit (2026-04-17), nothing was disclosed.** I checked the DVN Overview, Gasolina Overview, Gasolina Implementation Guide and Build DVNs pages (Wayback snapshots of 2026-03-05), the Integration Checklist (2026-02-11), the old DVN Addresses page (2024-04-24) and the blog post "LayerZero V2: Explaining DVNs" (2024-02-09). None of them describes this DVN's own RPC setup, failover, client, key custody, hosting or 1/1 policy. The docs only told *other* operators how to run Gasolina.

**What the exploit disclosures added (as of today):**

- **RPC.** The DVN used its own nodes plus external providers. It now requires a quorum of multiple independent RPC sources, with diversity across providers, hosting and geography (report, 2026-05-18). The RPC categories are internal, dedicated-external and shared-external (2026-05-08 post). Neither the provider names nor the number of responses that must agree are given anywhere.
- **Failover.** Before the exploit, when the external RPCs were unreachable, the signer failed over to internal nodes only. That is the path the attacker forced with a DoS (statement of 2026-04-19, report of 2026-05-18). No LayerZero Labs source says what the DVN does *now* when the quorum fails or sources disagree. "Fail closed" appears only in the operator checklist, so I left this item undisclosed.
- **Client.** It runs the TypeScript client Gasolina. A rename to Aegis was announced on 2026-06-04, but the docs still say Gasolina today. A Rust client, Veritas, is also announced: the DVN "will run both simultaneously and require quorum" (2026-06-04). I found nothing saying Veritas is live, so I count one running client.
- **Key custody.** The report only says LayerZero Labs holds the keys and that they weren't compromised. It names no mechanism (HSM, KMS, MPC), so I recorded the item as undisclosed. The report's table row "Signer key custody (HSM, IAM, etc.)" is a label, not a statement about this DVN.
- **Cloud.** The poisoned RPC nodes ran on GKE clusters in two Google Cloud regions (regions not named). That environment was rebuilt. The current hosting and the signer hosting are not stated.
- **Solo policy.** It refuses to sign as the only required DVN. This was first stated on 2026-04-19 and repeated on 2026-05-08 and 2026-05-18. The signer checks the channel's UlnConfig before signing.
- **Signers.** On-chain, the Ethereum DVN contract requires 2 of 3 signers.

**Was the failover design public before the report?** Not for LayerZero Labs' own DVN. Its external-to-internal failover first appears in the 2026-04-19 statement, after the exploit and before the report. What was public before the exploit was the reference Gasolina guidance for third-party operators. The 2026-03-05 guide said "2+ per chain recommended", "first URI is primary" and "add backup providers", which is a primary/backup pattern. A Wayback copy of the template `providers.json` from 2026-04-20 shows two Ethereum URIs with `quorum: 1`. It is three days past the cut-off, so I kept it out of the April column. Both gasolina repos return 404 today.

## Other operators

I picked six: Google Cloud, Nethermind, Horizen Labs, Polyhedra, Deutsche Telekom MMS and Canary. Most items are undisclosed. That is the finding, not a gap in the search.

- **Google Cloud.** Nothing on RPC, failover, client, keys, hosting or 1/1 policy in either snapshot. The 2023 launch posts are marketing only. Signers today: 2 of 3.
- **Nethermind.** In April 2024, LayerZero's docs described the DVN as spread "across multiple GCP Availability Zones" behind a load balancer. That text was gone from the page by September 2024. Nothing else was disclosed. On 2026-08-19 Nethermind said it is migrating its DVN operations away from LayerZero. LayerZero's metadata API lists the same contracts with the display name "Twinstake". Signers today: **1 of 2**.
- **Horizen Labs.** Nothing beyond a one-line description. Signers today: 2 of 2.
- **Polyhedra.** A proof-based DVN. LayerZero's 2024 docs say its zk proofs "can serve as" an on-chain light client. That describes what the technology can do, not the method in force, so I left the consensus method undisclosed, as I did for Canary's "can be configured" line. The client (Polyhedra's zkBridge) is disclosed. The rubric's "3 or more RPCs" test doesn't fit a proof-based DVN anyway. LayerZero's metadata marks all 45 of its mainnet DVN entries as deprecated. Its contract isn't the standard multisig, so there is no signer count.
- **Deutsche Telekom MMS.** Only hosting is disclosed: Open Telekom Cloud, with data centers in Germany and the Netherlands (LayerZero blog, 2025-05-21; repeated 2026-07-21). Signers today: **1 of 1**.
- **Canary.** The most disclosed of the six:
  - **Before the exploit:** its own Go client (not Gasolina), HSM keys inside the SecureWing stack, AWS Nitro enclaves. RPC sources were described only as redundancy, or as something that "can be configured", so the consensus method stays undisclosed for April.
  - **Today (2026-08-13 post):** a K-of-N quorum across independent RPC providers, with K and N not given. Nothing on what happens when the quorum fails, and no 1/1 policy.
  - **Signers today:** **1 of 1**, even though its docs talk about a K-of-N quorum of nodes.

## What this means for the grading rules

Applied literally, every operator is **grade 0** in both snapshots:

- **Behaviour on consensus failure** is undisclosed for everyone, and it is a core item.
- **LayerZero Labs** also lacks a key-custody mechanism. It meets two of the grade-1 and grade-2 conditions: 2-of-3 signers and the 1/1 refusal. It misses the RPC agreement count, and it runs only one client so far.
- **Deutsche Telekom, Canary and Nethermind/Twinstake** would be grade 0 on the signer count alone (1 required signature).

If the rubric should treat "requires an RPC quorum" as implying a halt, that is a rubric decision. I didn't infer it.

## The operator checklist

URL: https://docs.layerzero.network/v2/workers/off-chain/gasolina-implementation#production-hardening-checklist. The full items are in `checklist` in the JSON.

- **Before the exploit (snapshot of 2026-03-05):** no checklist. The guide recommended 2 or more RPCs per chain, with the first URI as primary.
- **v1 (first archived 2026-05-18, still there on 2026-06-06):** RPC quorum of 2 or more, at least 3 providers, all RPCs primary (no failover-only RPCs), HSM or KMS keys.
- **v2 (first archived 2026-10-13, same as the live page today):**
  - matching responses from 3 to 4 or more independent provider entities, where several URLs from one vendor count as one;
  - fail closed when the quorum can't be reached or sources disagree;
  - no failover-only RPCs, and preferably an operator-run node in the quorum;
  - signer threshold of 2 or more, isolated signers, KMS or HSM keys and no mnemonics;
  - client diversity (Rust or partner-written clients);
  - reviewed, multi-party changes to provider lists.

The OApp-facing "Production DVN Configuration" page (first archived 2026-06-06) adds diversity rules and the DVN tiers. One inconsistency: the Gasolina Overview page still says "2+ per chain recommended".

## Unconfirmed

- Whether LayerZero Labs' DVN now halts on RPC quorum failure. It is implied by "requires quorum" but never stated.
- The number of RPC responses that must agree, for LayerZero Labs and for Canary (K and N).
- Whether the Rust client Veritas is live, and whether LayerZero Labs' signing now needs both clients.
- LayerZero Labs' key custody mechanism, and where its signers run today.
- The LayerZero V2 whitepaper was not read for the April column. The Medium copy of the 2024 DVN explainer returned 403, but LayerZero's own copy of it was read.
- Signer thresholds on 2026-04-17 for every operator (not read; needs an archive node or the `UpdateQuorum`/`UpdateSigner` event history). Today's counts cover Ethereum only.
- Whether the 1-of-1 on-chain signer for Deutsche Telekom and Canary is itself a threshold or MPC key. If it is, the grade-0 signer rule may not reflect their real setup.
- Who runs the former Nethermind contracts labelled "Twinstake", and when that label was applied.
- When and why the Polyhedra DVN entries were marked deprecated.
- The Canary HackMD note (provider list) is by "Ali Azam". I couldn't confirm it is an official Canary document.
- The commit date of the reference `providers.json` with `quorum: 1`. The repos are now private or deleted.
- The 2024 Nethermind (GCP) and Polyhedra descriptions are LayerZero's words, not the operators'. They may have been stale by 2026.
- BWare Labs and P2P were not covered. LayerZero's metadata marks all of BWare's mainnet entries deprecated. LayerZero's 2024 docs said P2P's DVN runs "on GCP".
