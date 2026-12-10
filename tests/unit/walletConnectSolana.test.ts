/**
 * WalletConnect's `solana` namespace: what a session is offered (`src/lib/walletConnectSolana.ts`),
 * how a request is read and what is refused before any key is used (`src/lib/solanaReview.ts`),
 * and what the signing answers, in WalletConnect's Solana RPC shapes (`src/lib/solanaDappSign.ts`).
 * Each refusal here is a way a site could otherwise get a signature the sheet did not show.
 */
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { base58, base64 } from '@scure/base';
import { ed25519 } from '@noble/curves/ed25519.js';
import { SVM_GENESIS_HASH } from '@/constants/networks';
import { WC_SOLANA_CHAINS, WC_SOLANA_FEE_CAP_LAMPORTS, WC_SOLANA_GENESIS, WC_SOLANA_MAX_TXS, WC_SOLANA_METHODS } from '@/constants/walletConnectSolana';
import { wcChains, wcMoveProblem, wcMovedNamespaces, wcProposalProblem, type WcSessionScope } from '@/lib/walletConnect';
import { isWcSolanaChain, wcSolanaAccounts, wcSolanaNamespace, wcSolanaNet, wcSolanaRoute, wcSolanaSupported } from '@/lib/walletConnectSolana';
import { reviewSolanaRequest, solanaRequestTables, solanaReviewNotes, type SolanaReview } from '@/lib/solanaReview';
import { signSolanaDappRequest } from '@/lib/solanaDappSign';
import {
  COMPUTE_BUDGET_PROGRAM_ID,
  SYSTEM_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  isSolanaTxOrMessage,
  parseSolanaTx,
  solTransferTx,
  splTransferTx,
} from '@/lib/solanaTx';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const SECRET = new Uint8Array(32).fill(7);
const ME = base58.encode(ed25519.getPublicKey(SECRET));
const OTHER_SECRET = new Uint8Array(32).fill(9);
const OTHER = base58.encode(ed25519.getPublicKey(OTHER_SECRET));
const BLOCKHASH = base58.encode(new Uint8Array(32).fill(1));
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const MAINNET = WC_SOLANA_CHAINS.mainnet[0];
const DEVNET = WC_SOLANA_CHAINS.testnet[0];
const key = (n: number) => base58.encode(new Uint8Array(32).fill(n));

/* --------------------------------------------------------------- builders */

const shortVec = (n: number): number[] => {
  const out: number[] = [];
  let v = n;
  for (;;) {
    const b = v & 0x7f;
    v >>= 7;
    if (v === 0) return [...out, b];
    out.push(b | 0x80);
  }
};
const u32 = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff];
const u64 = (n: bigint) => Array.from({ length: 8 }, (_, i) => Number((n >> BigInt(8 * i)) & 0xffn));

interface RawIx {
  program: number;
  accounts: number[];
  data: number[];
}

/**
 * A transaction written byte by byte (signatures zeroed), so a test can say exactly what a
 * site's transaction holds: legacy or v0, its header, lookups and instructions.
 */
function rawTx(p: {
  v0?: boolean;
  required: number;
  readonlySigned?: number;
  readonlyUnsigned?: number;
  keys: string[];
  ixs: RawIx[];
  lookups?: { table: string; writable: number[]; readonly: number[] }[];
  extra?: number[];
}): Uint8Array {
  const msg: number[] = [];
  if (p.v0) msg.push(0x80);
  msg.push(p.required, p.readonlySigned ?? 0, p.readonlyUnsigned ?? 0, ...shortVec(p.keys.length));
  for (const k of p.keys) msg.push(...base58.decode(k));
  msg.push(...base58.decode(BLOCKHASH), ...shortVec(p.ixs.length));
  for (const ix of p.ixs) msg.push(ix.program, ...shortVec(ix.accounts.length), ...ix.accounts, ...shortVec(ix.data.length), ...ix.data);
  if (p.v0) {
    const lookups = p.lookups ?? [];
    msg.push(...shortVec(lookups.length));
    for (const l of lookups) msg.push(...base58.decode(l.table), ...shortVec(l.writable.length), ...l.writable, ...shortVec(l.readonly.length), ...l.readonly);
  }
  msg.push(...(p.extra ?? []));
  return Uint8Array.from([...shortVec(p.required), ...new Array(64 * p.required).fill(0), ...msg]);
}

