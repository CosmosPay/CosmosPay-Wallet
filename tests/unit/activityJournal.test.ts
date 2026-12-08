import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  activityId,
  crossChainSwapEntry,
  entryToHistory,
  mergeActivity,
  parseActivity,
  withEntry,
  withGatewaySwaps,
  type ActivityEntry,
  type CrossChainSwapRecord,
} from '@/lib/activityJournal';
import type { HistoryOp } from '@/lib/stellar';

const explorer = (network: string, hash: string) => `https://explorer.test/${network}/${hash}`;

function entry(over: Partial<ActivityEntry> = {}): ActivityEntry {
  return {
    id: 'eth:0xabc',
    kind: 'swap',
    createdAt: '2026-12-07T12:00:00.000Z',
    network: 'eth',
    hash: '0xabc',
    explorer: null,
    code: 'USDC',
    amount: '1.09',
    estimated: true,
    fromCode: 'ETH',
    fromAmount: '0.000766',
    fromNetwork: 'eth',
    toNetwork: 'stellar',
    counterparty: null,
    swapId: 'swap-1',
    ...over,
  };
}

function record(over: Partial<CrossChainSwapRecord> = {}): CrossChainSwapRecord {
  return {
    id: 'swap-1',
    status: 'PROCESSING',
    originChain: 'eth',
    originAsset: 'ETH',
    destinationChain: 'stellar',
    destinationAsset: 'USDC',
    amountIn: '0.000766',
    amountOutEstimated: '1.09',
    amountOut: null,
    depositTxHash: '0xABC',
    createdAt: '2026-12-07T12:00:01.000Z',
    ...over,
  };
}

function op(over: Partial<HistoryOp> = {}): HistoryOp {
  return {
    id: 'h1',
    kind: 'sent',
    createdAt: '2026-12-07T11:00:00.000Z',
    code: 'XLM',
    amount: '10',
    counterparty: 'GDEST',
    hash: 'stellarhash',
    failed: false,
    ...over,
  };
}

test('an EVM hash in any case is one transaction; other networks keep theirs exactly', () => {
  assert.equal(activityId('eth', '0xAbC'), 'eth:0xabc');
  assert.equal(activityId('base', '0xABC'), activityId('base', '0xabc'));
  // base58 is case-sensitive: folding it would merge two different transactions.
  assert.equal(activityId('solana', '5AbC'), 'solana:5AbC');
  assert.equal(activityId('stellar', 'ABCdef'), 'stellar:ABCdef');
});

test('the stored list keeps only well-formed entries', () => {
  assert.deepEqual(parseActivity(null), []);
  assert.deepEqual(parseActivity('not json'), []);
  assert.deepEqual(parseActivity('{"a":1}'), []);
  const good = entry();
  const raw = JSON.stringify([
    good,
    { ...good, id: 'x', network: 'nowhere' },
    { ...good, id: 'y', kind: 'mint' },
    { ...good, id: 'z', createdAt: 'yesterday' },
    { ...good, id: 'w', hash: '' },
    null,
    7,
  ]);
  assert.deepEqual(parseActivity(raw), [good]);
});

test('recording replaces the entry with the same id, newest first, capped', () => {
  const a = entry({ id: 'eth:0x1', createdAt: '2026-12-07T10:00:00.000Z' });
  const b = entry({ id: 'eth:0x2', createdAt: '2026-12-07T11:00:00.000Z' });
  const list = withEntry(withEntry([], a), b);
  assert.deepEqual(
    list.map((e) => e.id),
    ['eth:0x2', 'eth:0x1'],
  );
  const again = withEntry(list, { ...a, amount: '2' });
  assert.equal(again.length, 2);
  assert.equal(again.find((e) => e.id === 'eth:0x1')?.amount, '2');
  assert.deepEqual(
    withEntry(list, entry({ id: 'eth:0x3', createdAt: '2026-12-07T12:00:00.000Z' }), 2).map((e) => e.id),
    ['eth:0x3', 'eth:0x2'],
  );
});

test("the gateway's status words, as a row reads them", () => {
  const status = (s: string) => crossChainSwapEntry(record({ status: s }), explorer)?.status;
  assert.equal(status('SUCCEEDED'), 'done');
  assert.equal(status('REFUNDED'), 'refunded');
  assert.equal(status('FAILED'), 'failed');
  assert.equal(status('EXPIRED'), 'failed');
  assert.equal(status('PENDING_DEPOSIT'), 'pending');
  assert.equal(status('PROCESSING'), 'pending');
});

test('a gateway swap is an entry only when funded, on networks the wallet knows', () => {
  const e = crossChainSwapEntry(record(), explorer);
  assert.ok(e);
  assert.equal(e.id, 'eth:0xabc');
  assert.equal(e.network, 'eth');
  assert.equal(e.toNetwork, 'stellar');
  assert.equal(e.explorer, 'https://explorer.test/eth/0xABC');
  assert.equal(e.amount, '1.09');
  assert.equal(e.estimated, true);
  assert.equal(crossChainSwapEntry(record({ depositTxHash: null }), explorer), null);
  assert.equal(crossChainSwapEntry(record({ depositTxHash: '  ' }), explorer), null);
  assert.equal(crossChainSwapEntry(record({ originChain: 'nowhere' }), explorer), null);
  assert.equal(crossChainSwapEntry(record({ destinationChain: 'nowhere' }), explorer), null);
});

