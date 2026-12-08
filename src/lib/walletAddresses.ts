/**
 * The wallet's address on every chain the community server counts — Stellar, Solana, Monad
 * and Arc — registered with that server, each proven by its own key.
 *
 * ## Why it exists
 *
 * The wallet is non-custodial and pays straight from the device, so the server never sees a
 * payment it did not build (a swap, a ramp). What it can count is the PUBLIC history of the
 * wallet's addresses on each chain — volume, active wallets — and for that it has to know
 * which addresses are a Cosmos Pay Wallet's (the product owner's call, 2026-12-08). Only the
 * account's sign-in address was known to it; this tells it the rest.
 *
 * ## The challenge
 *
 * `PUT {walletApiBase}/addresses`, beside `PUT /backup` and built the same way: no session,
 * the signatures are the credential, the shared public key in `apikey`. The account's key
 * signs {@link walletAddressesMessage}, and so does EACH listed address's key — the same
 * bytes — so nobody can attach an address they do not hold. The message covers the list's
 * hash ({@link addressListHash}), so one set of signatures registers exactly one list.
 *
 * Each chain signs as the wallet signs in there ({@link signAddressesMessage}): ed25519 over
 * the raw bytes on Stellar and Solana, EIP-191 `personal_sign` on Monad and Arc. Like the
 * backup, these are internal ownership proofs over a fixed format whose first line no
 * transaction can begin with, so they never pass through the signing gate: nothing is asked
 * of the person, and nothing here can move value.
 *
 * ## Part of diagnostics
 *
 * The product owner's call (2026-12-08): registering the addresses follows the diagnostics
 * switch (`telemetryEnabled` in `lib/telemetry.ts`), read at the moment a registration
 * would run and again right before it sends. Diagnostics are on by default for a new wallet,
 * so a new wallet registers; a person who turns them off stops every later registration.
 * What the server already holds stays there — there is no route to remove it — and turning
 * diagnostics back on registers again on the next run.
 *
 * ## Once per change
 *
 * The device keeps, per server and account, the hash of the list the server last accepted
 * (`ADDRESSES_REGISTERED_KEY`). An unchanged list costs one storage read and no key: the
 * vault is opened only when there is something to send. A failure records nothing, so a
 * later unlock tries again; an older server's 404/501 is "not available yet" and says nothing.
 */
import { Keypair } from '@stellar/stellar-sdk';
import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { base64 } from '@scure/base';
import { ApiRequestError } from '@/lib/apiError';
import { putWalletAddresses, type WalletAddressesBody } from '@/lib/cosmospay';
import { walletApiBase } from '@/lib/endpoints';
import { toChecksumAddress } from '@/lib/evmChecksum';
import { personalSignDigest, signEvmDigest } from '@/lib/evmDapp';
import { signChallenge } from '@/lib/signIn';
import { storageGet, storageSet } from '@/lib/storage';
import { telemetryEnabled } from '@/lib/telemetry';
import type { NetworkAddresses } from '@/constants/networks';
import {
  ADDRESSES_REGISTERED_KEY,
  ADDRESSES_UNAVAILABLE_STATUSES,
  type AddressChain,
} from '@/constants/walletAddresses';

/** One address the wallet holds, on one chain the server counts. */
export interface ChainAddress {
  chain: AddressChain;
  address: string;
}

/**
 * The keys that prove the addresses. `registerWalletAddresses` zeroes the byte keys once it
 * has signed; the Stellar secret is a string and cannot be (as in every backup call).
 */
export interface AddressKeys {
  /** The Stellar secret (S…): the account's own key, and the Stellar address's. */
  stellar: string;
  /** The Solana ed25519 seed, when the wallet has its Solana address. */
  solana?: Uint8Array;
  /** The EVM secp256k1 scalar, when the wallet has its 0x account: Monad's and Arc's. */
  evm?: Uint8Array;
}

/**
 * The addresses a wallet registers: its Stellar account, its Solana address, and its one EVM
 * account twice — on Monad and on Arc, where the same key holds the same address. A family the
 * wallet has not derived is left out rather than guessed; the list changes when it appears,
 * and the wallet registers again.
 */