const transferData = (lamports: bigint) => [...u32(2), ...u64(lamports)];
const b64 = (wire: Uint8Array) => base64.encode(wire);

const review = (method: string, params: unknown, opts: { env?: 'mainnet' | 'testnet'; tables?: Map<string, string[]>; account?: string | null } = {}) =>
  reviewSolanaRequest({ method, params, account: opts.account === undefined ? ME : opts.account, env: opts.env ?? 'mainnet', tables: opts.tables });

/* ------------------------------------------------------------- namespace */

test('the Solana chains are the genesis hashes WalletConnect names them by, one mode each', () => {
  assert.equal(WC_SOLANA_GENESIS.mainnet, SVM_GENESIS_HASH.solana);
  assert.equal(MAINNET, `solana:${WC_SOLANA_GENESIS.mainnet.slice(0, 32)}`);
  assert.equal(DEVNET, `solana:${WC_SOLANA_GENESIS.testnet.slice(0, 32)}`);
  assert.equal(wcSolanaNet(MAINNET), 'mainnet');
  assert.equal(wcSolanaNet(DEVNET), 'testnet');
  assert.equal(wcSolanaNet('solana:4uhcVJyU9pJkvQyS88uRDiswHXSCkY3z'), null);
  assert.ok(isWcSolanaChain('solana') && isWcSolanaChain(MAINNET) && !isWcSolanaChain('eip155:1'));
  for (const c of WC_SOLANA_CHAINS.mainnet) assert.ok(!WC_SOLANA_CHAINS.testnet.includes(c));
});

test('a session is offered the mode’s Solana chains for this wallet’s address, and every method the QA asks for', () => {
  const s = wcSolanaSupported('mainnet', ME);
  assert.deepEqual(s.chains, WC_SOLANA_CHAINS.mainnet);
  assert.deepEqual(s.accounts, WC_SOLANA_CHAINS.mainnet.map((c) => `${c}:${ME}`));
  for (const m of ['solana_signMessage', 'solana_signTransaction', 'solana_signAllTransactions', 'solana_signAndSendTransaction', 'solana_getAccounts', 'solana_requestAccounts']) {
    assert.ok(s.methods.includes(m), m);
  }
  assert.deepEqual(wcSolanaAccounts(ME), [{ pubkey: ME }]);
});

test('a proposal requiring Solana is honoured only for the mode’s chains, known methods and an address', () => {
  const eth = { eip155: { chains: ['eip155:1'], methods: ['personal_sign'], events: [] } };
  const sol = (chains: string[], methods = ['solana_signMessage']) => ({ solana: { chains, methods, events: [] } });
  const ns = wcSolanaNamespace('mainnet', ME);
  // Without the Solana seam a required Solana namespace is still refused, as before.
  assert.equal(wcProposalProblem(sol([MAINNET]), undefined, 'mainnet', '0x6b30c7d7657A83141186Cd8c155CDB90C8750371'), 'namespace');
  assert.equal(wcProposalProblem({ ...eth, ...sol([MAINNET]) }, undefined, 'mainnet', '0x6b30c7d7657A83141186Cd8c155CDB90C8750371', [ns]), null);
  assert.equal(wcProposalProblem(sol([MAINNET]), undefined, 'mainnet', '0x6b30c7d7657A83141186Cd8c155CDB90C8750371', [ns]), null);
  assert.equal(wcProposalProblem(sol([DEVNET]), undefined, 'mainnet', '0x6b30c7d7657A83141186Cd8c155CDB90C8750371', [ns]), 'chains');
  assert.equal(wcProposalProblem(sol([MAINNET], ['solana_signIn']), undefined, 'mainnet', '0x6b30c7d7657A83141186Cd8c155CDB90C8750371', [ns]), 'methods');
  assert.equal(wcProposalProblem(sol([MAINNET]), undefined, 'mainnet', '0x6b30c7d7657A83141186Cd8c155CDB90C8750371', [wcSolanaNamespace('mainnet', null)]), 'chains');
  // Optional Solana alone is enough for a session; one of the other mode offers nothing.
  assert.deepEqual(ns.offered(undefined, sol([MAINNET, DEVNET])), [MAINNET]);
  assert.equal(wcProposalProblem(undefined, sol([DEVNET]), 'mainnet', '0x6b30c7d7657A83141186Cd8c155CDB90C8750371', [ns]), 'chains');
  assert.deepEqual(wcSolanaNamespace('testnet', ME).offered({ [DEVNET]: { methods: [], events: [] } }, undefined), [DEVNET]);
});

