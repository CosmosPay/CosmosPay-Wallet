/**
 * Every step of a first run survives a closed popup (`src/lib/onboardingKeep.ts`), and so does
 * the code its sign-in waits for (`readKeptSignInCode` in `src/lib/signIn.ts`) — the user's
 * report, 2026-12-09: reading the inbox closed the extension's popup, reopening it showed
 * Welcome, and people never reached the code. What is pinned: which places are kept, what the
 * record holds and refuses, that it is sealed on disk, and that a part that cannot be shown
 * again ends the path before the step that needed it.
 */
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { FIRST_RUN_KEEP_MS } from '@/constants/onboarding';
import { KEPT_INPUT } from '@/constants/keptInputs';
import { SIGN_IN_CODE_KEEP_MS } from '@/constants/signIn';
import type { KeepBackend } from '@/lib/idbKeep';
import type { NavPlace } from '@/lib/navHistory';
import {
  EMPTY_DRAFT,
  dropFirstRun,
  enterablePath,
  keepFirstRun,
  keepablePath,
  landingPath,
  readFirstRun,
  restoreFirstRun,
  setFirstRunBackend,
  type FirstRunDraft,
} from '@/lib/onboardingKeep';
import type { BackContext } from '@/lib/screens';
import { readKeptSignInCode } from '@/lib/signIn';

const NOW = 1_800_000_000_000;
// BIP-39's published test phrase: no wallet anyone uses.
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const READY = {
  status: 'ready',
  identity: { email: 'ana@example.com', name: null, avatar: null, method: 'google' },
  account: 'existing',
  backup: null,
  sessionToken: 'st_test',
  expiresInSeconds: 600,
};

const CREATE: NavPlace[] = [
  { screen: 'welcome' },
  { screen: 'backup-choice' },
  { screen: 'backup' },
  { screen: 'verify' },
  { screen: 'profile-setup' },
  { screen: 'profile-setup', step: 'email' },
  { screen: 'profile-setup', step: 'code' },
];
const SIGN_IN: NavPlace[] = [
  { screen: 'welcome' },
  { screen: 'restore-choice' },
  { screen: 'sign-in' },
  { screen: 'sign-in', step: 'code' },
  { screen: 'sign-in-password' },
];

const record = (path: unknown, draft: Partial<FirstRunDraft> = {}, savedAt = NOW - 60_000) => ({
  v: 1,
  savedAt,
  path,
  draft: { ...EMPTY_DRAFT, ...draft },
});

const ctx = (over: Partial<BackContext> = {}): BackContext => ({
  hasSession: false,
  tab: 'home',
  addingWallet: false,
  hasDraftMnemonic: false,
  hasSignInDraft: false,
  hasDraftAccount: false,
  hasWallets: false,
  ...over,
});

/* ---------------------------------- path ---------------------------------- */

test('every first-run screen is kept, its steps included', () => {
  assert.deepEqual(keepablePath(CREATE), CREATE);
  assert.deepEqual(keepablePath(SIGN_IN), SIGN_IN);
  const imported: NavPlace[] = [{ screen: 'welcome' }, { screen: 'restore-choice' }, { screen: 'import' }, { screen: 'profile-setup' }, { screen: 'password' }];
  assert.deepEqual(keepablePath(imported), imported);
});

test('Welcome alone, the lock screen or a path past the first run keeps nothing', () => {
  assert.deepEqual(keepablePath([{ screen: 'welcome' }]), []);
  assert.deepEqual(keepablePath([{ screen: 'unlock' }]), []);
  assert.deepEqual(keepablePath([{ screen: 'home' }, { screen: 'sign-in' }]), []);
  assert.deepEqual(keepablePath([]), []);
  // The first run's part of a path that went on past it.
  assert.deepEqual(keepablePath([{ screen: 'welcome' }, { screen: 'backup-choice' }, { screen: 'success' }]), [
    { screen: 'welcome' },
    { screen: 'backup-choice' },
  ]);
});

test('a restored path stops before the first step whose draft did not come back', () => {
  // The phrase came back: the whole creation does.
  assert.deepEqual(enterablePath(CREATE, ctx({ hasDraftMnemonic: true, hasDraftAccount: true })), CREATE);
  // It did not (a phrase that was typed to import, which is never kept): back to the choice.
  assert.deepEqual(enterablePath(CREATE, ctx()), CREATE.slice(0, 2));
  // A finished sign-in came back: its password step does.
  assert.deepEqual(enterablePath(SIGN_IN, ctx({ hasSignInDraft: true })), SIGN_IN);
  assert.deepEqual(enterablePath(SIGN_IN, ctx()), SIGN_IN.slice(0, 4));
});

