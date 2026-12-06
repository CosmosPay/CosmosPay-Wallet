/**
 * Swaps on their way to another network (src/lib/pendingSwaps.ts). The regression: a swap of USDC
 * on Stellar to USDT0 on Arbitrum said "on its way", and then nothing in the wallet showed the
 * USDT0 until it landed — Arbitrum's USDT0 was not held yet, so it had no row at all. What is
 * pinned: the expected output shows as pending on the destination asset (a row at zero when it is
 * not held yet, the existing row otherwise), matched however the token's contract is spelled; the
 * amounts and the total stay what is held; a swap stops showing once the gateway settles it or it
 * is too old; and what storage hands back is checked before it is shown.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  livePendingSwaps,
  parseStoredPendingSwaps,
  pendingCrossChainSwap,
  pendingSwapSettled,
  pendingSwapsStorageKey,
  pendingUsdt0Transfer,
  usdt0Destination,
  withPendingRows,
  withPendingSwap,
  type PendingSwap,
} from '@/lib/pendingSwaps';
import { listedRows, networkSummaries } from '@/lib/assetList';
import { chainRows, computePortfolio, networkRows, rowKey } from '@/lib/portfolio';
import { PENDING_SWAPS_MAX, PENDING_SWAP_MAX_AGE_MS } from '@/constants/pendingSwaps';
import { CHAIN_TOKENS } from '@/constants/chains';
import type { AccountState, PriceInfo } from '@/lib/stellar';

const NOW = Date.UTC(2026, 11, 6, 18, 1, 14);
const ARB_USDT0 = '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9';
const STELLAR_USDC = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
const prices: Record<string, PriceInfo> = { XLM: { usd: 0.25, change24h: 0 } as PriceInfo };

const account = (balances: AccountState['balances']): AccountState => ({ exists: true, balances, xlm: 0, subentryCount: 0 });
const stellarUsdc = account([
  { code: 'XLM', issuer: null, balance: '20', isNative: true },
  { code: 'USDC', issuer: STELLAR_USDC, balance: '4.8', isNative: false },
]);

/** The swap the user reported: 0.2 USDC on Stellar to USDT0 on Arbitrum, through the cross-chain route. */
const reported = (publicToken?: string) =>
  pendingCrossChainSwap(
    { id: 'xs_1', amountOutEstimated: '0.199', ...(publicToken ? { publicToken } : {}) },
    // The cross-chain route spells the contract its own way: EIP-55 here.
    { chain: 'arb', symbol: 'USDT0', contract: '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9' },
    NOW,
  );

test('the reported swap: USDT0 on Arbitrum, not held yet, is listed with what is on its way', () => {
  const p = reported();
  assert.ok(p);
  // Arbitrum read, no USDT0 there yet: without the swap there is no row for it at all.
  const extra = networkRows({ arb: { native: 0n, [ARB_USDT0]: 0n } }, prices);
  const { rows, total } = computePortfolio(stellarUsdc, prices, 'public', extra);
  assert.equal(listedRows(rows).some((r) => r.network === 'arb'), false);

  const shown = listedRows(withPendingRows(rows, [p], prices));
  const usdt0 = shown.find((r) => r.network === 'arb');
  assert.ok(usdt0, 'the destination is listed while the swap is on its way');
  assert.equal(usdt0.code, 'USDT0');
  assert.equal(usdt0.amount, 0, 'nothing is held there yet');
  assert.equal(usdt0.pending, 0.199);
  assert.equal(usdt0.price, 1, 'a registry stablecoin is priced like its held row');
  // The same row the balance read will produce when it lands, so the list does not jump.
  assert.equal(rowKey(usdt0), `arb:${ARB_USDT0}`);
  // The total is what is held; the pending amount is beside it, never in it.
  assert.equal(
    withPendingRows(rows, [p], prices).reduce((s, r) => s + (r.value ?? 0), 0),
    total,
  );
  // The network filter counts Arbitrum as holding something.
  const summary = networkSummaries(shown, ['stellar', 'arb'], () => true).find((s) => s.id === 'arb');
  assert.equal(summary?.status, 'held');
});

