/**
 * Registering the wallet's chain addresses (src/lib/walletAddresses.ts): the exact bytes the
 * keys sign, how the list is spelled and hashed, the signature each chain makes, that a list
 * is sent once per change — never on every unlock, and never recorded when it failed — and
 * that it follows the diagnostics switch.
 *
 * The challenge is pinned as a literal, as the sign-in and backup ones are in signIn.test.ts:
 * the community server builds the same string in its own repository, nothing compiles the two
 * together, and a one-character drift is a registration the server refuses forever.
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Keypair } from '@stellar/stellar-sdk';
import { ed25519 } from '@noble/curves/ed25519.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { base58, base64 } from '@scure/base';
import { ApiRequestError } from '@/lib/apiError';
import type { WalletAddressesBody } from '@/lib/cosmospay';
import { evmAddressOf } from '@/lib/evmTx';
import { finishMessage } from '@/lib/signIn';
import { setTelemetryEnabled } from '@/lib/telemetry';
import {
  addressListHash,
  addressListLines,
  needsRegistration,
  registerWalletAddresses,
  registrationKey,
  walletAddressesMessage,
  walletChainAddresses,
  type AddressKeys,
  type ChainAddress,
} from '@/lib/walletAddresses';
import { ADDRESSES_REGISTERED_KEY } from '@/constants/walletAddresses';

const AT = '2026-12-08T12:00:00.000Z';
const APP = 'app_0123456789abcdef01234567';

/* ------------------------------- the challenge ------------------------------- */

test('the addresses challenge is pinned byte for byte (the Cosmos Pay Wallet: no app, Stellar sign-in)', () => {
  assert.equal(
    walletAddressesMessage({ account: 'GABC', listHash: 'ab12', signedAt: AT }),
    'Cosmos Pay Wallet addresses\naccount: GABC\naddresses: ab12\nat: 2026-12-08T12:00:00.000Z',
  );
  // Stellar and "no app" spelled out are the same bytes as leaving them out.
  assert.equal(
    walletAddressesMessage({ account: 'GABC', listHash: 'ab12', signedAt: AT, chain: 'stellar', app: null }),
    walletAddressesMessage({ account: 'GABC', listHash: 'ab12', signedAt: AT }),
  );
});

test('inside a wallet app, `app:` comes right after the first line and `chain:` after it, as in the backup challenge', () => {
  assert.equal(
    walletAddressesMessage({ account: 'So1ana', listHash: 'ab12', signedAt: AT, chain: 'solana', app: APP }),
    `Cosmos Pay Wallet addresses\napp: ${APP}\nchain: solana\naccount: So1ana\naddresses: ab12\nat: 2026-12-08T12:00:00.000Z`,
  );
  assert.equal(
    walletAddressesMessage({ account: '0xAbC', listHash: 'ab12', signedAt: AT, chain: 'monad' }),
    'Cosmos Pay Wallet addresses\nchain: monad\naccount: 0xAbC\naddresses: ab12\nat: 2026-12-08T12:00:00.000Z',
  );
});

test('its first line is its own, so a sign-in signature is worth nothing here', () => {
  const first = (m: string) => m.split('\n')[0];
  assert.notEqual(first(walletAddressesMessage({ account: 'GABC', listHash: 'ab12', signedAt: AT })), first(finishMessage('a@b.c', 'GABC', AT)));
  assert.notEqual(first(walletAddressesMessage({ account: 'GABC', listHash: 'ab12', signedAt: AT })), 'Cosmos Pay Wallet backup');
});

/* ---------------------------------- the list ---------------------------------- */

const STELLAR = 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ';
const SOLANA = '4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T';
// EIP-55's own test vector: lowercase in, checksummed out.
const EVM_LOWER = '0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed';
const EVM_55 = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed';

