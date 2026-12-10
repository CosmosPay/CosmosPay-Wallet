/**
 * Multi-wallet encrypted vault.
 *
 * Storage layout:
 *   cosmos.wallets  -> WalletEntry[]            (public metadata for each wallet)
 *   cosmos.active   -> active wallet id
 *   cosmos.network  -> 'testnet' | 'public'     (global, shared by all wallets)
 *   cosmos.w.<id>   -> SealedBox(AES-GCM) of { secret, mnemonic }   (one per wallet)
 *
 * Every box on the device is sealed under ONE key, derived from the app password once at
 * unlock (`unlockSession`) and brought over the whole device by `convergeSeals`. That is
 * what lets the session hold a key instead of the password — see `VaultKey` in
 * `lib/crypto.ts`. Secrets are only decrypted after a successful unlock, and per operation
 * rather than for the length of the session. The wallet list + names are plaintext
 * (non-sensitive) so the user can be greeted while still locked and can see how many
 * wallets exist.
 */
import {
  deriveVaultKey,
  kdfIsCurrent,
  kdfOf,
  newKdfParams,
  open,
  openWithKey,
  sameKdf,
  sealWithKey,
  WrongPasswordError,
  type SealedBox,
  type VaultKey,
} from '@/lib/crypto';
// Only the prompt-free cleanup call. Re-wrapping needs an OS prompt and the copy that
// goes on it, so `changePassword` takes it as an injected closure instead — see
// `ChangePasswordDeps`. That is what keeps this module's own logic reachable from
// node:test, and what stops a vault function owning UI strings.
import { deviceAuthEnabled, disableDeviceAuth } from '@/lib/deviceAuth';
import { dropPasskeyUnlock } from '@/lib/passkeyUnlock';
import { storageGet, storageRemove, storageSet } from '@/lib/storage';
import type { NetConfig } from '@/lib/stellar';
import type { Rekey } from '@/lib/accountAddress';
import type { NetworkAddresses } from '@/constants/networks';
import { tNow } from '@/lib/i18n';

const WALLETS_KEY = 'cosmos.wallets';
const ACTIVE_KEY = 'cosmos.active';
const NETWORK_KEY = 'cosmos.network';
const vaultKey = (id: string) => `cosmos.w.${id}`;
// CosmosPay account (provisioned via the dev platform). The API key is a bearer
// credential, so it's sealed at rest with the SAME app password as the wallet
// secret (see crypto.ts) — i.e. encrypted, never plaintext in storage. Only the
// non-sensitive org id / environment flags live on the plaintext WalletEntry.
const cosmosPayKey = (id: string) => `cosmos.pay.${id}`;
// Where the retired email-link flow kept a pending registration, in plaintext. Nothing
// writes it any more; it is only removed (clearPendingCosmosPay, clearCosmosPay, purges).
const cosmosPayPendingKey = (id: string) => `cosmos.pay.pending.${id}`;

// What the old Pollar login left behind — read only by `purgeLegacyPollar`, which removes it.
const LEGACY_POLLAR_PREFIX = 'cosmos.pollar.';
const LEGACY_POLLAR_NOTICE_KEY = 'cosmos.pollarRemoved';

// legacy single-wallet keys (migrated on first run)
const OLD_VAULT = 'cosmos.vault';
const OLD_META = 'cosmos.meta';

export interface VaultSecret {
  secret: string; // S...
  mnemonic: string | null; // 12 words, or null when imported from a raw secret
}

/** Self-reported gender — drives gendered copy ("bienvenido/bienvenida/bienvenidx").
 *  'x' covers non-binary and prefer-not-to-say. */
export type Gender = 'm' | 'f' | 'x';