export function walletChainAddresses(stellar: string, byKind: NetworkAddresses): ChainAddress[] {
  const list: ChainAddress[] = [{ chain: 'stellar', address: stellar }];
  if (byKind.svm) list.push({ chain: 'solana', address: byKind.svm });
  if (byKind.evm) {
    const evm = toChecksumAddress(byKind.evm);
    list.push({ chain: 'monad', address: evm }, { chain: 'arc', address: evm });
  }
  return list;
}

/** The one spelling the server stores an address in: EIP-55 on Monad and Arc, as is elsewhere. */
function canonical(e: ChainAddress): ChainAddress {
  return e.chain === 'monad' || e.chain === 'arc' ? { chain: e.chain, address: toChecksumAddress(e.address) } : e;
}

const line = (e: ChainAddress): string => `${e.chain}:${e.address}`;

/** The list as the message hashes it: `{chain}:{address}` per entry, canonical, sorted. */
export function addressListLines(list: readonly ChainAddress[]): string[] {
  return list.map((e) => line(canonical(e))).sort();
}

/** SHA-256, hex, over the sorted lines joined by "\n" — what the `addresses:` line carries. */
export function addressListHash(list: readonly ChainAddress[]): string {
  return bytesToHex(sha256(utf8ToBytes(addressListLines(list).join('\n'))));
}

/**
 * The addresses challenge. Must match the community server byte for byte (its wallet-auth
 * core builds the same string), and both sides pin the literal in a test.
 *
 * Its own first line, so a sign-in or backup signature is worth nothing here and the other
 * way round. `app:` and `chain:` follow the backup challenge's rule: `app:` only inside a
 * wallet app, right after the first line; `chain:` only when the sign-in chain is not Stellar.
 * The Cosmos Pay Wallet is neither, so its bytes carry neither line.
 */
export function walletAddressesMessage(input: {
  account: string;
  listHash: string;
  signedAt: string;
  /** The chain the account signed in on. Stellar (the default) writes no line. */
  chain?: AddressChain;
  /** A wallet app's id; the Cosmos Pay Wallet has none. */
  app?: string | null;
}): string {
  const chain = input.chain ?? 'stellar';
  return (
    `Cosmos Pay Wallet addresses\n` +
    (input.app ? `app: ${input.app}\n` : '') +
    (chain === 'stellar' ? '' : `chain: ${chain}\n`) +
    `account: ${input.account}\n` +
    `addresses: ${input.listHash}\n` +
    `at: ${input.signedAt}`
  );
}

/**
 * `message` signed by `chain`'s key the way the wallet signs in on that chain: ed25519 over
 * the UTF-8 bytes, base64, on Stellar (`signChallenge`) and Solana; EIP-191 `personal_sign`,
 * 0x-hex `r‖s‖v`, on Monad and Arc. Throws when the key for `chain` is missing.
 */
export function signAddressesMessage(chain: AddressChain, keys: AddressKeys, message: string): string {
  switch (chain) {
    case 'stellar':
      return signChallenge(keys.stellar, message);
    case 'solana':
      if (!keys.solana) throw new Error('No Solana key to prove the Solana address with');
      return base64.encode(ed25519.sign(utf8ToBytes(message), keys.solana));
    case 'monad':
    case 'arc':
      if (!keys.evm) throw new Error(`No EVM key to prove the ${chain} address with`);
      return signEvmDigest(personalSignDigest(utf8ToBytes(message)), keys.evm);
  }
}

/* ------------------------------ once per change ------------------------------ */

/** What the device last saw accepted, per {@link registrationKey}. */
export type RegisteredRecord = Record<string, string>;

/** Which server and which account a record is for. A new server registers again. */
export function registrationKey(base: string, account: string): string {
  return `${base} ${account}`;
}

/** Whether `listHash` still has to be sent for `key`. */
export function needsRegistration(record: RegisteredRecord, key: string, listHash: string): boolean {
  return record[key] !== listHash;
}