test('the list is `{chain}:{address}` per entry, EVM in EIP-55, sorted, and its hash is SHA-256 hex of the lines joined by "\\n"', () => {
  const list: ChainAddress[] = [
    { chain: 'stellar', address: STELLAR },
    { chain: 'monad', address: EVM_LOWER },
    { chain: 'solana', address: SOLANA },
    { chain: 'arc', address: EVM_LOWER },
  ];
  const lines = [`arc:${EVM_55}`, `monad:${EVM_55}`, `solana:${SOLANA}`, `stellar:${STELLAR}`];
  assert.deepEqual(addressListLines(list), lines);
  assert.equal(addressListHash(list), createHash('sha256').update(lines.join('\n')).digest('hex'));
  // The order the wallet happens to hold them in changes nothing.
  assert.equal(addressListHash([...list].reverse()), addressListHash(list));
  // Nor does the case an EVM address arrives in: it is spelled one way.
  assert.equal(
    addressListHash(list.map((e) => (e.chain === 'monad' ? { ...e, address: EVM_55 } : e))),
    addressListHash(list),
  );
});

test('the list, its digest and the challenge match the community server’s own vectors', () => {
  // The same four entries, list, digest and message its wallet-auth core spec pins.
  const entries: ChainAddress[] = [
    { chain: 'stellar', address: 'GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57' },
    { chain: 'monad', address: '0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed' },
    { chain: 'solana', address: '7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV' },
    { chain: 'arc', address: '0xFB6916095CA1DF60BB79CE92CE3EA74C37C5D359' },
  ];
  assert.equal(
    addressListLines(entries).join('\n'),
    'arc:0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359\n' +
      'monad:0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed\n' +
      'solana:7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV\n' +
      'stellar:GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57',
  );
  const digest = 'cb2ca16b5e621d7023cdf208abddf099395eb75a0019d580e55cfa712353cb72';
  assert.equal(addressListHash(entries), digest);
  assert.equal(
    walletAddressesMessage({
      account: 'GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57',
      listHash: addressListHash(entries),
      signedAt: '2026-01-02T03:04:05Z',
    }),
    'Cosmos Pay Wallet addresses\n' +
      'account: GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57\n' +
      `addresses: ${digest}\n` +
      'at: 2026-01-02T03:04:05Z',
  );
});

test('a wallet lists its Stellar account, its Solana address and its one EVM account on Monad and on Arc', () => {
  assert.deepEqual(walletChainAddresses(STELLAR, { svm: SOLANA, evm: EVM_LOWER, btc: 'bc1qnotcounted' }), [
    { chain: 'stellar', address: STELLAR },
    { chain: 'solana', address: SOLANA },
    { chain: 'monad', address: EVM_55 },
    { chain: 'arc', address: EVM_55 },
  ]);
  // A family not derived yet is left out, never guessed.
  assert.deepEqual(walletChainAddresses(STELLAR, {}), [{ chain: 'stellar', address: STELLAR }]);
});

test('a list is due only when its hash is not the one recorded for that server and account', () => {
  const key = registrationKey('https://gw/v1/wallet', STELLAR);
  assert.equal(needsRegistration({}, key, 'h1'), true);
  assert.equal(needsRegistration({ [key]: 'h1' }, key, 'h1'), false);
  assert.equal(needsRegistration({ [key]: 'h1' }, key, 'h2'), true);
  assert.equal(needsRegistration({ [key]: 'h1' }, registrationKey('https://other/v1/wallet', STELLAR), 'h1'), true);
});

/* ------------------------------ the registration ------------------------------ */

const stellarKey = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 7));
const solanaSeed = () => new Uint8Array(32).fill(9);
const evmSecret = () => new Uint8Array(32).fill(1);
const SOL_ADDR = base58.encode(ed25519.getPublicKey(solanaSeed()));
const EVM_ADDR = evmAddressOf(evmSecret());
const BASE = 'https://gw.test/cosmos-api/v1/wallet';

const ALL: ChainAddress[] = walletChainAddresses(stellarKey.publicKey(), { svm: SOL_ADDR, evm: EVM_ADDR });

/**
 * A run with stubbed keys and transport, counting what it opened and sent. Diagnostics read
 * as on unless a test passes its own `enabled` (or `null` for the real switch).
 */
