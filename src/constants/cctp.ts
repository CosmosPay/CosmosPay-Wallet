/**
 * USDC out of Stellar through Circle's cross-chain transfer protocol, with Circle's forwarding
 * service minting on the destination (`lib/cctp.ts`, the `cctp` intent in `lib/txGuard.ts`).
 * Mainnet only: the gateway refuses a testnet key.
 *
 * Every id here is one the signing guard compares an envelope against, so a change in this file
 * widens or narrows what the wallet will sign — read it as a security diff. Each was read from the
 * ledger on 2026-12-07, not from a server's answer: the contracts from their own on-chain
 * interfaces and real mainnet transfers through them, the router's source from its contract meta.
 */

import type { NetworkId } from '@/constants/networks';

/** Circle's USDC on Stellar mainnet: the only asset this route moves. */
export const USDC_STELLAR = { code: 'USDC', issuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN' } as const;

/**
 * The least USDC the gateway bridges (its `CCTP_MIN_AMOUNT_STROOPS`; every quote reports it as
 * `minAmount`). A refusal under it carries only the code `invalid_amount`, so the swap screen says
 * the minimum from here when nothing else quotes.
 */
export const CCTP_MIN_AMOUNT = '1';

/** Stellar's domain in the protocol: what every message out of Stellar names as its source. */
export const CCTP_STELLAR_DOMAIN = 27;

/**
 * The TokenMessengerMinter: its `deposit_for_burn_with_hook` burns the USDC and emits the message.
 * It pulls the USDC with `transfer_from`, so an `approve` of exactly the burn precedes it.
 */
export const CCTP_TOKEN_MESSENGER_MINTER = 'CAE2G5Z77UP7GYPYGFOWFGW7C7J6I4YP2AFGSADRKQY62SYUFLPNFTXL';

/** USDC's Stellar Asset Contract: what the burn takes and the commission is paid in. */
export const USDC_SAC_MAINNET = 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75';

/**
 * The router the gateway puts the three calls in, so they run as one transaction under one
 * authorization: `exec(caller, [(contract, fn, args)])` (github: Creit-Tech/Stellar-Router-Contract).
 * Its only function is `exec` — no admin, no upgrade — and it cannot act for the account beyond
 * the tree of calls the account authorizes, which the guard reads node by node.
 */
export const CCTP_ROUTER = 'CBZV3HBP672BV7FF3ZILVT4CNPW3N5V2WTJ2LAGOAYW5R7L2D5SLUDFZ';

/**
 * The networks a transfer may mint on, with the protocol's domain and the USDC it mints there.
 * Each pair was checked on chain: the TokenMessengerMinter's `get_local_token(domain, token)`
 * answers Stellar's USDC for exactly these tokens, and Circle's forwarding fee API prices each
 * domain from Stellar. A row is added only after the same checks, never from a list a server sends.
 */
export const CCTP_ROUTES: readonly { chain: NetworkId; domain: number; token: string }[] = [
  { chain: 'eth', domain: 0, token: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' },
  { chain: 'avax', domain: 1, token: '0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e' },
  { chain: 'op', domain: 2, token: '0x0b2c639c533813f4aa9d7837caf62653d097ff85' },
  { chain: 'arb', domain: 3, token: '0xaf88d065e77c8cc2239327c5edb3a432268e5831' },
  { chain: 'solana', domain: 5, token: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' },
  { chain: 'base', domain: 6, token: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913' },
  { chain: 'pol', domain: 7, token: '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359' },
  { chain: 'monad', domain: 15, token: '0x754704bc059f8c67012fed69bc8a327a5aafb603' },
];

/**
 * The forwarding service's hook, version 0: "cctp-forward" padded to 24 bytes, a zero version and
 * a zero length. It asks Circle to mint on the destination and pay its gas out of the fee.
 */
export const CCTP_FORWARD_HOOK = '636374702d666f72776172640000000000000000000000000000000000000000';

/** The finality a transfer may ask for: fast (1000) or standard (2000). */
export const CCTP_FINALITIES: readonly number[] = [1000, 2000];

/** Stellar holds USDC in 7 decimals; the protocol carries 6, so a burn is a multiple of 10 stroops. */
export const CCTP_BURN_STEP = 10n;
