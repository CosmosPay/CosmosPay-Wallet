/**
 * The swap's details fold and the rate's arrows turn even with the system's reduced motion on (the
 * user's call, 2026-12-08). Pinned on src/styles/ui/swap-widget.css: under the query each of them
 * names its own transition back with !important, so no rule that narrows or drops transitions under
 * it (src/styles/animations.css, or a sheet's own block) leaves the fold snapping open.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SHEET = join(import.meta.dirname, '..', '..', 'src', 'styles', 'ui', 'swap-widget.css');
const QUERY = '@media (prefers-reduced-motion: reduce)';

/** The leaf rules inside every reduced-motion block of the sheet, by selector. */
function reducedRules(css: string): Map<string, string> {
  const found = new Map<string, string>();
  for (let at = css.indexOf(QUERY); at >= 0; at = css.indexOf(QUERY, at + 1)) {
    const open = css.indexOf('{', at);
    let depth = 0;
    let end = open;
    for (let i = open; i < css.length; i++) {
      if (css[i] === '{') depth++;
      else if (css[i] === '}' && --depth === 0) {
        end = i;
        break;
      }
    }
    for (const m of css.slice(open + 1, end).matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
      for (const selector of m[1].split(',')) found.set(selector.trim(), m[2]);
    }
  }
  return found;
}

const css = readFileSync(SHEET, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const reduced = reducedRules(css);

test('the rate arrows and the details chevron turn under reduced motion', () => {
  for (const selector of ['.swapw-rate svg', '.swapw-quote-chev']) {
    assert.match(reduced.get(selector) ?? '', /transition\s*:\s*transform\s+var\(--dur-base\)[^;]*!important/, selector);
  }
  assert.match(css, /\.swapw-rate svg\.is-turned\s*\{[^}]*rotate\(180deg\)/);
});

test('the details unfold and fold under reduced motion', () => {
  for (const selector of ['.swapw-quote-body', '.swapw-quote.is-open .swapw-quote-body']) {
    const decls = reduced.get(selector) ?? '';
    assert.match(decls, /grid-template-rows\s+var\(--dur-base\)/, selector);
    assert.match(decls, /opacity\s+var\(--dur-/, selector);
    assert.match(decls, /!important/, selector);
  }
});
