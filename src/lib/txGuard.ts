/**
 * Pre-signature transaction guard.
 *
 * The wallet signs XDR envelopes it did not build: the CosmosPay gateway returns
 * one for every swap / liquidity / offramp operation, and a dapp hands one to the
 * approval window. Signing those blind means a compromised (or merely repointed)
 * server can obtain a signature over `setOptions{ signer: attacker }` or
 * `accountMerge` while the UI says "confirm swap".
 *
 * Two entry points:
 *   reviewTx(cfg, xdr)             -> a structured, renderable summary. Never throws
 *                                     on suspicious content; it reports it.
 *   assertSafeToSign(cfg, xdr, …)  -> reviewTx + hard refusals for the internal
 *                                     server-driven flows. Throws TxGuardError.
 *
 * IMPORTANT — the network passphrase is NEVER taken from the counterparty.
 * `TransactionBuilder.fromXDR` does not verify the passphrase (it isn't in the
 * envelope); it only decides which network's hash gets signed. Letting a dapp
 * choose it is how a "Testnet" approval produces a valid mainnet signature, so
 * `cfg` — the user's configured network — is the only accepted source.
 *
 * IMPORTANT — every check below reads DECODED SDK FIELDS, never `OpReview.rows`.
 * `rows` is presentation: translated labels, formatted values. An earlier version
 * recovered the amount by looking for a row labelled `'Importe'`, which meant an
 * i18n pass would have disabled the amount cap with the whole suite green. That
 * i18n pass has since happened — every label and every refusal below is a `guard.*`
 * key resolved through `tNow`, so the hazard is no longer hypothetical.
 *
 * IMPORTANT — the guard fails CLOSED. An operation that moves value and cannot be
 * quantified, an envelope whose validity window is missing, an asset that does not
 * match what the user confirmed: all refusals. "Could not determine" is never
 * "no limit".
 */
import {
  Address,
  Asset,
  FeeBumpTransaction,
  Keypair,
  LiquidityPoolAsset,
  LiquidityPoolFeeV18,
  TransactionBuilder,
  getLiquidityPoolId,
  scValToNative,
  type Transaction,
} from '@stellar/stellar-sdk';
import type { NetConfig } from '@/lib/stellar';
import type { AssetRef } from '@/lib/asset';
import { shortIssuer } from '@/lib/asset';
import { STELLAR_DECIMALS, toMinorUnitsBig } from '@/lib/amount';
import { savedLang, tNow } from '@/lib/i18n';
import { numberFormat } from '@/lib/numberFormat';
import { memoForDisplay } from '@/lib/memo';
import {
  ALLOWED_OPS,
  BOUND_TOLERANCE_BPS,
  CLOCK_SKEW_S,
  CRITICAL_OPS,
  MAX_FEE_STROOPS,
  MAX_OPS,
  MAX_VALIDITY_S,
  type SignIntent,
} from '@/constants/txGuard';
// The recovery weights are the WALLET's, never the servers' claim about themselves. See
// `assertRecoveryTemplate`, and `src/constants/recovery.ts` for the arithmetic.
import { DEVICE_WEIGHT, SERVER_WEIGHT } from '@/constants/recovery';
import {
  USDT0_FEE_COLLECTOR,
  USDT0_FEE_WRAPPERS,
  USDT0_MAX_FEE_LEGS,
  USDT0_OFT,
  USDT0_SAC,
  XLM_SAC_MAINNET,
} from '@/constants/usdt0';
import { evmAddressToBytes32 } from '@/lib/usdt0';
import { CCTP_BURN_STEP, CCTP_FINALITIES, CCTP_ROUTER, CCTP_TOKEN_MESSENGER_MINTER, USDC_SAC_MAINNET } from '@/constants/cctp';

/* Re-exported so the guard stays the one import a signing flow needs; the values
   themselves live in constants/, per the rule in CLAUDE.md. */
export { CRITICAL_OPS, CLOCK_SKEW_S, MAX_FEE_STROOPS, MAX_OPS, MAX_VALIDITY_S };
export type { SignIntent };


/**
 * A refusal. `message` is already resolved for the active language, so any caller
 * that only knows how to show `e.message` keeps working; `key` and `params` are kept
 * alongside it for a caller that wants to re-render on a language change, and because
 * a `guard.*` key is what a developer greps for when a refusal reaches them.
 */
export class TxGuardError extends Error {
  readonly review: TxReview | null;
  readonly key: string;
  readonly params: Record<string, string | number> | undefined;
  constructor(
    key: string,
    params?: Record<string, string | number>,
    review: TxReview | null = null,
  ) {
    super(tNow(key, params && shownParams(params)));
    this.name = 'TxGuardError';
    this.review = review;
    this.key = key;
    this.params = params;
  }
}

/** The params that carry an amount. Presentation only: no check reads a message. */
const AMOUNT_PARAMS: ReadonlySet<string> = new Set(['amount', 'fee', 'max', 'min', 'floor']);

/** A decoded amount as a person reads it: the wallet's language, every digit kept (lib/numberFormat.ts). */
function shownAmount(v: string): string {
  return numberFormat(savedLang()).decimal(v);
}

/** A refusal's params as its message shows them; `params` itself keeps the plain decimals. */
function shownParams(params: Record<string, string | number>): Record<string, string | number> {
  return Object.fromEntries(
    Object.entries(params).map(([k, v]) => [k, AMOUNT_PARAMS.has(k) ? shownAmount(String(v)) : v]),
  );
}

/**
 * One amount an operation moves, decoded from the envelope.
 * `asset` is null when the operation names an amount but not the asset it is
 * denominated in — pool shares, and the two sides of a pool deposit, which are
 * identified by the pool id rather than by a (code, issuer) pair.
 */
export interface OpValue {
  amount: string;
  asset: AssetRef | null;
}

/**
 * The decoded account-control fields of one operation — `setOptions` and the sponsorship
 * pair — kept as typed values rather than only as rendered rows.
 *
 * They exist because the `recovery` intent has to check them, and a check may never read
 * `rows`: those are Spanish labels and formatted strings, one translation away from
 * silently passing. Null everywhere the envelope sets nothing, which is what lets the
 * template below say "and nothing else" about an operation.
 */
export interface ControlReview {
  /** What sort of signer, when the op sets one. Only `ed25519` is ever acceptable here. */
  signerKind: 'ed25519' | 'sha256Hash' | 'preAuthTx' | 'ed25519SignedPayload' | 'unknown' | null;
  signerKey: string | null;
  signerWeight: number | null;
  masterWeight: number | null;
  lowThreshold: number | null;
  medThreshold: number | null;
  highThreshold: number | null;
  homeDomain: string | null;
  setFlags: number | null;
  clearFlags: number | null;
  inflationDest: string | null;
  /** `beginSponsoringFutureReserves`: whose reserve someone else is paying for. */
  sponsoredId: string | null;
}

/** One operation, flattened for both checking and rendering. */
export interface OpReview {
  type: string;
  /** Explicit op source, when it differs from the transaction source. */
  source: string | null;
  /** Counterparty account, when the operation has one. */
  destination: string | null;
  /** True when this operation takes value out of the account. */
  movesValue: boolean;
  /**
   * The upper bound on what leaves, per asset, decoded from the SDK. Empty on a
   * `movesValue` operation means the guard could not quantify it — which is a
   * refusal, not an exemption.
   */
  sends: OpValue[];
  /** The floor on what comes back, when the operation guarantees one. */
  receives: OpValue[];
  /** The trustline a `changeTrust` touches: an asset, or null for pool shares. */
  line: AssetRef | null;
  /** True when `changeTrust` opens a liquidity-pool share trustline. */
  linePoolShare: boolean;
  /** True when `changeTrust` sets a limit of 0, i.e. removes the trustline. */
  lineRemoves: boolean;
  /** The pool a liquidity operation acts on, when it names one. */
  poolId: string | null;
  /** Decoded `setOptions` / sponsorship fields, or null for every other operation. */
  control: ControlReview | null;
  /** Human rows for the approval UI, already formatted. NEVER read by a check. */
  rows: { label: string; value: string }[];
  /** True when this op belongs to CRITICAL_OPS. */
  critical: boolean;
}

export interface TxReview {
  source: string;
  /** Total envelope fee in stroops. */
  fee: string;
  feeXlm: string;
  sequence: string;
  memo: string;
  memoType: string;
  /** Validity window as unix seconds, null when the envelope sets none. */
  minTime: string | null;
  maxTime: string | null;
  operations: OpReview[];
  signatures: number;
  /**
   * The last four bytes of each signer's public key, as hex — what a `DecoratedSignature`
   * carries instead of the key itself. Enough to say WHOSE a signature is: the `recovery`
   * template allows exactly one, the sponsor's, and a count alone could not tell that from
   * a stranger's.
   */
  signatureHints: string[];
  /** Set when the envelope is a fee-bump wrapper; the ops come from the inner tx. */
  feeBumpSource: string | null;
  /** True when any operation is in CRITICAL_OPS. */
  hasCritical: boolean;
  /** The network the signature will be valid on — always the wallet's own. */
  networkLabel: string;
}

/* ------------------------------- formatting ------------------------------- */

const short = (s: string, n = 6) => (s && s.length > n * 2 + 1 ? `${s.slice(0, n)}…${s.slice(-n)}` : s || '—');

/**
 * The signer hint a `DecoratedSignature` carries, as hex — the last four bytes of the
 * signing key. It identifies WHOSE a signature is without the key being in the envelope,
 * which is exactly what the recovery template needs to say "the sponsor's, and no other".
 */
