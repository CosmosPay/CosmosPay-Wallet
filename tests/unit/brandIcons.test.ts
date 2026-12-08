/**
 * Every raster of the Cosmos mark is the favicon's C (scripts/brandIcons.ts). The installed web
 * app, the WalletConnect icon and the native apps' source all showed the OLD circle mark for
 * weeks after the favicon changed, because nothing tied them to it. So each committed file is
 * rendered again from public/favicon.svg and compared pixel by pixel.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { ICONS, MASKABLE_SCALE, render } from '../../scripts/brandIcons.ts';

/** Mean absolute difference per channel, 0–255, between two same-size PNGs. */
async function difference(a: Buffer, b: Buffer): Promise<number> {
  const [x, y] = await Promise.all([a, b].map((p) => sharp(p).ensureAlpha().raw().toBuffer({ resolveWithObject: true })));
  assert.deepEqual([x.info.width, x.info.height], [y.info.width, y.info.height]);
  let sum = 0;
  for (let i = 0; i < x.data.length; i++) sum += Math.abs(x.data[i] - y.data[i]);
  return sum / x.data.length;
}

for (const icon of ICONS) {
  test(`${icon.file} is the favicon's mark (npm run brand:icons)`, async () => {
    const { readFile } = await import('node:fs/promises');
    const committed = await readFile(icon.file);
    const meta = await sharp(committed).metadata();
    assert.equal(meta.width, icon.size);
    assert.equal(meta.height, icon.size);
    // A rounding of the rasterizer is fine; another drawing is not.
    assert.ok((await difference(committed, await render(icon))) < 1.5, `${icon.file} differs from public/favicon.svg — run npm run brand:icons`);
  });
}

test('the maskable icon keeps both tips of the C inside the 80% safe circle', () => {
  // The tips sit on the glyph box's corners: half its diagonal must stay under 40% of the width.
  assert.ok((MASKABLE_SCALE * Math.SQRT2) / 2 < 0.4);
});
