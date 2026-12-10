/**
 * The session outlives the page: a reload, a closed popup, a browser restart — and comes back
 * on the screen it was on (the user's call, 2026-10-29). Until then the vault key lived in
 * memory only, and each of those asked for the password or the passkey again.
 *
 * What is kept, in IndexedDB (the one browser store that can hold a `CryptoKey`):
 *
 *   wrap     -> a random AES-256-GCM key generated here, NON-EXTRACTABLE
 *   session  -> { walletId, kdf, iv, vault key sealed under `wrap`, lastActive, lockMs, place }
 *
 * WHAT THIS PROTECTS, AND WHAT IT DOES NOT. The vault key is never stored as bytes a script
 * can read back: it is sealed under a key the page can use and never export, bound to its
 * wallet id (AES-GCM additional data), so localStorage, a synced setting or an exported backup
 * carries nothing that opens the vault. It is NOT a lock against whoever uses this browser
 * profile — reopening the wallet for them is the point — nor against malware that copies the
 * profile off the disk, where the browser keeps the wrapping key's material. That is the trade
 * the user chose. What bounds it is the idle auto-lock (`AUTO_LOCK_CHOICES_MS`, a day by
 * default), enforced here at restore as well as by the store while open; and every signature
 * still asks for the password or passkey while "confirm signatures" is on.
 *
 * Fail closed: a record that is expired, malformed, sealed for another wallet, or whose key
 * no longer opens the wallet's box (the store checks that) is dropped, and the lock screen
 * shows. A lock drops the record and the wrapping key with it.
 */
import { APP_VERSION, AUTO_LOCK_CHOICES_MS } from '@/constants/app';
import { SESSION_INPUTS } from '@/constants/keptInputs';
import { importVaultKey, type KdfParams, type VaultKey } from '@/lib/crypto';
import { indexedDbBackend, serialQueue, type KeepBackend } from '@/lib/idbKeep';
import type { NavPlace } from '@/lib/navHistory';
import { AUTH_SCREENS, SCREENS, TAB_SCREEN, isScreen, isScreenOn, isTab, type Screen, type Tab } from '@/lib/screens';

export type { KeepBackend } from '@/lib/idbKeep';

/**
 * Where the person was: the screen, the tab it belongs to, the step inside it and the places
 * behind it — so a restored session is on the same step, and "back" walks the same way
 * (the user's call, 2026-12-09: every view comes back).
 */
export interface KeptPlace {
  screen: Screen;
  tab: Tab;
  step?: string;
  path?: NavPlace[];
}

/**
 * What the session's screens had chosen (`SESSION_INPUTS`: Home's tab and network filter, the
 * ramp's and the charge's forms), tagged with the release that wrote it: a component reads a
 * kept input as the shape it writes, so one from another release is left out, never adopted.
 */
export interface KeptInputs {
  version: string;
  values: Record<string, unknown>;
}

export interface KeptSession {
  walletId: string;
  vaultKey: VaultKey;
  place: KeptPlace | null;
  /** The kept inputs to put back, already checked against this release. */
  inputs: Record<string, unknown>;
}

interface KeptRecord {
  v: 1;
  walletId: string;
  kdf: KdfParams;
  iv: Uint8Array;
  sealed: ArrayBuffer;
  lastActive: number;
  lockMs: number;
  place: KeptPlace | null;
  inputs?: KeptInputs;
}

const DB_NAME = 'cosmos-session';
const RECORD = 'session';
const WRAP = 'wrap';
/** The longest a record may name, whatever it says: the longest choice there is. */
const MAX_LOCK_MS = Math.max(...AUTO_LOCK_CHOICES_MS);
/** A `lastActive` this far in the future is a clock that moved, or a forged record. */
const FUTURE_SLACK_MS = 60_000;
/** A step name as the screens write them: short, lowercase, dashes. */
const STEP_RE = /^[a-z][a-z0-9-]{0,31}$/;
/** The longest path kept behind a screen. */
const MAX_PATH = 24;

