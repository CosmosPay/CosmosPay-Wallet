/**
 * A sheet's state styles its own panel only (src/styles/ui/sheet.css). A sheet opened from inside
 * another (the swap token picker's network filter, src/ui/NetworkSelect.tsx in
 * src/features/money/SwapTokenPicker.tsx) is a descendant of an open `.sheet`: a descendant
 * selector held its panel at the open place, so it neither slid in nor ever closed.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SHEET_CSS = join(import.meta.dirname, '..', '..', 'src', 'styles', 'ui', 'sheet.css');

test('a sheet state reaches its own panel through the child combinator', () => {
  const css = readFileSync(SHEET_CSS, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = [...css.matchAll(/([^{};]+)\{/g)].flatMap((m) => m[1].split(',').map((s) => s.trim()));
  const stated = selectors.filter((s) => /\.sheet(?:\.[\w-]+|:[\w-]+\([^)]*\))+/.test(s) && /\.sheet-(?:panel|handle)\b/.test(s));
  assert.ok(stated.length >= 4, 'sheet.css styles its panel by state');
  const leaking = stated.filter((s) => /\.sheet(?:\.[\w-]+|:[\w-]+\([^)]*\))+\s+(?!>)\.sheet-(?:panel|handle)/.test(s));
  assert.deepEqual(leaking, []);
});
