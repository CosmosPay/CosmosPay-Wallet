/**
 * The first run outlives the page: a closed popup, a reload, an app the phone killed — and
 * every step of it comes back as it was (the user's call, 2026-12-09). The extension's popup
 * closes behind whoever goes to read a code in their inbox, signs in on the provider's tab or
 * looks for a pen to write the twelve words; reopening it at Welcome was where people gave up.
 *
 * ONE record, sealed like the kept session (`lib/sessionKeep.ts`): AES-256-GCM under a
 * NON-EXTRACTABLE key generated here, both in IndexedDB database `cosmos-first-run`, so
 * localStorage, a synced setting or an exported backup carries nothing readable. It holds the
 * path (screens and steps) and what those steps were showing:
 *
 *   - the phrase THIS device generated for a new wallet, and its check's gaps and words;
 *   - the profile typed so far, the emailed code's claim and the inbox's proof;
 *   - a finished sign-in waiting for its password, until its session token expires;
 *   - the first run's kept inputs (`FIRST_RUN_INPUTS`).
 *
 * Never what the person typed as a secret — a password, a code, a phrase or a key pasted to
 * import (that path comes back to the import step, empty) — nor an acknowledgement that gives
 * something up (replacing a backup is asked again). What it is not: a lock against whoever uses
 * this browser profile, the same trade the kept session makes; what bounds it is
 * `FIRST_RUN_KEEP_MS` since the last change, and the record is dropped the moment a wallet is
 * on the device, a session opens, or the person is back at Welcome.
 *
 * Fail closed: a record that is stale, malformed or will not open is dropped and Welcome shows;
 * a part that expired or does not check out is left out, and the path stops before the first
 * step that needed it (`enterablePath`).
 */
import { FIRST_RUN_INPUTS } from '@/constants/keptInputs';
import { FIRST_RUN_KEEP_MS, FIRST_RUN_MAX_PLACES } from '@/constants/onboarding';
import { SIGN_IN_CODE_KEEP_MS } from '@/constants/signIn';
import type { SignInReady } from '@/lib/cosmospay';
import { indexedDbBackend, serialQueue, type KeepBackend } from '@/lib/idbKeep';
import type { NavPlace } from '@/lib/navHistory';
import { AUTH_SCREENS, canEnter, isScreen, isScreenOn, type BackContext, type Screen } from '@/lib/screens';
import { SignInReadyShape } from '@/lib/signInShapes';
import { isEmail } from '@/lib/validate';
import type { Gender } from '@/lib/vault';

/* --------------------------------- the path -------------------------------- */

/** Every screen before a wallet exists. `unlock` is not one: it means a wallet is here. */
export const FIRST_RUN_SCREENS: readonly Screen[] = AUTH_SCREENS.filter((s) => s !== 'unlock');

/** A step name as the screens write them: short, lowercase, dashes. */
const STEP_RE = /^[a-z][a-z0-9-]{0,31}$/;

/**
 * The part of a path that belongs to the first run: everything up to the first place that is
 * not one of its screens. Empty when there is nothing worth keeping (Welcome alone, or a path
 * past the first run).
 */
export function keepablePath(path: readonly NavPlace[]): NavPlace[] {
  const out: NavPlace[] = [];
  for (const p of path) {
    if (!FIRST_RUN_SCREENS.includes(p.screen)) break;
    out.push(p.step !== undefined && STEP_RE.test(p.step) ? { screen: p.screen, step: p.step } : { screen: p.screen });
  }
  // Welcome alone is where a cold start lands anyway.
  return out.length === 1 && out[0].screen === 'welcome' && out[0].step === undefined ? [] : out;
}

/**
 * The part of a restored path that can be shown with what came back: everything before the
 * first place `canEnter` refuses (a profile whose imported key was not kept, a password step
 * whose sign-in expired).
 */
export function enterablePath(path: readonly NavPlace[], ctx: BackContext): NavPlace[] {
  const out: NavPlace[] = [];
  for (const p of path) {
    if (!canEnter(p.screen, ctx)) break;
    out.push(p);
  }
  return out;
}

/**
 * Where a restored first run lands. The sign-in's code step needs the code it waits for: when
 * that is gone (used, expired, cancelled), the step before it is the place to be — the email
 * step for a typed email, the list for a provider.
 */
export function landingPath(path: readonly NavPlace[], hasPendingCode: boolean): NavPlace[] | null {
  const out = [...path];
  const last = out[out.length - 1];
  if (!hasPendingCode && last && last.screen === 'sign-in' && last.step === 'code') out.pop();
  return out.length > 0 ? out : null;
}

/* -------------------------------- the drafts ------------------------------- */

