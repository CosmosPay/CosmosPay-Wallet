/**
 * WalletConnect Pay, the rules (`src/state/useWalletConnectPay.ts` runs the flow): which text is a
 * payment link, which accounts the wallet offers to pay it with, and which of the gateway's actions
 * may be read for a signature at all. Pure, so `tests/unit/walletConnectPay.test.ts` reaches it.
 *
 * A link is untrusted input. Only `https://pay.walletconnect.com` (and its subdomains), a `wc:` URI
 * carrying such a link in its `pay` parameter, or a bare payment id is read; anything else is not a
 * payment. What the gateway answers is untrusted too: an action is routed only when it is on the
 * chosen option's chain, for one of this wallet's accounts, with a method the wallet signs; it is
 * then read like a site's request (`reviewEvmRequest`, `reviewSolanaRequest`) and signed behind
 * the gate like one. A Stellar envelope goes through the signing guard (`assertSafeToSign`, intent
 * `wc-pay`): one payment, to one third party, no more than the amount the person chose.
 */
import { StrKey } from '@stellar/stellar-sdk';
import type { ChainNet } from '@/constants/chains';
import {
  WC_PAY_EVM_METHODS,
  WC_PAY_HOST,
  WC_PAY_ID_RE,
  WC_PAY_LINK_MAX,
  WC_PAY_MAX_ACTIONS,
  WC_PAY_POLL_MAX_MS,
  WC_PAY_POLL_MIN_MS,
  WC_PAY_SOLANA_METHOD,
  WC_PAY_STELLAR_CHAINS,
  WC_PAY_STELLAR_METHOD,
} from '@/constants/walletConnectPay';
import { WC_SOLANA_CHAINS } from '@/constants/walletConnectSolana';
import { evmDappChains } from '@/lib/evmDappChains';
import type { NetConfig } from '@/lib/stellar';
import { TxGuardError, assertSafeToSign, reviewTx, type AmountBound, type TxReview } from '@/lib/txGuard';

/** The payment's state as the gateway says it. */
export type WcPayStatus = 'requires_action' | 'processing' | 'succeeded' | 'failed' | 'expired' | 'cancelled';

/** The states after which nothing about the payment changes. */
export const WC_PAY_FINAL: readonly WcPayStatus[] = ['succeeded', 'failed', 'expired', 'cancelled'];

/** An https link on the payment host, as a string; null for anything else. */
function payUrl(text: string): string | null {
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
  const host = u.hostname.toLowerCase();
  if (host !== WC_PAY_HOST && !host.endsWith(`.${WC_PAY_HOST}`)) return null;
  return u.toString();
}

/**
 * The payment link in `text`, as the gateway takes it: an https link on the payment host, the one
 * a `wc:` URI carries in `pay`, or a bare payment id. Null when `text` is not a payment.
 */
export function parsePayLink(text: string): string | null {
  const raw = text.trim();
  if (!raw || raw.length > WC_PAY_LINK_MAX) return null;
  if (WC_PAY_ID_RE.test(raw)) return raw;
  if (/^wc:/i.test(raw)) {
    const q = raw.indexOf('?');
    if (q < 0) return null;
    const inner = new URLSearchParams(raw.slice(q + 1)).get('pay');
    return inner ? payUrl(inner) : null;
  }
  return payUrl(raw);
}

/**
 * The accounts the wallet offers to pay with, as CAIP-10: its 0x account on every EVM network it
 * signs on in the mode (`evmDappChains`, the same list a site sees), its Solana account, and its
 * Stellar account on the mode's own Stellar network.
 */
export function payAccounts(env: ChainNet, evm: string | null, solana: string | null, stellar: string | null = null): string[] {
  const out: string[] = [];
  if (evm) for (const c of evmDappChains(env)) out.push(`eip155:${c.chainId}:${evm}`);
  if (solana) out.push(`${WC_SOLANA_CHAINS[env][0]}:${solana}`);
  if (stellar && StrKey.isValidEd25519PublicKey(stellar)) out.push(`${WC_PAY_STELLAR_CHAINS[env]}:${stellar}`);
  return out;
}

/** The CAIP-2 chain of a CAIP-10 account (`eip155:8453:0x…` → `eip155:8453`). */
export const chainOfAccount = (account: string): string => account.split(':').slice(0, 2).join(':');

/** Whether `account` (CAIP-10, from the gateway) is one the wallet offered; EVM addresses in any case. */
export function isOfferedAccount(account: string, offered: readonly string[]): boolean {
  const a = account.trim();
  const evm = a.startsWith('eip155:');
  return offered.some((o) => (evm ? o.toLowerCase() === a.toLowerCase() : o === a));
}

/** One action as the gateway sends it: a wallet RPC call, its params a JSON string. */
export interface WcPayAction {
  walletRpc: { chainId: string; method: string; params: string };
}

