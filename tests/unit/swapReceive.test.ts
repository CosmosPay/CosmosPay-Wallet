/**
 * Typing what to receive in Swap (src/lib/swapReceive.ts). What is pinned: amounts tried are
 * rounded up at the pay field's places and what a route delivers is shown rounded down; a quote
 * counts once it delivers the figure and at most the slack more; the search lands on a route that
 * charges a rate and a fixed fee within its quote budget; a refresh that still delivers costs one
 * quote and keeps the amount; when nothing lands, the cheapest quote that delivers wins, else the
 * closest; a refusal before any quote is the route's own; and it never quotes the same amount twice.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RECEIVE_MAX_QUOTES, RECEIVE_SLACK_BPS } from '@/constants/swap';
import { ceilDecimal, delivers, fieldDecimals, findPay, firstPay, floorDecimal, nextPay } from '@/lib/swapReceive';

/** A route that keeps `fee` of what it is paid and charges `fixed` on top, at `rate`. */
const route = (rate: number, fee = 0, fixed = 0) => {
  const asked: string[] = [];
  const quote = async (pay: string) => {
    asked.push(pay);
    return { out: Math.max(0, (Number(pay) * (1 - fee) - fixed) * rate) };
  };
  return { asked, quote, outOf: (q: { out: number }) => q.out };
};

test('fieldDecimals: a token\'s own places, at most seven', () => {
  assert.equal(fieldDecimals(18), 7);
  assert.equal(fieldDecimals(6), 6);
  assert.equal(fieldDecimals(0), 0);
});

test('ceilDecimal rounds up at the field\'s places, without float noise', () => {
  assert.equal(ceilDecimal(1.1, 7), '1.1');
  assert.equal(ceilDecimal(1.00000001, 7), '1.0000001');
  assert.equal(ceilDecimal(2.000001, 6), '2.000001');
  assert.equal(ceilDecimal(2.5, 0), '3');
  assert.equal(ceilDecimal(0.1 + 0.2, 7), '0.3');
  assert.equal(ceilDecimal(0, 7), null);
  assert.equal(ceilDecimal(-1, 7), null);
  assert.equal(ceilDecimal(Number.NaN, 7), null);
});

test('floorDecimal never shows more than a route delivers', () => {
  assert.equal(floorDecimal(2.50000009, 7), '2.5');
  assert.equal(floorDecimal(99.99999999, 7), '99.9999999');
  assert.equal(floorDecimal(1.1, 7), '1.1');
  assert.equal(floorDecimal(0, 7), '');
});

test('delivers: the figure, and at most the slack more', () => {
  const over = 100 * (1 + RECEIVE_SLACK_BPS / 10_000);
  assert.equal(delivers(100, 100), true);
  assert.equal(delivers(over, 100), true);
  assert.equal(delivers(99.999, 100), false);
  assert.equal(delivers(over + 0.001, 100), false);
  assert.equal(delivers(0, 0), false);
});

test('firstPay: the last quote\'s rate first, then the listed prices, else nothing', () => {
  assert.equal(firstPay(50, { pay: 10, out: 25 }, 4), 20);
  assert.equal(firstPay(50, null, 4), 12.5);
  assert.equal(firstPay(50, null, null), null);
  assert.equal(firstPay(0, { pay: 10, out: 25 }, 4), null);
});

test('nextPay: proportional from one quote, the secant from two', () => {
  const aim = 100 * (1 + RECEIVE_SLACK_BPS / 20_000);
  assert.ok(Math.abs(nextPay(100, [{ pay: 10, out: 50 }])! - aim / 5) < 1e-9);
  // out = 5·pay − 2: the secant through two quotes lands on the aim exactly.
  const two = nextPay(100, [
    { pay: 10, out: 48 },
    { pay: 20, out: 98 },
  ])!;
  assert.ok(Math.abs(5 * two - 2 - aim) < 1e-9);
  // Two quotes that do not rise together say nothing about the slope: proportional again.
  assert.ok(Math.abs(nextPay(100, [{ pay: 10, out: 60 }, { pay: 20, out: 50 }])! - (20 * aim) / 50) < 1e-9);
  assert.equal(nextPay(100, []), null);
  assert.equal(nextPay(100, [{ pay: 10, out: 0 }]), null);
});

