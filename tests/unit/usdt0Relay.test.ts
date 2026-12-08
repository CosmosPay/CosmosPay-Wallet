/**
 * The USDT0 relay out of Stellar (src/lib/usdt0Relay.ts). What is pinned: it bridges only to the
 * pinned relays the routes list under the same endpoint id, the destination's own network first;
 * the bridge lands the asset itself only when it is that relay's own USDT0; only the route's own
 * refusal (or its outage) hands a quote to the relay; the confirmed floor scales with leg 1's
 * slippage; leg 2 bridges what leg 1 credited, never more than it estimated; a re-quoted bridge
 * keeps to the rate the person saw; and the XLM asked for covers the trustline when it is missing.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TRUSTLINE_RESERVE_XLM, USDT0_RELAYS } from '@/constants/usdt0';
import { ApiRequestError } from '@/lib/apiError';
import type { CrossChainQuote, SwapQuote, Usdt0Quote } from '@/lib/cosmospay';
import type { Usdt0Route } from '@/lib/usdt0';
import {
  atLeast,
  bridgeQuoteHonours,
  creditedUsdt0,
  landsDirectly,
  relayAnswers,
  relayCandidates,
  relayFreeLegs,
  relayMinimum,
  relayXlmNeed,
} from '@/lib/usdt0Relay';

const ARB = USDT0_RELAYS.find((r) => r.chain === 'arb')!;
const OP = USDT0_RELAYS.find((r) => r.chain === 'op')!;
const routes: Usdt0Route[] = [
  { chain: 'eth', name: 'Ethereum', eid: 30101, receives: 'USDT' },
  { chain: 'arb', name: 'Arbitrum', eid: 30110, receives: 'USDT0' },
  { chain: 'op', name: 'Optimism', eid: 30111, receives: 'USDT0' },
];

const dexQuote = (estimated: string, minimum: string): SwapQuote => ({
  network: 'public',
  source: { asset: 'USDC', issuer: 'G', amount: '20' },
  fee: { asset: 'USDC', issuer: 'G', amount: '0.13', bps: 65, wallet: 'G' },
  swap: { asset: 'USDC', issuer: 'G', amount: '19.87' },
  destination: { asset: 'USDT0', issuer: 'G', estimated, minimum, slippageBps: 100 },
  path: [],
});
const bridgeQuote = (amountReceived: string, feeAmount = '0.1261'): Usdt0Quote => ({
  to: 'arb',
  eid: 30110,
  receives: 'USDT0',
  amount: '19.4',
  feeBps: 65,
  feeAmount,
  amountSent: amountReceived,
  amountReceived,
  nativeFee: '0.59',
  nativeFeeLimit: '0.71',
});
const lastQuote = (amount: string, minimum: string): CrossChainQuote => ({
  fee: { amount: '0.12528', bps: 65, asset: 'USDT0' },
  destination: { amount, minimum, asset: 'USDC' },
  timeEstimateSeconds: 22,
});

test('the pinned relays are lowercase EVM addresses with their endpoint ids', () => {
  for (const r of USDT0_RELAYS) {
    assert.match(r.token, /^0x[0-9a-f]{40}$/);
    assert.ok(Number.isInteger(r.eid) && r.eid > 30_000);
  }
});

test('relays: only the pinned ones the routes list with the same id, the destination first', () => {
  assert.deepEqual(relayCandidates('solana', routes).map((r) => r.chain), ['arb', 'op']);
  assert.deepEqual(relayCandidates('op', routes).map((r) => r.chain), ['op', 'arb']);
  // Ethereum is a route but not a pinned relay: never bridged to on the relay's behalf.
  assert.ok(!relayCandidates('eth', routes).some((r) => r.chain === 'eth'));
  // A route listed under another endpoint id is not the peer that was checked on chain.
  assert.deepEqual(relayCandidates('solana', [{ ...routes[1], eid: 1 }, routes[2]]).map((r) => r.chain), ['op']);
  assert.deepEqual(relayCandidates('solana', null), []);
  assert.deepEqual(relayCandidates('solana', []), []);
});

test('the bridge lands the asset itself only for that relay’s own USDT0', () => {
  assert.equal(landsDirectly(ARB, { chain: 'arb', contract: ARB.token.toUpperCase().replace('0X', '0x') }), true);
  assert.equal(landsDirectly(ARB, { chain: 'arb', contract: '0xaf88d065e77c8cc2239327c5edb3a432268e5831' }), false);
  assert.equal(landsDirectly(ARB, { chain: 'op', contract: OP.token }), false);
  assert.equal(landsDirectly(ARB, { chain: 'arb', contract: null }), false);
});

test('only the route’s own refusal or outage hands the quote to the relay', () => {
  const err = (status: number, code: string | null) => new ApiRequestError('u', status, code, 'm');
  assert.equal(relayAnswers(err(400, 'provider_error')), true);
  assert.equal(relayAnswers(err(503, 'provider_unavailable')), true);
  assert.equal(relayAnswers(err(500, null)), true);
  assert.equal(relayAnswers(err(400, 'validation_failed')), false);
  assert.equal(relayAnswers(err(429, 'rate_limited')), false);
  assert.equal(relayAnswers(new Error('offline')), false);
  assert.equal(relayAnswers(null), false);
});

test('the floor scales the last leg’s minimum by leg 1’s slippage', () => {
  // Leg 1 may deliver 1% less than it estimates, so everything after it may too.
  assert.equal(relayMinimum({ toUsdt0: dexQuote('20', '19.8'), bridge: bridgeQuote('19.87'), last: lastQuote('19.5', '19.3') }), '19.107');
  // Paying with USDT0: no leg 1, the last leg's own minimum.
  assert.equal(relayMinimum({ toUsdt0: null, bridge: bridgeQuote('19.87'), last: lastQuote('19.5', '19.3') }), '19.3');
  // No last leg: what the bridge lands, scaled the same way.
  assert.equal(relayMinimum({ toUsdt0: dexQuote('10', '9.9'), bridge: bridgeQuote('10'), last: null }), '9.9');
  // A leg 1 whose minimum is above its estimate, or a number that does not parse, gives no floor.
  assert.equal(relayMinimum({ toUsdt0: dexQuote('10', '11'), bridge: bridgeQuote('10'), last: null }), null);
  assert.equal(relayMinimum({ toUsdt0: null, bridge: bridgeQuote('x'), last: null }), null);
});

test('leg 2 bridges what leg 1 credited, never more than it estimated', () => {
  assert.equal(creditedUsdt0('0', '19.9', '20'), '19.9000000');
  assert.equal(creditedUsdt0(null, '19.9', '20'), '19.9000000');
  // USDT0 that was already there stays.
  assert.equal(creditedUsdt0('5', '24.9', '20'), '19.9000000');
  // A payment that landed in between is the person's: capped at the estimate.
  assert.equal(creditedUsdt0('0', '50', '20'), '20.0000000');
  assert.equal(creditedUsdt0('5', '5', '20'), null);
  assert.equal(creditedUsdt0('5', '4', '20'), null);
  assert.equal(creditedUsdt0('0', 'x', '20'), null);
});

test('a re-quoted bridge keeps to the commission rate the person saw', () => {
  // 65 bps of 19.4 is 0.1261: exactly that, and what arrives is the rest.
  assert.equal(bridgeQuoteHonours('19.4', 65, { feeAmount: '0.1261', amountReceived: '19.2739' }), true);
  assert.equal(bridgeQuoteHonours('19.4', 65, { feeAmount: '0', amountReceived: '19.4' }), true);
  // A higher commission, or an arrival below the rest, is refused.
  assert.equal(bridgeQuoteHonours('19.4', 65, { feeAmount: '0.2', amountReceived: '19.2' }), false);
  assert.equal(bridgeQuoteHonours('19.4', 65, { feeAmount: '0.1261', amountReceived: '0' }), false);
  // More arriving than was sent is not a quote of this transfer.
  assert.equal(bridgeQuoteHonours('19.4', 65, { feeAmount: '0', amountReceived: '20' }), false);
  assert.equal(bridgeQuoteHonours('19.4', 20_000, { feeAmount: '0', amountReceived: '19.4' }), false);
  assert.equal(bridgeQuoteHonours('x', 65, { feeAmount: '0', amountReceived: '19.4' }), false);
});

test('a relay charges the commission once, on the leg that runs first', () => {
  // Leg 1 pays: the bridge and leg 3 after it go without.
  assert.deepEqual(relayFreeLegs(true, true), { bridge: true, last: true });
  assert.deepEqual(relayFreeLegs(true, false), { bridge: true, last: false });
  // From USDT0 already here, leg 3 pays and the bridge into its deposit goes without.
  assert.deepEqual(relayFreeLegs(false, true), { bridge: true, last: false });
  // The bridge alone is one leg.
  assert.deepEqual(relayFreeLegs(false, false), { bridge: false, last: false });
});

test('the XLM asked for covers the bridge fee, and the trustline when it is missing', () => {
  assert.equal(relayXlmNeed('0.71', true), 0.71);
  assert.equal(relayXlmNeed('0.71', false), 0.71 + TRUSTLINE_RESERVE_XLM);
  assert.equal(relayXlmNeed('x', true), 0);
});

test('atLeast compares decimals exactly', () => {
  assert.equal(atLeast('19.107', '19.107'), true);
  assert.equal(atLeast('19.1070000001', '19.107'), true);
  assert.equal(atLeast('19.10699', '19.107'), false);
  assert.equal(atLeast('x', '1'), false);
});