test('a Solana request reaches the approval only on the mode’s chain, for the session’s account and methods', () => {
  const session: WcSessionScope = { namespaces: { solana: { accounts: [`${MAINNET}:${ME}`], methods: [...WC_SOLANA_METHODS], chains: [MAINNET] } } };
  const ok = wcSolanaRoute(session, MAINNET, 'solana_signTransaction', 'mainnet', ME);
  assert.ok(ok.ok && ok.sign && ok.net === 'mainnet');
  const accounts = wcSolanaRoute(session, MAINNET, 'solana_getAccounts', 'mainnet', ME);
  assert.ok(accounts.ok && !accounts.sign);
  const code = (r: ReturnType<typeof wcSolanaRoute>) => (r.ok ? 0 : r.error.code);
  assert.equal(code(wcSolanaRoute(session, MAINNET, 'solana_signTransaction', 'testnet', ME)), 5100);
  assert.equal(code(wcSolanaRoute(session, DEVNET, 'solana_signTransaction', 'mainnet', ME)), 5100);
  assert.equal(code(wcSolanaRoute(session, MAINNET, 'solana_signTransaction', 'mainnet', OTHER)), 5103);
  // base58 is case-sensitive: an address that differs only in case is another account.
  assert.equal(code(wcSolanaRoute(session, MAINNET, 'solana_signTransaction', 'mainnet', ME.toLowerCase())), 5103);
  assert.equal(code(wcSolanaRoute(session, MAINNET, 'solana_signIn', 'mainnet', ME)), 5101);
  const narrow: WcSessionScope = { namespaces: { solana: { accounts: [`${MAINNET}:${ME}`], methods: ['solana_signMessage'] } } };
  assert.equal(code(wcSolanaRoute(narrow, MAINNET, 'solana_signTransaction', 'mainnet', ME)), 5101);
});

/* -------------------------------------------------------------- messages */

test('a message is signed as its bytes, shown as text, or refused when it is really a transaction', async () => {
  const text = new TextEncoder().encode('Sign in to the lab');
  const r = review('solana_signMessage', { message: base58.encode(text), pubkey: ME });
  assert.equal(r.refusal, null);
  assert.equal(r.message?.text, 'Sign in to the lab');
  assert.equal(solanaReviewNotes(r).needsAck, false);
  const out = await signSolanaDappRequest({ review: r, secret: SECRET, owner: ME });
  assert.ok('signature' in out && ed25519.verify(base58.decode(out.signature), text, base58.decode(ME)));

  const wire = solTransferTx(ME, OTHER, 1n, BLOCKHASH);
  assert.ok(isSolanaTxOrMessage(wire) && isSolanaTxOrMessage(parseSolanaTx(wire).message));
  assert.ok(!isSolanaTxOrMessage(text));
  assert.equal(review('solana_signMessage', { message: base58.encode(parseSolanaTx(wire).message) }).refusal, 'wc.sol.err.messageIsTx');
  assert.equal(review('solana_signMessage', { message: base58.encode(wire) }).refusal, 'wc.sol.err.messageIsTx');

  const bytes = Uint8Array.from([0, 1, 2, 0xff]);
  const hex = review('solana_signMessage', { message: base58.encode(bytes) });
  assert.equal(hex.message?.hex, true);
  assert.deepEqual(solanaReviewNotes(hex).warnings.map((w) => w.key), ['wc.sol.warnMessageHex']);

  assert.equal(review('solana_signMessage', { message: '0OIl' }).refusal, 'approve.evm.err.params');
  assert.equal(review('solana_signMessage', { message: base58.encode(text), pubkey: OTHER }).refusal, 'approve.evm.err.from');
  assert.equal(review('solana_signMessage', { message: base58.encode(text) }, { account: null }).refusal, 'wc.sol.err.noAccount');
  assert.equal(review('solana_signIn', {}).refusal, 'approve.evm.err.method');
});

/* ---------------------------------------------------------- transactions */

