# Cosmos Pay Wallet: Circle Developer Grant implementation plan (Arc + USDC)

## Summary

Cosmos Pay (https://cosmospay.lat, GitHub org https://github.com/CosmosPay) is a non-custodial, multichain wallet for Latin America, built by Leonardo Cagliero (Salta, Argentina) and currently financed by the Stellar Development Foundation. The product ships today as a browser extension (Chrome, Edge, Firefox), a desktop app (Tauri), an Android app, and a web app. Its core job is simple: local currency comes in through anchors and ramps, value is held as a stablecoin, and it goes back out in local currency.

This plan proposes making Circle's Arc a core settlement network inside the wallet, with USDC as the unit of value and Circle's Cross-Chain Transfer Protocol (CCTP) as the way USDC moves between chains. The wallet already integrates CCTP for moving USDC out of Stellar, already derives and registers an EVM account that includes Arc, and already has the EVM signing, send, and dapp-approval plumbing. What is proposed is to turn Arc into a first-class network users can hold, send, receive, and get paid in, and to pay Cosmos Pay payment intents on Arc (including the `CosmosPayIntents.sol` contract in the companion `cosmos-pay-arc` repository).

This document separates what is already shipped and verified in code from what is proposed as grant milestones. It also states honestly where Circle integrations are not met today and where traction data is missing.

## Grant fit

The official Circle grant page (fetched 16 Dec 2026) states the platform-alignment bar directly:

> "Arc is core to your flow of value, liquidity, or settlement and Circle products (e.g., USDC, Wallets, CCTP, Nanopayments, Gateway, and related services) are meaningful building blocks in your architecture."

And the FAQ minimum bar:

> "Three things: a working product, not an idea or a deck; a technical roadmap showing the role Circle products and Arc play in your architecture; and at least one Circle integration you can demonstrate on video."

Mapping this project to the page:

- **Working product.** Met today. Cosmos Pay is a shipped, non-custodial wallet live at cosmospay.lat, on four surfaces, with on-device key management, send and receive across many networks, swaps, and local-currency ramps.
- **Technical roadmap with Circle and Arc roles.** This document. Arc becomes the USDC settlement network for peer-to-peer payments and merchant charges inside the wallet; USDC is the held asset and gas token; CCTP is the inter-chain movement layer.
- **At least one Circle integration demonstrable on video.** Met today, with a caveat. The wallet already moves USDC with Circle's CCTP and Circle's forwarding service, today out of Stellar to eight destination chains (`src/lib/cctp.ts`, `src/constants/cctp.ts`, `tests/unit/cctpGuard.test.ts`). This is a live Circle integration that can be demonstrated on video now. Arc is not yet one of those CCTP destinations; adding it is a proposed milestone.

Use cases from the official page that genuinely fit:

- **Peer-to-peer payments (primary).** The page: "Launch instant, low-cost peer-to-peer payments with stablecoin-native transfers and deterministic settlement." The wallet is a P2P send/receive product; Arc's USDC-as-gas and sub-cent settlement fit small transfers that are uneconomic elsewhere.
- **Stablecoin FX (secondary, honest scope).** The page: "Build real-time onchain stablecoin FX products with transparent pricing, instant settlement, and predictable fees." Cosmos Pay already moves between local currency and USDC through ramps; Arc presets include EURC alongside USDC in the sibling repos, which supports a USDC/EURC FX surface. We scope this modestly and do not claim an FX engine exists today.
- **Treasury management (light).** The page mentions "transfers, compliance tooling, and programmable liquidity management." The merchant side (a shop charging in USDC on Arc and settling directly, via the payment intents contract) is a narrow treasury-adjacent fit. We do not claim embedded-wallet or compliance tooling, because the wallet is non-custodial and holds no merchant funds.

Use cases we do **not** force-fit: prediction markets, lending and borrowing, and fully autonomous agentic activity are not part of this wallet. The companion MCP server can create Arc payment links programmatically (merged, see below), which is an agent-adjacent surface, but we present it only as a secondary note, not a claim to "agentic economic activity."

Circle products that genuinely fit, and those that do not:

- **USDC:** core. The unit of value, and the Arc gas token.
- **CCTP:** core. Already integrated (Stellar origin); proposed to extend to Arc.
- **Arc:** proposed settlement network.
- **EURC:** fits a modest stablecoin-FX surface; present in sibling-repo Arc presets.
- **Circle Wallets, Gateway, Nanopayments:** not currently used. Cosmos Pay is non-custodial with its own on-device key management and its own gateway (the Cosmos Pay community server), so Circle Wallets and Circle Gateway do not map cleanly. We flag this honestly rather than force-fit, and treat them as open questions (see Risks).

## What is already built on Arc and Circle (verified)

### In this repository (CosmosPay-Wallet), verified in code

1. **The wallet already registers an Arc address.** The wallet derives one EVM account (the same 0x address across its EVM networks) and registers it with the community server as both a Monad and an Arc address, each proven by the EVM key with EIP-191 `personal_sign`.
   - `src/constants/walletAddresses.ts`: `ADDRESS_CHAINS = ['stellar', 'solana', 'monad', 'arc']`.
   - `src/lib/walletAddresses.ts`: `walletChainAddresses()` pushes `{ chain: 'arc', address: evm }`; `signAddressesMessage()` signs Arc with `signEvmDigest(personalSignDigest(...))`.
   - This is gated by the diagnostics switch and is an internal ownership proof only; it moves no value and never passes through the signing gate.
2. **The wallet already integrates Circle CCTP for USDC, out of Stellar.** USDC is burned on Stellar and minted on the destination by Circle's forwarding service, built as one Soroban transaction and checked by the signing guard as a template.
   - `src/constants/cctp.ts`: the TokenMessengerMinter, the router, `CCTP_ROUTES` (eth, avax, op, arb, solana, base, pol, monad), the forwarding hook, finalities, and the burn step. Each id is read from the ledger and is compared against every envelope.
   - `src/lib/cctp.ts` and `src/state/store.ts` (the `cctp` flow): quotes two routes (the USDC bridge and the cross-chain route) and takes whichever delivers more.
   - `src/constants/txGuard.ts`: the `cctp` intent in `CRITICAL_OPS`, matched as a template, not just bounded.
   - `tests/unit/cctpGuard.test.ts`: builds the envelopes from a real mainnet transfer.
   - Honest limit: Arc is **not** in `CCTP_ROUTES` yet, so the wallet does not bridge USDC to or from Arc today.
3. **The EVM plumbing to add Arc is present.** One EVM account across sixteen EVM networks, an EVM send path (`src/lib/networkSend.ts`), an EIP-1193 dapp provider (`extension-src/inpage.js`, `src/lib/evmDapp.ts`), WalletConnect EVM, and an approval window that decodes before signing. Arc is a standard EVM chain (chain id 5042 mainnet, 5042002 testnet), so this is reuse, not new infrastructure.
4. **Honest gaps in this repo.** Arc is **not** in the wallet's network registry (`src/constants/networks.ts` and `src/constants/chains.ts` contain no Arc entry). Today the wallet does not show USDC-on-Arc balances, cannot send or receive on Arc, and cannot pay a Cosmos Pay payment intent on Arc. The CHANGELOG contains no Arc shipping entry for the wallet.

### In the companion repository (cosmos-pay-arc), verified in code

- `contracts/CosmosPayIntents.sol`: a payment-intent contract on Arc. `create(id, amount, memo)`, `pay(id)`, `get(id)`, `canPay(id, payer)`, and two events (`IntentCreated`, `IntentPaid`). It never holds funds; `pay` moves USDC straight from payer to merchant via `transferFrom` and reverts if the transfer returns false. USDC is the fixed `0x3600...0000` ERC-20 interface (6 decimals).
- `test/CosmosPayIntents.t.sol`: 12 tests including a fuzz run and a token that fails without reverting (per the README).
- `scripts/deploy.mjs`: compiles and deploys to Arc mainnet (5042) or testnet (5042002).
- `app/index.html`: a mini app to charge, share a link with a QR, pay, and read the receipt.
- Honest limit: the README's Status section says deployment addresses land in `deployment.json` "once the deploy script runs." There is no claim of a mainnet or testnet deployment, and no funded Arc key is claimed.

### In sibling repositories (merged PRs, for context)

Arc was merged as a native payment settlement chain across the Cosmos Pay backend and tooling (not in this wallet):

- Community Server #168: Arc settled natively as a fourth chain (`chain: "arc"`), EIP-681 links with Arc chain ids, USDC via the 6-decimal `0x3600...` interface, dual-emitter dedupe, forwarders via CREATE2. The PR states plainly: "nothing was funded or deployed," and "No transaction was sent, because no funded Arc key exists."
- Developer Platform #209, CosmosJS SDK #39, MCP #8, Discord Bot #6: Arc added as a payment chain in the dashboard, SDK, MCP tool, and Discord bot. Each PR states it works only once the server PR is deployed, and that real Arc mainnet or testnet payments were not verified.

The net picture: Arc is wired into Cosmos Pay's payment backend and tooling at the code level, with read-only checks against real Arc nodes, but nothing is deployed or funded on Arc, and the wallet itself does not yet treat Arc as a usable network.

## Current architecture of this product, and where Arc and Circle plug in

Cosmos Pay is an Astro + Vite + React (TSX) app, packaged as an MV3 extension, a Tauri desktop and Android app, and a web app. The relevant layers and their Arc/Circle touch points:

- **Key management (on device).** One 12-word BIP-39 phrase derives one address per network family, including one shared EVM 0x account (`src/lib/chainAddresses.ts`). The Arc address is that same EVM account. Vault is AES-256-GCM, PBKDF2-derived; keys never leave the device.
  - Arc/Circle plug-in point: no new keys are needed for Arc. The existing EVM account is the Arc account.
- **Balances (read-only).** Each network reads its own public endpoint; a failed read shows "unavailable," never zero (`src/lib/networkBalances.ts`, `src/constants/networks.ts`).
  - Arc/Circle plug-in point: a new Arc entry whose balance read is the USDC `0x3600...` ERC-20 `balanceOf` on the Arc RPC.
- **Send (signs on device).** EVM sends go through `src/lib/networkSend.ts`; node identity (chain id) is checked before signing; one send is capped by `SEND_FEE_RESERVE`.
  - Arc/Circle plug-in point: Arc is an EVM chain; the send path extends to it with the Arc chain ids and the USDC contract.
- **Dapp signing and approval.** `src/app/ApprovePopup.tsx`, `src/lib/evmDapp.ts`, and the EVM provider decode and bound every request; the signing guard (`src/lib/txGuard.ts`) refuses what it cannot decode.
  - Arc/Circle plug-in point: paying a `CosmosPayIntents.pay(id)` call on Arc is an `eth_sendTransaction` the approval window already knows how to render and bound; `approve` + `pay` is the standard ERC-20 two-step.
- **USDC movement across chains (Circle CCTP).** `src/lib/cctp.ts`, `src/constants/cctp.ts`, the `cctp` guard template, and `tests/unit/cctpGuard.test.ts`.
  - Arc/Circle plug-in point: add Arc to `CCTP_ROUTES` (a Stellar to Arc destination) once Circle's TokenMessengerMinter `get_local_token` and forwarding-fee API confirm Arc, following the file's own rule that a route is added only after on-chain checks.
- **Local-currency ramps.** `src/lib/p2pRamp.ts`, `src/lib/qrCharge.ts`: buy and sell local currency, charge by QR; delivered to the wallet's own EVM address.
  - Arc/Circle plug-in point: these already target an EVM address. If Arc is an offered network in the ramp market, received USDC can land on Arc.
- **Address registration (counting).** `src/lib/walletAddresses.ts` already registers the Arc address with the server.

## Proposed architecture

Arc becomes a first-class network object in the wallet, with USDC as its only held asset and its gas token, reusing the existing EVM account and signing paths:

```
                 one BIP-39 phrase -> one EVM 0x account (already derived)
                                           |
         +---------------------------------+----------------------------------+
         |                   |                        |                        |
   hold USDC on Arc    send/receive USDC         pay a Cosmos Pay          move USDC in
   (balanceOf on       on Arc (P2P), QR          payment intent on         via Circle CCTP
   0x3600...)          receive                   Arc (EIP-681 link or      (Stellar->Arc,
                                                 CosmosPayIntents.pay)      and other->Arc)
                                                       |
                                              txGuard decode + bound
                                              (approve exact amount, pay)
```

Settlement rule: value is held and moved as USDC, Arc is the low-cost settlement rail, and CCTP is the only sanctioned way USDC crosses chains. Nothing new touches the key model; every Arc action is an EVM transaction signed on device and decoded by the existing guard.

## Milestones

All amounts are **proposals in USDC**, to be agreed during the grant's milestone-design step. They are sized to the page's guidance ("Most grants land between $10,000 and $20,000. Awards of $25,000 or more need demonstrated traction and a wider scope"). Because traction data for the wallet is not yet filled in (see Verification notes and the `[TO FILL]` markers), the realistic near-term baseline is M1 through M3; M4 and M5 are contingent on traction and on Circle's interest in the FX and merchant surfaces.

| # | Milestone | Key deliverables | Acceptance criteria | Proposed USDC |
|---|-----------|------------------|---------------------|---------------|
| M1 | Arc as a first-class network in the wallet | Arc entry in `src/constants/networks.ts`/`chains.ts` (ids 5042 / 5042002, USDC `0x3600...`, explorers); USDC-on-Arc balance read; send and receive USDC on Arc; QR receive; test and main modes | Send and receive real USDC on Arc testnet from the shipped wallet, shown on video; balance read verified; unit tests for Arc chain-id checks and amount handling (6 vs 18 decimals) | 12,000 |
| M2 | Pay Cosmos Pay payment intents on Arc | Pay an EIP-681 Arc link from the wallet; pay a `CosmosPayIntents.pay(id)` intent (approve exact amount, then pay) through the approval window; a `txGuard` path (template or bound) for the Arc intent call; deploy `CosmosPayIntents.sol` to Arc testnet, then mainnet, recording `deployment.json` | A charge created on the server (or the contract) is paid from the wallet on Arc testnet and the `IntentPaid`/settlement is read back, on video; guard refuses an over-amount or wrong-recipient envelope; contract deployed and address published | 15,000 |
| M3 | CCTP to and from Arc | Add Arc to `CCTP_ROUTES` after on-chain `get_local_token` and forwarding-fee checks (Stellar to Arc); inbound consolidation of USDC from other chains to Arc via CCTP; `cctpGuard` cases for Arc | A real USDC CCTP transfer with Arc as destination completes and is verified on-chain, on video; guard test cases added with real figures; Arc route refused when Circle's checks do not pass | 15,000 |
| M4 | Merchant charge in USDC on Arc | Charge-in-USDC surface tied to the Arc payment intent contract and the mini app; receipt reading in the wallet; optional ramp delivery to Arc | A merchant charge is created and paid in USDC on Arc, settled directly to the merchant, verified on-chain, on video | 10,000 |
| M5 | Stablecoin-FX surface (USDC/EURC on Arc) | EURC-on-Arc balance and a USDC/EURC view with transparent pricing; diagnostics counting of Arc activity surfaced | A USDC/EURC balance and conversion view works on Arc testnet, on video; honest pricing shown | 8,000 |

Suggested total: 60,000 USDC across five milestones. Sizing note: each milestone sits in the page's typical 10,000 to 20,000 band. We do not propose any single 25,000+ milestone, because that tier "need[s] demonstrated traction," which is not yet documented here. If Circle prefers a smaller first grant, M1 and M2 (27,000) deliver a demonstrable Arc payment on the shipped wallet and a deployed contract on their own.

## Risks and open questions

- **No funded Arc deployment yet.** Across all Cosmos Pay repos, nothing is deployed or funded on Arc (stated in PR #168 and the cosmos-pay-arc README). M2 includes the first real deployment. A small USDC balance on Arc is needed for gas, since Arc pays gas in USDC.
- **Mainnet relayer and deposit addresses.** The server's Arc deposit-address and merchant-fee features require an `ARC_RELAYER_PRIVATE_KEY` and USDC float (PR #168). Open amounts and deposit addresses on Arc are an operator step the wallet depends on for some flows.
- **CCTP route must pass Circle's own checks.** `src/constants/cctp.ts` states a route is added only after `get_local_token` and the forwarding-fee API confirm it. Arc as a CCTP domain must be confirmed with Circle before M3 can ship; if Arc is not a CCTP domain, M3 reduces to inbound-only or is rescoped.
- **Circle Wallets, Gateway, Nanopayments do not map today.** The wallet is non-custodial with its own gateway. We would welcome Circle's guidance on whether any of these fit; we will not claim an integration we do not build.
- **Arc logo and brand terms.** Noted in the sibling PRs (Circle Brand Use Policy, "actively building on Arc"). Used only to identify the network. Confirm terms before shipping the mark in the wallet.
- **Reduced-motion, accessibility, and five-language copy** are product constraints (see CLAUDE.md); Arc screens must meet them, which adds scope but no new risk.
- **Traction is unverified here.** The team is real (Leonardo Cagliero, Salta; financed by the Stellar Development Foundation) and the product is shipped, but usage, volume, MAU, pilots, partnerships, and revenue are not documented in this repository and are marked `[TO FILL]` below.

## Demo video plan for the Circle integration

Two demos, in order of what is demonstrable today:

1. **Live today: USDC via Circle CCTP out of Stellar (the shipped wallet).** Record the wallet moving USDC from Stellar to one of the eight current CCTP destinations (for example Base or Arbitrum), narrating that USDC is burned on Stellar and minted by Circle's forwarding service on the destination, and that the signing guard decodes and bounds the envelope before the key touches it (`src/lib/cctp.ts`, `tests/unit/cctpGuard.test.ts`). This satisfies the FAQ's "at least one Circle integration you can demonstrate on video" now.
2. **Grant deliverable: USDC on Arc.** After M1 and M2, record: holding USDC on Arc; a P2P USDC send and receive on Arc; creating a Cosmos Pay payment intent and paying it on Arc from the wallet (approve exact amount, then `pay`), with the `IntentPaid` receipt read back on-chain. After M3, record a USDC CCTP transfer with Arc as destination. Each clip shows the on-chain transaction on the Arc explorer.

For the current milestone-size claim ("working product, roadmap, one demonstrable Circle integration"), demo 1 is sufficient and real today; demo 2 is the grant's output.

## Verification notes (what could not be verified)

- **Wallet Arc support does not exist yet.** Confirmed by grep: no Arc entry in `src/constants/networks.ts` or `src/constants/chains.ts`; the wallet cannot hold, send, receive, or pay on Arc today. Only `walletAddresses.ts` and the CCTP/EVM plumbing reference Arc or Circle.
- **CCTP is Stellar-origin only.** `CCTP_ROUTES` lists eth, avax, op, arb, solana, base, pol, monad. Arc is not a CCTP route in the wallet.
- **No Arc deployment or funding anywhere.** The cosmos-pay-arc README Status section claims no deployment; PR #168 explicitly states nothing was funded or deployed and no Arc transaction was sent. `deployment.json` is created only when the deploy script runs.
- **Sibling-repo Arc payment support is code-level, not deployed.** PRs #209, #39, #8, #6 each state Arc works only once the server PR is deployed and that real Arc payments were not verified.
- **No contract addresses are asserted.** This document names no deployed Arc contract address, because none is verified.
- **Traction data is absent from the repositories.** The following must be filled by the founder before submission and are not inferable from code:
  - `[TO FILL: monthly active users / wallets created]`
  - `[TO FILL: USDC or total transaction volume, and over what period]`
  - `[TO FILL: ramp volume (local currency in/out), by country]`
  - `[TO FILL: any pilots, merchant partners, or anchor partnerships]`
  - `[TO FILL: revenue, if any, and the path to financial independence Circle weights]`
  - `[TO FILL: Stellar Development Foundation grant/financing details to the extent shareable]`
  - `[TO FILL: team size and named technical owners beyond the founder]`
- **Business claims kept minimal by instruction.** Only the stated known facts (non-custodial wallet for Latin America, startup financed by the Stellar Development Foundation, founded by Leonardo Cagliero in Salta, Argentina, currently running on Stellar) are asserted. No users, volume, revenue, partners, pilots, or deployments are claimed.