function harness(put: (body: WalletAddressesBody) => Promise<unknown> = async () => ({ status: 'updated' })) {
  const sent: WalletAddressesBody[] = [];
  const opened: AddressKeys[] = [];
  const run = (
    addresses: readonly ChainAddress[] = ALL,
    over: { account?: string; base?: string; enabled?: (() => boolean) | null } = {},
  ) =>
    registerWalletAddresses({
      account: over.account ?? stellarKey.publicKey(),
      addresses,
      base: over.base ?? BASE,
      now: () => new Date(AT),
      ...(over.enabled === null ? {} : { enabled: over.enabled ?? (() => true) }),
      accessKey: async () => 'shared-public-key',
      keys: async () => {
        const keys = { stellar: stellarKey.secret(), solana: solanaSeed(), evm: evmSecret() };
        opened.push(keys);
        return keys;
      },
      put: async (body) => {
        sent.push(body);
        return put(body);
      },
    });
  return { sent, opened, run };
}

beforeEach(() => {
  localStorage.removeItem(ADDRESSES_REGISTERED_KEY);
});

test('registers once, then again only when the list changes — an unchanged list opens no key', async () => {
  const h = harness();
  const withoutSolana = ALL.filter((e) => e.chain !== 'solana');

  assert.equal((await h.run(withoutSolana)).outcome, 'registered');
  assert.equal(h.sent.length, 1);

  assert.equal((await h.run(withoutSolana)).outcome, 'unchanged');
  assert.equal(h.sent.length, 1);
  assert.equal(h.opened.length, 1, 'the vault is not opened for a list the server already has');

  // The Solana address appears (a newer derivation): the list changed, so it is sent again.
  assert.equal((await h.run(ALL)).outcome, 'registered');
  assert.equal(h.sent.length, 2);
  assert.equal((await h.run(ALL)).outcome, 'unchanged');

  // Another server has never heard of it.
  assert.equal((await h.run(ALL, { base: 'https://self-hosted.example/v1/wallet' })).outcome, 'registered');
  assert.equal(h.sent.length, 3);
});

test('a failure records nothing, so the next unlock sends it again', async () => {
  let fail = true;
  const h = harness(async () => {
    if (fail) throw new ApiRequestError(`${BASE}/addresses`, 500, null, 'Internal Server Error');
    return {};
  });
  const first = await h.run();
  assert.equal(first.outcome, 'failed');
  assert.ok(first.error instanceof ApiRequestError);
  fail = false;
  assert.equal((await h.run()).outcome, 'registered');
  assert.equal(h.sent.length, 2);
});

test('an older server’s 404 or 501 is "not available yet": no error, nothing recorded, asked again later', async () => {
  for (const status of [404, 501]) {
    localStorage.removeItem(ADDRESSES_REGISTERED_KEY);
    let missing = true;
    const h = harness(async () => {
      if (missing) throw new ApiRequestError(`${BASE}/addresses`, status, null, 'Not Found');
      return {};
    });
    const res = await h.run();
    assert.equal(res.outcome, 'unavailable');
    assert.equal(res.error, undefined);
    missing = false;
    assert.equal((await h.run()).outcome, 'registered', `after a ${status}`);
  }
});

test('the body: no `chain` for a Stellar sign-in, entries sorted, and every signature verifies the way its chain signs in', async () => {
  const h = harness();
  await h.run();
  const [body] = h.sent;
  assert.equal(body.account, stellarKey.publicKey());
  assert.equal(body.signedAt, AT);
  assert.equal('chain' in body, false);
  assert.deepEqual(
    body.addresses.map((e) => `${e.chain}:${e.address}`),
    addressListLines(ALL),
  );

  const message = utf8ToBytes(walletAddressesMessage({ account: body.account, listHash: addressListHash(ALL), signedAt: AT }));
  // Stellar: ed25519 over the raw bytes, base64 — the account's signature and its entry's.
  assert.ok(Keypair.fromPublicKey(body.account).verify(Buffer.from(message), Buffer.from(body.signature, 'base64')));
  for (const e of body.addresses) {
    if (e.chain === 'stellar') {
      assert.ok(Keypair.fromPublicKey(e.address).verify(Buffer.from(message), Buffer.from(e.signature, 'base64')));
    } else if (e.chain === 'solana') {
      assert.ok(ed25519.verify(base64.decode(e.signature), message, base58.decode(e.address)));
    } else {
      // Monad and Arc: EIP-191 personal_sign, 0x r‖s‖v, low-s; the recovered signer is the address.
      assert.match(e.signature, /^0x[0-9a-f]{130}$/);
      const raw = Buffer.from(e.signature.slice(2), 'hex');
      const sig = secp256k1.Signature.fromBytes(raw.subarray(0, 64), 'compact');
      assert.equal(sig.hasHighS(), false);
      const digest = keccak_256(Buffer.concat([Buffer.from(`\x19Ethereum Signed Message:\n${message.length}`), message]));
      const pub = sig.addRecoveryBit(raw[64] - 27).recoverPublicKey(digest).toBytes(false);
      assert.equal(`0x${bytesToHex(keccak_256(pub.subarray(1)).subarray(12))}`, e.address.toLowerCase());
    }
  }
});

