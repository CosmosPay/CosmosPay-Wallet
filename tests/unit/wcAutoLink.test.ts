/**
 * The extension finds a site's WalletConnect link by itself (`lib/wcAutoLink.ts`). What must
 * hold: only a live v2 link is offered, a link already acted on is not offered again until it
 * expires, and the memory of seen links stays small and drops what is malformed.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pageCodesOf, readSeenWcLinks, wcLinkToOffer, withSeenWcLink } from '@/lib/wcAutoLink';
import { parseWcUri } from '@/lib/walletConnect';
import { WC_LINK_DEFAULT_TTL_MS, WC_SCAN_MAX_IMAGES, WC_SCAN_MESSAGE, WC_SEEN_LINKS_MAX } from '@/constants/walletConnect';

const NOW = 1_800_000_000_000;
const hex64 = (c: string) => c.repeat(64);
const link = (topic: string, expirySec: number | null = NOW / 1000 + 300) =>
  `wc:${topic}@2?relay-protocol=irn&symKey=${hex64('b')}${expirySec === null ? '' : `&expiryTimestamp=${expirySec}`}`;

test('a live link on the clipboard or the page is offered, anything else is passed over', () => {
  const a = link(hex64('a'));
  assert.equal(wcLinkToOffer([a], {}, NOW)?.topic, hex64('a'));
  // The first usable candidate wins: clipboard text that is not a link falls through to the QR.
  assert.equal(wcLinkToOffer(['my password', null, '', a], {}, NOW)?.topic, hex64('a'));
  // A site's "open in wallet" link carrying the URI in `uri` counts too.
  assert.equal(wcLinkToOffer([`https://example.com/wc?uri=${encodeURIComponent(a)}`], {}, NOW)?.topic, hex64('a'));
  assert.equal(wcLinkToOffer([link(hex64('c'), NOW / 1000 - 1)], {}, NOW), null, 'expired');
  assert.equal(wcLinkToOffer([`wc:${hex64('d')}@1?bridge=x&key=y`], {}, NOW), null, 'v1');
  assert.equal(wcLinkToOffer([], {}, NOW), null);
});

test('a link already acted on is not offered again until it expires', () => {
  const a = parseWcUri(link(hex64('a')), NOW)!;
  const seen = withSeenWcLink({}, a, NOW);
  assert.equal(wcLinkToOffer([a.uri], seen, NOW), null);
  // Another site's link still is.
  assert.equal(wcLinkToOffer([a.uri, link(hex64('e'))], seen, NOW)?.topic, hex64('e'));
  // Remembered until the link's own expiry, or the SDK's proposal lifetime without one.
  assert.equal(seen[a.topic], a.expiry! * 1000);
  const open = parseWcUri(link(hex64('f'), null), NOW)!;
  assert.equal(withSeenWcLink({}, open, NOW)[open.topic], NOW + WC_LINK_DEFAULT_TTL_MS);
});

test('the stored memory drops malformed and finished entries, and stays capped', () => {
  const raw = JSON.stringify({ [hex64('a')]: NOW + 1000, [hex64('b')]: NOW - 1, 'not-a-topic': NOW + 1000, [hex64('c')]: 'soon' });
  assert.deepEqual(readSeenWcLinks(raw, NOW), { [hex64('a')]: NOW + 1000 });
  assert.deepEqual(readSeenWcLinks('{nope', NOW), {});
  assert.deepEqual(readSeenWcLinks('[1,2]', NOW), {});
  assert.deepEqual(readSeenWcLinks(null, NOW), {});

  let seen = {};
  for (let i = 0; i < WC_SEEN_LINKS_MAX + 10; i++) {
    const topic = i.toString(16).padStart(64, '0');
    seen = withSeenWcLink(seen, parseWcUri(link(topic, NOW / 1000 + 60 + i), NOW)!, NOW);
  }
  assert.equal(Object.keys(seen).length, WC_SEEN_LINKS_MAX);
  // The ones kept are those remembered longest.
  assert.ok((WC_SEEN_LINKS_MAX + 9).toString(16).padStart(64, '0') in seen);
  assert.ok(!('0'.padStart(64, '0') in seen));
});

test("the page's answer keeps only wc: links and PNG pictures, within the limits", () => {
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  const codes = pageCodesOf({
    links: [link(hex64('a')), 'https://evil.example/', 42, 'wc:' + 'x'.repeat(3000)],
    images: [png, 'data:image/svg+xml,<svg/>', 'javascript:alert(1)', ...Array(10).fill(png)],
  });
  assert.deepEqual(codes.links, [link(hex64('a'))]);
  assert.equal(codes.images.length, WC_SCAN_MAX_IMAGES);
  assert.ok(codes.images.every((x) => x === png));
  // Whatever a page or a missing content script answers, the wallet gets two empty lists.
  for (const junk of [undefined, null, 'wc:', [], { links: 'wc:', images: {} }]) {
    assert.deepEqual(pageCodesOf(junk), { links: [], images: [] });
  }
});

test('the content script answers the message the wallet sends, with the same picture limit', () => {
  // A plain file with no imports, like sw.js: it keeps its own copy of the literals.
  const content = readFileSync('extension-src/content.js', 'utf8');
  assert.ok(content.includes(`const WC_SCAN = '${WC_SCAN_MESSAGE}';`));
  assert.ok(content.includes(`const SCAN_MAX_IMAGES = ${WC_SCAN_MAX_IMAGES};`));
});