test('a legacy transfer is decoded: fee payer, fee cap, the transfer in words, no acknowledgement', async () => {
  const wire = solTransferTx(ME, OTHER, 1_500_000n, BLOCKHASH);
  const r = review('solana_signTransaction', { transaction: b64(wire), pubkey: ME });
  assert.equal(r.refusal, null);
  const [tx] = r.txs;
  assert.equal(tx.version, 'legacy');
  assert.ok(tx.paysFee);
  assert.equal(tx.feeMax, 5_000n);
  assert.deepEqual(tx.instructions, [{ kind: 'solTransfer', from: ME, to: OTHER, lamports: 1_500_000n }]);
  assert.equal(solanaReviewNotes(r).needsAck, false);

  const out = await signSolanaDappRequest({ review: r, secret: SECRET, owner: ME });
  assert.ok('transaction' in out);
  const signed = parseSolanaTx(base64.decode(out.transaction));
  assert.equal(base58.encode(signed.signatures[0]), out.signature);
  assert.ok(ed25519.verify(signed.signatures[0], signed.message, base58.decode(ME)));
  // Only our slot changed: the message is byte for byte the one reviewed.
  assert.deepEqual([...signed.message], [...parseSolanaTx(wire).message]);
});

test('a v0 transaction resolves its lookup tables; one the wallet could not read is refused', () => {
  const table = key(40);
  const loaded = key(41);
  const wire = rawTx({
    v0: true,
    required: 1,
    readonlyUnsigned: 1,
    keys: [ME, SYSTEM_PROGRAM_ID],
    ixs: [{ program: 1, accounts: [0, 2], data: transferData(7n) }],
    lookups: [{ table, writable: [3], readonly: [] }],
  });
  assert.deepEqual(solanaRequestTables('solana_signTransaction', { transaction: b64(wire) }), [table]);
  const tables = new Map([[table, [key(50), key(51), key(52), loaded]]]);
  const r = review('solana_signTransaction', { transaction: b64(wire) }, { tables });
  assert.equal(r.refusal, null);
  assert.equal(r.txs[0].version, 0);
  assert.deepEqual(r.txs[0].instructions, [{ kind: 'solTransfer', from: ME, to: loaded, lamports: 7n }]);
  assert.equal(review('solana_signTransaction', { transaction: b64(wire) }).refusal, 'wc.sol.err.tables');
  assert.equal(review('solana_signTransaction', { transaction: b64(wire) }, { tables: new Map([[table, [key(50)]]]) }).refusal, 'wc.sol.err.tables');
});

test('signAllTransactions answers every transaction, signed, in the order received', async () => {
  const wires = [1n, 2n, 3n].map((n) => solTransferTx(ME, OTHER, n, BLOCKHASH));
  const r = review('solana_signAllTransactions', { transactions: wires.map(b64) });
  assert.equal(r.refusal, null);
  const out = await signSolanaDappRequest({ review: r, secret: SECRET, owner: ME });
  assert.ok('transactions' in out);
  assert.equal(out.transactions.length, 3);
  out.transactions.forEach((t, i) => {
    const signed = parseSolanaTx(base64.decode(t));
    assert.deepEqual([...signed.message], [...parseSolanaTx(wires[i]).message]);
    assert.ok(ed25519.verify(signed.signatures[0], signed.message, base58.decode(ME)));
  });
  const many = Array.from({ length: WC_SOLANA_MAX_TXS + 1 }, () => b64(wires[0]));
  assert.equal(review('solana_signAllTransactions', { transactions: many }).refusal, 'wc.sol.err.tooMany');
  assert.equal(review('solana_signAllTransactions', { transactions: [] }).refusal, 'approve.evm.err.params');
});

test('a transaction another account pays for is co-signed in this account’s own slot', async () => {
  const wire = rawTx({
    required: 2,
    readonlyUnsigned: 1,
    keys: [OTHER, ME, SYSTEM_PROGRAM_ID],
    ixs: [{ program: 2, accounts: [1, 0], data: transferData(9n) }],
  });
  const r = review('solana_signTransaction', { transaction: b64(wire) });
  assert.equal(r.refusal, null);
  assert.equal(r.txs[0].paysFee, false);
  assert.equal(r.txs[0].feeMax, 0n);
  assert.deepEqual(r.txs[0].otherSigners, [OTHER]);
  const out = await signSolanaDappRequest({ review: r, secret: SECRET, owner: ME });
  assert.ok('transaction' in out);
  const signed = parseSolanaTx(base64.decode(out.transaction));
  assert.ok(signed.signatures[0].every((b) => b === 0), 'the fee payer’s slot is left to it');
  assert.ok(ed25519.verify(signed.signatures[1], signed.message, base58.decode(ME)));
  assert.equal(out.signature, base58.encode(signed.signatures[1]));
});