test('a destination already held keeps its balance and shows the pending amount beside it', () => {
  const p = reported();
  assert.ok(p);
  const extra = networkRows({ arb: { native: 0n, [ARB_USDT0]: 1_500_000n } }, prices);
  const rows = computePortfolio(null, prices, 'public', extra).rows;
  const merged = withPendingRows(rows, [p], prices);
  assert.equal(merged.length, rows.length, 'no second row for the same asset');
  const usdt0 = merged.find((r) => r.network === 'arb')!;
  assert.equal(usdt0.amount, 1.5);
  assert.equal(usdt0.value, 1.5);
  assert.equal(usdt0.pending, 0.199);
  // The input rows are not touched.
  assert.equal(rows.find((r) => r.network === 'arb')!.pending, undefined);
});

test('two swaps to one asset add up; one to another network is its own row', () => {
  const a = reported()!;
  const b = { ...a, id: 'xs_2', amount: '1.001' };
  const c = pendingCrossChainSwap({ id: 'xs_3', amountOutEstimated: '0.5' }, { chain: 'op', symbol: 'USDT0', contract: '0x01bff41798a0bcf287b996046ca68b395dbc1071' }, NOW)!;
  const merged = withPendingRows([], [a, b, c], prices);
  assert.equal(merged.length, 2);
  assert.ok(Math.abs(merged.find((r) => r.network === 'arb')!.pending! - 1.2) < 1e-9);
  assert.equal(merged.find((r) => r.network === 'op')!.pending, 0.5);
});

test('Monad and Solana: matched to the chain rows, EVM hex in any case, base58 exactly', () => {
  const monadUsdt0 = CHAIN_TOKENS.monad.find((t) => t.symbol === 'USDT0')!;
  const solUsdc = CHAIN_TOKENS.solana.find((t) => t.symbol === 'USDC')!;
  const rows = chainRows({ monad: { native: 0n, [monadUsdt0.asset]: 2_000_000n }, solana: { native: 0n } }, 'mainnet', prices);
  const toMonad = pendingCrossChainSwap({ id: 'm', amountOutEstimated: '3' }, { chain: 'monad', symbol: 'USDT0', contract: monadUsdt0.asset.toLowerCase() }, NOW)!;
  const toSolana = pendingCrossChainSwap({ id: 's', amountOutEstimated: '4' }, { chain: 'solana', symbol: 'USDC', contract: solUsdc.asset }, NOW)!;
  const merged = withPendingRows(rows, [toMonad, toSolana], prices);
  const monad = merged.filter((r) => r.chain === 'monad' && r.code === 'USDT0');
  assert.equal(monad.length, 1);
  assert.equal(monad[0].pending, 3);
  // Solana's USDC is not held: a row at zero, shaped like chainRows' so it opens the same screen.
  const sol = merged.find((r) => r.chain === 'solana' && r.code === 'USDC')!;
  assert.equal(sol.amount, 0);
  assert.equal(sol.pending, 4);
  assert.equal(sol.asset, solUsdc.asset);
  // A mint spelled in another case is another mint.
  const wrongCase = { ...toSolana, asset: solUsdc.asset.toLowerCase() };
  const other = withPendingRows(chainRows({ solana: { native: 0n, [solUsdc.asset]: 1n } }, 'mainnet', prices), [wrongCase], prices);
  assert.equal(other.filter((r) => r.code === 'USDC').length, 2);
});

test('a coin arrives as the network coin; Stellar assets by code and issuer', () => {
  const eth = pendingCrossChainSwap({ id: 'e', amountOutEstimated: '0.01' }, { chain: 'base', symbol: 'ETH', contract: null }, NOW)!;
  assert.equal(eth.asset, 'native');
  assert.equal(eth.symbol, 'ETH');
  const usdc = pendingCrossChainSwap({ id: 'u', amountOutEstimated: '2' }, { chain: 'stellar', symbol: 'USDC', contract: STELLAR_USDC }, NOW)!;
  const xlm = pendingCrossChainSwap({ id: 'x', amountOutEstimated: '9' }, { chain: 'stellar', symbol: 'XLM', contract: null }, NOW)!;
  const rows = computePortfolio(stellarUsdc, prices, 'public', networkRows({ base: { native: 0n } }, prices)).rows;
  const merged = withPendingRows(rows, [eth, usdc, xlm], prices);
  assert.equal(merged.find((r) => r.code === 'USDC' && r.issuer === STELLAR_USDC)!.pending, 2);
  assert.equal(merged.find((r) => r.isNative)!.pending, 9);
  assert.equal(merged.find((r) => r.network === 'base' && r.asset === 'native')!.pending, 0.01);
});