export interface WalletEntry {
  id: string;
  publicKey: string; // G... — the ACCOUNT; on a re-keyed wallet, see `rekey`
  /**
   * Set on a wallet recovered through SEP-30: the ledger its account was re-keyed on, and
   * the new key's own address, which is what the wallet acts as on every OTHER network
   * (`addressOn` in `lib/accountAddress.ts`).
   */
  rekey?: Rekey;
  name: string; // user name / nickname
  birthdate: string; // ISO "YYYY-MM-DD" (required at signup)
  email: string; // for opt-in linking to Cosmos products (required at signup)
  gender?: Gender; // asked at signup; missing on legacy wallets -> treated as 'x'
  metricsOptIn?: boolean; // diagnostics consent as answered at creation (lib/telemetry.ts); checked by default since 2026-12-08
  promoOptIn?: boolean; // optional consent: promotional news & offers
  avatar?: string; // optional profile picture (small data URL)
  createdAt: number;
  // CosmosPay (non-sensitive flags; the API keys themselves are sealed separately).
  cosmosPayEnabled?: boolean;
  cosmosPayOrgId?: string;
  // Default BlindPay fiat receiver (KYC account) used for on/off-ramp.
  cosmosPayReceiverId?: string;
  /**
   * The community server keeps a backup of this wallet's seed, sealed under the app password
   * (`lib/cloudBackup.ts`). What `changeAppPassword` reads to know the backup has to be
   * re-sealed too — otherwise the next device would need the password this one gave up.
   */
  cloudBackup?: boolean;
  /**
   * The email registered with the two SEP-30 recovery servers, when recovery is on.
   *
   * It is NOT `email` and must not be folded into it. An identity is write-only in
   * SEP-30 — `GET /accounts/<address>` reports each identity's role and whether the
   * caller is authenticated as it, never the address it holds — so this is the only
   * record of who the servers will actually let recover this account. The profile email
   * is editable at any time and says nothing about what was registered; showing that one
   * as the recovery address is how a screen promises an inbox that cannot recover
   * anything. Absent means recovery was never turned on from this device.
   */
  recoveryEmail?: string;
  /**
   * The Solana and Monad addresses of the first multi-network release. Read only as a fallback
   * until `networkAddresses` is derived; nothing writes it any more.
   */
  chainAddresses?: { solana: string; monad: string };
  /**
   * This wallet's address on every network family (`lib/chainAddresses.ts`, registry in
   * `constants/networks.ts`): public, derived once from the recovery phrase — or, for a wallet
   * imported from a bare Stellar secret, from the phrase that secret derives — and kept here so
   * showing them needs no password. `v` is the derivation's version: an older one is derived again.
   */
  networkAddresses?: { v: number; byKind: NetworkAddresses };
  /**
   * The email the two recovery servers will hand this wallet's backup key halves to
   * (`lib/backupRecovery.ts`). Like `recoveryEmail`, the only record of what was filed —
   * the servers never say. Absent means the backup has no email-recovery door from here.
   */
  backupRecoveryEmail?: string;
}

/**
 * Provisioned CosmosPay account (keys sealed at rest). The account carries BOTH keys —
 * `dev` for testnet and `prod` for mainnet — and the wallet uses whichever matches its
 * current network. Either may be null if that environment's key wasn't minted.
 */
export interface CosmosPayAccount {
  keys: { dev: string | null; prod: string | null };
  organizationId: string;
}

function genId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return 'w' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }
}

/* ----------------------------- list / active ---------------------------- */

export async function listWallets(): Promise<WalletEntry[]> {
  const raw = await storageGet(WALLETS_KEY);
  if (!raw) return [];
  try {
    return JSON.parse(raw) as WalletEntry[];
  } catch {
    return [];
  }
}

async function writeWallets(list: WalletEntry[]): Promise<void> {
  await storageSet(WALLETS_KEY, JSON.stringify(list));
}

export async function hasAnyWallet(): Promise<boolean> {
  return (await listWallets()).length > 0;
}

export async function getActiveId(): Promise<string | null> {
  return (await storageGet(ACTIVE_KEY)) || null;
}

export async function setActiveId(id: string): Promise<void> {
  await storageSet(ACTIVE_KEY, id);
}

export async function getActiveEntry(): Promise<WalletEntry | null> {
  const id = await getActiveId();
  const list = await listWallets();
  return list.find((w) => w.id === id) ?? list[0] ?? null;
}

/* ------------------------------- network -------------------------------- */

const CUSTOM_NETWORKS_KEY = 'cosmos.networks';

/** Active network id ('testnet' | 'public' | a custom id). */
export async function getNetworkId(): Promise<string> {
  return (await storageGet(NETWORK_KEY)) || 'testnet';
}

export async function setNetworkId(id: string): Promise<void> {
  await storageSet(NETWORK_KEY, id);
}

export async function getCustomNetworks(): Promise<NetConfig[]> {
  const raw = await storageGet(CUSTOM_NETWORKS_KEY);
  if (!raw) return [];
  try {
    return JSON.parse(raw) as NetConfig[];
  } catch {
    return [];
  }
}

export async function setCustomNetworks(list: NetConfig[]): Promise<void> {
  await storageSet(CUSTOM_NETWORKS_KEY, JSON.stringify(list));
}

/* ------------------------------- migration ------------------------------ */

/** One-time migration from the old single-wallet format to the wallet list. */
export async function migrate(): Promise<void> {
  if (await storageGet(WALLETS_KEY)) return; // already on the new format
  const oldVault = await storageGet(OLD_VAULT);
  const oldMeta = await storageGet(OLD_META);
  if (!oldVault || !oldMeta) return;
  try {
    const meta = JSON.parse(oldMeta);
    const id = genId();
    await storageSet(vaultKey(id), oldVault);
    await writeWallets([
      {
        id,
        publicKey: meta.publicKey,
        name: meta.name ?? 'astronauta',
        birthdate: meta.birthdate ?? '',
        email: meta.email ?? '',
        createdAt: meta.createdAt ?? Date.now(),
      },
    ]);
    await setActiveId(id);
    if (meta.network) await setNetworkId(meta.network);
    await storageRemove(OLD_VAULT);
    await storageRemove(OLD_META);
  } catch {
    /* leave old data untouched on parse failure */
  }
}