test('what hands the account over, never expires, or does not need it is refused', () => {
  const sign = (wire: Uint8Array) => review('solana_signTransaction', { transaction: b64(wire) }).refusal;
  const sys = (data: number[]) => rawTx({ required: 1, readonlyUnsigned: 1, keys: [ME, SYSTEM_PROGRAM_ID], ixs: [{ program: 1, accounts: [0], data }] });
  // System Assign / Allocate of this account.
  assert.equal(sign(sys([...u32(1), ...base58.decode(TOKEN_PROGRAM_ID)])), 'wc.sol.err.assign');
  assert.equal(sign(sys([...u32(8), ...u64(100n)])), 'wc.sol.err.assign');
  // A durable nonce: AdvanceNonceAccount.
  assert.equal(
    sign(rawTx({ required: 1, readonlyUnsigned: 1, keys: [ME, key(60), SYSTEM_PROGRAM_ID], ixs: [{ program: 2, accounts: [1, 0], data: u32(4) }] })),
    'wc.sol.err.nonce',
  );
  // Not a signer.
  assert.equal(sign(solTransferTx(OTHER, ME, 1n, BLOCKHASH)), 'wc.sol.err.notSigner');
  // Trailing bytes, garbage, an instruction naming an account the transaction does not have.
  assert.equal(sign(rawTx({ required: 1, keys: [ME], ixs: [], extra: [0] })), 'approve.evm.err.params');
  assert.equal(review('solana_signTransaction', { transaction: 'not base64!' }).refusal, 'approve.evm.err.params');
  assert.equal(sign(rawTx({ required: 1, keys: [ME], ixs: [{ program: 5, accounts: [], data: [] }] })), 'approve.evm.err.params');
  // A transaction that names another account than the session's.
  assert.equal(review('solana_signTransaction', { transaction: b64(solTransferTx(ME, OTHER, 1n, BLOCKHASH)), pubkey: OTHER }).refusal, 'approve.evm.err.from');
});

test('the fee this wallet pays is bounded by its signatures and the priority fee at the most compute', () => {
  const budget = (limit: number | null, microLamports: bigint, others = 1) =>
    rawTx({
      required: 1,
      readonlyUnsigned: 2,
      keys: [ME, key(70), COMPUTE_BUDGET_PROGRAM_ID, SYSTEM_PROGRAM_ID],
      ixs: [
        ...(limit === null ? [] : [{ program: 2, accounts: [], data: [2, ...u32(limit)] }]),
        { program: 2, accounts: [], data: [3, ...u64(microLamports)] },
        ...Array.from({ length: others }, () => ({ program: 3, accounts: [0, 1], data: transferData(1n) })),
      ],
    });
  const fee = (wire: Uint8Array) => review('solana_signTransaction', { transaction: b64(wire) }).txs[0]?.feeMax;
  assert.equal(fee(budget(300_000, 10_000n)), 5_000n + 3_000n);
  // No limit: 200k compute units per instruction that is not the budget's, rounded up.
  assert.equal(fee(budget(null, 1n, 2)), 5_000n + 1n);
  const over = review('solana_signTransaction', { transaction: b64(budget(1_400_000, 100_000_000n)) });
  assert.ok(1_400_000n * 100_000_000n / 1_000_000n > WC_SOLANA_FEE_CAP_LAMPORTS);
  assert.equal(over.refusal, 'approve.evm.err.fee');
});

