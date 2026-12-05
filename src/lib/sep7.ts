/**
 * SEP-0007 — Stellar URI scheme (`web+stellar:`).
 * Two operations. `pay`, which is what payment-request QRs encode:
 *   web+stellar:pay?destination=G…&amount=10&memo=hi&asset_code=USDC&asset_issuer=G…
 * and `tx`, a transaction a site asks the wallet to sign (`parseSep7Tx`, below).
 * Reference: https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0007.md
 */

import { FeeBumpTransaction, Keypair, Networks, StrKey, TransactionBuilder, type Transaction } from '@stellar/stellar-sdk';
import { SEP7_APPROVE_PARAM, SEP7_MSG_MAX, SEP7_SIGNATURE_PREFIX, SEP7_XDR_MAX } from '@/constants/sep7';
import { isSecureOrLoopbackUrl } from '@/lib/validate';

const SCHEME = 'web+stellar:';
/** Shape only — `isPublicKey` adds the CRC-16 checksum StrKey actually enforces. */
const PUBKEY_RE = /G[A-Z2-7]{55}/;

/** A well-formed, checksummed Stellar account id. */
function isPublicKey(v: string): boolean {
  try {
    return StrKey.isValidEd25519PublicKey(v);
  } catch {
    return false;
  }
}

export interface Sep7Pay {
  destination: string;
  amount?: string;
  memo?: string;
  /** MEMO_TEXT | MEMO_ID | MEMO_HASH | MEMO_RETURN (defaults to text) */
  memoType?: string;
  assetCode?: string;
  assetIssuer?: string;
  msg?: string;
  /**
   * The passphrase of the network the request is for: the wallet's own. Written into the
   * link for every network but the public one, because SEP-7 reads a link WITHOUT
   * `network_passphrase` as a public-network request: a testnet QR that left it out had
   * another wallet build a mainnet payment from it.
   */
  networkPassphrase?: string;
}

/** Build a `web+stellar:pay` URI from a payment request. Empty fields are omitted. */
export function buildSep7Pay(p: Sep7Pay): string {
  const params = new URLSearchParams();
  params.set('destination', p.destination);
  if (p.amount && Number(p.amount) > 0) params.set('amount', p.amount);
  if (p.assetCode) params.set('asset_code', p.assetCode);
  if (p.assetIssuer) params.set('asset_issuer', p.assetIssuer);
  if (p.memo) {
    params.set('memo', p.memo);
    params.set('memo_type', p.memoType || 'MEMO_TEXT');
  }
  if (p.msg) params.set('msg', p.msg);
  if (p.networkPassphrase && p.networkPassphrase !== Networks.PUBLIC) params.set('network_passphrase', p.networkPassphrase);
  // Spaces as `%20`, not the form encoding's `+`: a wallet that reads the link with
  // `decodeURIComponent` would otherwise compare `Test+SDF+Network+;+September+2015` against
  // the passphrase. A literal `+` is already `%2B`, so this changes nothing else.
  return `${SCHEME}pay?${params.toString().replace(/\+/g, '%20')}`;
}

export interface ParsedQr {
  destination: string;
  amount?: string;
  memo?: string;
  memoType?: string;
  assetCode?: string;
  assetIssuer?: string;
  /** The link's `network_passphrase`, when it names one. */
  networkPassphrase?: string;
}

/**
 * Parse the payload of a scanned QR. Accepts:
 *  - a SEP-7 `web+stellar:pay?…` URI (destination + optional amount/memo/asset)
 *  - a bare `stellar:G…` or plain `G…` address (with optional `?amount=` suffix)
 * Returns null when no valid Stellar destination can be found.
 */