export interface KeptVerify {
  targets: { index: number; word: string }[];
  filled: Record<number, string>;
  bank: string[];
}

export interface KeptProfile {
  name: string;
  birthdate: string;
  email: string;
  gender: Gender | '';
  metricsOptIn: boolean;
  promoOptIn: boolean;
}

export interface FirstRunDraft {
  /** A phrase this device generated for a new wallet — never one that was typed or received. */
  phrase: string | null;
  /** The phrase check: its gaps, the words placed so far and the bank. Only with `phrase`. */
  verify: KeptVerify | null;
  profile: KeptProfile | null;
  /** The profile email's code: the claim it redeems, never the code. `at`: when it was sent. */
  emailCode: { email: string; claimToken: string; at: number } | null;
  /** The profile email, proven: the session it yields, until it expires. */
  emailProof: { email: string; sessionToken: string; expiresAt: number } | null;
  /** A first-run sign-in that finished and waits for its password, until its token expires. */
  signIn: { ready: SignInReady; expiresAt: number } | null;
  /** The first run's kept inputs (`FIRST_RUN_INPUTS`). */
  inputs: Record<string, unknown>;
}

export interface FirstRun {
  path: NavPlace[];
  draft: FirstRunDraft;
}

export const EMPTY_DRAFT: FirstRunDraft = {
  phrase: null,
  verify: null,
  profile: null,
  emailCode: null,
  emailProof: null,
  signIn: null,
  inputs: {},
};

const PHRASE_RE = /^[a-z]+( [a-z]+){11}( [a-z]+){0,12}$/;
const GENDERS: readonly (Gender | '')[] = ['m', 'f', 'x', ''];
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isString = (v: unknown): v is string => typeof v === 'string';
const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function readPhrase(v: unknown): string | null {
  return isString(v) && PHRASE_RE.test(v) && [12, 15, 18, 21, 24].includes(v.split(' ').length) ? v : null;
}

/** The check, only as it belongs to `phrase`: every gap's word is the phrase's word there. */
function readVerify(v: unknown, phrase: string | null): KeptVerify | null {
  if (!phrase || !isRecord(v)) return null;
  const words = phrase.split(' ');
  const { targets, filled, bank } = v;
  if (!Array.isArray(targets) || targets.length === 0 || targets.length > words.length) return null;
  const ts: KeptVerify['targets'] = [];
  for (const t of targets) {
    if (!isRecord(t) || !Number.isInteger(t.index) || words[t.index as number] !== t.word) return null;
    ts.push({ index: t.index as number, word: t.word as string });
  }
  if (!Array.isArray(bank) || !bank.every(isString) || bank.length > words.length) return null;
  if (!isRecord(filled)) return null;
  const fs: Record<number, string> = {};
  for (const [k, w] of Object.entries(filled)) {
    const i = Number(k);
    if (!Number.isInteger(i) || i < 0 || i >= words.length || !isString(w)) return null;
    fs[i] = w;
  }
  return { targets: ts, filled: fs, bank: [...bank] };
}

function readProfile(v: unknown): KeptProfile | null {
  if (!isRecord(v)) return null;
  const { name, birthdate, email, gender, metricsOptIn, promoOptIn } = v;
  if (!isString(name) || !isString(birthdate) || !isString(email)) return null;
  if (!GENDERS.includes(gender as Gender | '') || typeof metricsOptIn !== 'boolean' || typeof promoOptIn !== 'boolean') return null;
  return { name, birthdate, email, gender: gender as Gender | '', metricsOptIn, promoOptIn };
}

function readSignIn(v: unknown, now: number): FirstRunDraft['signIn'] {
  if (!isRecord(v) || !isTime(v.expiresAt) || v.expiresAt <= now) return null;
  try {
    return { ready: SignInReadyShape(v.ready, 'signIn.ready', 'kept first run') as SignInReady, expiresAt: v.expiresAt };
  } catch {
    return null;
  }
}

function readInputs(v: unknown): Record<string, unknown> {
  if (!isRecord(v)) return {};
  const out: Record<string, unknown> = {};
  for (const key of FIRST_RUN_INPUTS) {
    const value = v[key];
    if (isString(value) || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) out[key] = value;
  }
  return out;
}

/**
 * A first run as it was opened, or null for one this build did not write or that is stale. A
 * part that expired or does not check out is left out; the rest stands.
 */