test('the byte keys are zeroed once signed', async () => {
  const h = harness();
  await h.run();
  const [keys] = h.opened;
  assert.ok(keys.solana?.every((b) => b === 0));
  assert.ok(keys.evm?.every((b) => b === 0));
});

test('a key that is not the account’s own address (a re-keyed account) proves nothing, so nothing is sent', async () => {
  const h = harness();
  const other = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 8)).publicKey();
  assert.equal((await h.run(ALL, { account: other })).outcome, 'skipped');
  assert.equal(h.sent.length, 0);
});

test('a wallet that cannot open its keys is skipped, and asked again next time', async () => {
  const res = await registerWalletAddresses({
    account: stellarKey.publicKey(),
    addresses: ALL,
    base: BASE,
    enabled: () => true,
    accessKey: async () => null,
    keys: async () => null,
    put: async () => assert.fail('nothing to send'),
  });
  assert.equal(res.outcome, 'skipped');
  assert.equal(localStorage.getItem(ADDRESSES_REGISTERED_KEY), null);
});

test('two runs at once send once', async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const h = harness(async () => {
    await gate;
    return {};
  });
  const first = h.run();
  const second = await h.run();
  assert.equal(second.outcome, 'busy');
  release();
  assert.equal((await first).outcome, 'registered');
  assert.equal(h.sent.length, 1);
});

/* ----------------------------- the diagnostics switch ----------------------------- */

test('diagnostics off: nothing is opened, sent or recorded', async () => {
  setTelemetryEnabled(false);
  try {
    const h = harness();
    const res = await h.run(ALL, { enabled: null }); // the real switch
    assert.equal(res.outcome, 'disabled');
    assert.equal(h.sent.length, 0);
    assert.equal(h.opened.length, 0, 'no key is opened while diagnostics are off');
    assert.equal(localStorage.getItem(ADDRESSES_REGISTERED_KEY), null);
  } finally {
    setTelemetryEnabled(true);
  }
});

test('turned back on: the next run (the next unlock) registers', async () => {
  const h = harness();
  setTelemetryEnabled(false);
  assert.equal((await h.run(ALL, { enabled: null })).outcome, 'disabled');
  setTelemetryEnabled(true);
  assert.equal((await h.run(ALL, { enabled: null })).outcome, 'registered');
  assert.equal(h.sent.length, 1);
  assert.equal((await h.run(ALL, { enabled: null })).outcome, 'unchanged');
});

test('turned off while the keys were being opened: nothing is sent, nothing recorded, the keys are zeroed', async () => {
  let on = true;
  const sent: WalletAddressesBody[] = [];
  const keys = { stellar: stellarKey.secret(), solana: solanaSeed(), evm: evmSecret() };
  const res = await registerWalletAddresses({
    account: stellarKey.publicKey(),
    addresses: ALL,
    base: BASE,
    enabled: () => on,
    accessKey: async () => null,
    keys: async () => {
      on = false; // the person flips the switch while the vault is being read
      return keys;
    },
    put: async (body) => {
      sent.push(body);
      return {};
    },
  });
  assert.equal(res.outcome, 'disabled');
  assert.equal(sent.length, 0);
  assert.equal(localStorage.getItem(ADDRESSES_REGISTERED_KEY), null);
  assert.ok(keys.solana.every((b) => b === 0) && keys.evm.every((b) => b === 0));
});
