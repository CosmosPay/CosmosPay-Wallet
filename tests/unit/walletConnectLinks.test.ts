/**
 * WalletConnect on the same phone (`src/lib/walletConnectLinks.ts`): which links open the wallet
 * and what each asks, what the wallet tells a site about how to open it, and how the person gets
 * back to the site — plus the native config that has to agree with those constants
 * (`src-tauri/tauri.conf.json`, `src-tauri/capabilities/mobile.json`) and the bounded SDK calls
 * (`src/lib/walletConnectNet.ts`).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { WC_LINK_HOST, WC_LINK_PATH, WC_LINK_SCHEME, WC_METADATA, WC_REDIRECT } from '@/constants/walletConnect';
import { WC_REQUEST_KINDS, parseWcLink, safeReturnUrl, wcItemKey, wcLinkAwaits, wcMetadataFor, wcReturnAction } from '@/lib/walletConnectLinks';
import { WcTimeoutError, wcNetFailure, wcWithin } from '@/lib/walletConnectNet';

const ROOT = join(import.meta.dirname, '..', '..');
const TOPIC = 'a'.repeat(64);
const KEY = 'b'.repeat(64);
const NOW = Date.UTC(2026, 11, 8);
const URI = `wc:${TOPIC}@2?relay-protocol=irn&symKey=${KEY}`;
const UNIVERSAL = `https://${WC_LINK_HOST}${WC_LINK_PATH}`;

test('the scheme and the universal link are the ones the explorer listing and the native config name', () => {
  assert.equal(WC_LINK_SCHEME, 'cosmospaywallet');
  assert.equal(WC_REDIRECT.native, 'cosmospaywallet://');
  assert.equal(WC_REDIRECT.universal, 'https://cosmospay.lat/wallet/wc');
  assert.equal(WC_REDIRECT.linkMode, true);
  // The universal link is the web wallet's own `wc` page, under the wallet's address.
  assert.ok(WC_REDIRECT.universal.startsWith(WC_METADATA.url.replace(/\/$/, '')));

  const conf = JSON.parse(readFileSync(join(ROOT, 'src-tauri', 'tauri.conf.json'), 'utf8'));
  const mobile = conf.plugins['deep-link'].mobile as { scheme: string[]; host?: string; pathPrefix?: string[]; appLink?: boolean }[];
  assert.ok(mobile.some((m) => m.scheme.includes(WC_LINK_SCHEME) && m.appLink === false));
  const app = mobile.find((m) => m.scheme.includes('https'));
  assert.equal(app?.host, WC_LINK_HOST);
  assert.deepEqual(app?.pathPrefix, [WC_LINK_PATH]);
  assert.equal(app?.appLink, true);
  // No desktop scheme: registering one would need a single-instance plugin, and a desktop app
  // is never opened by a link.
  assert.equal(conf.plugins['deep-link'].desktop, undefined);

  const cap = JSON.parse(readFileSync(join(ROOT, 'src-tauri', 'capabilities', 'mobile.json'), 'utf8'));
  assert.deepEqual(cap.platforms, ['android', 'iOS']);
  assert.ok(cap.permissions.includes('deep-link:default'));
  // The desktop capability still opens https only.
  const def = JSON.parse(readFileSync(join(ROOT, 'src-tauri', 'capabilities', 'default.json'), 'utf8'));
  assert.ok(!def.permissions.includes('deep-link:default'));
});

test('a pairing link is read from every address the wallet answers to', () => {
  const enc = encodeURIComponent(URI);
  for (const link of [
    URI,
    `cosmospaywallet://wc?uri=${enc}`,
    `cosmospaywallet://?uri=${enc}`,
    `${UNIVERSAL}?uri=${enc}`,
    `${UNIVERSAL}/?uri=${enc}`,
  ]) {
    assert.deepEqual(parseWcLink(link, { nowMs: NOW }), { kind: 'pair', uri: URI }, link);
  }
  // The web build's own page, where the universal link lands without the app.
  assert.deepEqual(parseWcLink(`http://localhost:4500/wc/?uri=${enc}`, { selfPage: 'http://localhost:4500/wc', nowMs: NOW }), {
    kind: 'pair',
    uri: URI,
  });
});

test('a link is refused when it is not the wallet’s, or what it carries does not read', () => {
  const enc = encodeURIComponent(URI);
  // Another host, another path, another scheme, the web page without being on it.
  assert.equal(parseWcLink(`https://evil.example/wallet/wc?uri=${enc}`, { nowMs: NOW }), null);
  assert.equal(parseWcLink(`https://cosmospay.lat/wallet/send?uri=${enc}`, { nowMs: NOW }), null);
  assert.equal(parseWcLink(`http://cosmospay.lat/wallet/wc?uri=${enc}`, { nowMs: NOW }), null);
  assert.equal(parseWcLink(`otherwallet://wc?uri=${enc}`, { nowMs: NOW }), null);
  assert.equal(parseWcLink(`cosmospaywallet://send?uri=${enc}`, { nowMs: NOW }), null);
  assert.equal(parseWcLink(`http://localhost:4500/wc?uri=${enc}`, { nowMs: NOW }), null);
  assert.equal(parseWcLink(`http://localhost:4501/wc?uri=${enc}`, { selfPage: 'http://localhost:4500/wc', nowMs: NOW }), null);
  // A pairing URI that does not parse is nothing, never "come to the front".
  assert.equal(parseWcLink(`${UNIVERSAL}?uri=nothing`, { nowMs: NOW }), null);
  assert.equal(parseWcLink(`${UNIVERSAL}?uri=${encodeURIComponent(`wc:${TOPIC}@1?key=${KEY}`)}`, { nowMs: NOW }), null);
  // `uri` read once: a link inside a link is refused.
  assert.equal(parseWcLink(`${UNIVERSAL}?uri=${encodeURIComponent(`https://x.example/?uri=${enc}`)}`, { nowMs: NOW }), null);
  assert.equal(parseWcLink('', { nowMs: NOW }), null);
  assert.equal(parseWcLink('not a link', { nowMs: NOW }), null);
  assert.equal(parseWcLink(`${UNIVERSAL}?uri=${'x'.repeat(40_000)}`, { nowMs: NOW }), null);
});

test('a Link Mode envelope is handed on only when its topic and body read', () => {
  const ev = 'AQIDBAUG-_abc';
  assert.deepEqual(parseWcLink(`${UNIVERSAL}?wc_ev=${ev}&topic=${TOPIC.toUpperCase()}`), { kind: 'envelope', topic: TOPIC, message: ev });
  assert.equal(parseWcLink(`${UNIVERSAL}?wc_ev=${ev}`), null);
  assert.equal(parseWcLink(`${UNIVERSAL}?wc_ev=${ev}&topic=short`), null);
  assert.equal(parseWcLink(`${UNIVERSAL}?wc_ev=&topic=${TOPIC}`), null);
  assert.equal(parseWcLink(`${UNIVERSAL}?wc_ev=${encodeURIComponent('not base64!')}&topic=${TOPIC}`), null);
  assert.equal(parseWcLink(`${UNIVERSAL}?wc_ev=${'A'.repeat(40_000)}&topic=${TOPIC}`), null);
  // Not on a link that is not the wallet's.
  assert.equal(parseWcLink(`https://evil.example/wallet/wc?wc_ev=${ev}&topic=${TOPIC}`), null);
});

test('a request link names the request when it can, and a bare link only brings the wallet forward', () => {
  assert.deepEqual(parseWcLink(`cosmospaywallet://wc?requestId=1733650000123456&sessionTopic=${TOPIC}`), {
    kind: 'request',
    requestId: 1733650000123456,
    topic: TOPIC,
  });
  assert.deepEqual(parseWcLink(`${UNIVERSAL}?requestId=42`), { kind: 'request', requestId: 42, topic: null });
  assert.deepEqual(parseWcLink(`${UNIVERSAL}?topic=${TOPIC}`), { kind: 'request', requestId: null, topic: TOPIC });
  // Past the safe integers the id cannot be compared, so only the topic is kept.
  assert.deepEqual(parseWcLink(`${UNIVERSAL}?requestId=99999999999999999&sessionTopic=${TOPIC}`), { kind: 'request', requestId: null, topic: TOPIC });
  assert.equal(parseWcLink(`${UNIVERSAL}?requestId=abc`), null);
  assert.deepEqual(parseWcLink('cosmospaywallet://'), { kind: 'open' });
  assert.deepEqual(parseWcLink('cosmospaywallet://wc'), { kind: 'open' });
  assert.deepEqual(parseWcLink(UNIVERSAL), { kind: 'open' });
});

test('only the phone apps tell a site how to open them, with Link Mode', () => {
  assert.deepEqual(wcMetadataFor('app').redirect, { native: 'cosmospaywallet://', universal: 'https://cosmospay.lat/wallet/wc', linkMode: true });
  for (const kind of ['web', 'ext', 'desktop'] as const) assert.equal(wcMetadataFor(kind).redirect, undefined, kind);
  assert.equal(wcMetadataFor('app').name, 'Cosmos Pay Wallet');
  // A copy: nothing a caller does to it reaches the constant.
  wcMetadataFor('app').icons.push('x');
  assert.equal(WC_METADATA.icons.length, 1);
});

test('the way back opens only a site app link that is safe to hand the OS', () => {
  assert.equal(safeReturnUrl('dapp://'), 'dapp://');
  assert.equal(safeReturnUrl('  rainbow-dapp://wc?x=1 '), 'rainbow-dapp://wc?x=1');
  for (const bad of [
    'https://dapp.example',
    'http://dapp.example',
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    'intent://x#Intent;scheme=x;end',
    'file:///etc/passwd',
    'content://x',
    'data:text/html,x',
    'cosmospaywallet://',
    'wc:abc',
    'tel:123',
    'dapp://a b',
    'dapp://a\nb',
    'no-scheme',
    '',
    `dapp://${'x'.repeat(600)}`,
    42,
    null,
  ]) {
    assert.equal(safeReturnUrl(bad), null, String(bad));
  }
});

test('after a link: the site app, else back on Android, a note on iOS and the web; nothing elsewhere', () => {
  assert.deepEqual(wcReturnAction({ native: 'dapp://' }, 'app', 'android'), { kind: 'url', url: 'dapp://' });
  assert.deepEqual(wcReturnAction({ native: 'dapp://' }, 'app', 'ios'), { kind: 'url', url: 'dapp://' });
  assert.deepEqual(wcReturnAction({ native: 'https://dapp.example' }, 'app', 'android'), { kind: 'background' });
  assert.deepEqual(wcReturnAction(undefined, 'app', 'android'), { kind: 'background' });
  assert.deepEqual(wcReturnAction(undefined, 'app', 'ios'), { kind: 'note' });
  assert.deepEqual(wcReturnAction({ native: 'dapp://' }, 'web', null), { kind: 'note' });
  assert.deepEqual(wcReturnAction({ native: 'dapp://' }, 'ext', null), { kind: 'none' });
  assert.deepEqual(wcReturnAction({ native: 'dapp://' }, 'desktop', 'windows'), { kind: 'none' });
});

test('an SDK call is bounded, and a failure for want of a network is told apart', async () => {
  assert.equal(await wcWithin(Promise.resolve(7), 50, 'x'), 7);
  await assert.rejects(wcWithin(new Promise(() => {}), 10, 'pair'), (e) => e instanceof WcTimeoutError);
  await assert.rejects(wcWithin(Promise.reject(new Error('boom')), 50, 'x'), /boom/);
  assert.equal(wcNetFailure(new WcTimeoutError('pair'), true, true), true);
  assert.equal(wcNetFailure(new Error('x'), false, true), true);
  assert.equal(wcNetFailure(new Error('x'), true, false), true);
  assert.equal(wcNetFailure(new Error('x'), true, true), false);
});

test('a request link waits for a request of any kind (EVM, Solana, a batch), and each goes back under one key', () => {
  assert.deepEqual([...WC_REQUEST_KINDS], ['request', 'solana', 'calls']);
  const next = { kind: 'request' as const, requestId: null };
  for (const kind of WC_REQUEST_KINDS) {
    assert.equal(wcLinkAwaits(next, { kind, id: 7 }), true, kind);
    assert.equal(wcLinkAwaits({ kind: 'request', requestId: 7 }, { kind, id: 7 }), true, kind);
    assert.equal(wcLinkAwaits({ kind: 'request', requestId: 8 }, { kind, id: 7 }), false, kind);
    assert.equal(wcLinkAwaits({ kind: 'pair', requestId: null }, { kind, id: 7 }), false, kind);
    assert.equal(wcLinkAwaits({ kind: 'any', requestId: null }, { kind, id: 7 }), true, kind);
    // The key the way back is kept under does not depend on how the request was read.
    assert.equal(wcItemKey({ kind, id: 7 }), 'request:7');
  }
  for (const kind of ['proposal', 'auth']) {
    assert.equal(wcLinkAwaits({ kind: 'pair', requestId: null }, { kind, id: 7 }), true, kind);
    assert.equal(wcLinkAwaits(next, { kind, id: 7 }), false, kind);
    assert.equal(wcItemKey({ kind, id: 7 }), `${kind}:7`);
  }
});
