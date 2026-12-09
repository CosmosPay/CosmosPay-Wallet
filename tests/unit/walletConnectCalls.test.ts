/**
 * EIP-5792 over WalletConnect (`src/lib/walletConnectCalls.ts`, `sendDappBatch` in
 * `src/lib/evmDappSend.ts`): what an EOA honestly reports, which batches are refused and with which
 * code, that every call is read as the `eth_sendTransaction` it will be, how a batch's status is
 * told from its receipts, and that the calls go out one by one with consecutive nonces.
 */
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { WC_CALLS_ERR, WC_CALLS_KEEP_MAX, WC_CALLS_KEEP_MS, WC_CALLS_MAX, WC_CALLS_METHODS, WC_CALLS_STATUS } from '@/constants/walletConnectCalls';
import { WC_METHODS } from '@/constants/walletConnect';
import { evmDappChain } from '@/lib/evmDapp';
import { evmAddressOf, hexToBytes, bytesToHex } from '@/lib/evmTx';
import type { EvmReceipt } from '@/lib/chainRpc';
import { sendDappBatch } from '@/lib/evmDappSend';
import {
  CallsRefused,
  batchFor,
  callsReviewNotes,
  callsStatus,
  keptBatches,
  newBatchId,
  parseSendCalls,
  readBatches,
  reviewCalls,
  wcCapabilities,
  type CallsBatch,
} from '@/lib/walletConnectCalls';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const SECRET = new Uint8Array(32).fill(5);
const ME = evmAddressOf(SECRET);
const OTHER = '0x1111111111111111111111111111111111111111';
const CHAIN = 421614; // Arbitrum Sepolia: a chain the wallet signs on in test mode.
const HEX_CHAIN = '0x66eee';

const batch = (over: Record<string, unknown> = {}) => [
  { version: '2.0.0', chainId: HEX_CHAIN, from: ME, atomicRequired: false, calls: [{ to: OTHER, value: '0x1' }, { to: OTHER, value: '0x2', data: '0x' }], ...over },
];
const refusal = (fn: () => unknown): number | null => {
  try {
    fn();
    return null;
  } catch (e) {
    assert.ok(e instanceof CallsRefused, String(e));
    return e.code;
  }
};

test('the Wallet Call API methods are offered on every session', () => {
  for (const m of WC_CALLS_METHODS) assert.ok((WC_METHODS as readonly string[]).includes(m), m);
});

test('capabilities say what an EOA can do: no atomic batches, on the session’s chains only', () => {
  assert.deepEqual(wcCapabilities([ME], [CHAIN, 11155111], ME), { [HEX_CHAIN]: { atomic: { status: 'unsupported' } }, '0xaa36a7': { atomic: { status: 'unsupported' } } });
  // A chain the session does not hold is left out, never an error.
  assert.deepEqual(wcCapabilities([ME.toLowerCase(), [HEX_CHAIN, '0x1']], [CHAIN], ME), { [HEX_CHAIN]: { atomic: { status: 'unsupported' } } });
  assert.equal(refusal(() => wcCapabilities([OTHER], [CHAIN], ME)), 4100);
  assert.equal(refusal(() => wcCapabilities(['nope'], [CHAIN], ME)), -32602);
});

test('a batch is read whole; what the wallet cannot honour is refused with EIP-5792’s code', () => {
  const ok = parseSendCalls(batch(), CHAIN, ME);
  assert.deepEqual(ok.calls, [
    { to: OTHER, data: '0x', value: 1n },
    { to: OTHER, data: '0x', value: 2n },
  ]);
  assert.equal(ok.id, null);
  assert.equal(parseSendCalls(batch({ id: 'site-id', from: undefined }), CHAIN, ME).id, 'site-id');
  // Atomicity required: an EOA cannot, so it says so before anything is shown.
  assert.equal(refusal(() => parseSendCalls(batch({ atomicRequired: true }), CHAIN, ME)), WC_CALLS_ERR.atomicUnsupported);
  assert.equal(refusal(() => parseSendCalls(batch({ chainId: '0x1' }), CHAIN, ME)), WC_CALLS_ERR.unsupportedChain);
  assert.equal(refusal(() => parseSendCalls(batch({ from: OTHER }), CHAIN, ME)), 4100);
  assert.equal(refusal(() => parseSendCalls(batch({ capabilities: { paymasterService: { url: 'https://x' } } }), CHAIN, ME)), WC_CALLS_ERR.unsupportedCapability);
  assert.equal(refusal(() => parseSendCalls(batch({ capabilities: { paymasterService: { url: 'https://x', optional: true } } }), CHAIN, ME)), null);
  assert.equal(refusal(() => parseSendCalls(batch({ calls: [{ to: OTHER, capabilities: { auxiliaryFunds: {} } }] }), CHAIN, ME)), WC_CALLS_ERR.unsupportedCapability);
  const many = Array.from({ length: WC_CALLS_MAX + 1 }, () => ({ to: OTHER }));
  assert.equal(refusal(() => parseSendCalls(batch({ calls: many }), CHAIN, ME)), WC_CALLS_ERR.tooLarge);
  for (const bad of [{ calls: [] }, { version: 1 }, { atomicRequired: 'yes' }, { calls: [{ to: OTHER, value: 'ten' }] }, { id: '' }]) {
    assert.equal(refusal(() => parseSendCalls(batch(bad), CHAIN, ME)), -32602, JSON.stringify(bad));
  }
});