/** Where an action goes: an EVM request on a chain, a Solana transaction, or why it is refused. */
export type WcPayRoute =
  | { ok: true; family: 'evm'; chainId: number; method: string; params: unknown }
  | { ok: true; family: 'solana'; method: typeof WC_PAY_SOLANA_METHOD; params: Record<string, unknown> }
  | { ok: true; family: 'stellar'; method: typeof WC_PAY_STELLAR_METHOD; xdr: string }
  | { ok: false; key: string };

const refused = (key: string): WcPayRoute => ({ ok: false, key });

/**
 * Route the gateway's actions for the option paying with `optionAccount`: every one on that
 * account's chain, with a method the wallet signs, its params parsed. One refusal refuses the
 * payment (the actions are one payment: half of them signed pays nothing).
 */
export function payRoutes(actions: readonly WcPayAction[], optionAccount: string, offered: readonly string[], env: ChainNet): WcPayRoute[] {
  if (!actions.length || actions.length > WC_PAY_MAX_ACTIONS) return [refused('wc.pay.err.actions')];
  if (!isOfferedAccount(optionAccount, offered)) return [refused('wc.pay.err.account')];
  const chain = chainOfAccount(optionAccount);
  return actions.map((a) => payRoute(a, chain, optionAccount.trim(), env));
}

function payRoute(action: WcPayAction, chain: string, account: string, env: ChainNet): WcPayRoute {
  const rpc = action?.walletRpc;
  if (!rpc || typeof rpc.chainId !== 'string' || typeof rpc.method !== 'string' || typeof rpc.params !== 'string') return refused('wc.pay.err.actions');
  if (rpc.chainId !== chain) return refused('wc.pay.err.chain');
  let params: unknown;
  try {
    params = JSON.parse(rpc.params);
  } catch {
    return refused('wc.pay.err.actions');
  }
  if (chain.startsWith('eip155:')) {
    if (!(WC_PAY_EVM_METHODS as readonly string[]).includes(rpc.method)) return refused('wc.pay.err.method');
    const chainId = Number(chain.slice('eip155:'.length));
    if (!Number.isSafeInteger(chainId) || chainId <= 0) return refused('wc.pay.err.chain');
    return { ok: true, family: 'evm', chainId, method: rpc.method, params };
  }
  if (WC_SOLANA_CHAINS[env].includes(chain)) {
    if (rpc.method !== WC_PAY_SOLANA_METHOD) return refused('wc.pay.err.method');
    // `{ transaction }` as a site sends it; a bare base64 string, or a list of one, means the same.
    const tx = typeof params === 'string' ? params : Array.isArray(params) && params.length === 1 && typeof params[0] === 'string' ? params[0] : null;
    const obj = tx !== null ? { transaction: tx } : params && typeof params === 'object' && !Array.isArray(params) ? (params as Record<string, unknown>) : null;
    if (!obj) return refused('wc.pay.err.actions');
    return { ok: true, family: 'solana', method: WC_PAY_SOLANA_METHOD, params: obj };
  }
  if (chain === WC_PAY_STELLAR_CHAINS[env]) {
    if (rpc.method !== WC_PAY_STELLAR_METHOD) return refused('wc.pay.err.method');
    // `[{ account, chain, xdr }]` as the gateway sends it; `{ xdr }` alone means the same. An
    // account or chain it names must be the option's: the envelope is for this account only.
    const p = Array.isArray(params) && params.length === 1 ? params[0] : params;
    if (!p || typeof p !== 'object' || Array.isArray(p)) return refused('wc.pay.err.actions');
    const { xdr, account: who, chain: on } = p as Record<string, unknown>;
    if (typeof xdr !== 'string' || !xdr.trim()) return refused('wc.pay.err.actions');
    if (who !== undefined && who !== account) return refused('wc.pay.err.account');
    if (on !== undefined && on !== chain) return refused('wc.pay.err.chain');
    return { ok: true, family: 'stellar', method: WC_PAY_STELLAR_METHOD, xdr: xdr.trim() };
  }
  return refused('wc.pay.err.chain');
}

/**
 * The ceiling for a Stellar way to pay: the chosen option's amount in whole units and its asset,
 * read from its unit (`caip19/stellar:pubnet/asset:USDC-G…`, or `…/slip44:148` for XLM) on the
 * option's own chain. Null when any part does not read: the payment is then refused, never signed
 * without a bound.
 */
export function payStellarBound(
  amount: { unit?: unknown; value?: unknown; display?: { decimals?: unknown } | null } | null | undefined,
  chain: string,
): AmountBound | null {
  if (!amount || typeof amount.unit !== 'string') return null;
  const m = /^caip19\/(stellar:[a-z]+)\/(?:asset:([A-Za-z0-9]{1,12})-(G[A-Z2-7]{55})|slip44:148)$/.exec(amount.unit);
  if (!m || m[1] !== chain) return null;
  const value = payAmountDecimal(amount.value, amount.display?.decimals);
  if (value === null) return null;
  if (!m[2] || !m[3]) return { amount: value, asset: { code: 'XLM', issuer: null } };
  if (!StrKey.isValidEd25519PublicKey(m[3])) return null;
  return { amount: value, asset: { code: m[2], issuer: m[3] } };
}