/**
 * Drop what is left of the old Pollar login from this device. Once, at startup.
 *
 * Pollar wallets were custodial: the key was in Pollar's KMS, and all this device held for
 * one was an entry in the list and a sealed Pollar session (`cosmos.pollar.<id>`). The
 * wallet no longer speaks to Pollar, so such an entry is a wallet it can neither sign for
 * nor open — and its FUNDS are untouched by this, because they were never here: they stay
 * with Pollar, at the same address.
 *
 * What a Pollar login also left was the TESTNET half of the pair — an ordinary seed wallet
 * hidden from the pickers by `testnetFor`. That one is kept and made visible, because its
 * seed is on this device and nothing else holds it. `migratedTo` (the target of a fund move)
 * is dropped for the same reason `testnetFor` is: nothing reads it any more.
 *
 * Returns how many Pollar wallets were removed, and leaves a flag the store reads once to
 * say so (`takeLegacyPollarNotice`). A device with none pays one read.
 */
export async function purgeLegacyPollar(): Promise<number> {
  type Legacy = WalletEntry & { kind?: string; testnetFor?: string; migratedTo?: string; pollarUserId?: unknown; pollarProvider?: unknown };
  const list = (await listWallets()) as Legacy[];
  const legacy = list.filter((w) => w.kind === 'pollar');
  const stale = list.some((w) => w.kind !== undefined || w.testnetFor !== undefined || w.migratedTo !== undefined);
  if (!legacy.length && !stale) return 0;

  for (const w of legacy) {
    await storageRemove(LEGACY_POLLAR_PREFIX + w.id);
    await storageRemove(vaultKey(w.id));
    await disableDeviceAuth(w.id);
    await storageRemove(cosmosPayKey(w.id));
    await storageRemove(cosmosPayPendingKey(w.id));
  }
  const gone = new Set(legacy.map((w) => w.id));
  const kept: WalletEntry[] = list
    .filter((w) => !gone.has(w.id))
    .map(({ kind: _k, testnetFor: _t, migratedTo: _m, pollarUserId: _u, pollarProvider: _p, ...rest }) => rest);
  await writeWallets(kept);

  const active = await getActiveId();
  if (active !== null && gone.has(active)) {
    if (kept[0]) await setActiveId(kept[0].id);
    else await storageRemove(ACTIVE_KEY);
  }
  if (!kept.length) await dropPasskeyUnlock();
  if (legacy.length) await storageSet(LEGACY_POLLAR_NOTICE_KEY, String(legacy.length));
  return legacy.length;
}

/** How many Pollar wallets the clean-up removed, once — then forgotten. 0 when none. */
export async function takeLegacyPollarNotice(): Promise<number> {
  const raw = await storageGet(LEGACY_POLLAR_NOTICE_KEY);
  if (!raw) return 0;
  await storageRemove(LEGACY_POLLAR_NOTICE_KEY);
  return Number(raw) || 0;
}

/* ---------------------------- create / unlock --------------------------- */

/**
 * Seal a new wallet under the session's key, append it, and make it active.
 *
 * The KEY, not a password, and it must be the live session's: a wallet added mid-session
 * under fresh parameters would be one the session that created it could not read back.
 */
export async function addWallet(
  secret: VaultSecret,
  info: {
    publicKey: string;
    name: string;
    birthdate: string;
    email: string;
    gender?: Gender;
    metricsOptIn?: boolean;
    promoOptIn?: boolean;
    avatar?: string;
    cloudBackup?: boolean;
    rekey?: Rekey;
  },
  vk: VaultKey,
): Promise<WalletEntry> {
  const list = await listWallets();
  const dup = list.find((w) => w.publicKey === info.publicKey);
  if (dup) {
    // already imported — just make it active (and refresh its seal)
    await storageSet(vaultKey(dup.id), JSON.stringify(await sealWithKey(JSON.stringify(secret), vk)));
    await setActiveId(dup.id);
    // The seal may now hold a DIFFERENT key for the same account — a recovery landing
    // where the lost device's entry still sits. What the old key implied goes with it: its
    // re-key record, and the Solana / Monad addresses its phrase derived (re-derived from
    // the new phrase the next time a screen asks).
    const { chainAddresses: _stale, networkAddresses: _staleAll, rekey: _old, ...kept } = dup;
    const updated: WalletEntry = info.rekey ? { ...kept, rekey: info.rekey } : kept;
    await writeWallets(list.map((w) => (w.id === dup.id ? updated : w)));
    return updated;
  }
  const id = genId();
  await storageSet(vaultKey(id), JSON.stringify(await sealWithKey(JSON.stringify(secret), vk)));
  const entry: WalletEntry = {
    id,
    publicKey: info.publicKey,
    name: info.name,
    birthdate: info.birthdate,
    email: info.email,
    gender: info.gender,
    metricsOptIn: info.metricsOptIn,
    promoOptIn: info.promoOptIn,
    avatar: info.avatar,
    cloudBackup: info.cloudBackup,
    ...(info.rekey ? { rekey: info.rekey } : {}),
    createdAt: Date.now(),
  };
  await writeWallets([...list, entry]);
  await setActiveId(id);
  return entry;
}

