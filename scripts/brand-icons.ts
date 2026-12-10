/**
 * `npm run brand:icons`: writes every raster of the Cosmos mark from public/favicon.svg
 * (scripts/brandIcons.ts says which and why). The npm script then runs desktop:icons and
 * android:icons, which draw the native sets from the logo-white.png written here.
 */
import { writeFile } from 'node:fs/promises';
import { ICONS, render, SOURCE } from './brandIcons.ts';

for (const icon of ICONS) {
  await writeFile(icon.file, await render(icon));
  console.log(`${icon.file} — ${icon.size}px from ${SOURCE}`);
}