test('the USDT0 bridge pays USDT on Ethereum, USDT0 elsewhere, and Polygon’s renamed contract', () => {
  assert.equal(usdt0Destination('eth', 'USDT')?.asset, '0xdac17f958d2ee523a2206206994597c13d831ec7');
  assert.equal(usdt0Destination('arb', 'USDT0')?.asset, ARB_USDT0);
  assert.equal(usdt0Destination('pol', 'USDT0')?.asset, '0xc2132d05d31c914a87c6611c10748aeb04b58e8f');
  assert.equal(usdt0Destination('monad', 'USDT0')?.symbol, 'USDT0');
  assert.equal(usdt0Destination('stellar', 'USDT0'), null);
  const p = pendingUsdt0Transfer({ id: 'u0', amountReceived: '10', publicToken: 'tok' }, 'arb', 'USDT0', NOW)!;
  assert.deepEqual(
    { route: p.route, network: p.network, asset: p.asset, symbol: p.symbol, amount: p.amount, shared: p.shared, publicToken: p.publicToken },
    { route: 'usdt0', network: 'arb', asset: ARB_USDT0, symbol: 'USDT0', amount: '10', shared: true, publicToken: 'tok' },
  );
});

test('a swap made with the shared public key keeps its record token; one with an account does not need it', () => {
  assert.deepEqual([reported('tok')!.shared, reported('tok')!.publicToken], [true, 'tok']);
  assert.deepEqual([reported()!.shared, reported()!.publicToken], [false, null]);
  assert.equal(pendingCrossChainSwap({ id: 'z', amountOutEstimated: '0' }, { chain: 'arb', symbol: 'USDT0', contract: ARB_USDT0 }, NOW), null);
  assert.equal(pendingCrossChainSwap({ id: 'z', amountOutEstimated: 'abc' }, { chain: 'arb', symbol: 'USDT0', contract: ARB_USDT0 }, NOW), null);
});

test('settled is the gateway’s final word; anything else, even a status it adds later, is still on its way', () => {
  for (const s of ['SUCCEEDED', 'REFUNDED', 'FAILED', 'EXPIRED', 'succeeded']) assert.equal(pendingSwapSettled('xswap', s), true, s);
  for (const s of ['AWAITING_DEPOSIT', 'DEPOSIT_DETECTED', 'INCOMPLETE_DEPOSIT', 'PROCESSING', 'SOMETHING_NEW']) assert.equal(pendingSwapSettled('xswap', s), false, s);
  for (const s of ['DELIVERED', 'FAILED', 'EXPIRED']) assert.equal(pendingSwapSettled('usdt0', s), true, s);
  for (const s of ['PENDING', 'SUBMITTED', 'SUCCEEDED']) assert.equal(pendingSwapSettled('usdt0', s), false, s);
});

test('the list: once per swap, newest first, capped; too old stops showing', () => {
  const base = reported()!;
  let list: PendingSwap[] = [];
  for (let i = 0; i < PENDING_SWAPS_MAX + 3; i += 1) list = withPendingSwap(list, { ...base, id: `s${i}`, createdAt: NOW + i });
  assert.equal(list.length, PENDING_SWAPS_MAX);
  assert.equal(list[0].id, `s${PENDING_SWAPS_MAX + 2}`);
  assert.equal(withPendingSwap(list, { ...list[3], amount: '7' }).filter((p) => p.id === list[3].id).length, 1);
  // The same id on the other route is another record.
  assert.equal(withPendingSwap([base], { ...base, route: 'usdt0' }).length, 2);
  const old = { ...base, id: 'old', createdAt: NOW - PENDING_SWAP_MAX_AGE_MS };
  assert.deepEqual(livePendingSwaps([base, old], NOW).map((p) => p.id), [base.id]);
});

test('what storage hands back is checked entry by entry', () => {
  assert.equal(pendingSwapsStorageKey('w1'), 'cosmos.pendingSwaps.w1');
  const good = reported('tok')!;
  const back = parseStoredPendingSwaps(JSON.parse(JSON.stringify([good])));
  assert.deepEqual(back, [good]);
  const bad = [
    { ...good, network: 'not-a-network' },
    { ...good, route: 'other' },
    { ...good, amount: '-1' },
    { ...good, amount: 1 },
    { ...good, id: '' },
    { ...good, createdAt: 'yesterday' },
    null,
    'x',
  ];
  assert.deepEqual(parseStoredPendingSwaps(bad), []);
  assert.deepEqual(parseStoredPendingSwaps({ not: 'a list' }), []);
  // A token is kept only for a swap made with the shared key.
  assert.equal(parseStoredPendingSwaps([{ ...good, shared: false }])[0].publicToken, null);
});