export function parseStellarQr(raw: string): ParsedQr | null {
  const text = raw.trim();
  const lower = text.toLowerCase();

  if (lower.startsWith(SCHEME)) {
    const rest = text.slice(SCHEME.length);
    const qIdx = rest.indexOf('?');
    const op = (qIdx === -1 ? rest : rest.slice(0, qIdx)).toLowerCase();
    const params = new URLSearchParams(qIdx === -1 ? '' : rest.slice(qIdx + 1));
    if (op === 'pay') {
      const destination = (params.get('destination') || '').trim();
      if (isPublicKey(destination)) {
        const memoTypeRaw = (params.get('memo_type') || '').toUpperCase();
        // Only surface a memo we can actually attach (plain text / id).
        const memoUsable = memoTypeRaw === '' || memoTypeRaw === 'MEMO_TEXT' || memoTypeRaw === 'MEMO_ID';
        const assetIssuer = (params.get('asset_issuer') || '').trim();
        return {
          destination,
          amount: params.get('amount') || undefined,
          memo: memoUsable ? params.get('memo') || undefined : undefined,
          memoType: memoTypeRaw || undefined,
          assetCode: params.get('asset_code') || undefined,
          // An asset code without a valid issuer is not an asset — dropping the pair
          // together stops a half-parsed link from resolving to the wrong token.
          assetIssuer: isPublicKey(assetIssuer) ? assetIssuer : undefined,
          networkPassphrase: params.get('network_passphrase') || undefined,
        };
      }
    }
    // A malformed `pay` (or a `tx` op) is NOT scanned for a loose address: the query
    // string holds attacker-supplied fields like `msg`, and the old fall-through
    // happily picked an address out of one of them — so `?destination=<invalid>
    // &msg=G<attacker>` resolved to the attacker. A broken link is simply rejected.
    return null;
  }

  // Bare `stellar:G…` / plain `G…`. Every candidate is checksum-validated, so a
  // near-miss address is rejected rather than silently accepted.
  for (const m of text.matchAll(new RegExp(PUBKEY_RE, 'g'))) {
    if (isPublicKey(m[0])) return { destination: m[0] };
  }
  return null;
}

/**
 * Whether a request names a network other than the wallet's (`passphrase`, from its own
 * `NetConfig`). Paying it anyway would send real money for a test request, or the reverse,
 * so every way a request reaches the wallet refuses it: the scanner, a paste into Send, a
 * link in the URL (`store.applySep7`) and a site's `requestPayment` (ApprovePopup).
 *
 * Only a passphrase the link NAMES is compared. SEP-7 reads a missing one as the public
 * network, but most wallets leave it out of their testnet QRs too (this one did, before
 * `buildSep7Pay` wrote it), and refusing all of those on a test network would refuse test
 * money only.
 */
export function isForOtherNetwork(req: Pick<ParsedQr, 'networkPassphrase'>, passphrase: string): boolean {
  return !!req.networkPassphrase && req.networkPassphrase !== passphrase;
}

/** What a payment request came to on its way into the send draft. */
export type Sep7Outcome = 'applied' | 'invalid' | 'otherNetwork';

/** A scanned or pasted payment request read against the wallet's network: the request, or why not. */
export type PaymentRequestRead = { ok: true; request: ParsedQr } | { ok: false; reason: Exclude<Sep7Outcome, 'applied'> };

export function readPaymentRequest(raw: string, passphrase: string): PaymentRequestRead {
  const request = parseStellarQr(raw);
  if (!request) return { ok: false, reason: 'invalid' };
  if (isForOtherNetwork(request, passphrase)) return { ok: false, reason: 'otherNetwork' };
  return { ok: true, request };
}

/* ------------------------------ tx requests ------------------------------ */

/**
 * A `web+stellar:tx` request: a site (a game, a dapp) hands the wallet an envelope to sign.
 *
 *   web+stellar:tx?xdr=…&network_passphrase=…&callback=url:https://…&msg=…&origin_domain=…&signature=…
 *
 * The parse only reads the link. Whether it may be signed HERE is `sep7TxRefusal`, read
 * against the wallet's own network and account; what the envelope does is `reviewTx`
 * (`src/lib/txGuard.ts`), the same decode the dapp approval runs.
 */
export interface Sep7Tx {
  /** The envelope, base64, exactly as the link carried it. */
  xdr: string;
  /**
   * The network the request is for. SEP-7 reads a tx link WITHOUT `network_passphrase` as a
   * public-network request, and unlike a payment link that reading is applied here: the
   * passphrase decides which network a signature is valid on, so a missing one is mainnet.
   */
  networkPassphrase: string;
  /** Where the signed envelope is POSTed (`callback=url:<this>`), or null to submit it. */
  callback: string | null;
  /** Text the requester wants shown. Attacker-controlled: rendered as data, never trusted. */
  msg?: string;
  /** The domain the link claims to come from. Unverified until `verifySep7Signature` says so. */
  originDomain?: string;
  /** Base64 signature over the link by the domain's `URI_REQUEST_SIGNING_KEY`. */
  signature?: string;
  /** The account the requester wants the signature from, when it names one. */
  pubkey?: string;
}

/** Why a tx link is not a request this wallet will sign. */
export type Sep7TxProblem =
  /** Not a `web+stellar:tx` link at all. */
  | 'notTx'
  /** No envelope, or one too large or not base64. */
  | 'noXdr'
  /** A callback that is not `url:` and an https (or loopback) address. */
  | 'badCallback'
  /** SEP-11 `replace`: the envelope is a template with fields still to fill in. */
  | 'replace'
  /** `msg` over the 300 characters SEP-7 allows. */
  | 'msgTooLong'
  /** A `pubkey` that is not a valid account id. */
  | 'badPubkey';

