import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evmCoinFeeReserve } from '@/lib/feeReserve';
import { SEND_FEE_RESERVE } from '@/constants/networks';

const GWEI = 1_000_000_000n;
const ETH_CAP = SEND_FEE_RESERVE.eth!; // 0.005 ETH
const BASE_CAP = SEND_FEE_RESERVE.base!; // 0.0002 ETH

test('holds back three times a transfer at today’s gas, not the whole cap', () => {
  // Ethereum at 10 gwei base, 1 gwei tip: (2×10 + 1) gwei × 25,200 gas × 3.
  const held = evmCoinFeeReserve({ baseFee: 10n * GWEI, tip: GWEI }, ETH_CAP);
  assert.equal(held, 21n * GWEI * 25_200n * 3n);
  assert.ok(held < ETH_CAP);
});

test('never below a hundredth of the cap: room for an L1 data fee', () => {
  // Ethereum at 0.16 gwei (seen 2026-12-07): the live case is ~0.000024 ETH, the floor 0.00005.
  assert.equal(evmCoinFeeReserve({ baseFee: 161_181_606n, tip: 11n }, ETH_CAP), ETH_CAP / 100n);
  // Base at 0.005 gwei: 0.000002 ETH.
  assert.equal(evmCoinFeeReserve({ baseFee: 5_000_000n, tip: 1_000_000n }, BASE_CAP), BASE_CAP / 100n);
});

test('never above the cap: a send that would cost more is refused anyway', () => {
  assert.equal(evmCoinFeeReserve({ baseFee: 1_000n * GWEI, tip: 10n * GWEI }, ETH_CAP), ETH_CAP);
});

test('a 0.000816 ETH balance leaves something to swap at today’s gas', () => {
  const balance = 816_000_000_000_000n;
  const held = evmCoinFeeReserve({ baseFee: 161_181_606n, tip: 11n }, ETH_CAP);
  assert.equal(balance - held, 766_000_000_000_000n);
});