test('a restored code step without its code lands on the step before it', () => {
  const byEmail: NavPlace[] = [{ screen: 'welcome' }, { screen: 'restore-choice' }, { screen: 'sign-in' }, { screen: 'sign-in', step: 'email' }, { screen: 'sign-in', step: 'code' }];
  assert.deepEqual(landingPath(byEmail, true), byEmail);
  assert.deepEqual(landingPath(byEmail, false), byEmail.slice(0, -1));
  const byProvider = SIGN_IN.slice(0, 4);
  assert.deepEqual(landingPath(byProvider, false), byProvider.slice(0, -1));
  assert.deepEqual(landingPath(CREATE, false), CREATE);
  assert.equal(landingPath([], true), null);
});

/* --------------------------------- record --------------------------------- */

test('a fresh record reads back whole', () => {
  const draft: Partial<FirstRunDraft> = {
    phrase: PHRASE,
    verify: { targets: [{ index: 0, word: 'abandon' }, { index: 11, word: 'about' }], filled: { 0: 'abandon' }, bank: ['about', 'abandon'] },
    profile: { name: 'Ana', birthdate: '1990-01-01', email: 'ana@example.com', gender: 'f', metricsOptIn: false, promoOptIn: true },
    emailCode: { email: 'ana@example.com', claimToken: 'ct_1', at: NOW - 1000 },
    emailProof: { email: 'ana@example.com', sessionToken: 'st_1', expiresAt: NOW + 60_000 },
    signIn: { ready: READY as never, expiresAt: NOW + 60_000 },
    inputs: { [KEPT_INPUT.backupSaved]: true, [KEPT_INPUT.signInEmail]: 'ana@example.com' },
  };
  const run = readFirstRun(record(CREATE, draft), NOW);
  assert.ok(run);
  assert.deepEqual(run.path, CREATE);
  assert.deepEqual(run.draft, { ...EMPTY_DRAFT, ...draft });
});

test('a stale, future or foreign record is nothing', () => {
  assert.equal(readFirstRun(record(CREATE, {}, NOW - FIRST_RUN_KEEP_MS - 1), NOW), null);
  assert.equal(readFirstRun(record(CREATE, {}, NOW + 120_000), NOW), null);
  assert.equal(readFirstRun({ ...record(CREATE), v: 2 }, NOW), null);
  assert.equal(readFirstRun(record([]), NOW), null);
  assert.equal(readFirstRun(record([{ screen: 'nowhere' }]), NOW), null);
  assert.equal(readFirstRun(record([{ screen: 'welcome' }, { screen: 'sign-in', step: 'Code!' }]), NOW), null);
  assert.equal(readFirstRun(record([{ screen: 'home' }]), NOW), null);
  assert.equal(readFirstRun(record([{ screen: 'welcome' }, { screen: 'unlock' }]), NOW), null);
  assert.equal(readFirstRun(null, NOW), null);
});

test('a part that expired or does not check out is left out, and the rest stands', () => {
  const run = readFirstRun(
    record(CREATE, {
      phrase: 'not a phrase',
      verify: { targets: [{ index: 0, word: 'abandon' }], filled: {}, bank: [] },
      emailCode: { email: 'ana@example.com', claimToken: 'ct_1', at: NOW - SIGN_IN_CODE_KEEP_MS - 1 },
      emailProof: { email: 'ana@example.com', sessionToken: 'st_1', expiresAt: NOW - 1 },
      signIn: { ready: READY as never, expiresAt: NOW - 1 },
      profile: { name: 'Ana', birthdate: '', email: '', gender: '', metricsOptIn: false, promoOptIn: false },
    }),
    NOW,
  );
  assert.ok(run);
  assert.equal(run.draft.phrase, null);
  // The check belongs to a phrase: without one, it is not kept either.
  assert.equal(run.draft.verify, null);
  assert.equal(run.draft.emailCode, null);
  assert.equal(run.draft.emailProof, null);
  assert.equal(run.draft.signIn, null);
  assert.equal(run.draft.profile?.name, 'Ana');
});

test('a check whose words are not the phrase’s, or a sign-in of the wrong shape, is refused', () => {
  const badVerify = readFirstRun(
    record(CREATE, { phrase: PHRASE, verify: { targets: [{ index: 0, word: 'zoo' }], filled: {}, bank: [] } }),
    NOW,
  );
  assert.equal(badVerify?.draft.phrase, PHRASE);
  assert.equal(badVerify?.draft.verify, null);
  const badSignIn = readFirstRun(
    record(SIGN_IN, { signIn: { ready: { ...READY, sessionToken: '' } as never, expiresAt: NOW + 60_000 } }),
    NOW,
  );
  assert.equal(badSignIn?.draft.signIn, null);
});