export type Sep7TxRead = { ok: true; request: Sep7Tx } | { ok: false; reason: Sep7TxProblem };

const TX_OP = 'tx';
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

/** The operation (`pay`, `tx`) and the query of a `web+stellar:` link, or null for anything else. */
function splitLink(raw: string): { op: string; params: URLSearchParams } | null {
  const text = raw.trim();
  if (!text.toLowerCase().startsWith(SCHEME)) return null;
  const rest = text.slice(SCHEME.length);
  const qIdx = rest.indexOf('?');
  return {
    op: (qIdx === -1 ? rest : rest.slice(0, qIdx)).toLowerCase(),
    params: new URLSearchParams(qIdx === -1 ? '' : rest.slice(qIdx + 1)),
  };
}

/** Whether a link is a `web+stellar:tx` request (well formed or not). */
export function isSep7TxLink(raw: string): boolean {
  return splitLink(raw)?.op === TX_OP;
}

/**
 * A callback the wallet may POST a signature to: `url:` and an https address, or http on
 * loopback for a local game server. Anything else (another scheme, a bare host) is refused
 * rather than submitted instead, because the requester asked for the signature to come
 * back to it and may not want the transaction on the network yet.
 */
function readCallback(raw: string | null): { ok: true; url: string | null } | { ok: false } {
  if (raw == null || raw === '') return { ok: true, url: null };
  if (!raw.startsWith('url:')) return { ok: false };
  const url = raw.slice('url:'.length);
  return isSecureOrLoopbackUrl(url) ? { ok: true, url } : { ok: false };
}

/** Parse a `web+stellar:tx` link. Reads the link only; see `sep7TxRefusal` for the wallet's rules. */
export function parseSep7Tx(raw: string): Sep7TxRead {
  const link = splitLink(raw);
  if (!link || link.op !== TX_OP) return { ok: false, reason: 'notTx' };
  const { params } = link;
  const xdr = (params.get('xdr') || '').trim();
  if (!xdr || xdr.length > SEP7_XDR_MAX || !BASE64_RE.test(xdr)) return { ok: false, reason: 'noXdr' };
  if (params.has('replace')) return { ok: false, reason: 'replace' };
  const callback = readCallback(params.get('callback'));
  if (!callback.ok) return { ok: false, reason: 'badCallback' };
  const msg = params.get('msg') || undefined;
  if (msg && msg.length > SEP7_MSG_MAX) return { ok: false, reason: 'msgTooLong' };
  const pubkey = (params.get('pubkey') || '').trim() || undefined;
  if (pubkey && !isPublicKey(pubkey)) return { ok: false, reason: 'badPubkey' };
  const domain = (params.get('origin_domain') || '').trim().toLowerCase();
  return {
    ok: true,
    request: {
      xdr,
      networkPassphrase: params.get('network_passphrase') || Networks.PUBLIC,
      callback: callback.url,
      msg,
      // A domain that is not a plain host name is never fetched and never shown as an origin.
      originDomain: DOMAIN_RE.test(domain) ? domain : undefined,
      // A `+` left unescaped in the base64 reads back as a space; put it back.
      signature: (params.get('signature') || '').replace(/ /g, '+') || undefined,
      pubkey,
    },
  };
}

/** Why a well-formed tx request may still not be signed by this wallet, on this network. */
export type Sep7TxRefusal =
  /** The request is for another network than the wallet's. */
  | 'otherNetwork'
  /** The request names another account as the signer. */
  | 'otherSigner'
  /** A Soroban transaction without its footprint, which the wallet would have to submit. */
  | 'unprepared';

/** How the envelope stands as a Soroban transaction (`sorobanStateOf`). */
export type SorobanState = 'classic' | 'prepared' | 'unprepared';

/**
 * The rules a tx request is read against before anything is shown as approvable. They are
 * refusals, not warnings: Reject is the only action left.
 *
 * - The passphrase is the wallet's own or nothing is signed. A signature is valid on the
 *   network whose passphrase was hashed in, so honouring the link's would let a request
 *   shown on testnet produce a mainnet signature, and re-targeting it silently would sign
 *   something other than what was asked.
 * - A `pubkey` that is not this account is a request for someone else's signature.
 * - A Soroban envelope the wallet is to SUBMIT must already be prepared (simulated, with
 *   its footprint and resource fee). Preparing it here would change the envelope after the
 *   person reviewed it. With a callback the requester submits, so it may prepare it later.
 */
