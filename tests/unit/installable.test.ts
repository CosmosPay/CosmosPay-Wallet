/**
 * What lets a phone install the web wallet (src/lib/installable.ts): the manifest, its icons,
 * the page's links to them and the service worker. A missing piece fails quietly in production
 * (the browser just stops offering "Install"), so each one is pinned here.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';

const manifest = JSON.parse(await readFile('public/manifest.webmanifest', 'utf8')) as {
  name: string;
  short_name: string;
  start_url: string;
  scope: string;
  id: string;
  display: string;
  icons: { src: string; sizes: string; type: string; purpose: string }[];
};

test('the installed app is called by the official name, under the icon too', async () => {
  // "Cosmos Pay Wallet" is the app's name everywhere (CLAUDE.md); the home screen shows short_name.
  assert.equal(manifest.name, 'Cosmos Pay Wallet');
  assert.equal(manifest.short_name, 'Cosmos Pay Wallet');
  const doc = await readFile('src/app/WalletDocument.astro', 'utf8');
  assert.match(doc, /<meta name="apple-mobile-web-app-title" content="Cosmos Pay Wallet" \/>/);
});

test('the manifest has what Chrome needs to offer "Install app"', () => {
  assert.equal(manifest.display, 'standalone');
  // Relative, so the same file works at / (dev) and at /wallet/ (production).
  for (const url of [manifest.start_url, manifest.scope, manifest.id, ...manifest.icons.map((i) => i.src)]) {
    assert.ok(!url.startsWith('/') && !/^https?:/.test(url), `${url} must be relative to the manifest`);
  }
  const sizes = (purpose: string) => manifest.icons.filter((i) => i.purpose === purpose).map((i) => i.sizes);
  assert.ok(sizes('any').includes('192x192') && sizes('any').includes('512x512'));
  assert.ok(sizes('maskable').length > 0);
});

test('every icon exists at the size it claims, opaque, and the iOS one is a 180px PNG', async () => {
  for (const icon of manifest.icons) {
    const meta = await sharp(`public/${icon.src}`).metadata();
    assert.equal(meta.format, 'png');
    assert.equal(`${meta.width}x${meta.height}`, icon.sizes, icon.src);
    // A transparent corner turns black or white depending on the launcher; the tile is the brand's.
    assert.equal(meta.hasAlpha, false, `${icon.src} must be opaque`);
  }
  const apple = await sharp('public/icons/apple-touch-icon.png').metadata();
  assert.deepEqual([apple.format, apple.width, apple.height, apple.hasAlpha], ['png', 180, 180, false]);
});

test('the document links the manifest and a PNG home-screen icon', async () => {
  const doc = await readFile('src/app/WalletDocument.astro', 'utf8');
  assert.match(doc, /<link rel="manifest" href=\{`\$\{base\}manifest\.webmanifest`\}/);
  assert.match(doc, /<link rel="apple-touch-icon" href=\{`\$\{base\}icons\/apple-touch-icon\.png`\}/);
  assert.doesNotMatch(doc, /apple-touch-icon" href=\{`\$\{base\}favicon\.svg`\}/);
});

test('the worker handles page loads and caches nothing', async () => {
  const sw = await readFile('public/app-sw.js', 'utf8');
  assert.match(sw, /addEventListener\('fetch'/);
  assert.match(sw, /respondWith\(fetch\(event\.request\)\)/);
  assert.doesNotMatch(sw, /caches\./);
});
