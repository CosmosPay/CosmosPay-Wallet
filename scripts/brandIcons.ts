/**
 * Every raster of the Cosmos mark, drawn from the one vector the wallet already shows:
 * public/favicon.svg, the C (the "new logo"; the circle-with-orbit isotype is the old one).
 *
 *   npm run brand:icons     # writes the files below, then desktop:icons and android:icons
 *
 * Before this, the rasters were drawn by hand at different times, and all but the favicon and
 * the extension's toolbar icons still showed the OLD mark. That included the installed web app,
 * the desktop and phone apps, and the WalletConnect icon. The user caught it on 2026-12-08. Now
 * one source feeds every surface:
 *
 *   public/icons/app-*.png, apple-touch-icon.png   the installed web app (manifest.webmanifest)
 *   public/logo-512.png                            WalletConnect's icon (constants/walletConnect.ts)
 *   public/logo-white.png, logo-black.png          the glyph alone, which scripts/desktop-icon.ts
 *                                                  and scripts/android-icons.ts draw the native
 *                                                  icons from
 *
 * `tests/unit/brandIcons.test.ts` renders them again and compares, so a hand edit or a new
 * favicon without a rerun fails the suite.
 */
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';

export const SOURCE = 'public/favicon.svg';

/** --bg in src/styles/theme.css: the surface the app opens onto, and the native icons' tile. */
export const TILE = { r: 8, g: 8, b: 8, alpha: 1 } as const;

/**
 * How much of a square tile the glyph's box fills.
 *
 * The C's two tips sit on its box's corners, so the box's DIAGONAL is what a round mask cuts.
 * On a square tile 0.6 leaves the margin the native flat icons use (FLAT_SCALE in
 * scripts/android-icons.ts). A maskable icon must keep the glyph inside the central circle of
 * 80% of its width: 0.52 × √2 ≈ 0.74 < 0.8.
 */
export const TILE_SCALE = 0.6;
export const MASKABLE_SCALE = 0.52;

export interface BrandIcon {
  file: string;
  size: number;
  /** A tile: the glyph centred on TILE. Otherwise the glyph alone, edge to edge, on clear. */
  scale?: number;
  ink?: 'white' | 'black';
}

export const ICONS: readonly BrandIcon[] = [
  { file: 'public/icons/app-192.png', size: 192, scale: TILE_SCALE },
  { file: 'public/icons/app-512.png', size: 512, scale: TILE_SCALE },
  { file: 'public/icons/app-maskable-512.png', size: 512, scale: MASKABLE_SCALE },
  { file: 'public/icons/apple-touch-icon.png', size: 180, scale: TILE_SCALE },
  { file: 'public/logo-512.png', size: 512, scale: TILE_SCALE },
  { file: 'public/logo-white.png', size: 1024, ink: 'white' },
  { file: 'public/logo-black.png', size: 1024, ink: 'black' },
];

/** The favicon's glyph (its white paths, without the tile), trimmed to its own box. */
async function glyph(ink: 'white' | 'black', px: number): Promise<Buffer> {
  const svg = await readFile(SOURCE, 'utf8');
  const viewBox = /viewBox="([^"]+)"/.exec(svg)?.[1];
  const paths = [...svg.matchAll(/<path\b[^>]*\/>/g)].map((m) => m[0]).filter((p) => /fill="#fff(fff)?"/i.test(p));
  if (!viewBox || paths.length === 0) throw new Error(`${SOURCE}: no viewBox or no white glyph paths`);
  const fill = ink === 'white' ? '#ffffff' : '#000000';
  const drawn = paths.map((p) => p.replace(/fill="[^"]*"/, `fill="${fill}"`)).join('');
  // Rendered large and trimmed, so every size below is a downscale of the same box.
  const big = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="2048" height="2048">${drawn}</svg>`;
  const trimmed = await sharp(Buffer.from(big)).png().trim().toBuffer();
  return sharp(trimmed).resize(px, px, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 }, kernel: 'lanczos3' }).png().toBuffer();
}

/** One icon's PNG bytes. */
export async function render(icon: BrandIcon): Promise<Buffer> {
  if (icon.scale === undefined) return glyph(icon.ink ?? 'white', icon.size);
  const mark = await glyph('white', Math.round(icon.size * icon.scale));
  const tile = await sharp({ create: { width: icon.size, height: icon.size, channels: 3, background: TILE } })
    .composite([{ input: mark, gravity: 'centre' }])
    .png()
    .toBuffer();
  // Opaque: compositing adds an alpha channel, and a launcher fills any transparency with its own
  // colour (black on iOS, white in some Android previews).
  return sharp(tile).flatten({ background: TILE }).removeAlpha().png({ compressionLevel: 9 }).toBuffer();
}