test('only the first run’s own inputs are read back', () => {
  const run = readFirstRun(
    record(SIGN_IN, { inputs: { [KEPT_INPUT.signInEmail]: 'ana@example.com', [KEPT_INPUT.rampDraft]: 'x', 'some.other': 1 } }),
    NOW,
  );
  assert.deepEqual(run?.draft.inputs, { [KEPT_INPUT.signInEmail]: 'ana@example.com' });
});

/* ---------------------------------- store ---------------------------------- */

let mem: Map<string, unknown>;
beforeEach(() => {
  mem = new Map();
  const backend: KeepBackend = {
    get: async (k) => mem.get(k),
    put: async (k, v) => void mem.set(k, v),
    del: async (k) => void mem.delete(k),
  };
  setFirstRunBackend(backend);
});

test('the record is sealed: nothing on disk reads as the phrase or the token', async () => {
  const draft: FirstRunDraft = { ...EMPTY_DRAFT, phrase: PHRASE, signIn: { ready: READY as never, expiresAt: Date.now() + 60_000 } };
  await keepFirstRun({ path: CREATE, draft });
  const stored = mem.get('first-run') as { sealed: ArrayBuffer };
  const bytes = new TextDecoder().decode(new Uint8Array(stored.sealed));
  assert.ok(!bytes.includes('abandon'));
  assert.ok(!bytes.includes('st_test'));
  // The wrapping key cannot be exported.
  const wrap = mem.get('wrap') as CryptoKey;
  assert.equal(wrap.extractable, false);
  const back = await restoreFirstRun();
  assert.deepEqual(back?.path, CREATE);
  assert.equal(back?.draft.phrase, PHRASE);
});

test('a path with nothing to keep drops the record and its key', async () => {
  await keepFirstRun({ path: CREATE, draft: EMPTY_DRAFT });
  assert.ok(mem.has('first-run'));
  await keepFirstRun({ path: [{ screen: 'welcome' }], draft: EMPTY_DRAFT });
  assert.equal(mem.has('first-run'), false);
  assert.equal(mem.has('wrap'), false);
  assert.equal(await restoreFirstRun(), null);
});

test('a record that will not open is dropped, never half-read', async () => {
  await keepFirstRun({ path: CREATE, draft: { ...EMPTY_DRAFT, phrase: PHRASE } });
  // Another key in place of the one that sealed it.
  mem.set('wrap', await globalThis.crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']));
  assert.equal(await restoreFirstRun(), null);
  assert.equal(mem.has('first-run'), false);
  await keepFirstRun({ path: CREATE, draft: EMPTY_DRAFT });
  await dropFirstRun();
  assert.equal(await restoreFirstRun(), null);
});

/* ------------------------------ sign-in code ------------------------------ */

test('a pending code reads back with its inbox and how it was offered', () => {
  const code = { claimToken: 'ct_abc123', email: 'ana@example.com', via: 'authentik' };
  assert.deepEqual(readKeptSignInCode(JSON.stringify({ ...code, at: NOW - 1000 }), NOW), code);
  assert.deepEqual(readKeptSignInCode(JSON.stringify({ ...code, via: 'email', at: NOW - 1000 }), NOW), { ...code, via: 'email' });
});

test('a pending code past the server’s lifetime, or not one this build wrote, is nothing', () => {
  const code = { claimToken: 'ct_abc123', email: 'ana@example.com', via: 'google', at: NOW - 1000 };
  assert.equal(readKeptSignInCode(JSON.stringify({ ...code, at: NOW - SIGN_IN_CODE_KEEP_MS - 1 }), NOW), null);
  assert.equal(readKeptSignInCode(JSON.stringify({ ...code, at: NOW + 60_000 }), NOW), null);
  assert.equal(readKeptSignInCode(JSON.stringify({ ...code, claimToken: '' }), NOW), null);
  assert.equal(readKeptSignInCode(JSON.stringify({ ...code, claimToken: 'x'.repeat(513) }), NOW), null);
  assert.equal(readKeptSignInCode(JSON.stringify({ ...code, email: 'not-an-email' }), NOW), null);
  assert.equal(readKeptSignInCode(JSON.stringify({ ...code, via: 'myspace' }), NOW), null);
  assert.equal(readKeptSignInCode(JSON.stringify({ ...code, at: 'yesterday' }), NOW), null);
  assert.equal(readKeptSignInCode('{', NOW), null);
  assert.equal(readKeptSignInCode(null, NOW), null);
});

test('the code itself is never part of what is kept', () => {
  const kept = readKeptSignInCode(JSON.stringify({ claimToken: 'ct', email: 'a@b.co', via: 'email', at: NOW, code: '123456' }), NOW);
  assert.deepEqual(kept, { claimToken: 'ct', email: 'a@b.co', via: 'email' });
});