let backend: KeepBackend | null = null;
const kv = (): KeepBackend => (backend ??= indexedDbBackend(DB_NAME));

/** Tests only: a backend that is not IndexedDB (`null` goes back to it). */
export function setKeepBackend(b: KeepBackend | null): void {
  backend = b;
}

/** One operation at a time, in call order: a lock right after an unlock drops what it kept. */
const serial = serialQueue();

const subtle = () => globalThis.crypto.subtle;
const boundTo = (walletId: string) => new TextEncoder().encode(`cosmos-session/v1:${walletId}`);

async function wrapKey(create: boolean): Promise<CryptoKey | null> {
  const existing = await kv().get(WRAP);
  if (existing instanceof CryptoKey) return existing;
  if (!create) return null;
  const key = await subtle().generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  await kv().put(WRAP, key);
  return key;
}

function asRecord(value: unknown): KeptRecord | null {
  const r = value as Partial<KeptRecord> | undefined;
  if (!r || r.v !== 1 || typeof r.walletId !== 'string' || !(r.iv instanceof Uint8Array) || !(r.sealed instanceof ArrayBuffer)) return null;
  if (typeof r.lastActive !== 'number' || typeof r.lockMs !== 'number' || !r.kdf || typeof r.kdf.salt !== 'string') return null;
  const place = r.place && isScreen(r.place.screen) && isTab(r.place.tab) ? readPlace(r.place) : null;
  return { ...(r as KeptRecord), place };
}

/** A place as written, keeping only a step and a path that read as this build writes them. */
function readPlace(p: KeptPlace): KeptPlace {
  const out: KeptPlace = { screen: p.screen, tab: p.tab };
  if (typeof p.step === 'string' && STEP_RE.test(p.step)) out.step = p.step;
  if (Array.isArray(p.path)) {
    const path: NavPlace[] = [];
    for (const q of p.path.slice(-MAX_PATH)) {
      if (!q || typeof q !== 'object' || !isScreen(q.screen)) continue;
      path.push(typeof q.step === 'string' && STEP_RE.test(q.step) ? { screen: q.screen, step: q.step } : { screen: q.screen });
    }
    out.path = path;
  }
  return out;
}

/** The session's kept inputs, when this release wrote them; otherwise none. */
export function readKeptInputs(inputs: unknown, version = APP_VERSION): Record<string, unknown> {
  const k = inputs as Partial<KeptInputs> | undefined;
  if (!k || k.version !== version || !k.values || typeof k.values !== 'object') return {};
  const out: Record<string, unknown> = {};
  for (const key of SESSION_INPUTS) if (k.values[key] !== undefined) out[key] = k.values[key];
  return out;
}

/** Still inside its auto-lock window — with the window capped and the clock checked. */
export function isLive(lastActive: number, lockMs: number, now: number): boolean {
  if (lastActive > now + FUTURE_SLACK_MS) return false;
  return now - lastActive < Math.min(lockMs, MAX_LOCK_MS);
}

async function dropAll(): Promise<void> {
  await kv().del(RECORD);
  await kv().del(WRAP);
}

/** Keep the session that just opened (or changed key): sealed, with where the person is. */
export function keepSession(walletId: string, vk: VaultKey, lockMs: number, place: KeptPlace | null, now = Date.now()): Promise<void> {
  // Copied NOW: `lock()` zeroes the session's bytes, and this may run after earlier writes.
  const raw = vk.raw.slice();
  const kdf = vk.kdf;
  return serial(async () => {
    try {
      const wrap = (await wrapKey(true)) as CryptoKey;
      const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
      const sealed = await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: boundTo(walletId) }, wrap, raw);
      const record: KeptRecord = { v: 1, walletId, kdf, iv, sealed, lastActive: now, lockMs, place };
      await kv().put(RECORD, record);
    } finally {
      raw.fill(0);
    }
  });
}