test('what outlives the click asks for the acknowledgement; a registry token’s transfer does not', () => {
  const usdc = splTransferTx({ owner: ME, to: OTHER, mint: USDC, decimals: 6, amount: 2_000_000n, tokenProgram: TOKEN_PROGRAM_ID, recentBlockhash: BLOCKHASH });
  const plain = review('solana_signTransaction', { transaction: b64(usdc) });
  assert.equal(plain.refusal, null);
  const transfer = plain.txs[0].instructions.find((ix) => ix.kind === 'tokenTransfer');
  assert.ok(transfer && transfer.kind === 'tokenTransfer' && transfer.symbol === 'USDC' && transfer.decimals === 6 && transfer.amount === 2_000_000n);
  assert.equal(solanaReviewNotes(plain).needsAck, false);

  const unknown = splTransferTx({ owner: ME, to: OTHER, mint: key(80), decimals: 6, amount: 1n, tokenProgram: TOKEN_PROGRAM_ID, recentBlockhash: BLOCKHASH });
  assert.deepEqual(solanaReviewNotes(review('solana_signTransaction', { transaction: b64(unknown) })).warnings.map((w) => w.key), ['wc.sol.warnUnknownToken']);

  const notes = (ix: RawIx, keys: string[], readonlyUnsigned: number) =>
    solanaReviewNotes(review('solana_signTransaction', { transaction: b64(rawTx({ required: 1, readonlyUnsigned, keys, ixs: [ix] })) }));
  // An allowance from this account, an authority handed over, a burn, a program it cannot read.
  assert.deepEqual(notes({ program: 3, accounts: [1, 2, 0], data: [4, ...u64(5n)] }, [ME, key(81), key(82), TOKEN_PROGRAM_ID], 1).warnings.map((w) => w.key), ['approve.evm.warnAllowance']);
  assert.deepEqual(notes({ program: 2, accounts: [1, 0], data: [6, 2, 1, ...base58.decode(OTHER)] }, [ME, key(83), TOKEN_PROGRAM_ID], 1).warnings.map((w) => w.key), ['wc.sol.warnAuthority']);
  assert.deepEqual(notes({ program: 3, accounts: [1, 2, 0], data: [8, ...u64(5n)] }, [ME, key(84), key(85), TOKEN_PROGRAM_ID], 1).warnings.map((w) => w.key), ['wc.sol.warnBurn']);
  const program = notes({ program: 1, accounts: [0], data: [1, 2, 3] }, [ME, key(86)], 1);
  assert.ok(program.needsAck);
  assert.deepEqual(program.warnings.map((w) => w.key), ['wc.sol.warnProgram']);
});

/* ------------------------------------------------------------ signing */

function fakeNode(answers: Record<string, unknown>, seen: { method: string; params: unknown[] }[] = []) {
  globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
    const body = JSON.parse(String(init?.body)) as { id: number; method: string; params: unknown[] };
    seen.push({ method: body.method, params: body.params });
    if (!(body.method in answers)) return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { message: 'unexpected' } }));
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: answers[body.method] }));
  }) as typeof fetch;
  return seen;
}

test('sign and send checks the node’s network, needs every other signature, and answers the transaction id', async () => {
  const wire = solTransferTx(ME, OTHER, 1n, BLOCKHASH);
  const r: SolanaReview = review('solana_signAndSendTransaction', { transaction: b64(wire), sendOptions: { skipPreflight: true } });
  assert.equal(r.refusal, null);

  fakeNode({ getGenesisHash: WC_SOLANA_GENESIS.testnet });
  await assert.rejects(signSolanaDappRequest({ review: r, secret: SECRET, owner: ME }), (e: { key?: string }) => e.key === 'approve.evm.err.nodeChain');

  const seen = fakeNode({ getGenesisHash: WC_SOLANA_GENESIS.mainnet, sendTransaction: 'ignored' });
  const out = await signSolanaDappRequest({ review: r, secret: SECRET, owner: ME });
  const sent = seen.find((s) => s.method === 'sendTransaction');
  assert.ok(sent && 'signature' in out);
  const signed = parseSolanaTx(base64.decode(String(sent.params[0])));
  assert.equal(out.signature, base58.encode(signed.signatures[0]));
  // Preflight always runs, whatever the site asked.
  assert.equal((sent.params[1] as { skipPreflight?: boolean }).skipPreflight, undefined);

  const cosigned = rawTx({ required: 2, readonlyUnsigned: 1, keys: [OTHER, ME, SYSTEM_PROGRAM_ID], ixs: [{ program: 2, accounts: [1, 0], data: transferData(9n) }] });
  fakeNode({ getGenesisHash: WC_SOLANA_GENESIS.mainnet, sendTransaction: 'x' });
  await assert.rejects(
    signSolanaDappRequest({ review: review('solana_signAndSendTransaction', { transaction: b64(cosigned) }), secret: SECRET, owner: ME }),
    (e: { key?: string }) => e.key === 'wc.sol.err.unsigned',
  );
});