test('a finished swap shows what arrived, not the estimate', () => {
  const e = crossChainSwapEntry(record({ status: 'SUCCEEDED', amountOut: '1.0871' }), explorer);
  assert.equal(e?.amount, '1.0871');
  assert.equal(e?.estimated, false);
  // Finished but with no figure yet: the estimate, still marked as one.
  const noFigure = crossChainSwapEntry(record({ status: 'SUCCEEDED', amountOut: null }), explorer);
  assert.equal(noFigure?.amount, '1.09');
  assert.equal(noFigure?.estimated, true);
});

test("the wallet's own entry takes the gateway's status and final amount; unrecorded swaps are added", () => {
  const own = [entry()];
  const done = crossChainSwapEntry(record({ status: 'SUCCEEDED', amountOut: '1.0871' }), explorer)!;
  const other = crossChainSwapEntry(
    record({ id: 'swap-2', depositTxHash: '0xdef', createdAt: '2026-12-06T09:00:00.000Z', status: 'REFUNDED' }),
    explorer,
  )!;
  const merged = withGatewaySwaps(own, [done, other]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].id, 'eth:0xabc');
  assert.equal(merged[0].status, 'done');
  assert.equal(merged[0].amount, '1.0871');
  assert.equal(merged[0].estimated, false);
  // Kept from the wallet's record: the network it signed on.
  assert.equal(merged[0].fromCode, 'ETH');
  assert.equal(merged[1].swapId, 'swap-2');
  assert.equal(merged[1].status, 'refunded');
});

test('a relay entry matches the gateway by swap id even when the hashes differ', () => {
  // The wallet signed on Stellar; the gateway's deposit is the bridge's delivery on the relay.
  const own = [entry({ id: 'stellar:s1', network: 'stellar', hash: 's1', swapId: 'leg-3' })];
  const gw = crossChainSwapEntry(record({ id: 'leg-3', originChain: 'arb', depositTxHash: '0xrelay', status: 'SUCCEEDED', amountOut: '5' }), explorer)!;
  const merged = withGatewaySwaps(own, [gw]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, 'stellar:s1');
  assert.equal(merged[0].status, 'done');
  assert.equal(merged[0].amount, '5');
});

test('a pending gateway swap keeps the amount the wallet recorded', () => {
  const merged = withGatewaySwaps([entry({ amount: '1.10' })], [crossChainSwapEntry(record({ amountOutEstimated: '1.05' }), explorer)!]);
  assert.equal(merged[0].amount, '1.10');
  assert.equal(merged[0].status, 'pending');
});

test('as a row: its own id, network and link; only pending and refunded show a state', () => {
  const row = entryToHistory(entry({ status: 'pending', explorer: 'https://x/tx' }));
  assert.equal(row.id, 'own:eth:0xabc');
  assert.equal(row.network, 'eth');
  assert.equal(row.explorer, 'https://x/tx');
  assert.equal(row.status, 'pending');
  assert.equal(row.failed, false);
  assert.equal(entryToHistory(entry({ status: 'refunded' })).status, 'refunded');
  assert.equal(entryToHistory(entry({ status: 'done' })).status, undefined);
  const failed = entryToHistory(entry({ status: 'failed' }));
  assert.equal(failed.failed, true);
  assert.equal(failed.status, undefined);
});

test("a Stellar transaction recorded here stands for Horizon's rows of it, except the commission", () => {
  const history = [
    op({ id: 'pay', hash: 'deposit-tx', createdAt: '2026-12-07T12:00:00.000Z' }),
    op({ id: 'fee', kind: 'fee', hash: 'deposit-tx', createdAt: '2026-12-07T12:00:00.000Z', amount: '0.1' }),
    op({ id: 'other', hash: 'unrelated', createdAt: '2026-12-07T09:00:00.000Z' }),
  ];
  const own = [entry({ id: 'stellar:deposit-tx', network: 'stellar', hash: 'deposit-tx', createdAt: '2026-12-07T12:00:02.000Z' })];
  const rows = mergeActivity(history, own);
  assert.deepEqual(
    rows.map((r) => r.id),
    ['own:stellar:deposit-tx', 'fee', 'other'],
  );
});

test("another network's entry never hides a Stellar row with the same hash text", () => {
  const history = [op({ id: 'pay', hash: 'same' })];
  const rows = mergeActivity(history, [entry({ id: 'solana:same', network: 'solana', hash: 'same' })]);
  assert.equal(rows.length, 2);
});

test('with nothing recorded the list is Horizon’s', () => {
  const history = [op()];
  assert.deepEqual(mergeActivity(history, []), history);
});
