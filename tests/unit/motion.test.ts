/**
 * Reduced motion takes the movement, not the easing (the user's call, 2026-12-07). Pinned here:
 * how a computed style's transition lists are read (src/lib/motion.ts, which the sheet and the
 * dropdown close by); that src/styles/animations.css lets only properties that move nothing
 * transition and fades every entrance that moved; and that no other sheet switches transitions
 * or animations off wholesale under the query again, which is what left every screen snapping.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { transitionMs } from '@/lib/motion';

const STYLES = join(import.meta.dirname, '..', '..', 'src', 'styles');
const QUERY = '@media (prefers-reduced-motion: reduce)';

const sheets = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sheets(path);
    return name.endsWith('.css') ? [path] : [];
  });

const read = (path: string) => readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** What a block opened at `at` holds, between its braces. */
function blockAt(css: string, at: number): { body: string; end: number } {
  const open = css.indexOf('{', at);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}' && --depth === 0) return { body: css.slice(open + 1, i), end: i + 1 };
  }
  throw new Error('unbalanced block');
}

/** Every reduced-motion block of a sheet, and the sheet with them taken out. */
function reducedBlocks(css: string): { blocks: string[]; rest: string } {
  const blocks: string[] = [];
  let rest = css;
  for (let at = rest.indexOf(QUERY); at >= 0; at = rest.indexOf(QUERY)) {
    const { body, end } = blockAt(rest, at);
    blocks.push(body);
    rest = rest.slice(0, at) + rest.slice(end);
  }
  return { blocks, rest };
}

/** The keyframes a stylesheet declares, by name. */
function keyframes(css: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const m of css.matchAll(/@keyframes\s+([\w-]+)/g)) found.set(m[1], blockAt(css, m.index ?? 0).body);
  return found;
}

/** Leaf rules (`selector { declarations }`) of a block. */
const rules = (css: string) =>
  [...css.matchAll(/([^{};]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1].trim(), decls: m[2] }));

test('transitionMs pairs properties with durations by position, repeating the durations', () => {
  assert.equal(transitionMs('transform', 'transform', '0.3s'), 300);
  assert.equal(transitionMs('opacity', 'transform', '0.3s'), 0);
  assert.equal(transitionMs('opacity', 'transform, opacity', '0.3s, 180ms'), 180);
  assert.equal(transitionMs('opacity', 'color, background-color, opacity', '0.5s'), 500);
  assert.equal(transitionMs('opacity', 'color, background-color, opacity', '0.5s, 0s'), 500);
  assert.equal(transitionMs('opacity', 'all', '0.2s'), 200);
  assert.equal(transitionMs('opacity', 'all', '0s'), 0);
  assert.equal(transitionMs('transform', 'none', '0s'), 0);
  // The last entry naming a property wins.
  assert.equal(transitionMs('opacity', 'opacity, all', '0.2s, 0s'), 0);
});

test('under reduced motion only properties that move nothing transition', () => {
  const { blocks } = reducedBlocks(read(join(STYLES, 'animations.css')));
  assert.equal(blocks.length, 1, 'animations.css has one reduced-motion block');
  const allow = /transition-property\s*:\s*([^;!]+)/.exec(blocks[0]);
  assert.ok(allow, 'the block narrows transition-property');
  const props = allow[1].split(',').map((p) => p.trim());
  assert.ok(props.includes('opacity') && props.includes('color') && props.includes('background-color'));
  const moving = /^(all|transform|translate|scale|rotate|top|right|bottom|left|inset|width|height|max-height|margin|padding|grid-template-rows)\b/;
  assert.deepEqual(props.filter((p) => moving.test(p)), []);
});

test('every entrance that moves fades in place under reduced motion, under its own name', () => {
  const { blocks, rest } = reducedBlocks(read(join(STYLES, 'animations.css')));
  const reduced = keyframes(blocks[0]);
  // A spinner turns in place, and the success ring's one user stands still instead. A tab panel's
  // slide keeps moving on purpose (the user's call, 2026-12-08; pinned below).
  const exempt = new Set(['spin', 'ring', 'tabSlideIn', 'tabSlideOut']);
  for (const [name, body] of keyframes(rest)) {
    if (!/transform/.test(body) || exempt.has(name)) continue;
    assert.ok(reduced.has(name), `@keyframes ${name} moves and has no reduced version`);
    assert.doesNotMatch(reduced.get(name)!, /transform/, `the reduced ${name} still moves`);
  }
  for (const path of sheets(STYLES)) {
    if (path.endsWith('animations.css')) continue;
    assert.equal(keyframes(read(path)).size, 0, `${path} declares keyframes; they live in animations.css`);
  }
});

test('no stylesheet switches transitions or animations off wholesale under reduced motion', () => {
  const off = /\b(transition\s*:\s*none|transition-duration\s*:\s*0m?s?\b|animation\s*:\s*none)/;
  const found: string[] = [];
  for (const path of sheets(STYLES)) {
    for (const block of reducedBlocks(read(path)).blocks) {
      for (const { selector, decls } of rules(block)) {
        if (off.test(decls) && !(path.endsWith('animations.css') && selector === '.success-ring')) {
          found.push(`${path}: ${selector}`);
        }
      }
    }
  }
  assert.deepEqual(found, []);
});

test('the swap\'s flip arrows still turn under reduced motion (the user\'s call, 2026-12-08)', () => {
  const { blocks } = reducedBlocks(read(join(STYLES, 'features', 'money', 'swap.css')));
  const flip = blocks.flatMap(rules).find((r) => r.selector === '.swapw-flip svg');
  assert.ok(flip, 'swap.css names the flip\'s turn under reduced motion');
  assert.match(flip.decls, /transition\s*:\s*transform\s+var\(--dur-base\)[^;]*!important/);
});

test('a sheet from the bottom still slides up under reduced motion (the user\'s call, 2026-12-08)', () => {
  const { blocks } = reducedBlocks(read(join(STYLES, 'ui', 'sheet.css')));
  const found = blocks.flatMap(rules);
  const leaving = found.find((r) => r.selector === '.sheet:not(.is-center) > .sheet-panel');
  const arriving = found.find((r) => r.selector === '.sheet.is-open:not(.is-center) > .sheet-panel');
  assert.match(leaving?.decls ?? '', /transition\s*:\s*transform\s[^;]*!important/);
  assert.match(arriving?.decls ?? '', /transition\s*:\s*transform\s[^;]*!important/);
});

test('a tab panel still slides under reduced motion, its line with it (the user\'s call, 2026-12-08)', () => {
  const { blocks, rest } = reducedBlocks(read(join(STYLES, 'animations.css')));
  const moving = keyframes(rest);
  const reduced = keyframes(blocks[0]);
  for (const name of ['tabSlideIn', 'tabSlideOut']) {
    assert.match(moving.get(name) ?? '', /translateX/, `@keyframes ${name} slides sideways`);
    assert.ok(!reduced.has(name), `the reduced-motion block turns ${name} into a fade`);
  }
  const slides = rules(read(join(STYLES, 'ui', 'tab-slides.css')));
  assert.match(slides.find((r) => r.selector === '.tab-slide.is-in')?.decls ?? '', /animation\s*:\s*tabSlideIn\s/);
  assert.match(slides.find((r) => r.selector === '.tab-slide.is-out')?.decls ?? '', /animation\s*:\s*tabSlideOut\s/);

  const ink = reducedBlocks(read(join(STYLES, 'ui', 'tabs.css'))).blocks.flatMap(rules).find((r) => r.selector === '.tabs-ink');
  assert.match(ink?.decls ?? '', /transition\s*:\s*transform\s[^;]*!important/);
});