test('in test mode a transaction Solana mainnet would accept is never signed', async () => {
  const r = review('solana_signTransaction', { transaction: b64(solTransferTx(ME, OTHER, 1n, BLOCKHASH)) }, { env: 'testnet' });
  fakeNode({ isBlockhashValid: { value: true } });
  await assert.rejects(signSolanaDappRequest({ review: r, secret: SECRET, owner: ME }), (e: { key?: string }) => e.key === 'wc.sol.err.mainnetBlockhash');
  fakeNode({ isBlockhashValid: { value: false } });
  const out = await signSolanaDappRequest({ review: r, secret: SECRET, owner: ME });
  assert.ok('signature' in out);
});

test('a key that does not spell the reviewed account signs nothing', async () => {
  const r = review('solana_signMessage', { message: base58.encode(new TextEncoder().encode('hi')) });
  await assert.rejects(signSolanaDappRequest({ review: r, secret: OTHER_SECRET, owner: ME }), (e: { key?: string }) => e.key === 'approve.evm.err.key');
  await assert.rejects(signSolanaDappRequest({ review: r, secret: SECRET, owner: OTHER }), (e: { key?: string }) => e.key === 'approve.evm.err.key');
  const refused = review('solana_signTransaction', { transaction: b64(solTransferTx(OTHER, ME, 1n, BLOCKHASH)) });
  await assert.rejects(signSolanaDappRequest({ review: refused, secret: SECRET, owner: ME }), (e: { key?: string }) => e.key === 'wc.sol.err.notSigner');
});

test('a session holding the Solana account follows an account switch with both accounts, or not at all', () => {
  const OLD = '0x1111111111111111111111111111111111111111';
  const NEW = '0x2222222222222222222222222222222222222222';
  const OLD_SOL = base58.encode(new Uint8Array(32).fill(1));
  const NEW_SOL = base58.encode(new Uint8Array(32).fill(2));
  const EVM = wcChains('mainnet')[0];
  const [SOL, SOL_LEGACY] = WC_SOLANA_CHAINS.mainnet;
  const ns = {
    eip155: { chains: [EVM], accounts: [`${EVM}:${OLD}`], methods: ['personal_sign'], events: ['accountsChanged'] },
    solana: { chains: [SOL, SOL_LEGACY], accounts: [`${SOL}:${OLD_SOL}`, `${SOL_LEGACY}:${OLD_SOL}`], methods: [...WC_SOLANA_METHODS], events: ['accountsChanged'] },
  };
  assert.deepEqual(wcMovedNamespaces(ns, NEW, 'mainnet', NEW_SOL), {
    eip155: { ...ns.eip155, accounts: [`${EVM}:${NEW}`] },
    solana: { ...ns.solana, accounts: [`${SOL}:${NEW_SOL}`, `${SOL_LEGACY}:${NEW_SOL}`] },
  });
  assert.equal(wcMoveProblem(ns, NEW, 'mainnet', NEW_SOL), null);
  // Without `chains`, the Solana chains are read from its accounts.
  assert.deepEqual(wcMovedNamespaces({ ...ns, solana: { ...ns.solana, chains: undefined } }, NEW, 'mainnet', NEW_SOL)?.solana.chains, [SOL, SOL_LEGACY]);
  // No Solana address for the wallet switched to: neither account moves, and Solana is the reason.
  assert.equal(wcMovedNamespaces(ns, NEW, 'mainnet', null), null);
  assert.equal(wcMoveProblem(ns, NEW, 'mainnet', null), 'solana');
  // Solana chains that are not the mode's: the same.
  const devnet = { ...ns.solana, chains: [...WC_SOLANA_CHAINS.testnet], accounts: WC_SOLANA_CHAINS.testnet.map((c) => `${c}:${OLD_SOL}`) };
  assert.equal(wcMoveProblem({ ...ns, solana: devnet }, NEW, 'mainnet', NEW_SOL), 'solana');
  // A family the wallet does not move, or no EVM namespace: refused for that.
  const other = { chains: ['cosmos:cosmoshub-4'], accounts: ['cosmos:cosmoshub-4:cosmos1abc'], methods: [], events: [] };
  assert.equal(wcMoveProblem({ ...ns, cosmos: other }, NEW, 'mainnet', NEW_SOL), 'other');
  assert.equal(wcMoveProblem({ solana: ns.solana }, NEW, 'mainnet', NEW_SOL), 'other');
  // An EVM-only session needs no Solana address.
  assert.equal(wcMoveProblem({ eip155: ns.eip155 }, NEW, 'mainnet', null), null);
});