/** Update non-sensitive metadata (name / avatar / email) for a wallet in the plaintext list. */
export async function updateWalletMeta(
  id: string,
  patch: Partial<Pick<WalletEntry, 'name' | 'avatar' | 'email' | 'gender' | 'cloudBackup' | 'recoveryEmail' | 'networkAddresses' | 'backupRecoveryEmail' | 'rekey'>>,
): Promise<WalletEntry[]> {
  const list = await listWallets();
  const next = list.map((w) => (w.id === id ? { ...w, ...patch } : w));
  await writeWallets(next);
  return next;
}

/** The wallet's sealed seed. Every caller of this wants a key to sign with, or a proof. */
async function readBox(id: string): Promise<SealedBox> {
  const raw = await storageGet(vaultKey(id));
  if (!raw) throw new Error(tNow('vault.notFound'));
  return JSON.parse(raw) as SealedBox;
}

/**
 * Decrypt a wallet with a typed password. Throws `WrongPasswordError` on a bad one.
 *
 * The password door, kept for the three paths where a human is proving they are present:
 * the unlock screen, the signing gate and `revealBackup`. Everything a SESSION does goes
 * through `openVault` instead — see `unlockSession`.
 */
export async function unlockWallet(id: string, password: string): Promise<VaultSecret> {
  return JSON.parse(await open(await readBox(id), password)) as VaultSecret;
}

/**
 * Decrypt a wallet with the session's key — no password, no derivation.
 *
 * This is what makes it possible for the store to stop holding the password: switching
 * wallets, reading a credential and fetching the secret for one signature all used to need
 * the string the user typed, so it had to be kept for the whole session. AES-GCM over a key
 * already in hand costs microseconds, which is also why the secret no longer has to be held
 * either — it can be fetched per signature instead of living in memory between them.
 *
 * Throws `VaultKeyMismatchError` if this box is not covered by that key. That is a broken
 * state, not a wrong password; see `convergeSeals`.
 */
export async function openVault(id: string, vk: VaultKey): Promise<VaultSecret> {
  return JSON.parse(await openWithKey(await readBox(id), vk)) as VaultSecret;
}

/**
 * Prove a vault key opens `entry`. The key-door twin of what `unlockSession` does through the
 * password door, and the one to reach for whenever a live session adopts another wallet —
 * switching to it, falling onto it after a removal, unlocking with the device.
 *
 * Throws what the caller needs to tell apart: `VaultKeyMismatchError` when the key is
 * wrong, `vault.notFound` when the box is missing. Returns nothing — the proof is the
 * point, and a caller that wants the contents asks for them by name.
 */
export async function openWalletBox(entry: Pick<WalletEntry, 'id'>, vk: VaultKey): Promise<void> {
  await openWithKey(await readBox(entry.id), vk);
}

/** Verify the app password by decrypting the active wallet. */
export async function verifyPassword(password: string): Promise<boolean> {
  const id = await getActiveId();
  if (!id) return false;
  try {
    await unlockWallet(id, password);
    return true;
  } catch {
    return false;
  }
}

/**
 * Verify a key the way `verifyPassword` verifies a string.
 *
 * The signing gate can be answered by the phone's own biometrics instead of by typing, and
 * what that hands back is now a key rather than a password (`lib/deviceAuth.ts`). It still
 * has to be PROVEN before it counts as an answer — an envelope can survive the vault it
 * was built beside — and proving it means opening the active wallet with it.
 */
export async function verifyVaultKey(vk: VaultKey): Promise<boolean> {
  const entry = await getActiveEntry();
  if (!entry) return false;
  try {
    await openWalletBox(entry, vk);
    return true;
  } catch {
    return false;
  }
}

/** What a successful unlock produces: the wallet it opened, and the key that opens the rest. */
export interface UnlockedVault {
  entry: WalletEntry;
  vaultKey: VaultKey;
}