export function sep7TxRefusal(
  req: Sep7Tx,
  wallet: { passphrase: string; publicKey: string },
  soroban: SorobanState,
): Sep7TxRefusal | null {
  if (req.networkPassphrase !== wallet.passphrase) return 'otherNetwork';
  if (req.pubkey && req.pubkey !== wallet.publicKey) return 'otherSigner';
  if (!req.callback && soroban === 'unprepared') return 'unprepared';
  return null;
}

const SOROBAN_OPS = new Set(['invokeHostFunction', 'extendFootprintTtl', 'restoreFootprint']);

/** A field of an XDR value: an accessor method up to stellar-sdk 16, a property from 17 on. */
function xdrField(host: unknown, key: string): unknown {
  const v = (host as Record<string, unknown> | null | undefined)?.[key];
  return typeof v === 'function' ? (v as () => unknown).call(host) : v;
}

/**
 * Whether an envelope is a Soroban transaction, and if so whether it carries the
 * `sorobanData` extension (footprint and resource fee) that simulation adds. Throws when the
 * envelope does not parse, like `reviewTx`.
 */
export function sorobanStateOf(xdr: string, passphrase: string): SorobanState {
  const parsed = TransactionBuilder.fromXDR(xdr.trim(), passphrase);
  const tx: Transaction = parsed instanceof FeeBumpTransaction ? parsed.innerTransaction : parsed;
  if (!tx.operations.some((op) => SOROBAN_OPS.has(op.type))) return 'classic';
  const ext = xdrField(xdrField(xdrField(tx.toEnvelope(), 'v1'), 'tx'), 'ext');
  const data = xdrField(ext, 'sorobanData') ?? xdrField(ext, 'value');
  return data || xdrField(ext, 'switch') === 1 ? 'prepared' : 'unprepared';
}

/**
 * The link as the requester signed it: everything before `signature=`. SEP-7 appends the
 * signature as the last parameter and signs the URI without it, so the bytes are cut from
 * the original text rather than re-serialised (a re-encode turns `%20` into `+` and breaks
 * every signature over a passphrase).
 */
export function unsignedSep7(raw: string): string {
  const text = raw.trim();
  const at = text.search(/[?&]signature=/);
  return at === -1 ? text : text.slice(0, at);
}

/** The bytes a SEP-7 signature covers: 35 zero bytes, a 4, the prefix, then the unsigned URI. */
export function sep7SignaturePayload(raw: string): Uint8Array {
  const body = new TextEncoder().encode(SEP7_SIGNATURE_PREFIX + unsignedSep7(raw));
  const out = new Uint8Array(36 + body.length);
  out[35] = 4;
  out.set(body, 36);
  return out;
}

/**
 * Whether `raw` carries a valid signature by `signingKey` (the origin domain's
 * `URI_REQUEST_SIGNING_KEY`). False on any malformed input: an unverifiable link is shown
 * as unverified, never as coming from the domain it names.
 */
export function verifySep7Signature(raw: string, signature: string, signingKey: string): boolean {
  if (!isPublicKey(signingKey)) return false;
  // SEP-7 puts `signature` last. Anything after it is outside what was signed, yet the parse
  // would still read it (a `callback` or `msg` appended to a genuine signed link), so such a
  // link is not verified.
  const text = raw.trim();
  const at = text.search(/[?&]signature=/);
  if (at === -1 || text.slice(at + 1).includes('&')) return false;
  try {
    const sig = Buffer.from(signature, 'base64');
    if (sig.length !== 64) return false;
    return Keypair.fromPublicKey(signingKey).verify(Buffer.from(sep7SignaturePayload(raw)), sig);
  } catch {
    return false;
  }
}

/** Sign a link as its `origin_domain` would: the value a requester appends as `&signature=`. */
export function signSep7(raw: string, keypair: Keypair): string {
  return Buffer.from(keypair.sign(Buffer.from(sep7SignaturePayload(raw)))).toString('base64');
}

/** The approval window's address for a tx link, relative to the wallet's base. */
export function sep7ApprovePath(link: string, extension: boolean): string {
  return `approve/${extension ? 'index.html' : ''}?${SEP7_APPROVE_PARAM}=${encodeURIComponent(link.trim())}`;
}

/** The tx link an approval window was opened with (`?sep7=`), or null. */
export function sep7LinkFrom(href: string): string | null {
  try {
    const link = new URL(href).searchParams.get(SEP7_APPROVE_PARAM);
    return link && isSep7TxLink(link) ? link : null;
  } catch {
    return null;
  }
}