test('every call is read as the eth_sendTransaction it will be, refusals and acknowledgements included', () => {
  const r = reviewCalls(parseSendCalls(batch(), CHAIN, ME), ME, 'testnet');
  assert.equal(r.refusal, null);
  assert.equal(r.calls.length, 2);
  for (const c of r.calls) assert.equal(c.request?.kind, 'sendTransaction');
  assert.equal(callsReviewNotes(r).needsAck, false);
  // A contract call anywhere in the batch needs the acknowledgement for the whole batch.
  const call = reviewCalls(parseSendCalls(batch({ calls: [{ to: OTHER, value: '0x1' }, { to: OTHER, data: '0xdeadbeef00' }] }), CHAIN, ME), ME, 'testnet');
  assert.equal(callsReviewNotes(call).needsAck, true);
  // A call that creates a contract is refused as eth_sendTransaction refuses it, and so is the batch.
  const create = reviewCalls(parseSendCalls(batch({ calls: [{ to: OTHER }, { data: '0x6000' }] }), CHAIN, ME), ME, 'testnet');
  assert.equal(create.refusal, 'approve.evm.err.create');
  // A chain the wallet does not sign on in this mode.
  assert.ok(reviewCalls(parseSendCalls(batch(), CHAIN, ME), ME, 'mainnet').refusal);
});

const receipt = (hash: string, status: '0x1' | '0x0', block = '0x10'): EvmReceipt => ({
  status,
  blockHash: `0x${'ab'.repeat(32)}`,
  blockNumber: block,
  gasUsed: '0x5208',
  transactionHash: hash,
  logs: [],
});

test('a batch’s status is told from its receipts, without atomicity', () => {
  const b: CallsBatch = { id: newBatchId(), site: 'lab.example', chainId: CHAIN, from: ME, calls: 2, hashes: ['0xa', '0xb'], at: 1 };
  const status = (receipts: (EvmReceipt | null)[], over: Partial<CallsBatch> = {}) => callsStatus({ ...b, ...over }, receipts).status;
  assert.equal(status([receipt('0xa', '0x1'), null]), WC_CALLS_STATUS.pending);
  assert.equal(status([receipt('0xa', '0x1'), receipt('0xb', '0x1')]), WC_CALLS_STATUS.confirmed);
  assert.equal(status([receipt('0xa', '0x0'), receipt('0xb', '0x0')]), WC_CALLS_STATUS.reverted);
  assert.equal(status([receipt('0xa', '0x1'), receipt('0xb', '0x0')]), WC_CALLS_STATUS.partial);
  // The batch stopped after its first call: what was sent succeeded, the rest never went.
  assert.equal(status([receipt('0xa', '0x1')], { hashes: ['0xa'] }), WC_CALLS_STATUS.partial);
  const full = callsStatus(b, [receipt('0xa', '0x1'), receipt('0xb', '0x1')]);
  assert.equal(full.atomic, false);
  assert.equal(full.chainId, HEX_CHAIN);
  assert.equal(full.version, '2.0.0');
  assert.deepEqual(full.receipts.map((r) => r.transactionHash), ['0xa', '0xb']);
});

test('batch ids are unguessable, kept a day per site, and only their site is answered', () => {
  const a = newBatchId();
  assert.match(a, /^0x[0-9a-f]{64}$/);
  assert.notEqual(a, newBatchId());
  const now = 10 * WC_CALLS_KEEP_MS;
  const mk = (id: string, at: number, site = 'lab.example'): CallsBatch => ({ id, site, chainId: CHAIN, from: ME, calls: 1, hashes: ['0x1'], at });
  const kept = keptBatches([mk('old', now - WC_CALLS_KEEP_MS - 1), mk('new', now - 1), mk('future', now + 1)], now);
  assert.deepEqual(kept.map((x) => x.id), ['new']);
  assert.equal(keptBatches(Array.from({ length: WC_CALLS_KEEP_MAX + 5 }, (_, i) => mk(String(i), now - i)), now).length, WC_CALLS_KEEP_MAX);
  assert.deepEqual(readBatches(JSON.stringify([mk('x', 1), { id: 3 }, null])).map((x) => x.id), ['x']);
  assert.deepEqual(readBatches('{broken'), []);
  const list = [mk('x', 1)];
  assert.equal(batchFor(['x'], list, 'lab.example').id, 'x');
  assert.equal(refusal(() => batchFor(['x'], list, 'other.example')), WC_CALLS_ERR.unknownId);
  assert.equal(refusal(() => batchFor(['y'], list, 'lab.example')), WC_CALLS_ERR.unknownId);
});

