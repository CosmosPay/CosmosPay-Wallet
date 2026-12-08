/**
 * The way out of Stellar when the cross-chain route refuses it (the user's call, 2026-12-07: only
 * when the direct route does not take Stellar, and automatic even if it costs more). Three legs:
 *
 *   1. Stellar's market swaps what is paid into USDT0 (skipped when the wallet pays with USDT0);
 *   2. the bridge (lib/usdt0.ts) carries that USDT0 to an EVM network in `USDT0_RELAYS`;
 *   3. the cross-chain route takes it from there to what was asked for (skipped when the bridge
 *      itself lands it: USDT0 on that network).
 *
 * Both Stellar transactions are signed here, under one confirmation. Nothing is signed on the EVM
 * side: leg 2 pays the bridged USDT0 straight to the deposit address leg 3 opened, so the wallet
 * needs no gas there. The store runs the legs (`quoteViaUsdt0`, `submitViaUsdt0`); what decides
 * money is here, pure (tests/unit/usdt0Relay.test.ts).
 */
import { TRUSTLINE_RESERVE_XLM, USDT0_RELAYS } from '@/constants/usdt0';
import type { NetworkId } from '@/constants/networks';
import { fromMinorUnits, toMinorUnitsBig } from '@/lib/amount';
import { ApiRequestError } from '@/lib/apiError';
import type { CrossChainQuote, SwapQuote, Usdt0Quote } from '@/lib/cosmospay';
import type { Usdt0Route } from '@/lib/usdt0';

/** A network the bridge reaches, with the USDT0 contract it delivers there. */
export interface Usdt0Relay {
  chain: NetworkId;
  eid: number;
  /** Lowercase 0x address: the token leg 3 is quoted in. */
  token: string;
}

/** The three legs as the screen quoted them, and what they add up to. */
export interface RelayQuote {
  relay: Usdt0Relay;
  /** Stellar's market to USDT0; null when the wallet pays with USDT0 already. */
  toUsdt0: SwapQuote | null;
  /** The bridge, for the USDT0 leg 1 is expected to deliver. */
  bridge: Usdt0Quote;
  /** The cross-chain leg from the relay; null when the bridge lands the asset itself. */
  last: CrossChainQuote | null;
  /** What arrives, as the last leg estimates it. */
  amount: string;
  /** The floor the person confirms (`relayMinimum`). */
  minimum: string;
}

/**
 * The relays to try for a swap ending on `target`: the pinned rows whose network AND endpoint id
 * the routes list names (a route the gateway does not offer, or offers under another id, is not
 * one to bridge to), the destination's own network first.
 */
export function relayCandidates(target: NetworkId, routes: readonly Usdt0Route[] | null): Usdt0Relay[] {
  const listed = USDT0_RELAYS.filter((r) => (routes ?? []).some((x) => x.chain === r.chain && x.eid === r.eid));
  return [...listed.filter((r) => r.chain === target), ...listed.filter((r) => r.chain !== target)];
}

/** Does the bridge itself land the asset asked for, so there is no leg 3? */
export function landsDirectly(relay: Usdt0Relay, dest: { chain: string; contract: string | null }): boolean {
  return dest.chain === relay.chain && !!dest.contract && dest.contract.toLowerCase() === relay.token;
}

/**
 * Whether a failed quote from the direct route is one the relay may answer: the route itself
 * refused the pair (`provider_error`) or could not be reached. Never a request the gateway found
 * malformed, and never anything that is not the gateway's answer.
 */
export function relayAnswers(e: unknown): boolean {
  return e instanceof ApiRequestError && (e.code === 'provider_error' || e.code === 'provider_unavailable' || e.status >= 500);
}

/** Fixed point wide enough for every decimal the legs carry (7 on Stellar, 6 or 18 elsewhere). */
const WIDE = 18;
const wide = (v: string): bigint | null => toMinorUnitsBig(v, WIDE);
const plain = (n: bigint): string => {
  const s = fromMinorUnits(n, WIDE) ?? '0';
  return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
};