/**
 * Note activity, a new place, a new auto-lock or what the screens chose on the kept session.
 * Nothing kept: nothing to do.
 */
export function touchKeptSession(patch: {
  lastActive?: number;
  place?: KeptPlace;
  lockMs?: number;
  inputs?: Record<string, unknown>;
}): Promise<void> {
  return serial(async () => {
    const r = asRecord(await kv().get(RECORD));
    if (!r) return;
    await kv().put(RECORD, {
      ...r,
      lastActive: patch.lastActive ?? r.lastActive,
      place: patch.place ?? r.place,
      lockMs: patch.lockMs ?? r.lockMs,
      inputs: patch.inputs ? { version: APP_VERSION, values: patch.inputs } : r.inputs,
    });
  });
}

/** The kept session, when there is a live one; otherwise whatever is there is dropped. */
export function restoreKeptSession(now = Date.now()): Promise<KeptSession | null> {
  return serial(async () => {
    const r = asRecord(await kv().get(RECORD));
    const wrap = r && isLive(r.lastActive, r.lockMs, now) ? await wrapKey(false) : null;
    if (!r || !wrap) {
      await dropAll();
      return null;
    }
    try {
      const raw = new Uint8Array(await subtle().decrypt({ name: 'AES-GCM', iv: r.iv as BufferSource, additionalData: boundTo(r.walletId) }, wrap, r.sealed));
      return { walletId: r.walletId, vaultKey: await importVaultKey(raw, r.kdf), place: r.place, inputs: readKeptInputs(r.inputs) };
    } catch {
      await dropAll();
      return null;
    }
  });
}

/** Forget the kept session and the key that sealed it (a lock, a reset, a key that failed). */
export function dropKeptSession(): Promise<void> {
  return serial(dropAll);
}

/**
 * Screens that come back as their tab instead: each reads a flow's passing data (a draft, a
 * pending request, a result, a chosen asset), opens the camera, or shows secrets.
 */
const NOT_RESTORED: ReadonlySet<Screen> = new Set<Screen>([
  'select',
  'confirm',
  'success',
  'sign-tx',
  'device-auth',
  'asset',
  'chain-asset',
  'chain-send',
  'lp-deposit',
  'lp-withdraw',
  'easy-recovery-send',
  'add-wallet',
  'scan',
  'export',
  'bankaccount',
  'deposit',
  'withdraw',
  'wc-pay',
]);

/** Where a restored session lands: the kept screen when it stands on its own, else its tab. */
export function landingScreen(place: KeptPlace | null): Screen {
  if (!place) return 'home';
  if (place.screen === 'boot' || AUTH_SCREENS.includes(place.screen)) return 'home';
  const land = NOT_RESTORED.has(place.screen) ? TAB_SCREEN[place.tab] : place.screen;
  // A place kept before its section was switched off is no longer a way in.
  return isScreenOn(land) ? land : 'home';
}

/** A place a restored session may stand on, or walk back through. */
function standsAlone(screen: Screen): boolean {
  return (
    screen !== 'boot' && isScreenOn(screen) && !AUTH_SCREENS.includes(screen) && !NOT_RESTORED.has(screen) && !SCREENS[screen].terminal
  );
}

/**
 * Where a restored session lands, whole: the screen (`landingScreen`), its step when the kept
 * screen itself is the landing, and the places behind it that can be walked back to — a place
 * that needed a flow's passing data is skipped, the rest kept in order.
 */
export function landingPlace(place: KeptPlace | null): { screen: Screen; step?: string; stack: NavPlace[] } {
  const screen = landingScreen(place);
  if (!place || screen !== place.screen) return { screen, stack: [] };
  const stack = (place.path ?? []).filter((p) => standsAlone(p.screen));
  return place.step === undefined ? { screen, stack } : { screen, step: place.step, stack };
}