/** A Stellar action, read: the envelope decoded on the wallet's own network and held to the guard. */
export interface WcPayStellarReview {
  /** The envelope as the gateway sent it; signed only after the guard passes it again. */
  xdr: string;
  /** This wallet's Stellar account: the envelope's source and signer. */
  account: string | null;
  /** The ceiling the guard holds it to (`payStellarBound`). */
  bound: AmountBound | null;
  /** The envelope decoded against the wallet's own network; null when it does not decode. */
  tx: TxReview | null;
  /** An i18n key when it is refused (`wc.pay.err.*`), else null. */
  refusal: string | null;
  /** The guard's own reason, already in the wallet's language, when it refused. */
  reason: string | null;
}

/**
 * Read a payment's Stellar envelope for the review: decoded with the wallet's own network (never
 * a passphrase the gateway names), then `assertSafeToSign` with intent `wc-pay` — one payment, to
 * one third party, from this account, bounded by `bound`, in a short validity window. Refused, it
 * says why; the store runs the same guard again right before the key touches it.
 */
export function reviewStellarPay(cfg: NetConfig, xdr: string, account: string | null, bound: AmountBound | null, now?: number): WcPayStellarReview {
  const base = { xdr, account, bound };
  let tx: TxReview;
  try {
    tx = reviewTx(cfg, xdr);
  } catch (e) {
    return { ...base, tx: null, refusal: 'wc.pay.err.stellar', reason: e instanceof TxGuardError ? e.message : null };
  }
  if (!account) return { ...base, tx, refusal: 'wc.pay.err.account', reason: null };
  if (!bound) return { ...base, tx, refusal: 'wc.pay.err.amount', reason: null };
  try {
    assertSafeToSign(cfg, xdr, { signer: account, intent: 'wc-pay', destinations: 'counterparty', maxSend: bound, ...(now === undefined ? {} : { now }) });
  } catch (e) {
    return { ...base, tx, refusal: 'wc.pay.err.stellar', reason: e instanceof TxGuardError ? e.message : null };
  }
  return { ...base, tx, refusal: null, reason: null };
}

/**
 * The gateway's amount in whole units, as a decimal string (`value` in base units, `decimals`
 * from its display). Null when it does not parse: the screen shows nothing rather than a guess.
 */
export function payAmountDecimal(value: unknown, decimals: unknown): string | null {
  if (typeof value !== 'string' || !/^\d{1,78}$/.test(value)) return null;
  if (typeof decimals !== 'number' || !Number.isInteger(decimals) || decimals < 0 || decimals > 36) return null;
  const digits = value.replace(/^0+(?=\d)/, '');
  if (decimals === 0) return digits;
  const padded = digits.padStart(decimals + 1, '0');
  const whole = padded.slice(0, -decimals);
  const frac = padded.slice(-decimals).replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole;
}

/** When the payment expires, in ms since the epoch (the gateway's `expiresAt` is seconds). Null when absent. */
export function payExpiryMs(expiresAt: unknown): number | null {
  if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt) || expiresAt <= 0) return null;
  return expiresAt * 1000;
}

/** The wait before asking again, from the gateway's `pollInMs`, held to the bounds. */
export function payPollDelay(pollInMs: unknown): number {
  const ms = typeof pollInMs === 'number' && Number.isFinite(pollInMs) ? pollInMs : WC_PAY_POLL_MIN_MS;
  return Math.min(WC_PAY_POLL_MAX_MS, Math.max(WC_PAY_POLL_MIN_MS, ms));
}

/**
 * The hosted information form's address with the wallet's theme, or null when it is not an https
 * page (the form is a frame in the wallet: nothing else is loaded there).
 */
export function payFormUrl(url: unknown, theme: 'light' | 'dark'): string | null {
  if (typeof url !== 'string') return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  u.searchParams.set('theme', theme);
  return u.toString();
}

/**
 * What the form posted: done, failed, or something else (ignored). The docs' payload is a JSON
 * string (`{ "type": "IC_COMPLETE", "success": true }`); the object itself is read the same way.
 */
export function payFormMessage(data: unknown, done: string, error: string): 'done' | 'error' | null {
  let msg: unknown = data;
  if (typeof data === 'string') {
    try {
      msg = JSON.parse(data);
    } catch {
      return null;
    }
  }
  const type = msg && typeof msg === 'object' ? (msg as { type?: unknown }).type : null;
  return type === done ? 'done' : type === error ? 'error' : null;
}