/**
 * Open the active wallet with a typed password and hand back a session key.
 *
 * ONE derivation, and the session runs on what it produced. It replaces a design where the
 * password was kept and re-derived per operation: switching to a second wallet cost a full
 * PBKDF2 run, which at the current cost is about a second, and every one of those was a
 * reason to keep the number low. The key is derived for the ACTIVE wallet's parameters
 * because those are the ones that had to be right to prove the password; `convergeSeals`
 * moves everything else onto them.
 */
export async function unlockSession(password: string): Promise<UnlockedVault> {
  const entry = await getActiveEntry();
  if (!entry) throw new Error(tNow('vault.notFound'));
  const box = await readBox(entry.id);
  const vaultKey = await deriveVaultKey(password, kdfOf(box));
  await openWithKey(box, vaultKey); // throws WrongPasswordError — this is the guess
  return { entry, vaultKey };
}

/**
 * Bring every box on the device under ONE key, and return the key that covers them.
 *
 * Two jobs that are really one. The first is the iteration count: it is a number this
 * project has to be able to RAISE, and a raise is worth nothing to the wallets already
 * installed, because nothing rewrites a vault except creation, import and
 * `changePassword`. The second is the salt: a session holds a single derived key, and a
 * key only opens boxes sealed under the parameters it was derived for. Both are the same
 * operation — open with the password, re-seal onto the target — so they are one pass.
 *
 * AWAITED BY THE CALLER, unlike the fire-and-forget version this replaces. It stopped being
 * hygiene when the session key started depending on it: a box left on other parameters is
 * one `switchWallet` away from a `VaultKeyMismatchError` in front of the user. It runs
 * before the session opens, and once a device has converged it does no crypto at all — it
 * reads each box, sees the parameters already match, and returns.
 *
 * Best effort per box, with ONE exception: the active wallet. A failure elsewhere — a
 * storage fault, a box this build cannot parse — leaves that box on its old seal, which
 * still opens with the password, and the next unlock converges it. The active wallet
 * cannot be left behind that way, because the key returned here is the one the whole
 * session runs on: `secretOf` reads that wallet's box for every signature. A session
 * holding a key its own wallet does not match is not a degraded session, it is a broken
 * one — every send, swap and payout fails with `VaultKeyMismatchError`, and `getCosmosPay`
 * swallows the same failure as "no credential", so receiving quietly reads as unlinked.
 * That was the shape of it: the pass caught its own failure, returned the target anyway,
 * and handed the store a key that opened nothing it was about to use.
 *
 * So the active wallet goes first and decides the pass. If it did not land on the target,
 * nothing else is moved either and the ORIGINAL key is returned — the one `unlockSession`
 * derived from that wallet's own box, which by construction opens it. Aborting rather than
 * carrying on is what keeps the device from splitting in half: some boxes on the new
 * parameters, some on the old, and no single key covering the wallet in front of the user.
 * The whole pass runs again on the next unlock.
 *
 * COMPARE-AND-SWAP on the write. Another document of the same extension can be running
 * `changePassword` while this is mid-pass; writing blind would put a box sealed under the
 * OLD password on top of the new one, which is a wallet its owner can no longer open. If
 * the stored bytes moved between the read and the write, this pass drops its result — and
 * on the active wallet that lost race is one of the ways the abort above is reached.
 */
export async function convergeSeals(password: string, vk: VaultKey): Promise<VaultKey> {
  // A key derived for out-of-date parameters cannot be the target: everything would
  // converge onto the cost we are trying to leave behind.
  const target = kdfIsCurrent(vk.kdf) ? vk : await deriveVaultKey(password, newKdfParams());
  // `getActiveEntry`, not `getActiveId`: it falls back to the first wallet exactly as
  // `unlockSession` does, so both agree on which box the session key came from.
  const active = await getActiveEntry();
  if (active) {
    const box = vaultKey(active.id);
    await resealOnto(box, password, target);
    if (!(await coveredBy(box, target))) return vk;
  }
  for (const w of await listWallets()) {
    await resealOnto(vaultKey(w.id), password, target);
    await resealOnto(cosmosPayKey(w.id), password, target);
  }
  return target;
}

/**
 * Does the box stored under `key` carry the parameters this key was derived for?
 *
 * Read back from storage rather than inferred from `resealOnto` returning: that function
 * swallows its failures on purpose, and the three ways it can decline — the write throwing,
 * the compare-and-swap losing, the box refusing to open — are indistinguishable from the
 * outside. The only honest question is what is on disk now.
 */
async function coveredBy(key: string, vk: VaultKey): Promise<boolean> {
  try {
    const raw = await storageGet(key);
    return !!raw && sameKdf(kdfOf(JSON.parse(raw) as SealedBox), vk.kdf);
  } catch {
    return false;
  }
}