async function readRecord(): Promise<RegisteredRecord> {
  try {
    const raw = await storageGet(ADDRESSES_REGISTERED_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: RegisteredRecord = {};
    for (const [k, v] of Object.entries(parsed)) if (typeof v === 'string') out[k] = v;
    return out;
  } catch {
    return {};
  }
}

/** Registrations under way, so two runs (a re-render, a second effect) never send twice. */
const inFlight = new Set<string>();

/**
 * - `registered`: the server accepted the list, and the device recorded it.
 * - `disabled`: diagnostics are off; nothing was opened, sent or recorded.
 * - `unchanged`: the server already has this list; nothing was opened or sent.
 * - `skipped`: the wallet cannot prove its account (`keys` returned null).
 * - `busy`: the same registration is already under way.
 * - `unavailable`: the server has no such route yet (404/501). Nothing recorded.
 * - `failed`: anything else. Nothing recorded; a later unlock tries again.
 */
export type AddressesOutcome = 'registered' | 'disabled' | 'unchanged' | 'skipped' | 'busy' | 'unavailable' | 'failed';

/**
 * Register `addresses` for `account` when the server does not have this list yet. Never
 * throws: it runs in the background after an unlock, and nothing about it is the person's
 * concern. `keys` is called only when there is something to send.
 */
export async function registerWalletAddresses(input: {
  /** The sign-in address: the wallet's Stellar account. */
  account: string;
  addresses: readonly ChainAddress[];
  /** The keys, opened only when needed. Null: this wallet cannot sign for its account. */
  keys: () => Promise<AddressKeys | null>;
  /** The shared public key, as the backup call presents it. */
  accessKey: () => Promise<string | null>;
  /** The diagnostics switch. A seam for the tests; the default is the real one. */
  enabled?: () => boolean;
  /** Seams for the tests; the defaults are the real ones. */
  base?: string;
  now?: () => Date;
  put?: (body: WalletAddressesBody, accessKey: string | null) => Promise<unknown>;
}): Promise<{ outcome: AddressesOutcome; error?: unknown }> {
  const enabled = input.enabled ?? telemetryEnabled;
  if (!enabled()) return { outcome: 'disabled' };
  const list = input.addresses.map(canonical).sort((a, b) => (line(a) < line(b) ? -1 : line(a) > line(b) ? 1 : 0));
  const listHash = addressListHash(list);
  const key = registrationKey(input.base ?? walletApiBase(), input.account);
  if (inFlight.has(key)) return { outcome: 'busy' };
  inFlight.add(key);
  let keys: AddressKeys | null = null;
  try {
    if (!needsRegistration(await readRecord(), key, listHash)) return { outcome: 'unchanged' };
    keys = await input.keys();
    if (!keys) return { outcome: 'skipped' };
    // The account must be the key's own address: a re-keyed account is signed for by a key
    // that is not, and the server would refuse the proof rather than look the signer up.
    if (Keypair.fromSecret(keys.stellar).publicKey() !== input.account) return { outcome: 'skipped' };
    const signedAt = (input.now ?? (() => new Date()))().toISOString();
    const message = walletAddressesMessage({ account: input.account, listHash, signedAt });
    const signed = keys;
    const body: WalletAddressesBody = {
      // No `chain`: the account signed in on Stellar, and the backup call omits it there too.
      account: input.account,
      signedAt,
      signature: signAddressesMessage('stellar', signed, message),
      addresses: list.map((e) => ({ ...e, signature: signAddressesMessage(e.chain, signed, message) })),
    };
    signed.solana?.fill(0);
    signed.evm?.fill(0);
    // Read again at the moment it would send: the keys were opened across awaits, and a
    // switch turned off meanwhile must not be answered with one last registration.
    if (!enabled()) return { outcome: 'disabled' };
    await (input.put ?? putWalletAddresses)(body, await input.accessKey());
    const record = await readRecord();
    record[key] = listHash;
    await storageSet(ADDRESSES_REGISTERED_KEY, JSON.stringify(record));
    return { outcome: 'registered' };
  } catch (error) {
    if (error instanceof ApiRequestError && ADDRESSES_UNAVAILABLE_STATUSES.includes(error.status)) {
      return { outcome: 'unavailable' };
    }
    return { outcome: 'failed', error };
  } finally {
    keys?.solana?.fill(0);
    keys?.evm?.fill(0);
    inFlight.delete(key);
  }
}