/* ------------------------------------------------------------- sending */

/** The nonce of an EIP-1559 raw transaction: the second item of its RLP list. */
function nonceOf(raw: string): bigint {
  const b = hexToBytes(raw);
  assert.equal(b[0], 2);
  let at = 1;
  at += b[at] >= 0xf8 ? 1 + (b[at] - 0xf7) : 1;
  const item = (): Uint8Array => {
    const p = b[at];
    if (p < 0x80) {
      at += 1;
      return Uint8Array.of(p);
    }
    const len = p - 0x80;
    const out = b.subarray(at + 1, at + 1 + len);
    at += 1 + len;
    return out;
  };
  item(); // chain id
  const n = item();
  return n.length ? BigInt(bytesToHex(n)) : 0n;
}

function fakeNode(opts: { failFirstEstimateOf?: number; failAlways?: number }) {
  const sent: string[] = [];
  let estimates = 0;
  globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
    const { id, method, params } = JSON.parse(String(init?.body)) as { id: number; method: string; params: unknown[] };
    const answer = (result: unknown) => new Response(JSON.stringify({ jsonrpc: '2.0', id, result }));
    const fail = (message: string) => new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code: 3, message } }));
    switch (method) {
      case 'eth_chainId':
        return answer(HEX_CHAIN);
      case 'eth_getTransactionCount':
        return answer('0x7');
      case 'eth_maxPriorityFeePerGas':
        return answer('0x1');
      case 'eth_getBlockByNumber':
        return answer({ baseFeePerGas: '0x1' });
      case 'eth_estimateGas': {
        const value = BigInt((params[0] as { value: string }).value);
        estimates += 1;
        if (opts.failAlways !== undefined && value === BigInt(opts.failAlways)) return fail('execution reverted');
        if (opts.failFirstEstimateOf !== undefined && value === BigInt(opts.failFirstEstimateOf) && estimates <= opts.failFirstEstimateOf) return fail('execution reverted');
        return answer('0x5208');
      }
      case 'eth_sendRawTransaction': {
        const raw = String(params[0]);
        sent.push(raw);
        return answer(bytesToHex(keccak_256(hexToBytes(raw))));
      }
      case 'eth_getTransactionReceipt':
        return answer({ ...receipt(String(params[0]), '0x1'), logs: [] });
      default:
        return fail(`unexpected ${method}`);
    }
  }) as typeof fetch;
  return sent;
}

test('a batch is sent one transaction per call, in order, with consecutive nonces', async () => {
  const chain = evmDappChain('testnet', CHAIN);
  assert.ok(chain);
  const txs = [1n, 2n, 3n].map((value) => ({ from: ME, to: OTHER, value, data: '0x', gas: null }));
  const sent = fakeNode({});
  const out = await sendDappBatch({ chain, env: 'testnet', secret: SECRET, txs });
  assert.equal(out.error, null);
  assert.deepEqual(sent.map(nonceOf), [7n, 8n, 9n]);
  assert.equal(out.hashes.length, 3);
});

test('a call that depends on the one before it is tried again once that one is mined', async () => {
  const chain = evmDappChain('testnet', CHAIN)!;
  const txs = [1n, 2n].map((value) => ({ from: ME, to: OTHER, value, data: '0x', gas: null }));
  const sent = fakeNode({ failFirstEstimateOf: 2 });
  const out = await sendDappBatch({ chain, env: 'testnet', secret: SECRET, txs });
  assert.equal(out.error, null);
  assert.deepEqual(sent.map(nonceOf), [7n, 8n]);
});

test('a call that still fails stops the batch; what was sent stays reported, nothing after it goes', async () => {
  const chain = evmDappChain('testnet', CHAIN)!;
  const txs = [1n, 2n, 3n].map((value) => ({ from: ME, to: OTHER, value, data: '0x', gas: null }));
  const sent = fakeNode({ failAlways: 2 });
  const out = await sendDappBatch({ chain, env: 'testnet', secret: SECRET, txs });
  assert.ok(out.error);
  assert.equal(out.hashes.length, 1);
  assert.deepEqual(sent.map(nonceOf), [7n]);
  // The first call failing sends nothing and throws: the site is told the batch failed.
  fakeNode({ failAlways: 1 });
  await assert.rejects(sendDappBatch({ chain, env: 'testnet', secret: SECRET, txs }));
});