async function resealOnto(key: string, password: string, target: VaultKey): Promise<void> {
  try {
    const raw = await storageGet(key);
    if (!raw) return;
    const box = JSON.parse(raw) as SealedBox;
    if (sameKdf(kdfOf(box), target.kdf)) return; // already covered by this key
    const plain = await open(box, password); // whatever parameters it carries
    const next = JSON.stringify(await sealWithKey(plain, target));
    if ((await storageGet(key)) !== raw) return; // something else rewrote it — leave it alone
    await storageSet(key, next);
  } catch {
    /* the old seal still works; try again on the next unlock */
  }
}

export async function updateWallet(
  id: string,
  partial: Partial<Pick<WalletEntry, 'name' | 'birthdate'>>,
): Promise<void> {
  await writeWallets((await listWallets()).map((w) => (w.id === id ? { ...w, ...partial } : w)));
}

/* ----------------------------- CosmosPay -------------------------------- */

/**
 * Persist a provisioned CosmosPay account: the credential is sealed under the session's
 * vault key (encrypted at rest, same scheme and the same key as the wallet secret) while
 * the org id / environment are mirrored onto the plaintext WalletEntry so the
 * "receiving enabled" state survives restarts without needing the password.
 * Returns the updated wallet list.
 */
export async function saveCosmosPay(
  id: string,
  data: CosmosPayAccount,
  vk: VaultKey,
): Promise<WalletEntry[]> {
  await storageSet(cosmosPayKey(id), JSON.stringify(await sealWithKey(JSON.stringify(data), vk)));
  const list = await listWallets();
  const next = list.map((w) =>
    w.id === id ? { ...w, cosmosPayEnabled: true, cosmosPayOrgId: data.organizationId } : w,
  );
  await writeWallets(next);
  return next;
}

/** Mark a receiver as the wallet's default BlindPay fiat account. */
export async function saveDefaultReceiver(id: string, receiverId: string): Promise<WalletEntry[]> {
  const list = await listWallets();
  const next = list.map((w) => (w.id === id ? { ...w, cosmosPayReceiverId: receiverId } : w));
  await writeWallets(next);
  return next;
}

/** Unlink CosmosPay from a wallet: drop the sealed API keys + pending + the plaintext flags. */
export async function clearCosmosPay(id: string): Promise<WalletEntry[]> {
  await storageRemove(cosmosPayKey(id));
  await storageRemove(cosmosPayPendingKey(id));
  const list = await listWallets();
  const next = list.map((w) =>
    w.id === id ? { ...w, cosmosPayEnabled: false, cosmosPayOrgId: undefined } : w,
  );
  await writeWallets(next);
  return next;
}

/** Unlink the default BlindPay receiver from a wallet (keeps the CosmosPay keys). */
export async function clearReceiver(id: string): Promise<WalletEntry[]> {
  const list = await listWallets();
  const next = list.map((w) => (w.id === id ? { ...w, cosmosPayReceiverId: undefined } : w));
  await writeWallets(next);
  return next;
}

/**
 * Read the decrypted JSON back into an account.
 *
 * Split out from `getCosmosPay` because `changePassword` opens the same box through the
 * password door rather than the key one, and the legacy-shape migration below has to
 * happen on both paths or the re-seal would write back a shape the next read migrates
 * again — forever.
 */
function parseCosmosPay(json: string): CosmosPayAccount {
  const parsed = JSON.parse(json) as
    | CosmosPayAccount
    | { apiKey: string | null; organizationId: string; environment: 'dev' | 'prod' };
  // Migrate the legacy single-key shape ({ apiKey, environment }) to the dual-key shape,
  // keeping the existing key for its environment (the other side is filled on re-link).
  if (!('keys' in parsed) && 'apiKey' in parsed) {
    const env = parsed.environment === 'prod' ? 'prod' : 'dev';
    return {
      organizationId: parsed.organizationId,
      keys: { dev: env === 'dev' ? parsed.apiKey : null, prod: env === 'prod' ? parsed.apiKey : null },
    };
  }
  return parsed as CosmosPayAccount;
}

/** Decrypt the stored CosmosPay account for a wallet (null if none / not covered by this key). */
export async function getCosmosPay(id: string, vk: VaultKey): Promise<CosmosPayAccount | null> {
  const raw = await storageGet(cosmosPayKey(id));
  if (!raw) return null;
  try {
    return parseCosmosPay(await openWithKey(JSON.parse(raw) as SealedBox, vk));
  } catch {
    return null;
  }
}

/**
 * The same read through the password door, for `changePassword`.
 *
 * It cannot use the session's key: the boxes it is about to re-seal are the ones that still
 * carry the OLD password's parameters, which is exactly what the key does not cover.
 */
