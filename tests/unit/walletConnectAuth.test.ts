/**
 * WalletConnect's 1-Click Auth (`src/lib/walletConnectAuth.ts`): what a `session_authenticate`
 * request must be before the wallet shows it as signable, the messages it signs (one per
 * network), and CACAOs the SDK itself accepts — signed here with a throwaway key, never a real one.
 * Also the account move after a wallet switch (`wcMovedNamespaces`, `src/lib/walletConnect.ts`).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEncodedRecap, isCacaoBoundToRequest, validateSignedCacao } from '@walletconnect/utils';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { authCacaos, authIssuer, authMessages, authSignReviews, readAuthRequest } from '@/lib/walletConnectAuth';
import { personalSignDigest, signEvmDigest } from '@/lib/evmDapp';
import { evmAddressOf } from '@/lib/evmTx';
import { wcChains, wcMovedNamespaces } from '@/lib/walletConnect';

// The real clock: `isCacaoBoundToRequest` checks the expiry against it.
const NOW = Date.now();
// A throwaway key: 0x01 repeated. Never funded, never used anywhere but here.
const SECRET = new Uint8Array(32).fill(1);
const ME = evmAddressOf(SECRET);
const SITE = 'https://app.example.org';

const [MAIN_A, MAIN_B] = wcChains('mainnet');

function payload(over: Record<string, unknown> = {}) {
  return {
    type: 'caip122',
    chains: [MAIN_A, MAIN_B, 'eip155:999999999'],
    statement: 'Sign in to Example.',
    aud: `${SITE}/login`,
    domain: 'app.example.org',
    version: '1',
    nonce: 'n0nce1234567',
    iat: new Date(NOW - 1000).toISOString(),
    exp: new Date(NOW + 10 * 60_000).toISOString(),
    resources: [createEncodedRecap('eip155', 'request', ['personal_sign', 'eth_sendTransaction'])],
    ...over,
  };
}

const read = (over: Record<string, unknown> = {}, input: Record<string, unknown> = {}) =>
  readAuthRequest({ payload: payload(over), expiry: Math.floor(NOW / 1000) + 300, siteUrl: SITE, verifiedOrigin: null, env: 'mainnet', account: ME, nowMs: NOW, ...input });

test('a request for the site asking, on the wallet’s networks, reads whole', () => {
  const r = read();
  assert.equal(r.problem, null);
  assert.equal(r.domain, 'app.example.org');
  assert.equal(r.uri, `${SITE}/login`);
  assert.equal(r.nonce, 'n0nce1234567');
  // Only the networks the wallet signs on in its mode; the unknown one is dropped.
  assert.deepEqual(r.chains.map((c) => `eip155:${c}`), [MAIN_A, MAIN_B]);
  assert.deepEqual([...r.methods].sort(), ['eth_sendTransaction', 'personal_sign']);
  // The message is exactly the SIWE text the first network's CACAO is checked against.
  assert.match(r.message, /^app\.example\.org wants you to sign in with your Ethereum account:\n/);
  assert.ok(r.message.includes(ME));
  assert.ok(r.message.includes('Nonce: n0nce1234567'));
  assert.ok(r.message.includes(`Chain ID: ${MAIN_A.split(':')[1]}`));
  // The statement the site wrote is kept, with what the recap grants spelled out after it.
  assert.ok(r.statement?.startsWith('Sign in to Example.'));
});

test('a request is refused when it is for another site, expired, off the wallet’s networks or unreadable', () => {
  assert.equal(read({ domain: 'bank.example' }).problem, 'domain');
  // The Verify API's attested origin wins over the site's own metadata.
  assert.equal(read({}, { verifiedOrigin: 'https://evil.example' }).problem, 'domain');
  assert.equal(read({ domain: 'evil.example' }, { verifiedOrigin: 'https://evil.example' }).problem, null);
  assert.equal(read({ exp: new Date(NOW - 1).toISOString() }).problem, 'expired');
  assert.equal(read({}, { expiry: Math.floor(NOW / 1000) - 1 }).problem, 'expired');
  assert.equal(read({ chains: ['eip155:999999999'] }).problem, 'chains');
  // Test networks only exist in test mode.
  assert.equal(read({ chains: wcChains('testnet') }).problem, 'chains');
  assert.equal(read({ resources: [createEncodedRecap('eip155', 'request', ['eth_signTransaction'])] }).problem, 'methods');
  assert.equal(read({ type: 'eip1271' }).problem, 'type');
  assert.equal(read({ aud: undefined }).problem, 'format');
  assert.equal(read({ nonce: undefined }).problem, 'format');
  assert.equal(read({ resources: 'urn:x' }).problem, 'format');
  // A statement that hides what it says (a bidi override) is not shown as signable.
  assert.equal(read({ statement: 'Sign in ‮ to Example' }).problem, 'format');
  assert.equal(read({}, { account: null }).problem, 'account');
  assert.equal(readAuthRequest({ payload: null, siteUrl: SITE, env: 'mainnet', account: ME, nowMs: NOW }).problem, 'format');
});

test('each network gets its message, read as a personal_sign, and the CACAOs verify', async () => {
  const r = read();
  const messages = authMessages(r, ME);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].message, r.message);
  assert.equal(messages[0].iss, authIssuer(r.chains[0], ME));
  assert.notEqual(messages[1].message, messages[0].message);

  // One reading: each is the `personal_sign` the extension's window and every site request get.
  const reviews = authSignReviews(messages, ME, 'mainnet');
  for (const rv of reviews) {
    assert.equal(rv.refusal, null);
    assert.equal(rv.request?.kind, 'personalSign');
  }

  const signatures = messages.map((m) => signEvmDigest(personalSignDigest(utf8ToBytes(m.message)), SECRET));
  const cacaos = authCacaos(r.payload!, messages, signatures);
  assert.equal(cacaos.length, 2);
  for (const cacao of cacaos) {
    assert.equal(await validateSignedCacao({ cacao }), true);
    assert.equal(isCacaoBoundToRequest({ cacao, request: { domain: 'app.example.org', nonce: 'n0nce1234567', aud: `${SITE}/login` } }).valid, true);
  }
  // A signature for another message does not pass as this one.
  const swapped = authCacaos(r.payload!, messages, [signatures[1], signatures[0]]);
  assert.equal(await validateSignedCacao({ cacao: swapped[0] }), false);
  assert.throws(() => authCacaos(r.payload!, messages, [signatures[0]]));
});

test('a refused request has no messages to sign', () => {
  assert.deepEqual(authMessages(read({ domain: 'bank.example' }), ME), []);
});

test('sessions follow an account switch only on the wallet’s EVM networks, and one holding Solana never without a Solana address', () => {
  const OLD = '0x1111111111111111111111111111111111111111';
  const ns = {
    eip155: {
      chains: [MAIN_A, MAIN_B, 'eip155:999999999'],
      accounts: [`${MAIN_A}:${OLD}`, `${MAIN_B}:${OLD}`, `eip155:999999999:${OLD}`],
      methods: ['personal_sign'],
      events: ['accountsChanged'],
    },
  };
  const moved = wcMovedNamespaces(ns, ME, 'mainnet');
  assert.deepEqual(moved, {
    eip155: { chains: [MAIN_A, MAIN_B], accounts: [`${MAIN_A}:${ME}`, `${MAIN_B}:${ME}`], methods: ['personal_sign'], events: ['accountsChanged'] },
  });
  // Without `chains`, they are read from the accounts.
  assert.deepEqual(wcMovedNamespaces({ eip155: { ...ns.eip155, chains: undefined } }, ME, 'mainnet')?.eip155.chains, [MAIN_A, MAIN_B]);
  // Another mode's networks, another family beside, or nothing at all: not moved.
  assert.equal(wcMovedNamespaces(ns, ME, 'testnet'), null);
  assert.equal(wcMovedNamespaces({ ...ns, solana: { chains: [], accounts: [], methods: [], events: [] } }, ME, 'mainnet'), null);
  assert.equal(wcMovedNamespaces(undefined, ME, 'mainnet'), null);
});