function hintOf(sig: unknown): string {
  // stellar-sdk 17 made XDR fields readonly properties holding a BytesValue (`.value` is
  // the raw bytes); older releases exposed them as accessor methods returning the bytes.
  const field = (sig as { hint?: unknown } | null)?.hint;
  const raw = typeof field === 'function' ? (field as () => unknown).call(sig) : field;
  const hint = raw && typeof raw === 'object' && 'value' in raw ? (raw as { value: unknown }).value : raw;
  if (!hint) return '';
  try {
    return Array.from(hint as Uint8Array, (b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return '';
  }
}

/** The same hint for a public key we hold: its last four bytes, decoded from the strkey. */
export function signatureHintOf(publicKey: string): string {
  try {
    const raw = Keypair.fromPublicKey(publicKey).rawPublicKey();
    return Array.from(raw.subarray(raw.length - 4), (b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return '';
  }
}

/**
 * `Asset` -> `AssetRef`, or null when the value is not a classic asset (a
 * liquidity-pool share, or something the SDK reshaped between versions).
 */
function assetRefOf(asset: unknown): AssetRef | null {
  if (!asset || typeof asset !== 'object') return null;
  const a = asset as { getCode?: () => string; getIssuer?: () => string; code?: string; issuer?: string };
  let code = '';
  let issuer = '';
  try {
    code = (typeof a.getCode === 'function' ? a.getCode() : a.code) ?? '';
    issuer = (typeof a.getIssuer === 'function' ? a.getIssuer() : a.issuer) ?? '';
  } catch {
    return null; // pool-share assets throw on the classic accessors
  }
  if (!code) return null;
  return { code, issuer: issuer || null };
}

/** True for a liquidity-pool share asset, which has no (code, issuer) identity. */
function isPoolShare(asset: unknown): boolean {
  if (!asset || typeof asset !== 'object') return false;
  const a = asset as { getLiquidityPoolParameters?: unknown; getLiquidityPoolId?: unknown };
  return typeof a.getLiquidityPoolParameters === 'function' || typeof a.getLiquidityPoolId === 'function';
}

/** `AssetRef` -> "XLM" or "USDC (GA1B…X9)". */
function refLabel(ref: AssetRef | null): string {
  if (!ref) return '—';
  return ref.issuer ? `${ref.code} (${shortIssuer(ref.issuer)})` : ref.code;
}

/** Display label for anything the SDK hands us as an asset. */
function assetLabel(asset: unknown): string {
  if (isPoolShare(asset)) return tNow('guard.val.poolShares');
  return refLabel(assetRefOf(asset));
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v ? v : null;
}

/** A decoded amount for a row (`str`'s reading), shown in the wallet's language. */
function amountStr(v: unknown): string | null {
  const s = str(v);
  return s === null ? null : shownAmount(s);
}

/**
 * A contract address as the user can check it: the `C…` strkey.
 *
 * `String(scAddress)` is NOT that. The SDK hands over an `xdr.ScAddress` union whose
 * `toString()` is the one it inherits from Object, so every external contract call
 * rendered its identity as the literal text `[object Object]` — in the single row a
 * user has to tell "the pool you meant to use" from "the drainer that asked". The row
 * was there, the check was not: nothing in the suite asserted the VALUE of a row the
 * approval window is built around.
 *
 * Read through `Address`, which decodes both halves of the union (a contract and an
 * account address can both appear in that position), and fall back to nothing rather
 * than to a placeholder: a row that cannot name the contract is worse than the
 * `sorobanOpaque` line, which at least says so.
 */
function contractIdOf(addr: unknown): string | null {
  if (typeof addr === 'string') return addr || null;
  if (!addr) return null;
  try {
    return Address.fromScAddress(addr as Parameters<typeof Address.fromScAddress>[0]).toString() || null;
  } catch {
    return null;
  }
}

/** `hostFunctionTypeInvokeContract` -> `invokeContract`; null when unreadable. */
function hostFunctionKind(fn: unknown): string | null {
  try {
    // stellar-sdk 17 carries the discriminant as a plain `type` string; older releases
    // exposed it through a `switch()` accessor returning the enum member.
    const f = fn as { type?: unknown; switch?: () => { name?: unknown } } | undefined;
    const name = typeof f?.type === 'string' ? f.type : f?.switch?.()?.name;
    if (typeof name !== 'string' || !name) return null;
    const bare = name.replace(/^hostFunctionType/, '');
    return bare ? bare.charAt(0).toLowerCase() + bare.slice(1) : null;
  } catch {
    return null;
  }
}

/**
 * Best-effort Soroban summary: which host function, plus the contract id and function
 * name when it is a contract call.
 *
 * The KIND is worth a row of its own because three of the four are not calls at all —
 * uploading WASM and creating a contract reach the same operation type, and rendering
 * them under a `sorobanOpaque` line that says "call" describes the wrong thing.
 */
function sorobanRows(o: Record<string, unknown>): { label: string; value: string }[] {
  const rows: { label: string; value: string }[] = [];
  const fn = o.func;
  const kind = hostFunctionKind(fn);
  if (kind) rows.push({ label: tNow('guard.row.hostFunction'), value: kind });
  try {
    // Accessor methods up to stellar-sdk 16, readonly properties from 17 on.
    const read = (host: unknown, key: string): unknown => {
      const v = (host as Record<string, unknown> | null | undefined)?.[key];
      return typeof v === 'function' ? (v as () => unknown).call(host) : v;
    };
    const call = read(fn, 'invokeContract');
    if (call) {
      const name = read(call, 'functionName');
      const id = contractIdOf(read(call, 'contractAddress'));
      const bytes = name && typeof name === 'object' && 'bytes' in name ? (name as { bytes: unknown }).bytes : name;
      const fname = bytes instanceof Uint8Array ? new TextDecoder().decode(bytes) : String(bytes ?? '');
      if (id) rows.push({ label: tNow('guard.row.contract'), value: short(id, 8) });
      if (fname) rows.push({ label: tNow('guard.row.function'), value: fname });
    }
  } catch {
    /* the host-function union reshapes between SDK minors; a missing row is fine */
  }
  return rows;
}

/**
 * Flatten one operation. The SDK types the operation union very loosely across
 * versions, so fields are read defensively rather than via a per-type narrowing
 * that would break on the next minor.
 */
function reviewOp(raw: unknown): OpReview {
  const o = (raw ?? {}) as Record<string, unknown>;
  const type = String(o.type ?? 'unknown');
  const rows: { label: string; value: string }[] = [];
  const push = (label: string, value: string | null | undefined) => {
    if (value != null && value !== '') rows.push({ label, value });
  };

  let movesValue = false;
  const sends: OpValue[] = [];
  const receives: OpValue[] = [];
  let line: AssetRef | null = null;
  let linePoolShare = false;
  let lineRemoves = false;
  const poolId = str(o.liquidityPoolId);

  /** Record a decoded amount, dropping the entry when the amount is unreadable. */
  const moves = (list: OpValue[], amount: unknown, asset: AssetRef | null) => {
    const a = str(amount);
    if (a) list.push({ amount: a, asset });
  };

  switch (type) {
    case 'payment':
      movesValue = true;
      moves(sends, o.amount, assetRefOf(o.asset));
      push(tNow('guard.row.destination'), str(o.destination));
      push(tNow('guard.row.amount'), `${amountStr(o.amount) ?? ''} ${assetLabel(o.asset)}`.trim());
      break;
    case 'createAccount':
      movesValue = true;
      moves(sends, o.startingBalance, { code: 'XLM', issuer: null });
      push(tNow('guard.row.newAccount'), str(o.destination));
      push(tNow('guard.row.startingBalance'), `${amountStr(o.startingBalance) ?? ''} XLM`);
      break;
    case 'pathPaymentStrictSend':
      movesValue = true;
      moves(sends, o.sendAmount, assetRefOf(o.sendAsset));
      moves(receives, o.destMin, assetRefOf(o.destAsset));
      push(tNow('guard.row.destination'), str(o.destination));
      push(tNow('guard.row.youSend'), `${amountStr(o.sendAmount) ?? ''} ${assetLabel(o.sendAsset)}`.trim());
      push(tNow('guard.row.receivesMin'), `${amountStr(o.destMin) ?? ''} ${assetLabel(o.destAsset)}`.trim());
      break;
    case 'pathPaymentStrictReceive':
      movesValue = true;
      moves(sends, o.sendMax, assetRefOf(o.sendAsset));
      moves(receives, o.destAmount, assetRefOf(o.destAsset));
      push(tNow('guard.row.destination'), str(o.destination));
      push(tNow('guard.row.youSendMax'), `${amountStr(o.sendMax) ?? ''} ${assetLabel(o.sendAsset)}`.trim());
      push(tNow('guard.row.receives'), `${amountStr(o.destAmount) ?? ''} ${assetLabel(o.destAsset)}`.trim());
      break;
    case 'changeTrust':
      line = assetRefOf(o.line);
      linePoolShare = isPoolShare(o.line);
      // The SDK pads the limit to 7 decimals, so "delete" arrives as "0.0000000".
      lineRemoves = toMinorUnitsBig(String(o.limit ?? ''), STELLAR_DECIMALS) === 0n;
      push(tNow('guard.row.asset'), assetLabel(o.line));
      push(tNow('guard.row.limit'), lineRemoves ? tNow('guard.val.removeTrustline') : amountStr(o.limit));
      break;
    case 'liquidityPoolDeposit':
      // The two sides are identified by the pool id, not by a (code, issuer) pair.
      movesValue = true;
      moves(sends, o.maxAmountA, null);
      moves(sends, o.maxAmountB, null);
      push(tNow('guard.row.pool'), short(String(o.liquidityPoolId ?? ''), 8));
      push(tNow('guard.row.maxA'), amountStr(o.maxAmountA));
      push(tNow('guard.row.maxB'), amountStr(o.maxAmountB));
      // The price band decides the execution; it used to be decoded by nobody.
      push(tNow('guard.row.minPrice'), priceLabel(o.minPrice));
      push(tNow('guard.row.maxPrice'), priceLabel(o.maxPrice));
      break;
    case 'liquidityPoolWithdraw':
      movesValue = true;
      moves(sends, o.amount, null); // pool shares leave the account
      moves(receives, o.minAmountA, null);
      moves(receives, o.minAmountB, null);
      push(tNow('guard.row.pool'), short(String(o.liquidityPoolId ?? ''), 8));
      push(tNow('guard.row.shares'), amountStr(o.amount));
      push(tNow('guard.row.minA'), amountStr(o.minAmountA));
      push(tNow('guard.row.minB'), amountStr(o.minAmountB));
      break;
    case 'createClaimableBalance':
      movesValue = true;
      moves(sends, o.amount, assetRefOf(o.asset));
      push(tNow('guard.row.lockedAmount'), `${amountStr(o.amount) ?? ''} ${assetLabel(o.asset)}`.trim());
      push(tNow('guard.row.claimants'), claimantsLabel(o.claimants));
      break;
    case 'claimClaimableBalance':
      push(tNow('guard.row.claimedBalance'), short(String(o.balanceId ?? ''), 8));
      break;
    case 'bumpSequence':
      push(tNow('guard.row.newSequence'), String(o.bumpTo ?? ''));
      break;
    case 'accountMerge':
      movesValue = true; // the entire balance, unquantifiable from the envelope
      push(tNow('guard.row.mergeInto'), str(o.destination));
      break;
    case 'setOptions': {
      const signer = o.signer as { ed25519PublicKey?: string; weight?: number } | undefined;
      if (signer?.ed25519PublicKey) push(tNow('guard.row.addsSigner'), tNow('guard.val.signerWeight', { key: signer.ed25519PublicKey, weight: String(signer.weight ?? '?') }));
      if (o.masterWeight != null) push(tNow('guard.row.masterWeight'), String(o.masterWeight));
      if (o.lowThreshold != null) push(tNow('guard.row.lowThreshold'), String(o.lowThreshold));
      if (o.medThreshold != null) push(tNow('guard.row.medThreshold'), String(o.medThreshold));
      if (o.highThreshold != null) push(tNow('guard.row.highThreshold'), String(o.highThreshold));
      // `push` drops an empty value, and clearing the home domain is exactly an empty
      // one — so the operation that wipes an account's stellar.toml, federation and anchor
      // discovery used to render with no row naming it at all.
      if (typeof o.homeDomain === 'string') {
        push(tNow('guard.row.homeDomain'), o.homeDomain === '' ? tNow('guard.val.cleared') : o.homeDomain);
      }
      break;
    }
    case 'manageSellOffer':
    case 'manageBuyOffer':
    case 'createPassiveSellOffer':
      // An offer's cost is a price ratio, not a settled amount: what actually leaves
      // depends on the book at execution time. Marked as moving value with nothing
      // quantified, so any flow that reaches one refuses it.
      movesValue = true;
      push(tNow('guard.row.selling'), assetLabel(o.selling));
      push(tNow('guard.row.buying'), assetLabel(o.buying));
      push(tNow('guard.row.quantity'), amountStr(o.amount) ?? amountStr(o.buyAmount));
      push(tNow('guard.row.price'), amountStr(o.price));
      break;
    case 'manageData':
      push(tNow('guard.row.dataName'), str(o.name));
      push(tNow('guard.row.dataValue'), o.value == null ? tNow('guard.val.deleteEntry') : tNow('guard.val.binary'));
      break;
    case 'invokeHostFunction': {
      movesValue = true; // may transfer through an asset's SAC; not decodable here
      const soroban = sorobanRows(o);
      if (soroban.length) rows.push(...soroban);
      else push(tNow('guard.row.contract'), tNow('guard.val.sorobanOpaque'));
      break;
    }
    default:
      // Fail OPEN was the old behaviour here: an operation type this switch does not
      // know left `movesValue = false`, so every downstream check treated it as
      // harmless. An operation the wallet cannot read is the one most likely to be
      // doing something it should not.
      movesValue = true;
      push(tNow('guard.row.operation'), tNow('guard.val.unreadableOp'));
      break;
  }

  return {
    type,
    source: str(o.source),
    destination: str(o.destination),
    movesValue,
    sends,
    receives,
    line,
    linePoolShare,
    lineRemoves,
    poolId,
    control: controlOf(type, o),
    rows,
    critical: CRITICAL_OPS.includes(type),
  };
}

/** A number the envelope actually set, or null. `0` is a value here, not an absence. */
function numOr(v: unknown): number | null {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * The account-control fields of an operation, decoded.
 *
 * `signerKind` names the instrument rather than assuming it: a `sha256Hash` or
 * `preAuthTx` signer is a standing authorisation that no flow of this wallet's ever
 * needs, and reading only `ed25519PublicKey` would have left one of those as a signer
 * with no key and no weight — an operation the template below would have seen as empty.
 */
function controlOf(type: string, o: Record<string, unknown>): ControlReview | null {
  if (type === 'beginSponsoringFutureReserves') {
    return { ...EMPTY_CONTROL, sponsoredId: str(o.sponsoredId) };
  }
  if (type !== 'setOptions') return null;

  const signer = (o.signer ?? null) as Record<string, unknown> | null;
  let signerKind: ControlReview['signerKind'] = null;
  let signerKey: string | null = null;
  if (signer) {
    if (typeof signer.ed25519PublicKey === 'string') {
      signerKind = 'ed25519';
      signerKey = signer.ed25519PublicKey;
    } else if (signer.sha256Hash != null) signerKind = 'sha256Hash';
    else if (signer.preAuthTx != null) signerKind = 'preAuthTx';
    else if (signer.ed25519SignedPayload != null) signerKind = 'ed25519SignedPayload';
    else signerKind = 'unknown';
  }
  return {
    signerKind,
    signerKey,
    signerWeight: signer ? numOr(signer.weight) : null,
    masterWeight: numOr(o.masterWeight),
    lowThreshold: numOr(o.lowThreshold),
    medThreshold: numOr(o.medThreshold),
    highThreshold: numOr(o.highThreshold),
    // `typeof`, NOT `str()`: the empty string is a VALUE here — `setOptions` with
    // `homeDomain: ''` CLEARS the account's home domain, and `str('')` returns null, so the
    // template's "and nothing else is set" check read a real change as an absent field.
    // The one option that can be set without being truthy is the one that would have got
    // through.
    homeDomain: typeof o.homeDomain === 'string' ? o.homeDomain : null,
    setFlags: numOr(o.setFlags),
    clearFlags: numOr(o.clearFlags),
    inflationDest: str(o.inflationDest),
    sponsoredId: null,
  };
}

const EMPTY_CONTROL: ControlReview = {
  signerKind: null,
  signerKey: null,
  signerWeight: null,
  masterWeight: null,
  lowThreshold: null,
  medThreshold: null,
  highThreshold: null,
  homeDomain: null,
  setFlags: null,
  clearFlags: null,
  inflationDest: null,
  sponsoredId: null,
};

/** Stellar prices arrive as a string or as an `{n, d}` rational. */
function priceLabel(v: unknown): string | null {
  if (v == null) return null;
  if (typeof v === 'string' || typeof v === 'number') return shownAmount(String(v));
  const r = v as { n?: unknown; d?: unknown };
  return r.n != null && r.d != null ? `${String(r.n)}/${String(r.d)}` : null;
}

/** "GABC…XYZ +2" — enough to see the money is going somewhere else. */
function claimantsLabel(v: unknown): string | null {
  if (!Array.isArray(v) || !v.length) return null;
  const first = (v[0] as { destination?: unknown })?.destination;
  const head = typeof first === 'string' ? short(first) : '—';
  return v.length > 1 ? `${head} +${v.length - 1}` : head;
}

function memoOf(tx: Transaction): { memo: string; memoType: string } {
  const m = (tx as unknown as { memo?: { type?: string; value?: unknown } }).memo;
  if (!m || m.value == null) return { memo: '', memoType: 'none' };
  const type = String(m.type ?? 'text');
  try {
    // A text memo's words; MEMO_HASH / MEMO_RETURN's raw bytes as hex, not mojibake.
    return { memo: memoForDisplay(m), memoType: type };
  } catch {
    return { memo: '', memoType: type };
  }
}

/** The envelope's validity window, as unix-second strings. */
function timeBoundsOf(tx: Transaction): { minTime: string | null; maxTime: string | null } {
  const tb = (tx as unknown as { timeBounds?: { minTime?: unknown; maxTime?: unknown } | null }).timeBounds;
  const read = (v: unknown): string | null => {
    if (v == null) return null;
    const s = String(v);
    // The SDK writes an unset bound as "0"; that is "no bound", not "epoch".
    return /^\d+$/.test(s) && s !== '0' ? s : null;
  };
  return { minTime: read(tb?.minTime), maxTime: read(tb?.maxTime) };
}

/* --------------------------------- review -------------------------------- */

/**
 * Decode `xdr` against the wallet's own network and flatten it for display.
 * Throws only when the envelope cannot be parsed at all.
 */
export function reviewTx(cfg: NetConfig, xdr: string): TxReview {
  let parsed: Transaction | FeeBumpTransaction;
  try {
    parsed = TransactionBuilder.fromXDR(xdr.trim(), cfg.passphrase);
  } catch {
    throw new TxGuardError('guard.undecodable');
  }

  let feeBumpSource: string | null = null;
  let tx: Transaction;
  let fee: string;
  if (parsed instanceof FeeBumpTransaction) {
    feeBumpSource = parsed.feeSource;
    tx = parsed.innerTransaction;
    fee = String(parsed.fee ?? '0');
  } else {
    tx = parsed;
    fee = String(parsed.fee ?? '0');
  }

  const rawOps = (tx as unknown as { operations?: unknown[] }).operations;
  const operations = (Array.isArray(rawOps) ? rawOps : []).map(reviewOp);
  const { memo, memoType } = memoOf(tx);
  const { minTime, maxTime } = timeBoundsOf(tx);
  const feeNum = Number(fee);

  return {
    source: tx.source ?? '',
    fee,
    feeXlm: Number.isFinite(feeNum) ? (feeNum / 1e7).toFixed(7).replace(/\.?0+$/, '') : fee,
    sequence: String((tx as unknown as { sequence?: unknown }).sequence ?? ''),
    memo,
    memoType,
    minTime,
    maxTime,
    operations,
    signatures: Array.isArray(tx.signatures) ? tx.signatures.length : 0,
    signatureHints: Array.isArray(tx.signatures) ? tx.signatures.map(hintOf) : [],
    feeBumpSource,
    hasCritical: operations.some((o) => o.critical),
    networkLabel: cfg.label,
  };
}

/* --------------------------------- assert -------------------------------- */

/**
 * The asset a confirmed bound is denominated in.
 *
 * `issuer` is deliberately three-valued. `undefined` means the flow cannot know the
 * issuer — the off-ramp gateway picks its own stablecoin — so only the code is
 * matched; `null` means the native asset; a string must match exactly. What is gone
 * is the old prefix match on a bare code, where `USD` validated against `USDC` and
 * any impostor issuer of a real code passed as the genuine one.
 */
export interface AssetBound {
  code: string;
  issuer?: string | null;
}

/**
 * The commission line the quote card showed: how much leaves, in what, and to whom.
 *
 * It exists because the gateway charges its swap fee as a SEPARATE `payment` to its
 * own wallet rather than folding it into the path payment. `maxSend` alone cannot
 * police that: it caps the total leaving, so a gateway could route the user's whole
 * typed amount to itself, declare a `destMin` it never has to honour, and pass. This
 * caps the slice that may go to a third party.
 *
 * Every field comes from the QUOTE THE USER SAW — `fee.amount`, `fee.asset`,
 * `fee.wallet` on the rendered card — never from the response that carried the XDR.
 */
export interface CommissionBound {
  amount: string;
  asset: AssetBound;
  /** The account the fee may be paid to. The only non-signer destination a swap may have. */
  wallet: string;
}

/**
 * Where value is allowed to land.
 *   'self'         every operation with a destination must target the signer. Swaps
 *                  and liquidity settle back into the same account, so this is the
 *                  right answer for all of them.
 *   'counterparty' exactly one distinct third-party destination is tolerated, for a
 *                  flow that genuinely pays out to an address it cannot know in
 *                  advance (the off-ramp). The amount bound is what limits it.
 *   string[]       the destinations the user actually confirmed.
 */
export type DestinationPolicy = 'self' | 'counterparty' | readonly string[];

/** One side of a pool deposit: the asset confirmed, and the ceiling for that side. */
export interface PoolSide {
  asset: AssetBound;
  /** The maximum of `asset` the user agreed to put in. */
  max: string;
}

/**
 * The pool a deposit is allowed to touch, worked out from the two assets the user
 * confirmed — and never read out of the envelope.
 *
 * A constant-product pool id is a hash of its (assetA, assetB, fee) in CAP-38's
 * canonical order, so the wallet can compute the id of the only pool those two assets
 * can form. That is strictly stronger than asking the caller for a pool id, which for
 * a deposit it does not have: the user picks two assets, not a pool.
 *
 * The canonical order is also what makes the per-side ceilings meaningful. A deposit
 * decodes its two amounts in the pool's A/B order with no asset attached, so returning
 * the ceilings in that same order is what lets each side be bound to its own — instead
 * of the two being interchangeable.
 *
 * Returns null when the pair cannot form a pool at all (the same asset twice, an
 * unparseable issuer). The caller refuses on null; "could not determine" is never
 * "no limit".
 */
function poolPlan(sides: readonly [PoolSide, PoolSide]): { id: string; ceilings: readonly [string, string] } | null {
  try {
    const asset = (b: AssetBound) => (b.issuer ? new Asset(b.code, b.issuer) : Asset.native());
    const first = asset(sides[0].asset);
    const second = asset(sides[1].asset);
    const inOrder = Asset.compare(first, second) <= 0;
    const [a, b] = inOrder ? [sides[0], sides[1]] : [sides[1], sides[0]];
    const pool = new LiquidityPoolAsset(asset(a.asset), asset(b.asset), LiquidityPoolFeeV18);
    const id = Buffer.from(getLiquidityPoolId('constant_product', pool.getLiquidityPoolParameters())).toString('hex');
    return { id, ceilings: [a.max, b.max] };
  } catch {
    return null;
  }
}

/** An amount the user confirmed, with the asset it is denominated in. */
export interface AmountBound {
  amount: string;
  asset: AssetBound;
}

interface GuardBase {
  /** The account that is about to sign. Every op must act on it and nothing else. */
  signer: string;
  /**
   * Required, with no default: the critical hole this guard shipped with was that
   * nothing ever read `op.destination`, so a swap could send the exact quoted amount
   * to an attacker and pass every other check. A new flow has to state its policy.
   */
  destinations: DestinationPolicy;
  /**
   * Extra assets this flow may open a trustline for, beyond the ones named by
   * `maxSend` / `minReceive`.
   */
  trustlines?: readonly AssetBound[];
  /** Unix seconds; injectable so the validity-window checks are testable. */
  now?: number;
}

/**
 * What each flow must state before the guard will let it sign.
 *
 * **A discriminated union, not an object of optionals.** With `maxSend` optional, the
 * guard was only ever as strict as its weakest caller — and of the four real callers,
 * two (liquidity) passed no bound at all and one (off-ramp) chose `undefined` when
 * the quote field was missing, which is the "could not determine means no limit"
 * failure the module header says is impossible. Now the ceilings are part of the
 * intent's type: a liquidity withdrawal with no bounds does not compile.
 *
 * Every amount here must come from what the USER saw and confirmed — the typed
 * amount, the quote the screen rendered — never from the same response that carried
 * the XDR. Bounding a gateway's envelope with the gateway's own numbers checks
 * nothing at all.
 */
export type GuardOptions =
  | (GuardBase & {
      intent: 'swap';
      /** What the user typed. Enforced against the TOTAL leaving, not per operation. */
      maxSend: AmountBound;
      /** The "minimum received" the quote screen showed. */
      minReceive: AmountBound;
      /**
       * The commission the quote declared, or `null` when it declared none.
       *
       * REQUIRED, not optional, and `null` is a statement rather than an omission —
       * the same reason `maxSend` is not optional. `payment` is in `ALLOWED_OPS.swap`
       * so that the gateway can take its fee; a caller that could simply leave this
       * off would be a caller that allows a third-party payment with no ceiling on it.
       * Passing `null` says "this quote charges nothing", and the guard then refuses
       * every non-self destination.
       */
      commission: CommissionBound | null;
    })
  | (GuardBase & {
      intent: 'offramp';
      maxSend: AmountBound;
    })
  | (GuardBase & {
      intent: 'wc-pay';
      /**
       * The amount of the way to pay the person chose, in its asset (`payStellarBound`): what the
       * payment screen showed before "Pay". Enforced against the TOTAL leaving, like the off-ramp.
       */
      maxSend: AmountBound;
    })
  | (GuardBase & {
      intent: 'lp-deposit';
      /**
       * The two sides the user confirmed: each asset paired with the ceiling shown
       * under its own field.
       *
       * The pool is NOT a parameter — it is derived from these two assets, so the
       * envelope cannot name a different one. This arm used to carry a bare
       * `poolAmounts: string[]` and no pool at all, which left two holes at once:
       * `expectedPool` was only ever set for `lp-withdraw`, so the "acts on the pool
       * you chose" check never ran on a deposit; and because pool amounts decode with
       * no asset attached, the ceilings were matched as an order-independent multiset.
       * Confirm 1000 XLM / 100 USDC and a hostile gateway returns a deposit of 100 and
       * 1000 with the sides swapped, into a pool of its own: each amount finds a
       * ceiling that covers it, `destinations: 'self'` says nothing because the
       * operation has no destination, and a 10x overspend passes green.
       */
      poolSides: readonly [PoolSide, PoolSide];
    })
  | (GuardBase & {
      intent: 'lp-withdraw';
      /** The pool the user chose. The envelope must act on that one. */
      poolId: string;
      poolAmounts: readonly string[];
    })
  | (GuardBase & {
      intent: 'trustline';
      /**
       * The assets this envelope may open a trustline for — REQUIRED here, unlike the
       * optional `trustlines` on the base, and that difference is the whole arm.
       *
       * The flow that uses this asks the gateway which issuer its onramp pays out in,
       * precisely because the wallet does not know. So the bound cannot come from
       * before the call; it comes from what the user was SHOWN after it. The store
       * decodes the returned envelope with `reviewTx`, puts the decoded `(code,
       * issuer)` in front of the user, and passes back exactly what they confirmed.
       *
       * Naming it separately rather than reusing the optional base field is what makes
       * that non-optional: `trustlines?: []` on the base would let a future caller sign
       * a gateway-chosen trustline having confirmed nothing, which is the shape of every
       * hole this union was introduced to close.
       */
      confirmed: readonly AssetBound[];
    })
  | (GuardBase & {
      intent: 'recovery';
      /**
       * The two recovery servers' signers, exactly as each server reported them at
       * registration and exactly as the screen showed them.
       *
       * This arm carries no amounts because nothing here moves value — and that is the
       * reason it needs a TEMPLATE rather than bounds. `setOptions` is the operation that
       * hands over an account, so the question is never "how much" but "precisely which
       * keys, at precisely which weights, and nothing else in the envelope".
       */
      signers: readonly [string, string];
      /**
       * The key this device signs with. Equal to `signer` on an account that was never
       * recovered, and then the template requires `masterWeight` at the device's weight.
       * Anything else means the account was recovered: its master is the key on the lost
       * device and sits at 0, so the template requires `masterWeight` to be ABSENT — an
       * envelope that raised it would hand the account back to whoever holds that device.
       * The caller establishes from the ledger that this key holds the device weight
       * (`isDeviceKey`); the envelope cannot say so about itself.
       */
      deviceKey: string;
      /**
       * Whether someone else is paying the signers' reserve.
       *
       * A BOOLEAN, and deliberately not the sponsor's address. It was an address, taken
       * from the same response that carried the envelope — so `begin.source === opts.sponsor`
       * compared the operator's claim against the operator's claim and could not fail. A
       * bound that comes from the counterparty is not a bound, and the test that asserted
       * "a sponsorship from an account the user never saw is refused" was asserting a
       * property that did not hold.
       *
       * What the caller genuinely knows is which PATH the person chose, and that is what
       * this says. Who the payer is comes out of the envelope, and the guard checks the
       * two things about them it can check without being told: that the reserve being paid
       * for is ours, and that the account named as payer is the one that actually signed.
       */
      sponsored: boolean;
    })
  | (GuardBase & {
      intent: 'usdt0';
      /**
       * The USDT0 the user typed. Caps EVERYTHING that leaves in USDT0 — what the OFT burns
       * plus every commission paid on the way — as one total.
       */
      maxSend: string;
      /** What the quote said arrives. The envelope's on-chain floor may not undercut it. */
      minReceive: string;
      /** The ceiling the quote showed for the bridge's XLM fee (`nativeFeeLimit`). */
      maxNativeFee: string;
      /**
       * The commission the quote declared, in USDT0: `'0'` when it charges none, and then a
       * transfer through the fee wrapper is refused outright. Required for the reason the
       * swap's `commission` is: an omitted bound would be a third-party payment with no cap.
       */
      maxCommission: string;
      /** The destination's endpoint id, from the route the user picked — never from the reply. */
      dstEid: number;
      /**
       * The only place the USDT may arrive: this wallet's own EVM address there, or, for the USDT0
       * relay (lib/usdt0Relay.ts), the deposit address of the cross-chain swap the wallet opened for
       * its last leg after checking that swap pays OUR address. Never the reply that carried the XDR.
       */
      recipient: string;
    })
  | (GuardBase & {
      intent: 'cctp';
      /** The USDC the user typed. Caps what is burned plus the commission, as one total. */
      maxSend: string;
      /**
       * The commission the quote declared, in USDC: `'0'` when it charges none, and then any
       * payment beside the burn is refused outright.
       */
      maxCommission: string;
      /** The fee ceiling the quote showed, in USDC: the burn may offer the protocol no more. */
      maxFee: string;
      /** What the quote said arrives at worst. The burn less its fee ceiling may not undercut it. */
      minReceive: string;
      /** The destination's domain, from the pinned route the user picked — never from the reply. */
      domain: number;
      /**
       * Where the protocol mints, as the 32 bytes the burn names: this wallet's own address on the
       * destination (its USDC token account on Solana), computed by the wallet (`lib/cctp.ts`).
       */
      mintRecipient: Uint8Array;
      /** The hook the burn must carry, computed by the wallet: the forwarding request, nothing more. */
      hook: Uint8Array;
    });

/** Does a decoded asset satisfy a confirmed bound? Never a prefix match. */
function assetMatches(ref: AssetRef | null, bound: AssetBound): boolean {
  if (!ref) return false;
  if (ref.code !== bound.code) return false;
  if (bound.issuer === undefined) return true;
  return (ref.issuer ?? null) === (bound.issuer ?? null);
}

/** Stroops, or null when the decimal string is not one the wallet will act on. */
function stroops(amount: string): bigint | null {
  return toMinorUnitsBig(amount, STELLAR_DECIMALS);
}

/**
 * The SEP-30 setup transaction, checked as a template: the exact operations, in the exact
 * order, with the exact keys and weights the screen showed — and nothing else.
 *
 * ## Why a template and not bounds
 *
 * Every other intent asks "does this stay inside what the user confirmed", because every
 * other intent moves value and value has a size. This one moves nothing and hands over the
 * right to move everything. There is no ceiling that makes `setOptions` safe: a signer at
 * the wrong weight, an extra signer nobody mentioned, a `masterWeight` of 0 — each is a
 * complete takeover and each would sail past any bound. So the envelope is compared
 * against the one shape it is allowed to have.
 *
 * ## The shape
 *
 *     [beginSponsoringFutureReserves]   (only when the operator pays, sourced by IT)
 *      setOptions  signer A, weight 5
 *      setOptions  signer B, weight 5
 *     [endSponsoringFutureReserves]     (only when sponsored, sourced by us)
 *      setOptions  masterWeight 10, low/med/high 10
 *
 * On a RECOVERED account the last operation carries no `masterWeight` at all — see
 * `deviceKey` on the intent.
 *
 * The two signers must be the two the servers reported, each exactly once, and no
 * operation may carry any other option — no home domain, no flags, no inflation
 * destination, no second signer riding along with the thresholds.
 *
 * The weights are the wallet's own constants, never the servers' claim about themselves:
 * a server that could name its own weight could name one that makes it sufficient alone,
 * which is the single thing two servers exist to prevent.
 */
function assertRecoveryTemplate(
  review: TxReview,
  opts: Extract<GuardOptions, { intent: 'recovery' }>,
  fail: (key: string, params?: Record<string, string | number>) => never,
): void {
  const [first, second] = opts.signers;
  // Caller mistakes, refused by name so they do not surface as a confusing envelope
  // complaint. Two identical signers would be one server holding both shares.
  if (first === second) fail('guard.recoverySameSigner');
  if (first === opts.signer || second === opts.signer) fail('guard.recoverySelfSigner');
  if (first === opts.deviceKey || second === opts.deviceKey) fail('guard.recoverySelfSigner');

  const ops = review.operations;
  const expected = opts.sponsored ? 5 : 3;
  if (ops.length !== expected) {
    fail('guard.recoveryOps', { count: ops.length, expected });
  }
  // Nothing beyond the sponsor's own signature may be on it yet. Ours is what this call
  // is deciding, and a third signature is a transaction somebody else has been preparing.
  if (review.signatures > (opts.sponsored ? 1 : 0)) {
    fail('guard.recoveryPresigned', { count: review.signatures });
  }
  // The allowlist first, so `ALLOWED_OPS.recovery` is load-bearing rather than a row
  // describing a check that happens elsewhere. The positional tests below are stricter and
  // would catch all of this too — but a list in a security file that nothing reads is the
  // exact thing the note on `send` in `constants/txGuard.ts` is about.
  for (const op of ops) {
    if (!ALLOWED_OPS.recovery.includes(op.type)) fail('guard.unexpectedOp', { op: op.type });
  }

  /** Every option this operation does NOT set. `null` is "absent", and 0 is a value. */
  const onlyField = (c: ControlReview, keep: keyof ControlReview): boolean =>
    (
      [
        'masterWeight',
        'lowThreshold',
        'medThreshold',
        'highThreshold',
        'homeDomain',
        'setFlags',
        'clearFlags',
        'inflationDest',
      ] as const
    ).every((k) => k === keep || c[k] === null);

  let i = 0;
  if (opts.sponsored) {
    const begin = ops[0];
    if (begin.type !== 'beginSponsoringFutureReserves') fail('guard.recoveryNoSponsorship');
    // Someone ELSE must be paying, and they must say who they are. The generic loop would
    // have refused a foreign op source outright, which is exactly why it does not run here.
    const payer = begin.source;
    if (!payer || payer === opts.signer) fail('guard.recoverySponsorSource', { source: short(payer ?? '') });
    // The reserve being paid for must be OURS — this is the check that is not
    // self-referential, because the account it compares against is the signing key this
    // device holds rather than anything the envelope supplied.
    if (begin.control?.sponsoredId !== opts.signer) {
      fail('guard.recoverySponsored', { account: short(begin.control?.sponsoredId ?? '') });
    }
    // And the payer named in the operation must be the one that actually signed. Two
    // different accounts there means an envelope built by one party and signed by another:
    // it cannot be submitted, and it is not the transaction it describes itself as.
    const hint = signatureHintOf(payer);
    if (review.signatures !== 1 || !hint || review.signatureHints[0] !== hint) {
      fail('guard.recoveryNotSponsorSignature', { source: short(payer) });
    }
    i = 1;
  }

  const seen = new Set<string>();
  for (let n = 0; n < 2; n += 1) {
    const op = ops[i + n];
    if (op.type !== 'setOptions') fail('guard.recoveryExpectedSigner', { op: op.type });
    if (op.source && op.source !== opts.signer) fail('guard.foreignOpSource', { source: short(op.source) });
    const c = op.control;
    if (!c) fail('guard.recoveryUndecoded');
    // A hash or pre-authorized-transaction signer is a standing authorisation of a
    // different kind entirely, and it carries no key to compare against anything.
    if (c.signerKind !== 'ed25519' || !c.signerKey) fail('guard.recoverySignerKind', { kind: c.signerKind ?? 'none' });
    if (c.signerKey !== first && c.signerKey !== second) {
      fail('guard.recoveryUnknownSigner', { key: short(c.signerKey) });
    }
    if (seen.has(c.signerKey)) fail('guard.recoveryDuplicateSigner', { key: short(c.signerKey) });
    seen.add(c.signerKey);
    if (c.signerWeight !== SERVER_WEIGHT) {
      fail('guard.recoverySignerWeight', { key: short(c.signerKey), weight: c.signerWeight ?? 0, expected: SERVER_WEIGHT });
    }
    if (!onlyField(c, 'masterWeight') || c.masterWeight !== null) fail('guard.recoveryExtraOption');
  }
  i += 2;

  if (opts.sponsored) {
    const end = ops[i];
    if (end.type !== 'endSponsoringFutureReserves') fail('guard.recoveryUnclosedSponsorship');
    // Ours: it is our account that stops accepting sponsored entries. Left open, the
    // sponsorship would swallow whatever the account creates next.
    if (end.source && end.source !== opts.signer) fail('guard.foreignOpSource', { source: short(end.source) });
    i += 1;
  }

  const last = ops[i];
  if (last.type !== 'setOptions') fail('guard.recoveryExpectedThresholds', { op: last.type });
  if (last.source && last.source !== opts.signer) fail('guard.foreignOpSource', { source: short(last.source) });
  const c = last.control;
  if (!c) fail('guard.recoveryUndecoded');
  // A signer smuggled onto the thresholds operation is the whole attack in one line.
  if (c.signerKind !== null) fail('guard.recoveryThresholdSigner');
  // The device must still be able to act alone. `masterWeight` below the threshold is how
  // an account is taken away from its owner without a single key changing hands. On a
  // recovered account the device is NOT the master, and the master is the lost key: then
  // the operation must leave it alone, since raising it is the same takeover in reverse.
  if (opts.deviceKey === opts.signer) {
    if (c.masterWeight !== DEVICE_WEIGHT) {
      fail('guard.recoveryMasterWeight', { weight: c.masterWeight ?? 0, expected: DEVICE_WEIGHT });
    }
  } else if (c.masterWeight !== null) {
    fail('guard.recoveryRetiredMaster', { weight: c.masterWeight });
  }
  for (const k of ['lowThreshold', 'medThreshold', 'highThreshold'] as const) {
    if (c[k] !== DEVICE_WEIGHT) fail('guard.recoveryThreshold', { weight: c[k] ?? 0, expected: DEVICE_WEIGHT });
  }
  if (c.homeDomain !== null || c.setFlags !== null || c.clearFlags !== null || c.inflationDest !== null) {
    fail('guard.recoveryExtraOption');
  }
}

/* ------------------------------ USDT0 template ----------------------------- */

type Fail = (key: string, params?: Record<string, string | number>) => never;

/** One contract call in an authorization tree, its arguments decoded to plain values. */
interface ContractCall {
  contract: string;
  fn: string;
  args: unknown[];
  subs: ContractCall[];
}

/** Accessor methods up to stellar-sdk 16, readonly properties from 17 on. */
function field(host: unknown, key: string): unknown {
  const v = (host as Record<string, unknown> | null | undefined)?.[key];
  return typeof v === 'function' ? (v as () => unknown).call(host) : v;
}

/** A union's discriminant: a plain `type` string from stellar-sdk 17, `switch().name` before. */
function unionTag(u: unknown): string | null {
  const t = (u as { type?: unknown } | null | undefined)?.type;
  if (typeof t === 'string') return t;
  try {
    const n = (u as { switch?: () => { name?: unknown } } | null | undefined)?.switch?.()?.name;
    return typeof n === 'string' ? n : null;
  } catch {
    return null;
  }
}

/** A symbol as text: stellar-sdk 17 wraps it as `{ bytes }`. */
function symbolText(v: unknown): string {
  const bytes = v && typeof v === 'object' && 'bytes' in v ? (v as { bytes: unknown }).bytes : v;
  return bytes instanceof Uint8Array ? new TextDecoder().decode(bytes) : typeof bytes === 'string' ? bytes : '';
}

/** `InvokeContractArgs`, decoded; null when any part will not decode. */
function decodeCall(args: unknown): Omit<ContractCall, 'subs'> | null {
  const contract = contractIdOf(field(args, 'contractAddress'));
  const fn = symbolText(field(args, 'functionName'));
  const raw = field(args, 'args');
  if (!contract || !fn || !Array.isArray(raw)) return null;
  try {
    return { contract, fn, args: raw.map((a) => scValToNative(a as Parameters<typeof scValToNative>[0]) as unknown) };
  } catch {
    return null;
  }
}

/** An authorized invocation and everything under it. Anything but a contract call is refused. */
function decodeInvocation(inv: unknown, fail: Fail): ContractCall {
  const call = field(field(inv, 'function'), 'contractFn');
  const head = call ? decodeCall(call) : null;
  const subs = field(inv, 'subInvocations');
  if (!head || !Array.isArray(subs)) return fail('guard.usdt0NotCall');
  return { ...head, subs: subs.map((s) => decodeInvocation(s, fail)) };
}

/** A decoded value as one canonical string, so two arguments compare by content. */
function canon(v: unknown): string {
  if (typeof v === 'bigint') return `${v}n`;
  if (v instanceof Uint8Array) return `0x${Array.from(v, (b) => b.toString(16).padStart(2, '0')).join('')}`;
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canon(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v) ?? 'undefined';
}

const bytesOf = (v: unknown): Uint8Array | null => (v instanceof Uint8Array ? v : null);
const stroopsText = (n: bigint): string => (Number(n) / 1e7).toFixed(7).replace(/\.?0+$/, '');

/** `node` must be exactly `contract.fn(...args)`, authorizing nothing beneath it. */
function expectLeaf(node: ContractCall, contract: string, fn: string, args: unknown[], fail: Fail, key = 'guard.usdt0Tree'): void {
  if (node.contract !== contract || node.fn !== fn || canon(node.args) !== canon(args) || node.subs.length) {
    fail(key, { call: `${short(node.contract, 4)}.${node.fn}` });
  }
}

/**
 * USDT0 out of Stellar, checked as a TEMPLATE: one contract call, its arguments, and the whole
 * tree of authorizations the account gives with it, against the exact shape a `send` records.
 *
 * ## Why a template
 *
 * The operation is `invokeHostFunction`, which the guard otherwise refuses because it decodes a
 * contract id and a function name and nothing else — it could not tell "bridge 10 USDT0 to my
 * own address" from "send my USDT0 to someone else". What makes this one decodable is that its
 * authority is spelled out: the transaction's source authorizes a tree of calls, and the host
 * refuses any `require_auth` of the account that is not in that tree. So the tree is the whole
 * of what the signature allows, and the guard reads every node of it.
 *
 * ## The shape (a mainnet simulation, 2026-11-09)
 *
 *     OFT.send(me, send_param, fee, refund = me)
 *       USDT0.burn(me, send_param.amount_ld)
 *       XLM.transfer(me, fee collector, fee.native_fee)
 *
 * or, when the gateway charges a commission, through a fee wrapper:
 *
 *     wrapper.send(me, [{ amount, wallet }], send_param, fee, refund = me)
 *       USDT0.transfer(me, wallet, amount)
 *       OFT.send(me, send_param, fee, refund = me)
 *         USDT0.burn(me, send_param.amount_ld)
 *         XLM.transfer(me, fee collector, fee.native_fee)
 *
 * `send_param` names the route the user chose (`dst_eid`), the wallet's own address there
 * (`to`), and carries no options, compose message or command. Bounds, every one from the quote
 * the user saw: USDT0 burned plus commission ≤ what they typed; the on-chain floor ≥ what the
 * quote said arrives; the XLM fee ≤ the quote's ceiling; the commission ≤ the quote's.
 */
function assertUsdt0Template(
  cfg: NetConfig,
  xdr: string,
  review: TxReview,
  opts: Extract<GuardOptions, { intent: 'usdt0' }>,
  fail: Fail,
): void {
  const ops = review.operations;
  if (ops.length !== 1) fail('guard.usdt0Shape', { count: ops.length });
  // The allowlist first, so `ALLOWED_OPS.usdt0` is load-bearing (see the note on `recovery`).
  if (!ALLOWED_OPS.usdt0.includes(ops[0].type)) fail('guard.unexpectedOp', { op: ops[0].type });
  if (ops[0].source && ops[0].source !== opts.signer) fail('guard.foreignOpSource', { source: short(ops[0].source) });
  // Ours is the signature this call decides; another one is a transaction someone else prepared.
  if (review.signatures > 0) fail('guard.usdt0Presigned', { count: review.signatures });

  const maxSend = stroops(opts.maxSend);
  const floor = stroops(opts.minReceive);
  const maxNative = stroops(opts.maxNativeFee);
  const maxCommission = stroops(opts.maxCommission);
  if (maxSend === null || floor === null || maxNative === null || maxCommission === null || maxSend <= 0n) {
    fail('guard.usdt0Unbounded');
  }
  const recipient = evmAddressToBytes32(opts.recipient);
  if (!recipient) fail('guard.usdt0Recipient', { recipient: short(opts.recipient) });

  // The call itself. A fee bump was refused before this runs, so the envelope is a Transaction.
  let tx: Transaction;
  try {
    tx = TransactionBuilder.fromXDR(xdr.trim(), cfg.passphrase) as Transaction;
  } catch {
    fail('guard.undecodable');
  }
  const op = (tx.operations as unknown[])[0] as { func?: unknown; auth?: unknown };
  const invoke = field(op.func, 'invokeContract');
  const call = invoke ? decodeCall(invoke) : null;
  if (!call) fail('guard.usdt0NotCall');

  // One authorization, given by the transaction's own source: an entry with credentials of
  // its own is a second signature this wallet would be giving without knowing it.
  const auth = Array.isArray(op.auth) ? op.auth : [];
  if (auth.length !== 1) fail('guard.usdt0Auth', { count: auth.length });
  if (unionTag(field(auth[0], 'credentials')) !== 'sorobanCredentialsSourceAccount') fail('guard.usdt0Credentials');
  const root = decodeInvocation(field(auth[0], 'rootInvocation'), fail);
  // The authorization is for the call this transaction makes, argument for argument.
  if (root.contract !== call.contract || root.fn !== call.fn || canon(root.args) !== canon(call.args)) {
    fail('guard.usdt0AuthMismatch');
  }

  const wrapped = USDT0_FEE_WRAPPERS.includes(root.contract);
  if (root.contract !== USDT0_OFT && !wrapped) fail('guard.usdt0Contract', { contract: short(root.contract, 8) });
  if (root.fn !== 'send') fail('guard.usdt0Tree', { call: `${short(root.contract, 4)}.${root.fn}` });

  let commission = 0n;
  let send: ContractCall = root;
  if (wrapped) {
    if (root.args.length !== 5) fail('guard.usdt0Tree', { call: `${short(root.contract, 4)}.send` });
    const [from, fees, ...forwarded] = root.args;
    if (from !== opts.signer) fail('guard.usdt0From');
    if (!Array.isArray(fees) || !fees.length || fees.length > USDT0_MAX_FEE_LEGS) {
      fail('guard.usdt0Fees', { count: Array.isArray(fees) ? fees.length : 0 });
    }
    if (root.subs.length !== fees.length + 1) fail('guard.usdt0Tree', { call: `${short(root.contract, 4)}.send` });
    fees.forEach((leg, i) => {
      const amount = (leg as Record<string, unknown> | null)?.amount;
      const wallet = (leg as Record<string, unknown> | null)?.wallet;
      if (typeof amount !== 'bigint' || amount <= 0n || typeof wallet !== 'string' || wallet === opts.signer) {
        fail('guard.usdt0Fees', { count: fees.length });
      }
      expectLeaf(root.subs[i], USDT0_SAC, 'transfer', [opts.signer, wallet, amount], fail);
      commission += amount;
    });
    // The wrapper forwards its own arguments to the OFT, unchanged.
    send = root.subs[fees.length];
    if (send.contract !== USDT0_OFT || send.fn !== 'send' || canon(send.args) !== canon([from, ...forwarded])) {
      fail('guard.usdt0Tree', { call: `${short(send.contract, 4)}.${send.fn}` });
    }
  }
  if (commission * 10_000n > maxCommission * (10_000n + BOUND_TOLERANCE_BPS)) {
    fail('guard.usdt0Commission', { amount: stroopsText(commission), max: opts.maxCommission });
  }

  // OFT.send(from, send_param, fee, refund_address)
  if (send.args.length !== 4) fail('guard.usdt0Tree', { call: `${short(send.contract, 4)}.send` });
  const [from, param, fee, refund] = send.args;
  // The refund of the unused fee comes back to us; any other address keeps it.
  if (from !== opts.signer || refund !== opts.signer) fail('guard.usdt0From');
  const p = (param ?? {}) as Record<string, unknown>;
  if (Object.keys(p).sort().join(',') !== 'amount_ld,compose_msg,dst_eid,extra_options,min_amount_ld,oft_cmd,to') {
    fail('guard.usdt0Options');
  }
  // A compose message, executor options or an OFT command each make the destination do more
  // than credit the recipient — none of which the screen described.
  if (bytesOf(p.compose_msg)?.length !== 0 || bytesOf(p.extra_options)?.length !== 0 || bytesOf(p.oft_cmd)?.length !== 0) {
    fail('guard.usdt0Options');
  }
  if (p.dst_eid !== opts.dstEid) fail('guard.usdt0Network', { eid: String(p.dst_eid) });
  const to = bytesOf(p.to);
  if (!to || to.length !== 32 || !to.every((b, i) => b === recipient[i])) {
    fail('guard.usdt0Recipient', { recipient: to ? short(`0x${canon(to).slice(-40)}`) : '—' });
  }
  const amount = p.amount_ld;
  const min = p.min_amount_ld;
  if (typeof amount !== 'bigint' || typeof min !== 'bigint' || amount <= 0n || min < 0n || min > amount) {
    fail('guard.usdt0Unbounded');
  }
  if ((amount + commission) * 10_000n > maxSend * (10_000n + BOUND_TOLERANCE_BPS)) {
    fail('guard.usdt0Amount', { amount: stroopsText(amount + commission), max: opts.maxSend });
  }
  if (min * 10_000n < floor * (10_000n - BOUND_TOLERANCE_BPS)) {
    fail('guard.usdt0Floor', { min: stroopsText(min), floor: opts.minReceive });
  }
  const f = (fee ?? {}) as Record<string, unknown>;
  // Paid in XLM only: a ZRO fee would be a third token leaving the account.
  if (Object.keys(f).sort().join(',') !== 'native_fee,zro_fee' || f.zro_fee !== 0n) fail('guard.usdt0Options');
  const nativeFee = f.native_fee;
  if (typeof nativeFee !== 'bigint' || nativeFee < 0n || nativeFee * 10_000n > maxNative * (10_000n + BOUND_TOLERANCE_BPS)) {
    fail('guard.usdt0NativeFee', { fee: typeof nativeFee === 'bigint' ? stroopsText(nativeFee) : '?', max: opts.maxNativeFee });
  }

  // What `send` does with the account's authority: burn exactly what it sends, pay exactly the
  // fee it names, to the collector the OFT is bound to — and nothing else, at any depth.
  if (send.subs.length !== 2) fail('guard.usdt0Tree', { call: `${short(send.contract, 4)}.send` });
  expectLeaf(send.subs[0], USDT0_SAC, 'burn', [opts.signer, amount], fail);
  expectLeaf(send.subs[1], XLM_SAC_MAINNET, 'transfer', [opts.signer, USDT0_FEE_COLLECTOR, nativeFee], fail);
}

/* ------------------------------ USDC template ------------------------------ */

const sameBytes = (a: Uint8Array | null, b: Uint8Array): boolean =>
  !!a && a.length === b.length && a.every((x, i) => x === b[i]);

/** One `(contract, fn, args)` the router is asked to run, or null when it is not that shape. */
function routedCall(v: unknown): { contract: string; fn: string; args: unknown[] } | null {
  if (!Array.isArray(v) || v.length !== 3) return null;
  const [contract, fn, args] = v as unknown[];
  return typeof contract === 'string' && typeof fn === 'string' && Array.isArray(args) ? { contract, fn, args } : null;
}

/**
 * USDC out of Stellar through Circle's cross-chain transfer protocol, checked as a TEMPLATE, for
 * the reason `usdt0` is (see {@link assertUsdt0Template}): one contract call whose authorization
 * tree is the whole of what the signature allows, read node by node.
 *
 * ## The shape (a real mainnet transfer, 2026-12-07)
 *
 *     router.exec(me, [
 *       (USDC, transfer, [me, commission wallet, commission]),        // only with a commission
 *       (USDC, approve,  [me, TokenMessengerMinter, burn, expiration]),
 *       (TokenMessengerMinter, deposit_for_burn_with_hook,
 *         [me, burn, domain, mint recipient, USDC, 0x00…, max fee, finality, hook]),
 *     ])
 *       USDC.transfer(me, commission wallet, commission)
 *       USDC.approve(me, TokenMessengerMinter, burn, expiration)
 *       TokenMessengerMinter.deposit_for_burn_with_hook(me, burn, …)
 *
 * The minter pulls the burn with `transfer_from` against the allowance, which needs no
 * authorization of its own, so nothing else may appear in the tree. The allowance is exactly the
 * burn, and the burn spends it in the same transaction. Bounds, each from the screen: burn plus
 * commission ≤ what was typed; the commission ≤ the quote's; the fee ceiling ≤ the quote's; burn
 * less fee ceiling ≥ what the quote said arrives; the domain of the route picked; the mint at this
 * wallet's own address there; no destination caller; the forwarding hook the wallet computed.
 */
function assertCctpTemplate(
  cfg: NetConfig,
  xdr: string,
  review: TxReview,
  opts: Extract<GuardOptions, { intent: 'cctp' }>,
  fail: Fail,
): void {
  const ops = review.operations;
  if (ops.length !== 1) fail('guard.cctpShape', { count: ops.length });
  if (!ALLOWED_OPS.cctp.includes(ops[0].type)) fail('guard.unexpectedOp', { op: ops[0].type });
  if (ops[0].source && ops[0].source !== opts.signer) fail('guard.foreignOpSource', { source: short(ops[0].source) });
  if (review.signatures > 0) fail('guard.usdt0Presigned', { count: review.signatures });

  const maxSend = stroops(opts.maxSend);
  const maxCommission = stroops(opts.maxCommission);
  const maxFee = stroops(opts.maxFee);
  const floor = stroops(opts.minReceive);
  if (maxSend === null || maxCommission === null || maxFee === null || floor === null || maxSend <= 0n) {
    fail('guard.usdt0Unbounded');
  }
  if (opts.mintRecipient.length !== 32 || opts.mintRecipient.every((b) => b === 0)) fail('guard.cctpRecipient');

  let tx: Transaction;
  try {
    tx = TransactionBuilder.fromXDR(xdr.trim(), cfg.passphrase) as Transaction;
  } catch {
    fail('guard.undecodable');
  }
  const op = (tx.operations as unknown[])[0] as { func?: unknown; auth?: unknown };
  const invoke = field(op.func, 'invokeContract');
  const call = invoke ? decodeCall(invoke) : null;
  if (!call) fail('guard.usdt0NotCall');

  const auth = Array.isArray(op.auth) ? op.auth : [];
  if (auth.length !== 1) fail('guard.usdt0Auth', { count: auth.length });
  if (unionTag(field(auth[0], 'credentials')) !== 'sorobanCredentialsSourceAccount') fail('guard.usdt0Credentials');
  const root = decodeInvocation(field(auth[0], 'rootInvocation'), fail);
  if (root.contract !== call.contract || root.fn !== call.fn || canon(root.args) !== canon(call.args)) {
    fail('guard.usdt0AuthMismatch');
  }
  if (root.contract !== CCTP_ROUTER) fail('guard.usdt0Contract', { contract: short(root.contract, 8) });
  if (root.fn !== 'exec' || root.args.length !== 2) fail('guard.cctpTree', { call: `${short(root.contract, 4)}.${root.fn}` });
  const [caller, list] = root.args;
  if (caller !== opts.signer) fail('guard.usdt0From');
  const calls = Array.isArray(list) ? list.map(routedCall) : [];
  if ((calls.length !== 2 && calls.length !== 3) || calls.some((c) => c === null)) fail('guard.cctpShape', { count: calls.length });
  const routed = calls as { contract: string; fn: string; args: unknown[] }[];

  // The commission, when there is one: a USDC transfer out of this account, bounded by the quote.
  let commission = 0n;
  if (routed.length === 3) {
    const c = routed[0];
    if (c.contract !== USDC_SAC_MAINNET || c.fn !== 'transfer' || c.args.length !== 3 || c.args[0] !== opts.signer) {
      fail('guard.cctpTree', { call: `${short(c.contract, 4)}.${c.fn}` });
    }
    const [, wallet, amount] = c.args;
    if (typeof wallet !== 'string' || wallet === opts.signer || typeof amount !== 'bigint' || amount <= 0n) fail('guard.usdt0Fees', { count: 1 });
    commission = amount as bigint;
  }
  if (commission > maxCommission) {
    fail('guard.cctpCommission', { amount: stroopsText(commission), max: opts.maxCommission });
  }

  const approve = routed[routed.length - 2];
  const burn = routed[routed.length - 1];
  if (burn.contract !== CCTP_TOKEN_MESSENGER_MINTER || burn.fn !== 'deposit_for_burn_with_hook' || burn.args.length !== 9) {
    fail('guard.cctpTree', { call: `${short(burn.contract, 4)}.${burn.fn}` });
  }
  const [from, amount, domain, mintRecipient, token, destinationCaller, fee, finality, hook] = burn.args;
  if (from !== opts.signer) fail('guard.usdt0From');
  if (typeof amount !== 'bigint' || amount <= 0n || amount % CCTP_BURN_STEP !== 0n) fail('guard.usdt0Unbounded');
  const burned = amount as bigint;
  // The allowance the minter spends: exactly the burn, granted to the minter, by this account.
  if (
    approve.contract !== USDC_SAC_MAINNET ||
    approve.fn !== 'approve' ||
    approve.args.length !== 4 ||
    approve.args[0] !== opts.signer ||
    approve.args[1] !== CCTP_TOKEN_MESSENGER_MINTER ||
    approve.args[2] !== burned ||
    typeof approve.args[3] !== 'number'
  ) {
    fail('guard.cctpTree', { call: `${short(approve.contract, 4)}.${approve.fn}` });
  }
  if (domain !== opts.domain) fail('guard.cctpNetwork', { domain: typeof domain === 'number' ? domain : '?' });
  if (!sameBytes(bytesOf(mintRecipient), opts.mintRecipient)) fail('guard.cctpRecipient');
  if (token !== USDC_SAC_MAINNET) fail('guard.cctpTree', { call: `${short(burn.contract, 4)}.${burn.fn}` });
  const zero = bytesOf(destinationCaller);
  if (!zero || zero.length !== 32 || zero.some((b) => b !== 0)) fail('guard.cctpOptions');
  if (typeof finality !== 'number' || !CCTP_FINALITIES.includes(finality)) fail('guard.cctpOptions');
  if (!sameBytes(bytesOf(hook), opts.hook)) fail('guard.cctpOptions');
  if (typeof fee !== 'bigint' || fee < 0n || fee >= burned) fail('guard.usdt0Unbounded');
  const feeCeiling = fee as bigint;
  if (feeCeiling > maxFee) fail('guard.cctpFee', { fee: stroopsText(feeCeiling), max: opts.maxFee });
  if (burned + commission > maxSend) fail('guard.cctpAmount', { amount: stroopsText(burned + commission), max: opts.maxSend });
  if (burned - feeCeiling < floor) fail('guard.cctpFloor', { min: stroopsText(burned - feeCeiling), floor: opts.minReceive });

  // What the router does with the account's authority: these calls, in this order, and nothing
  // under any of them.
  if (root.subs.length !== routed.length) fail('guard.cctpTree', { call: `${short(root.contract, 4)}.exec` });
  routed.forEach((c, i) => expectLeaf(root.subs[i], c.contract, c.fn, c.args, fail, 'guard.cctpTree'));
}

/**
 * Decode, verify, and either return the review or refuse. Refusals are hard:
 * a transaction the wallet cannot explain is a transaction the wallet does not sign.
 */
export function assertSafeToSign(cfg: NetConfig, xdr: string, opts: GuardOptions): TxReview {
  const review = reviewTx(cfg, xdr);
  // The annotation goes on the VARIABLE, not on the arrow's return position: TypeScript
  // only treats a call as never-returning when the callee's declared type says so, and
  // `const fail = (m: string): never => …` is not that. Written the other way the
  // compiler stopped narrowing after every refusal, which is why this function used to
  // need three `as bigint` casts to compile — casts that would have silently swallowed
  // a `null` the moment `fail` stopped throwing.
  const fail: (key: string, params?: Record<string, string | number>) => never = (key, params) => {
    throw new TxGuardError(key, params, review);
  };

  // A fee bump lets a third party wrap and re-broadcast; no internal flow builds one.
  if (review.feeBumpSource) {
    fail('guard.feeBump');
  }

  if (review.source !== opts.signer) {
    fail('guard.foreignSource', { source: short(review.source) });
  }

  if (!review.operations.length) {
    fail('guard.noOps');
  }

  if (review.operations.length > MAX_OPS) {
    fail('guard.tooManyOps', { count: review.operations.length });
  }

  const feeNum = Number(review.fee);
  if (!Number.isFinite(feeNum) || feeNum < 0 || feeNum > MAX_FEE_STROOPS) {
    fail('guard.feeTooHigh', { fee: review.feeXlm });
  }

  /* -------- validity window: a signature that never expires is a liability ------- */
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  if (!review.maxTime) {
    fail('guard.noExpiry');
  }
  const maxTime = Number(review.maxTime);
  if (!Number.isFinite(maxTime)) {
    fail('guard.badMaxTime');
  }
  if (maxTime + CLOCK_SKEW_S < now) {
    fail('guard.expired');
  }
  // A post-dated envelope is the same free option as a never-expiring one: the
  // counterparty submits these, so `minTime` in the future hands it the wait. Checked
  // before the width test so the refusal names the actual problem.
  const minTime = review.minTime ? Number(review.minTime) : 0;
  if (Number.isFinite(minTime) && minTime > now + CLOCK_SKEW_S) {
    fail('guard.notYetValid');
  }
  if (maxTime - now > MAX_VALIDITY_S + CLOCK_SKEW_S) {
    fail('guard.validTooLong');
  }

  /* ------------------------------ recovery setup ------------------------------ */
  // Checked here, and then this function returns: the recovery template is not a stricter
  // configuration of the loop below, it is a different question. The loop asks "does every
  // operation stay inside the amounts the user confirmed"; this asks "is this envelope,
  // operation for operation, the exact transaction the screen described". Nothing about
  // destinations or assets applies, and running both would only make the template's
  // "and nothing else" negotiable.
  if (opts.intent === 'recovery') {
    assertRecoveryTemplate(review, opts, fail);
    return review;
  }
  // The same reasoning: a USDT0 transfer is one contract call whose every authorization is
  // matched against the shape a `send` records, so the per-operation loop has nothing to add.
  if (opts.intent === 'usdt0') {
    assertUsdt0Template(cfg, xdr, review, opts, fail);
    return review;
  }
  // And USDC through the cross-chain transfer protocol: one router call, read node by node.
  if (opts.intent === 'cctp') {
    assertCctpTemplate(cfg, xdr, review, opts, fail);
    return review;
  }

  /* --------------------------- per-operation checks --------------------------- */
  const allowed = ALLOWED_OPS[opts.intent];
  const maxSend = opts.intent === 'swap' || opts.intent === 'offramp' || opts.intent === 'wc-pay' ? opts.maxSend : null;
  const minReceive = opts.intent === 'swap' ? opts.minReceive : null;
  const commission = opts.intent === 'swap' ? opts.commission : null;
  // Withdraw names its pool; deposit DERIVES it from the two confirmed assets. Either
  // way `expectedPool` is set for every liquidity intent, which is what makes the
  // "acts on the pool you chose" check below reachable on both of them.
  const poolAmounts = opts.intent === 'lp-withdraw' ? opts.poolAmounts : null;
  const deposit = opts.intent === 'lp-deposit' ? poolPlan(opts.poolSides) : null;
  if (opts.intent === 'lp-deposit' && !deposit) {
    fail('guard.poolUncomputable');
  }
  const expectedPool = opts.intent === 'lp-withdraw' ? opts.poolId : (deposit?.id ?? null);
  const isLiquidity = opts.intent === 'lp-deposit' || opts.intent === 'lp-withdraw';
  const declared: AssetBound[] = [
    ...(maxSend ? [maxSend.asset] : []),
    ...(minReceive ? [minReceive.asset] : []),
    ...(opts.trustlines ?? []),
    ...(opts.intent === 'trustline' ? opts.confirmed : []),
  ];

  // A `trustline` intent that confirmed nothing would allow nothing, which reads as a
  // guard that works and is really a flow that can never sign. Refused explicitly so
  // the failure names the caller's mistake rather than surfacing as
  // `guard.unconfirmedTrustline` on a perfectly good envelope.
  if (opts.intent === 'trustline' && !opts.confirmed.length) {
    fail('guard.noConfirmedTrustline');
  }
  const counterparties = new Set<string>();

  for (const op of review.operations) {
    if (op.critical) {
      fail('guard.criticalOp', { op: op.type });
    }
    if (!allowed.includes(op.type)) {
      fail('guard.unexpectedOp', { op: op.type });
    }
    // An op may omit its source (inherits the tx source); if it sets one, it must be us.
    if (op.source && op.source !== opts.signer) {
      fail('guard.foreignOpSource', { source: short(op.source) });
    }

    /* where the money lands */
    if (op.destination && op.destination !== opts.signer) {
      // A swap is checked against the QUOTE first, before the caller's own policy.
      // Without this the two could disagree: a call site that listed an address in
      // `destinations` but did not bound it in `commission` would be back to an
      // unbounded third-party payment, which is exactly what allowing `payment` on
      // this intent would otherwise reopen. Deriving it from the quote means the
      // list cannot widen anything on its own.
      if (opts.intent === 'swap' && op.destination !== commission?.wallet) {
        fail('guard.notCommissionWallet', { destination: short(op.destination) });
      }
      if (opts.destinations === 'self') {
        fail('guard.notSelfDestination', { destination: short(op.destination) });
      } else if (opts.destinations === 'counterparty') {
        counterparties.add(op.destination);
        if (counterparties.size > 1) {
          fail('guard.multipleDestinations');
        }
      } else if (!opts.destinations.includes(op.destination)) {
        fail('guard.unconfirmedDestination', { destination: short(op.destination) });
      }
    }

    /* an operation that moves value must say how much, in what */
    if (op.movesValue && !op.sends.length) {
      fail('guard.unquantifiable', { op: op.type });
    }

    /* a trustline must be one the flow confirmed */
    if (op.type === 'changeTrust') {
      if (op.linePoolShare) {
        // Checked BEFORE `lineRemoves`: closing a pool position legitimately ends with
        // `changeTrust(shares, 0)` to recover the 0.5 XLM reserve, and testing removal
        // first refused every full exit.
        if (!isLiquidity) {
          fail('guard.poolShareOutsideLiquidity');
        }
      } else if (op.lineRemoves) {
        fail('guard.removesTrustline');
      } else if (!declared.some((b) => assetMatches(op.line, b))) {
        fail('guard.unconfirmedTrustline', { asset: refLabel(op.line) });
      }
    }

    /* liquidity: the envelope must act on the pool the user picked */
    if (expectedPool && (op.type === 'liquidityPoolWithdraw' || op.type === 'liquidityPoolDeposit')) {
      if (op.poolId !== expectedPool) {
        fail('guard.wrongPool', { pool: short(op.poolId ?? '', 8) });
      }
    }

    /* liquidity: a withdrawal that guarantees nothing back is never legitimate */
    if (op.type === 'liquidityPoolWithdraw') {
      if (!op.receives.length) {
        fail('guard.withdrawNoMinimum');
      }
      for (const v of op.receives) {
        const n = stroops(v.amount);
        if (n === null || n <= 0n) {
          fail('guard.withdrawZero');
        }
      }
    }
  }

  /* ------------------------------ amount bounds ------------------------------ */
  if (maxSend) {
    const cap = stroops(maxSend.amount);
    if (cap === null || cap <= 0n) {
      fail('guard.maxSendUnreadable');
    }
    let total = 0n;
    for (const op of review.operations) {
      for (const v of op.sends) {
        if (!assetMatches(v.asset, maxSend.asset)) {
          fail('guard.wrongAsset', { moved: refLabel(v.asset), expected: maxSend.asset.code });
        }
        const n = stroops(v.amount);
        if (n === null) {
          fail('guard.amountUnreadable');
        }
        total += n;
      }
    }
    // Compared as integers, and against the total: `moved > cap * (1 + tolerance)`.
    if (total * 10_000n > cap * (10_000n + BOUND_TOLERANCE_BPS)) {
      fail('guard.overMaxSend', { amount: maxSend.amount, code: maxSend.asset.code });
    }
  }

  /**
   * What may leave for the COMMISSION WALLET, bounded by what the quote card showed.
   *
   * `maxSend` is a total and cannot do this job: 0.15 to the fee wallet plus 9.85
   * through the path payment and 9.85 to the fee wallet plus 0.15 through it sum to
   * the same 10, so the total alone accepts a gateway that keeps almost everything.
   * `minReceive` does not save it either — `destMin` is a floor DECLARED in the
   * envelope, not something the send amount has to support, so an envelope can name a
   * floor it will simply fail to meet on-chain. The signature would already have been
   * given by then.
   *
   * Summed across operations for the same reason every other bound here is: Stellar
   * allows 100 operations, so a per-operation cap is a 100x cap.
   *
   * Not when the commission wallet IS the signer (the operator swapping from its own fee
   * account): then a fee is a payment to ourselves, nothing leaves, and every operation
   * that settles back to us — the path payment's output included — has the commission
   * wallet as its destination. Summed as "commission", that output tripped this bound on
   * every such swap ("the commission is higher than the quote's"). `maxSend` and the
   * floor below still hold, and every destination is still ours.
   */
  if (commission && commission.wallet !== opts.signer) {
    const cap = stroops(commission.amount);
    if (cap === null || cap < 0n) {
      fail('guard.commissionUnreadable');
    }
    let paid = 0n;
    for (const op of review.operations) {
      if (op.destination !== commission.wallet) continue;
      for (const v of op.sends) {
        if (!assetMatches(v.asset, commission.asset)) {
          fail('guard.commissionAsset', {
            moved: refLabel(v.asset),
            expected: commission.asset.code,
          });
        }
        const n = stroops(v.amount);
        if (n === null) {
          fail('guard.amountUnreadable');
        }
        paid += n;
      }
    }
    if (paid * 10_000n > cap * (10_000n + BOUND_TOLERANCE_BPS)) {
      fail('guard.overCommission', {
        amount: commission.amount,
        code: commission.asset.code,
      });
    }
  }

  if (minReceive) {
    const floor = stroops(minReceive.amount);
    if (floor === null || floor <= 0n) {
      fail('guard.minReceiveUnreadable');
    }
    let total = 0n;
    let seen = false;
    for (const op of review.operations) {
      for (const v of op.receives) {
        if (!assetMatches(v.asset, minReceive.asset)) continue;
        const n = stroops(v.amount);
        if (n === null) {
          fail('guard.receiveUnreadable');
        }
        total += n;
        seen = true;
      }
    }
    if (!seen) {
      fail('guard.noGuaranteedAsset', { code: minReceive.asset.code });
    }
    // `total < floor * (1 - tolerance)`, as integers.
    if (total * 10_000n < floor * (10_000n - BOUND_TOLERANCE_BPS)) {
      fail('guard.underMinReceive', { amount: minReceive.amount, code: minReceive.asset.code });
    }
  }

  /* ------------------------ liquidity: deposit, per side ---------------------- */
  if (deposit) {
    // Bound side by side, not as a multiset: `ceilings` is in the pool's canonical
    // order and a deposit decodes `maxAmountA` then `maxAmountB` in that same order,
    // so index i is the ceiling for the amount at index i. Swapping the two sides no
    // longer finds a ceiling that happens to cover it.
    for (const op of review.operations) {
      if (op.type !== 'liquidityPoolDeposit') continue;
      if (op.sends.length !== deposit.ceilings.length) {
        // Defensive, and deliberately untested: a `liquidityPoolDeposit` always decodes
        // both of its sides, so nothing the SDK can build reaches here. It exists
        // because the alternative to refusing is worse than useless — with one side
        // missing the positions below stop lining up, and each amount would be checked
        // against the OTHER side's ceiling.
        fail('guard.poolSideCount');
      }
      for (let i = 0; i < op.sends.length; i++) {
        const moved = stroops(op.sends[i].amount);
        const cap = stroops(deposit.ceilings[i]);
        if (moved === null) {
          fail('guard.amountUnreadable');
        }
        if (cap === null || cap <= 0n) {
          fail('guard.poolAmountsUnreadable');
        }
        if (moved * 10_000n > cap * (10_000n + BOUND_TOLERANCE_BPS)) {
          fail('guard.overPoolSide', { amount: op.sends[i].amount, max: deposit.ceilings[i] });
        }
      }
    }
  }

  /* --------------------------- liquidity: pool shares ------------------------- */
  if (poolAmounts) {
    // Withdraw only. What leaves is pool SHARES, which carry no asset and cannot be
    // summed the way `maxSend` sums a single one, so they are matched as a multiset
    // against the ceilings the user confirmed: each amount leaving must be covered by
    // one unused ceiling. Deposits no longer come through here — they are bound side
    // by side above, against a pool the wallet derived rather than one it was handed.
    const ceilings: bigint[] = [];
    for (const a of poolAmounts) {
      const n = stroops(a);
      if (n === null || n <= 0n) {
        fail('guard.poolAmountsUnreadable');
      }
      ceilings.push(n);
    }
    const used = ceilings.map(() => false);
    for (const op of review.operations) {
      for (const v of op.sends) {
        const n = stroops(v.amount);
        if (n === null) {
          fail('guard.amountUnreadable');
        }
        // Consume the tightest ceiling that still covers this amount.
        let best = -1;
        for (let i = 0; i < ceilings.length; i++) {
          if (used[i] || ceilings[i] * (10_000n + BOUND_TOLERANCE_BPS) < n * 10_000n) continue;
          if (best === -1 || ceilings[i] < ceilings[best]) best = i;
        }
        if (best === -1) {
          fail('guard.overPoolCeiling', { amount: v.amount });
        }
        used[best] = true;
      }
    }
  }

  return review;
}