export function readFirstRun(value: unknown, now = Date.now()): FirstRun | null {
  if (!isRecord(value) || value.v !== 1 || !isTime(value.savedAt)) return null;
  if (value.savedAt > now + 60_000 || now - value.savedAt > FIRST_RUN_KEEP_MS) return null;
  const { path, draft } = value;
  if (!Array.isArray(path) || path.length === 0 || path.length > FIRST_RUN_MAX_PLACES) return null;
  const places: NavPlace[] = [];
  for (const p of path) {
    if (!isRecord(p)) return null;
    const { screen, step } = p;
    if (!isString(screen) || !isScreen(screen) || !isScreenOn(screen)) return null;
    if (step !== undefined && (!isString(step) || !STEP_RE.test(step))) return null;
    places.push(step === undefined ? { screen } : { screen, step });
  }
  const kept = keepablePath(places);
  // A path this build would not have written as it stands is not adopted in part.
  if (kept.length !== places.length || kept.length === 0) return null;
  const d = isRecord(draft) ? draft : {};
  const phrase = readPhrase(d.phrase);
  const code = isRecord(d.emailCode) ? d.emailCode : null;
  const proof = isRecord(d.emailProof) ? d.emailProof : null;
  return {
    path: kept,
    draft: {
      phrase,
      verify: readVerify(d.verify, phrase),
      profile: readProfile(d.profile),
      emailCode:
        code && isString(code.email) && isEmail(code.email) && isString(code.claimToken) && code.claimToken.length > 0 &&
        isTime(code.at) && code.at <= now && now - code.at <= SIGN_IN_CODE_KEEP_MS
          ? { email: code.email, claimToken: code.claimToken, at: code.at }
          : null,
      emailProof:
        proof && isString(proof.email) && isString(proof.sessionToken) && proof.sessionToken.length > 0 &&
        isTime(proof.expiresAt) && proof.expiresAt > now
          ? { email: proof.email, sessionToken: proof.sessionToken, expiresAt: proof.expiresAt }
          : null,
      signIn: readSignIn(d.signIn, now),
      inputs: readInputs(d.inputs),
    },
  };
}

/* --------------------------------- the store -------------------------------- */

const DB_NAME = 'cosmos-first-run';
const RECORD = 'first-run';
const WRAP = 'wrap';
const BOUND = new TextEncoder().encode('cosmos-first-run/v1');

let backend: KeepBackend | null = null;
const kv = (): KeepBackend => (backend ??= indexedDbBackend(DB_NAME));

/** Tests only: a backend that is not IndexedDB (`null` goes back to it). */
export function setFirstRunBackend(b: KeepBackend | null): void {
  backend = b;
}

const serial = serialQueue();
const subtle = () => globalThis.crypto.subtle;

async function wrapKey(create: boolean): Promise<CryptoKey | null> {
  const existing = await kv().get(WRAP);
  if (existing instanceof CryptoKey) return existing;
  if (!create) return null;
  const key = await subtle().generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  await kv().put(WRAP, key);
  return key;
}

async function dropAll(): Promise<void> {
  await kv().del(RECORD);
  await kv().del(WRAP);
}

/** Keep the first run as it is now: sealed, replacing what was kept before. */
export function keepFirstRun(run: FirstRun, now = Date.now()): Promise<void> {
  const path = keepablePath(run.path).slice(-FIRST_RUN_MAX_PLACES);
  if (path.length === 0) return dropFirstRun();
  const plain = new TextEncoder().encode(JSON.stringify({ v: 1, savedAt: now, path, draft: run.draft }));
  return serial(async () => {
    try {
      const wrap = (await wrapKey(true)) as CryptoKey;
      const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
      const sealed = await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: BOUND }, wrap, plain);
      await kv().put(RECORD, { v: 1, iv, sealed });
    } finally {
      plain.fill(0);
    }
  });
}

/** The first run a closed popup left, or null; anything that will not open is dropped. */
export function restoreFirstRun(now = Date.now()): Promise<FirstRun | null> {
  return serial(async () => {
    const r = (await kv().get(RECORD)) as { v?: unknown; iv?: unknown; sealed?: unknown } | undefined;
    if (!r) return null;
    const wrap = r.v === 1 && r.iv instanceof Uint8Array && r.sealed instanceof ArrayBuffer ? await wrapKey(false) : null;
    if (!wrap) {
      await dropAll();
      return null;
    }
    try {
      const plain = await subtle().decrypt({ name: 'AES-GCM', iv: r.iv as BufferSource, additionalData: BOUND }, wrap, r.sealed as ArrayBuffer);
      const run = readFirstRun(JSON.parse(new TextDecoder().decode(plain)), now);
      if (!run) await dropAll();
      return run;
    } catch {
      await dropAll();
      return null;
    }
  });
}

/** Forget the first run and the key that sealed it (a wallet is here, or the person started over). */
export function dropFirstRun(): Promise<void> {
  return serial(dropAll);
}