async function readCosmosPayWithPassword(id: string, password: string): Promise<CosmosPayAccount | null> {
  const raw = await storageGet(cosmosPayKey(id));
  if (!raw) return null;
  try {
    return parseCosmosPay(await open(JSON.parse(raw) as SealedBox, password));
  } catch {
    return null;
  }
}

/** Drop what the retired email-link flow left for a wallet. */
export async function clearPendingCosmosPay(id: string): Promise<void> {
  await storageRemove(cosmosPayPendingKey(id));
}

/** Remove a wallet. Returns the remaining list + the new active id (or null). */
export async function removeWallet(
  id: string,
): Promise<{ remaining: WalletEntry[]; newActive: string | null }> {
  await storageRemove(vaultKey(id));
  // The vault key sealed behind the phone's lock screen outlives the vault it opens
  // unless it is dropped here. Ids come from crypto.randomUUID(), so a later wallet
  // will not collide with the orphan — it would simply sit in the Keychain for the
  // life of the install, holding a key to a wallet the user believes they deleted.
  await disableDeviceAuth(id);
  await storageRemove(cosmosPayKey(id));
  await storageRemove(cosmosPayPendingKey(id));
  const remaining = (await listWallets()).filter((w) => w.id !== id);
  await writeWallets(remaining);
  // The passkey door is the DEVICE's, not a wallet's — it holds the one app password all of
  // them share — so it goes only with the last of them. Left behind, it would offer a
  // passkey unlock for whatever vault the next onboarding writes, under a password it
  // never held.
  if (!remaining.length) await dropPasskeyUnlock();
  let active = await getActiveId();
  if (active === id) {
    active = remaining[0]?.id ?? null;
    if (active) await setActiveId(active);
    else await storageRemove(ACTIVE_KEY);
  }
  return { remaining, newActive: active };
}

/**
 * What `changePassword` needs from outside `lib/`.
 *
 * `reenrolDeviceAuth` is REQUIRED, not optional. An optional dependency makes a function
 * only as careful as its laziest caller — the same reason `GuardOptions` in `lib/txGuard.ts`
 * is a discriminated union rather than a bag of optionals. A caller that cannot re-enrol
 * the device locks must not be able to change the password and leave them holding the old
 * one. It returns whether the enrolment came back; it must not throw.
 */
export interface ChangePasswordDeps {
  reenrolDeviceAuth: (walletId: string, newVaultKey: VaultKey) => Promise<boolean>;
}

/**
 * Thrown when a password change fails AFTER the first byte was written.
 *
 * The header below promises the device is left exactly as it was on failure, and that is
 * true only up to the commit. Past it there is no rollback: some wallets are on the new
 * password and some on the old, and the key the caller's session holds is true of neither.
 * A plain `Error` there let `changeAppPassword` flash a message and carry on with a
 * session whose key no longer opens what it thinks it opens — so the class exists to
 * make "you must end this session" a fact the caller can branch on rather than guess.
 */
export class PasswordChangeCommitError extends Error {
  readonly cause: unknown;
  constructor(cause: unknown) {
    super((cause as Error)?.message ?? tNow('vault.passwordChangeFailed'));
    this.name = 'PasswordChangeCommitError';
    this.cause = cause;
  }
}

/** What a password change did to the device-lock enrolments it had to touch. */
export interface PasswordChangeResult {
  /**
   * Wallets whose device-lock enrolment could not be re-sealed and was turned off.
   * Carries the id as well as the name: the name is for the sentence shown to the user,
   * and two wallets may share one, so the id is what a caller acts on.
   */
  deviceAuthDropped: { id: string; name: string }[];
}

/**
 * Re-seal every wallet under a new password (the old one must be correct).
 *
 * ATOMIC UP TO THE FIRST COMMIT — and no further, which is why the failure past it has its
 * own error class. This used to decrypt-and-write wallet by wallet, so a failure on wallet
 * 3 left wallets 1 and 2 sealed under the NEW password and wallet 3 under the old one, with
 * no rollback and no way for the caller to know. Every wallet is now opened and re-sealed
 * in memory first; the first byte is not committed until all of them have succeeded, so a
 * wrong password, a missing vault or a corrupt box aborts with the device exactly as it
 * was. A failure DURING the commit loop cannot be undone, and raises
 * `PasswordChangeCommitError` so the caller ends the session instead of carrying on with a
 * password that is now true of only some wallets.
 *
 * The device-lock enrolment holds the vault key sealed under a key in the Keychain, so it
 * has to move in the same pass — the new password derives a different vault key, and the
 * enrolled one stops opening anything. It is dropped BEFORE the commit and re-created
 * after — not re-wrapped afterwards, which was the original design and had no safe
 * interruption: an envelope left holding the OLD key hands `unlock()` something that no
 * longer decrypts, so the user meets "wrong password" coming from their own fingerprint
 * and the failed-attempt ladder counts it against them.
 *
 * Re-enrolling needs a device prompt, which the user can dismiss. That is not a failure of
 * the password change — the vault is already re-sealed by then — so the enrolment stays off
 * and is reported, and the caller tells the user to turn it back on. Fail closed: no
 * enrolment beats one that opens nothing.
 */