test('findPay lands on a route with a fee and a fixed charge within its quote budget', async () => {
  const r = route(0.25, 0.015, 0.4);
  const found = await findPay({ target: 100, first: firstPay(100, null, 0.25)!, decimals: 7, ...r });
  assert.ok(found);
  assert.ok(delivers(found.out, 100), `delivered ${found.out}`);
  assert.ok(r.asked.length <= RECEIVE_MAX_QUOTES);
  // What is returned is exactly what was quoted, at the field's places.
  assert.equal(r.asked[r.asked.length - 1], found.pay);
  assert.match(found.pay, /^\d+(\.\d{1,7})?$/);
});

test('findPay starts from a wild guess and still lands', async () => {
  const r = route(30_000, 0.01);
  const found = await findPay({ target: 1500, first: 1500, decimals: 7, ...r });
  assert.ok(found && delivers(found.out, 1500), `delivered ${found?.out}`);
});

test('a refresh that still delivers costs one quote and keeps the amount', async () => {
  const r = route(2, 0.01);
  const first = await findPay({ target: 50, first: 25, decimals: 7, ...r });
  assert.ok(first);
  const again = route(2, 0.01);
  const refreshed = await findPay({ target: 50, first: Number(first.pay), decimals: 7, ...again });
  assert.equal(again.asked.length, 1);
  assert.equal(refreshed?.pay, first.pay);
});

test('when nothing lands in the window, the cheapest quote that delivers wins', async () => {
  // A route whose output jumps: 10 pays 49, anything more pays far more.
  const asked: string[] = [];
  const quote = async (pay: string) => {
    asked.push(pay);
    return { out: Number(pay) <= 10 ? Number(pay) * 4.9 : Number(pay) * 6 };
  };
  const found = await findPay({ target: 50, first: 10, decimals: 7, quote, outOf: (q) => q.out });
  assert.ok(found && found.out >= 50);
  const delivering = asked.filter((p) => (Number(p) <= 10 ? Number(p) * 4.9 : Number(p) * 6) >= 50).map(Number);
  assert.equal(Number(found.pay), Math.min(...delivering));
  assert.ok(asked.length <= RECEIVE_MAX_QUOTES);
});

test('when no quote delivers, the closest one is returned for the screen to state', async () => {
  // A route capped at 40 whatever is paid.
  const quote = async (pay: string) => ({ out: Math.min(40, Number(pay)) });
  const found = await findPay({ target: 50, first: 30, decimals: 7, quote, outOf: (q) => q.out });
  assert.equal(found?.out, 40);
});

test('a refusal before any quote is the route\'s own; after one, the search ends with what it has', async () => {
  const refused = new Error('Amount is too low');
  await assert.rejects(
    findPay({ target: 1, first: 1, decimals: 7, quote: async () => Promise.reject(refused), outOf: () => 0 }),
    (e) => e === refused,
  );
  let n = 0;
  const found = await findPay({
    target: 100,
    first: 10,
    decimals: 7,
    quote: async (pay) => {
      if (n++) throw refused;
      return { out: Number(pay) * 5 };
    },
    outOf: (q) => q.out,
  });
  assert.equal(found?.out, 50);
});

test('a route that does not quote gives nothing', async () => {
  assert.equal(await findPay({ target: 1, first: 1, decimals: 7, quote: async () => null, outOf: () => 0 }), null);
});

test('findPay never asks for the same amount twice', async () => {
  // Whole units only: the step that would land is rounded back onto an amount already tried.
  const asked: string[] = [];
  const quote = async (pay: string) => {
    asked.push(pay);
    return { out: Number(pay) * 3 };
  };
  await findPay({ target: 10, first: 4, decimals: 0, quote, outOf: (q) => q.out });
  assert.equal(new Set(asked).size, asked.length);
});
