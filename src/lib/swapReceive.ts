/**
 * Typing what to receive in Swap (src/features/money/Swap.tsx). Every route the wallet uses is
 * quoted by the amount PAID: Stellar's market by send amount, the Solana and Monad markets, the
 * cross-chain route, the USDT0 and USDC bridges and the chains of them. So when the person types
 * the amount to receive, the amount to pay is searched for with real quotes: a first guess (the
 * pair's last quote, else the listed prices), a proportional step, then the secant through the
 * last two quotes, which lands exactly on a route whose output is a rate minus a fixed fee.
 *
 * A quote is taken once it delivers the typed figure and at most the slack more. The swap then
 * goes like any other, for the amount found and with that quote, so what the signing guard holds
 * the envelope to is still the amount in the "you pay" field and the quote on screen.
 */
import { RECEIVE_MAX_QUOTES, RECEIVE_SLACK_BPS } from '@/constants/swap';
import { STELLAR_DECIMALS, plainDecimal } from '@/lib/amount';

/** One quote: what an amount paid delivers. */
export interface ReceivePoint {
  pay: number;
  out: number;
}

/** The places an amount field takes for a token: its own, at most Stellar's seven. */
export function fieldDecimals(tokenDecimals: number): number {
  return Math.max(0, Math.min(STELLAR_DECIMALS, tokenDecimals));
}

/** Clears float noise before rounding at `decimals` places (1.1 × 10^7 is 11000000.000000002). */
const scaled = (n: number, decimals: number) => Number((n * 10 ** decimals).toPrecision(15));

/** `n` rounded UP at `decimals` places, as the plain decimal a field reads; null when not positive. */
export function ceilDecimal(n: number, decimals: number): string | null {
  if (!Number.isFinite(n) || n <= 0) return null;
  const s = plainDecimal(Math.ceil(scaled(n, decimals)) / 10 ** decimals, decimals);
  return Number(s) > 0 ? s : null;
}

/** `n` rounded DOWN at `decimals` places: what a route delivers is never shown as more than it is. */
export function floorDecimal(n: number, decimals: number): string {
  if (!Number.isFinite(n) || n <= 0) return '';
  return plainDecimal(Math.floor(scaled(n, decimals)) / 10 ** decimals, decimals);
}

/** Whether `out` delivers `target`, and at most `slackBps` more. */
export function delivers(out: number, target: number, slackBps = RECEIVE_SLACK_BPS): boolean {
  return target > 0 && out >= target && out <= target * (1 + slackBps / 10_000);
}

/** Where the search aims: the middle of that window, so a small move either way still lands in it. */
const aimFor = (target: number, slackBps: number) => target * (1 + slackBps / 20_000);

/**
 * The first amount to try for `target`: through the pair's last quote when there is one (its rate
 * net of fees), else through the listed prices (`outPerUnit`, what one unit paid delivers). Null
 * when neither is known: the search then starts from the figure itself and learns the rate from
 * its first quote, and the screen shows no guess.
 */
export function firstPay(target: number, last: ReceivePoint | null, outPerUnit: number | null): number | null {
  if (!(target > 0)) return null;
  if (last && last.pay > 0 && last.out > 0) return (last.pay * target) / last.out;
  if (outPerUnit !== null && outPerUnit > 0) return target / outPerUnit;
  return null;
}

/**
 * The next amount to pay for `target`. From one quote, the line through it and zero (the rate it
 * gave); from two, the secant through them, which also accounts for a fixed fee. The secant is
 * dropped for the proportional step when the two quotes do not rise together (noise between them)
 * or it lands under half or over double that step.
 */
export function nextPay(target: number, points: readonly ReceivePoint[], slackBps = RECEIVE_SLACK_BPS): number | null {
  const last = points[points.length - 1];
  if (!last || !(last.out > 0) || !(last.pay > 0) || !(target > 0)) return null;
  const aim = aimFor(target, slackBps);
  const proportional = (last.pay * aim) / last.out;
  const prev = points[points.length - 2];
  if (prev && prev.pay !== last.pay) {
    const slope = (last.out - prev.out) / (last.pay - prev.pay);
    if (slope > 0) {
      const secant = last.pay + (aim - last.out) / slope;
      if (secant >= proportional / 2 && secant <= proportional * 2) return secant;
    }
  }
  return Number.isFinite(proportional) && proportional > 0 ? proportional : null;
}

export interface ReceiveSearch<Q> {
  /** What the person typed to receive. */
  target: number;
  /** The first amount to pay to quote. */
  first: number;
  /** The places the pay field takes (`fieldDecimals`); each amount tried is rounded up to them. */
  decimals: number;
  /** One quote for an amount paid; null when the route does not quote. */
  quote: (pay: string) => Promise<Q | null>;
  /** What a quote delivers. */
  outOf: (q: Q) => number;
  maxQuotes?: number;
  slackBps?: number;
}

export interface ReceiveFound<Q> {
  /** The amount to pay, as the pay field holds it, and exactly what `quote` was asked for. */
  pay: string;
  quote: Q;
  out: number;
}

/**
 * Searches the amount to pay that delivers `target`. Returns the first quote that delivers it
 * within the slack; when none does within `maxQuotes`, the cheapest one that delivers it at all,
 * else the one that comes closest (the screen then says what it delivers). Null when the route
 * does not quote at all. A refusal before any quote (an amount under the route's minimum, say)
 * is thrown, so the screen shows the route's own reason; one after a quote ends the search.
 */
export async function findPay<Q>(s: ReceiveSearch<Q>): Promise<ReceiveFound<Q> | null> {
  const max = s.maxQuotes ?? RECEIVE_MAX_QUOTES;
  const slack = s.slackBps ?? RECEIVE_SLACK_BPS;
  const tried: ReceiveFound<Q>[] = [];
  let pay = ceilDecimal(s.first, s.decimals);
  while (pay !== null && tried.length < max && !tried.some((t) => t.pay === pay)) {
    let quote: Q | null;
    try {
      quote = await s.quote(pay);
    } catch (e) {
      if (!tried.length) throw e;
      break;
    }
    if (!quote) break;
    const out = s.outOf(quote);
    if (!Number.isFinite(out) || out < 0) break;
    const found = { pay, quote, out };
    tried.push(found);
    if (delivers(out, s.target, slack)) return found;
    const next = nextPay(s.target, tried.map((t) => ({ pay: Number(t.pay), out: t.out })), slack);
    pay = next === null ? null : ceilDecimal(next, s.decimals);
  }
  const enough = tried.filter((t) => t.out >= s.target).sort((a, b) => Number(a.pay) - Number(b.pay));
  if (enough.length) return enough[0];
  return tried.reduce<ReceiveFound<Q> | null>((best, t) => (!best || t.out > best.out ? t : best), null);
}