export async function changePassword(
  oldPassword: string,
  newPassword: string,
  deps: ChangePasswordDeps,
): Promise<PasswordChangeResult> {
  const wallets = await listWallets();

  // 1. Open everything. Nothing is written in this pass, so `unlockWallet` throwing
  //    `WrongPasswordError` on any wallet leaves the device untouched.
  const opened = [];
  for (const w of wallets) {
    const secret = await unlockWallet(w.id, oldPassword);
    const cosmosPay = await readCosmosPayWithPassword(w.id, oldPassword);
    opened.push({ entry: w, secret, cosmosPay });
  }

  // 2. Seal everything under the new password, still writing nothing. This is pure crypto
  //    over data already in hand: it either all succeeds or throws before any commit.
  //
  //    ONE key for the whole device, derived once. Not only 2N-1 derivations saved on a
  //    slow phone: the session that opens after this has to be able to reach every wallet
  //    with a single key, so sealing each box under its own salt would leave a device that
  //    `convergeSeals` has to walk on the very next unlock.
  const newVaultKey = await deriveVaultKey(newPassword, newKdfParams());
  const sealed = [];
  for (const o of opened) {
    sealed.push({
      entry: o.entry,
      vault: JSON.stringify(await sealWithKey(JSON.stringify(o.secret), newVaultKey)),
      // Re-seal the CosmosPay credential too, otherwise it would be undecryptable.
      cosmosPay: o.cosmosPay ? JSON.stringify(await sealWithKey(JSON.stringify(o.cosmosPay), newVaultKey)) : null,
    });
  }

  // 3. Turn every device-lock enrolment OFF, BEFORE the vault moves.
  //
  //    This used to run last, after the commit, and that ordering had no safe failure. An
  //    envelope holds the vault key sealed under a Keystore key; re-wrapping it raises an
  //    OS sheet per wallet, and anything that interrupts the pass — the process dying, the
  //    user walking away, iOS reclaiming the app — left the envelope holding the PRE-CHANGE
  //    key with a still-valid wrapping key beside it. Both halves consistent, so nothing
  //    detects it: `deviceAuthVaultKey` returns that key happily, `unlock()` answers "wrong
  //    password", and the ladder counts the user's own fingerprint as a guess until they
  //    are locked out for five minutes.
  //
  //    Dropping first inverts that. `disableDeviceAuth` needs no prompt and cannot fail
  //    meaningfully, so the worst interruption now leaves the feature OFF — recoverable
  //    from Settings, with the password working throughout. Fail closed: no enrolment beats
  //    one that opens nothing.
  const enrolled: WalletEntry[] = [];
  for (const s of sealed) {
    if (await deviceAuthEnabled(s.entry.id)) enrolled.push(s.entry);
    await disableDeviceAuth(s.entry.id);
  }

  // 4. Commit. Past this line the device is in a state no rollback can undo, so any
  //    failure is reported as a commit failure and the caller must end the session.
  try {
    for (const s of sealed) {
      await storageSet(vaultKey(s.entry.id), s.vault);
      if (s.cosmosPay) await storageSet(cosmosPayKey(s.entry.id), s.cosmosPay);
    }
  } catch (err) {
    throw new PasswordChangeCommitError(err);
  }

  // 5. Re-enrol whatever was on, under the new password. A dismissed prompt is not a
  //    failure of the password change — the vault is already re-sealed — so it is reported
  //    and the wallet simply stays off.
  const deviceAuthDropped: { id: string; name: string }[] = [];
  for (const entry of enrolled) {
    let back = false;
    try {
      back = await deps.reenrolDeviceAuth(entry.id, newVaultKey);
    } catch {
      // The contract says it does not throw, and it does not — but its cleanup path touches
      // storage, and storage can reject. An escape here would abort a change that has
      // already committed, which is the one outcome step 4 exists to make impossible.
      back = false;
    }
    if (!back) deviceAuthDropped.push({ id: entry.id, name: entry.name });
  }
  return { deviceAuthDropped };
}

/** Wipe every wallet from this device. */
export async function destroyAll(): Promise<void> {
  for (const w of await listWallets()) {
    await storageRemove(vaultKey(w.id));
    await disableDeviceAuth(w.id);
    await storageRemove(cosmosPayKey(w.id));
    await storageRemove(cosmosPayPendingKey(w.id));
  }
  await storageRemove(WALLETS_KEY);
  await storageRemove(ACTIVE_KEY);
  await dropPasskeyUnlock();
}
