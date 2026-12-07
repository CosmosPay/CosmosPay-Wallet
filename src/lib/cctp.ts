/**
 * USDC out of Stellar through Circle's cross-chain transfer protocol: Stellar's USDC is burned and
 * Circle's forwarding service mints the same USDC, less its fee, on the destination — one Soroban
 * transaction the gateway builds (`/v1/cctp/*`) and the `cctp` intent of the signing guard checks.
 * No market, no slippage: the fee is known before the signature, so this is the cheapest way out
 * of Stellar for USDC wherever it reaches. Pure.
 */
import { CCTP_FORWARD_HOOK, CCTP_ROUTES, USDC_STELLAR } from '@/constants/cctp';
import type { NetworkId } from '@/constants/networks';
import { associatedTokenAddress, solanaKey, TOKEN_PROGRAM_ID } from '@/lib/solanaTx';
import { evmAddressToBytes32 } from '@/lib/usdt0';
import type { CctpQuote, SwapQuote } from '@/lib/cosmospay';

export type CctpRoute = (typeof CCTP_ROUTES)[number];

/** Is the asset Circle's USDC on Stellar (code AND issuer — never a bare code)? */
export const isUsdcOnStellar = (a: { code: string; issuer: string | null }): boolean =>
  a.code === USDC_STELLAR.code && a.issuer === USDC_STELLAR.issuer;

/**
 * The route that mints `dest`, when `dest` is exactly the USDC a pinned route mints on its network;
 * null otherwise. A Solana mint compares as written, an EVM contract without regard to case.
 */
export function cctpRouteFor(dest: { chain: NetworkId; contract: string | null }): CctpRoute | null {
  const route = CCTP_ROUTES.find((r) => r.chain === dest.chain);
  if (!route || !dest.contract) return null;
  const same = route.chain === 'solana' ? dest.contract === route.token : dest.contract.toLowerCase() === route.token;
  return same ? route : null;
}

/**
 * Where the protocol mints, as the 32 bytes the burn names: an EVM address right-aligned behind 12
 * zero bytes; on Solana the owner's USDC token account (Circle mints into the token account, never
 * the wallet key). Null when `owner` is not an address of the route's network.
 */
export function cctpMintRecipient(route: CctpRoute, owner: string): Uint8Array | null {
  if (route.chain !== 'solana') return evmAddressToBytes32(owner);
  try {
    return solanaKey(associatedTokenAddress(owner, route.token, TOKEN_PROGRAM_ID));
  } catch {
    return null;
  }
}

/** Lowercase hex to bytes; null on anything else. */
export function hexBytes(hex: string): Uint8Array | null {
  const h = hex.replace(/^0x/, '');
  if (h.length % 2 || /[^0-9a-f]/i.test(h)) return null;
  return Uint8Array.from(h.match(/../g) ?? [], (b) => parseInt(b, 16));
}

/**
 * The hook the burn carries: the forwarding service's version 0, or — when the owner has no USDC
 * token account on Solana yet — the same with the owner's key after it (length 33: a 0x01 flag,
 * then the key), which asks the forwarder to open that account before it mints. Null when the
 * setup form is asked for anywhere but Solana, or `owner` is not a Solana key.
 */
export function cctpHook(route: CctpRoute, owner: string, recipientSetup: boolean): Uint8Array | null {
  const base = hexBytes(CCTP_FORWARD_HOOK)!;
  if (!recipientSetup) return base;
  if (route.chain !== 'solana') return null;
  let key: Uint8Array;
  try {
    key = solanaKey(owner);
  } catch {
    return null;
  }
  if (key.length !== 32) return null;
  const out = new Uint8Array(65);
  out.set(base.subarray(0, 24));
  out[31] = 33;
  out[32] = 1;
  out.set(key, 33);
  return out;
}

/** A decimal string as an integer at 18 places, so two amounts compare exactly; null if it is not one. */
function scaled(v: string | null | undefined): bigint | null {
  const m = /^(\d+)(?:\.(\d{1,18}))?\d*$/.exec((v ?? '').trim());
  return m ? BigInt(m[1]) * 10n ** 18n + BigInt((m[2] ?? '').padEnd(18, '0')) : null;
}

/**
 * Of the routes that quoted, the one that delivers the most; the first listed wins a tie, so the
 * caller lists the one it prefers on equal terms first. Null when none quoted.
 */
export function cheapestRoute<T>(options: readonly { value: T; out: string | null }[]): T | null {
  let best: { value: T; n: bigint } | null = null;
  for (const o of options) {
    const n = scaled(o.out);
    if (n !== null && n > 0n && (!best || n > best.n)) best = { value: o.value, n };
  }
  return best?.value ?? null;
}

/**
 * Any other Stellar asset to USDC elsewhere, in two legs under one confirmation: Stellar's market
 * to USDC, then the USDC bridge for what that credited. Cheaper than the USDT0 relay wherever the
 * bridge reaches, so the swap screen weighs it against the cross-chain route like the direct one.
 */
export interface DexCctpQuote {
  /** Leg 1: Stellar's market to Stellar's USDC. */
  toUsdc: SwapQuote;
  /** Leg 2: the bridge, priced for leg 1's estimate. */
  bridge: CctpQuote;
  /** What arrives for leg 1's estimate. */
  amount: string;
  /** What arrives at worst: leg 2's figure scaled by leg 1's slippage. The floor the person confirms. */
  minimum: string;
}

/**
 * The two-leg floor: what the bridge says arrives for leg 1's estimate, times leg 1's minimum over
 * its estimate (leg 1 may deliver that much less, and so may leg 2). Null when a figure does not
 * parse or leg 1's minimum is above its estimate.
 */
export function dexCctpMinimum(dexEstimated: string, dexMinimum: string, bridgeReceived: string): string | null {
  const est = scaled(dexEstimated);
  const min = scaled(dexMinimum);
  const out = scaled(bridgeReceived);
  if (est === null || min === null || out === null || est <= 0n || min > est) return null;
  const floor = (out * min) / est;
  const whole = floor / 10n ** 18n;
  const frac = (floor % 10n ** 18n).toString().padStart(18, '0').slice(0, 7).replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : String(whole);
}

/**
 * A bridge leg re-quoted for what leg 1 actually credited keeps to what the person confirmed: the
 * same route, a commission rate no higher, and at least the confirmed floor arriving.
 */
export function cctpRequoteHonours(
  seen: { domain: number; feeBps: number },
  floor: string,
  fresh: { domain: number; feeBps: number; amountReceived: string },
): boolean {
  const got = scaled(fresh.amountReceived);
  const min = scaled(floor);
  return fresh.domain === seen.domain && fresh.feeBps <= seen.feeBps && got !== null && min !== null && got >= min;
}