/**
 * The floor of the whole route: the last leg's minimum (the bridge's arrival when there is no last
 * leg), scaled down by how far leg 1 may fall short of its estimate. Leg 2 bridges what leg 1
 * actually delivers, so a leg 1 at its own minimum feeds the rest that much less. Null when a
 * number does not parse.
 */
export function relayMinimum(q: Pick<RelayQuote, 'toUsdt0' | 'bridge' | 'last'>): string | null {
  const base = wide(q.last ? q.last.destination.minimum : q.bridge.amountReceived);
  if (base === null) return null;
  if (!q.toUsdt0) return plain(base);
  const est = wide(q.toUsdt0.destination.estimated);
  const min = wide(q.toUsdt0.destination.minimum);
  if (est === null || min === null || est <= 0n || min > est) return null;
  return plain((base * min) / est);
}

/**
 * The USDT0 leg 1 put in the account: the balance after minus the balance before, capped at what
 * leg 1 estimated (a payment that happened to land in between is the person's, not the swap's).
 * Null when nothing arrived: the caller stops there.
 */
export function creditedUsdt0(before: string | null, after: string | null, estimate: string): string | null {
  const b = toMinorUnitsBig(before ?? '0', 7);
  const a = toMinorUnitsBig(after ?? '0', 7);
  const cap = toMinorUnitsBig(estimate, 7);
  if (b === null || a === null || cap === null) return null;
  const got = a - b < cap ? a - b : cap;
  return got > 0n ? fromMinorUnits(got, 7) : null;
}

/**
 * Whether a fresh bridge quote for `sent` keeps to the rate the person saw (`bps`, from the quote on
 * screen): its commission at most `sent × bps`, rounded up to the stroop so the gateway's own
 * rounding never trips it, and what arrives at least `sent` minus that. The guard then holds the
 * envelope to this quote; without this check a quote arriving at 0 would set its own floor.
 */
export function bridgeQuoteHonours(sent: string, bps: number, q: Pick<Usdt0Quote, 'feeAmount' | 'amountReceived'>): boolean {
  const s = toMinorUnitsBig(sent, 7);
  const fee = toMinorUnitsBig(q.feeAmount, 7);
  const got = toMinorUnitsBig(q.amountReceived, 7);
  if (s === null || fee === null || got === null || !Number.isInteger(bps) || bps < 0 || bps > 10_000) return false;
  const cap = (s * BigInt(bps) + 9_999n) / 10_000n;
  return fee >= 0n && fee <= cap && got >= s - cap && got <= s;
}

/**
 * Which legs of the relay go without the commission: a route charges it once, on the leg that runs
 * first (the user's call, 2026-12-07). With leg 1 (Stellar's market to USDT0), it pays and the
 * bridge and leg 3 are quoted with `routeLeg` and built after it (`routeAfter`). Paying from USDT0
 * already in the account, leg 3 pays and the bridge into its deposit goes without. The bridge alone
 * is one leg, and pays.
 */
export function relayFreeLegs(hasLeg1: boolean, hasLast: boolean): { bridge: boolean; last: boolean } {
  return { bridge: hasLeg1 || hasLast, last: hasLeg1 && hasLast };
}

/**
 * The XLM the relay needs beside what is paid: the bridge's fee ceiling, and the reserve of the
 * USDT0 trustline when the account has none yet (leg 1 adds it, it stays).
 */
export function relayXlmNeed(nativeFeeLimit: string, hasUsdt0Line: boolean): number {
  const fee = Number(nativeFeeLimit);
  return (Number.isFinite(fee) && fee > 0 ? fee : 0) + (hasUsdt0Line ? 0 : TRUSTLINE_RESERVE_XLM);
}

/** `a` ≥ `b`, exactly, for two decimal strings. False when either does not parse. */
export function atLeast(a: string, b: string): boolean {
  const x = wide(a);
  const y = wide(b);
  return x !== null && y !== null && x >= y;
}
