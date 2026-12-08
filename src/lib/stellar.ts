/**
 * Everything that talks to the Stellar network (Horizon).
 *
 * The wallet is non-custodial: transactions are built and signed locally with
 * the in-memory secret key, then submitted to Horizon. Horizon never sees the
 * secret, only the already-signed transaction envelope.
 */
import {
  Asset,
  BASE_FEE,
  Horizon,
  Keypair,
  Memo,
  Networks,
  Operation,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import { COSMOS_EXPLORER_URL, type CosmosExplorerNetwork } from '@/constants/explorer';
import type { NetworkId } from '@/constants/networks';
import { coingeckoBase } from '@/lib/endpoints';
import { memoForDisplay, memoToSign, type MemoKind } from '@/lib/memo';
import { tNow } from '@/lib/i18n';

// A network is identified by an id; built-ins are testnet/public, plus any
// custom networks the user adds (own Horizon + passphrase).
export type StellarNetwork = string;

export interface NetConfig {
  id: string;
  label: string;
  horizon: string;
  passphrase: string;
  friendbot?: string;
  custom?: boolean;
}

/**
 * The id of the mainnet entry, named because code selects it rather than merely offering
 * it. A bare `'public'` at those call sites is a string that has to agree with the table
 * below and cannot be checked against it.
 */
export const MAINNET_ID = 'public';

export const BUILTIN_NETWORKS: NetConfig[] = [
  {
    id: 'testnet',
    label: 'Testnet',
    horizon: 'https://horizon-testnet.stellar.org',
    passphrase: Networks.TESTNET,
    friendbot: 'https://friendbot.stellar.org',
  },
  {
    id: MAINNET_ID,
    label: 'Mainnet',
    horizon: 'https://horizon.stellar.org',
    passphrase: Networks.PUBLIC,
  },
];

/** All available networks (built-ins + the user's custom ones). */
export function allNetworks(custom: NetConfig[]): NetConfig[] {
  return [...BUILTIN_NETWORKS, ...custom];
}

/** Resolve a network id to its config (falls back to testnet). */
export function resolveNetwork(id: string, custom: NetConfig[]): NetConfig {
  return allNetworks(custom).find((n) => n.id === id) ?? BUILTIN_NETWORKS[0];
}

/**
 * The CosmosPay key environment a network maps to: mainnet (public passphrase) -> 'prod',
 * everything else (testnet / custom dev nets) -> 'dev'. Compares the passphrase so a custom
 * mainnet node still resolves to 'prod'.
 */
export function networkEnv(cfg: NetConfig): 'dev' | 'prod' {
  return cfg.passphrase === Networks.PUBLIC ? 'prod' : 'dev';
}

/** A ledger as the community server names it: the two public ones, by passphrase. */
export type LedgerName = 'public' | 'testnet';

/**
 * The name servers use for the ledger a passphrase belongs to, or null for a custom
 * network — which a server only ever serves as its default, so naming none is right.
 */
export function ledgerName(passphrase: string): LedgerName | null {
  if (passphrase === Networks.PUBLIC) return 'public';
  if (passphrase === Networks.TESTNET) return 'testnet';
  return null;
}

export function getServer(cfg: NetConfig): Horizon.Server {
  return new Horizon.Server(cfg.horizon);
}

export interface TokenBalance {
  code: string; // "XLM" for native, otherwise the asset code
  issuer: string | null;
  balance: string; // human string, e.g. "123.4500000"
  isNative: boolean;
  buyingLiabilities?: string;
}

export interface AccountState {
  exists: boolean; // false until the account is funded on-chain
  balances: TokenBalance[];
  xlm: number; // native balance as a number (0 if not funded)
  subentryCount: number;
}

function isNotFound(err: unknown): boolean {
  const e = err as { name?: string; response?: { status?: number } };
  return e?.name === 'NotFoundError' || e?.response?.status === 404;
}

/** Load balances for a public key. Brand-new keys 404 until funded — handled. */
export async function getAccountState(
  cfg: NetConfig,
  publicKey: string,
): Promise<AccountState> {
  const server = getServer(cfg);
  try {
    const acc = await server.loadAccount(publicKey);
    const balances: TokenBalance[] = acc.balances
      // Only spendable tokens: native XLM + credit assets. Liquidity-pool-share balances
      // (`liquidity_pool_shares`) have NO asset_code — they'd surface as an undefined
      // `code` and crash the asset list, and they aren't a token you can send anyway.
      .filter((b: any) => b.asset_type === 'native' || b.asset_type === 'credit_alphanum4' || b.asset_type === 'credit_alphanum12')
      .map((b: any) => {
        const isNative = b.asset_type === 'native';
        return {
          code: isNative ? 'XLM' : b.asset_code,
          issuer: isNative ? null : b.asset_issuer,
          balance: b.balance,
          isNative,
          buyingLiabilities: b.buying_liabilities,
        };
      });
    const native = balances.find((b) => b.isNative);
    return {
      exists: true,
      balances,
      xlm: native ? parseFloat(native.balance) : 0,
      subentryCount: (acc as any).subentry_count ?? 0,
    };
  } catch (err) {
    if (isNotFound(err)) {
      return { exists: false, balances: [], xlm: 0, subentryCount: 0 };
    }
    throw err;
  }
}

export interface SendParams {
  cfg: NetConfig;
  secret: string;
  /**
   * The ACCOUNT the transaction is sourced from — never derived from `secret`. After a
   * SEP-30 recovery the key that signs is a new signer on the old account, so its own
   * address is an unfunded one and Horizon answers 404 for it.
   */
  account: string;
  destination: string;
  amount: string; // in XLM
  memo?: string;
  /** 'text' (default) or 'id'. A SEP-7 MEMO_ID must stay an id — see lib/memo.ts. */
  memoKind?: MemoKind;
}

/**
 * Turn a (value, kind) pair into the SDK memo, applying the byte-accurate limit.
 *
 * With NO memo to attach the wallet signs its own: `Cosmos Pay Wallet v1.5.0`, so a
 * transaction says on chain which client built it and which release. That default is
 * only ever reached when the field is genuinely empty — a memo the user typed, and a
 * memo a SEP-7 request carried, are both left exactly as they are.
 *
 * The rule matters more than it looks: a memo is routinely an exchange's deposit
 * reference, so a client that overwrote one would credit somebody's deposit to nobody.
 * Hence `normalizeMemo` first, default second, and never the other way round.
 *
 * Returns null only if the default itself does not survive normalization, which would
 * mean an empty {@link MEMO_SIGNATURE} — a transaction with no memo, exactly as before.
 */
function buildMemo(value?: string, kind: MemoKind = 'text'): Memo | null {
  // The same function the review screens read, so what they show is what is signed.
  const m = memoToSign(value ?? '', kind);
  if (!m) return null;
  return m.kind === 'id' ? Memo.id(m.value) : Memo.text(m.value);
}

/** Send native XLM. Creates the destination account if it doesn't exist yet. */
export async function sendXlm({
  cfg,
  secret,
  account,
  destination,
  amount,
  memo,
  memoKind,
}: SendParams): Promise<{ hash: string }> {
  const server = getServer(cfg);
  const keypair = Keypair.fromSecret(secret);

  const source = await server.loadAccount(account);

  // Does the destination already exist? Decides createAccount vs payment.
  let destExists = true;
  try {
    await server.loadAccount(destination);
  } catch (err) {
    if (isNotFound(err)) destExists = false;
    else throw err;
  }

  let fee = BASE_FEE;
  try {
    fee = String(await server.fetchBaseFee());
  } catch {
    /* keep BASE_FEE fallback */
  }

  const builder = new TransactionBuilder(source, {
    fee,
    networkPassphrase: cfg.passphrase,
  });

  if (destExists) {
    builder.addOperation(
      Operation.payment({
        destination,
        asset: Asset.native(),
        amount: normalizeAmount(amount),
      }),
    );
  } else {
    // New accounts need >= 1 XLM to meet the base reserve.
    builder.addOperation(
      Operation.createAccount({
        destination,
        startingBalance: normalizeAmount(amount),
      }),
    );
  }

  const memoOp = buildMemo(memo, memoKind);
  if (memoOp) builder.addMemo(memoOp);

  const tx = builder.setTimeout(180).build();
  tx.sign(keypair);

  try {
    const res = await server.submitTransaction(tx);
    return { hash: res.hash };
  } catch (err) {
    throw new Error(parseHorizonError(err));
  }
}

export interface PaymentParams {
  cfg: NetConfig;
  secret: string;
  /**
   * The ACCOUNT the transaction is sourced from — see {@link SendParams.account}.
   */
  account: string;
  destination: string;
  amount: string;
  memo?: string;
  /** 'text' (default) or 'id'. A SEP-7 MEMO_ID must stay an id — see lib/memo.ts. */
  memoKind?: MemoKind;
  /** null/undefined = native XLM; otherwise a credit asset (requires dest trustline). */
  asset?: { code: string; issuer: string } | null;
}

/**
 * Send a payment in any asset. Native XLM creates the destination account when
 * it doesn't exist yet; credit assets require the destination to exist and to
 * already trust the asset (otherwise Horizon rejects with op_no_trust).
 */
export async function sendPayment({
  cfg,
  secret,
  account,
  destination,
  amount,
  memo,
  memoKind,
  asset,
}: PaymentParams): Promise<{ hash: string }> {
  if (!asset || asset.code === 'XLM' || !asset.issuer) {
    return sendXlm({ cfg, secret, account, destination, amount, memo, memoKind });
  }
  const server = getServer(cfg);
  const keypair = Keypair.fromSecret(secret);
  const source = await server.loadAccount(account);

  let fee = BASE_FEE;
  try {
    fee = String(await server.fetchBaseFee());
  } catch {
    /* keep BASE_FEE fallback */
  }

  const builder = new TransactionBuilder(source, { fee, networkPassphrase: cfg.passphrase }).addOperation(
    Operation.payment({
      destination,
      asset: new Asset(asset.code, asset.issuer),
      amount: normalizeAmount(amount),
    }),
  );
  const memoOp = buildMemo(memo, memoKind);
  if (memoOp) builder.addMemo(memoOp);

  const tx = builder.setTimeout(180).build();
  tx.sign(keypair);
  try {
    const res = await server.submitTransaction(tx);
    return { hash: res.hash };
  } catch (err) {
    throw new Error(parseHorizonError(err));
  }
}

/* ----------------------- raw transaction signing ----------------------- */

export interface TxSummary {
  source: string;
  fee: string;
  memo: string;
  operations: string[]; // operation type names
  signatures: number;
}

/** Decode an XDR envelope for display (does not sign). Throws on malformed input. */
export function inspectXdr(cfg: NetConfig, xdr: string): TxSummary {
  const tx: any = TransactionBuilder.fromXDR(xdr.trim(), cfg.passphrase);
  const ops: any[] = Array.isArray(tx.operations) ? tx.operations : [];
  let memo = '';
  try {
    memo = memoForDisplay(tx.memo);
  } catch {
    /* an unreadable memo shows as none */
  }
  return {
    source: tx.source ?? '',
    fee: String(tx.fee ?? ''),
    memo,
    operations: ops.map((o) => String(o.type)),
    signatures: Array.isArray(tx.signatures) ? tx.signatures.length : 0,
  };
}

/** Sign an XDR with the active secret and return the signed XDR (base64). */
export function signXdr(cfg: NetConfig, secret: string, xdr: string): string {
  const tx = TransactionBuilder.fromXDR(xdr.trim(), cfg.passphrase);
  tx.sign(Keypair.fromSecret(secret));
  return tx.toXDR();
}

/** Submit a (signed) XDR envelope to the network. */
export async function submitXdr(cfg: NetConfig, xdr: string): Promise<{ hash: string }> {
  const server = getServer(cfg);
  const tx = TransactionBuilder.fromXDR(xdr.trim(), cfg.passphrase);
  try {
    const res = await server.submitTransaction(tx as any);
    return { hash: res.hash };
  } catch (err) {
    throw new Error(parseHorizonError(err));
  }
}

/** Stellar amounts allow at most 7 decimal places. */
export function normalizeAmount(amount: string): string {
  const n = Number(amount);
  if (!Number.isFinite(n) || n <= 0) throw new Error(tNow('tx.badAmount'));
  return n.toFixed(7).replace(/\.?0+$/, '') || '0';
}

function parseHorizonError(err: unknown): string {
  const e = err as {
    response?: { data?: { extras?: { result_codes?: any }; title?: string } };
    message?: string;
  };
  const codes = e?.response?.data?.extras?.result_codes;
  if (codes) {
    const op = Array.isArray(codes.operations) ? codes.operations.join(', ') : '';
    // Horizon's result codes are a stable API vocabulary, so they map to i18n keys.
    // An unmapped code falls through to the generic line WITH the raw code in it —
    // visible, never swallowed.
    const map: Record<string, string> = {
      op_underfunded: 'tx.err.underfunded',
      op_no_destination: 'tx.err.noDestination',
      op_low_reserve: 'tx.err.lowReserve',
      tx_insufficient_balance: 'tx.err.insufficientBalance',
      tx_bad_seq: 'tx.err.badSequence',
    };
    const code = op || codes.transaction;
    if (code && map[code]) return tNow(map[code]);
    return tNow('tx.err.rejected', { code: op || codes.transaction || 'error' });
  }
  return e?.message || tNow('tx.err.submitFailed');
}

/** Testnet only: fund a fresh account with free XLM via Friendbot. */
export async function fundWithFriendbot(cfg: NetConfig, publicKey: string): Promise<void> {
  if (!cfg.friendbot) {
    throw new Error(tNow('tx.err.friendbotTestnetOnly'));
  }
  const res = await fetch(`${cfg.friendbot}/?addr=${encodeURIComponent(publicKey)}`);
  if (!res.ok) {
    throw new Error(tNow('tx.err.friendbotFailed'));
  }
}

/**
 * Testnet only: top up an account that ALREADY exists.
 *
 * Friendbot only creates accounts — asked to fund an existing one, its `createAccount`
 * fails. So a throwaway account is created by Friendbot and merged straight into
 * `destination`, which keeps its address and receives the throwaway's whole balance. The
 * throwaway's key lives only in this call, signs this one merge, and is gone with it.
 */
export async function topUpFromFriendbot(cfg: NetConfig, destination: string): Promise<{ hash: string }> {
  const temp = Keypair.random();
  await fundWithFriendbot(cfg, temp.publicKey());
  const server = getServer(cfg);
  const source = await server.loadAccount(temp.publicKey());
  const builder = new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: cfg.passphrase }).addOperation(
    Operation.accountMerge({ destination }),
  );
  const memoOp = buildMemo();
  if (memoOp) builder.addMemo(memoOp);
  const tx = builder.setTimeout(180).build();
  tx.sign(temp);
  try {
    const res = await server.submitTransaction(tx);
    return { hash: res.hash };
  } catch (err) {
    throw new Error(parseHorizonError(err));
  }
}

/** Add (or remove, with limit '0') a trustline so the account can hold an asset. */
export async function addTrustline({
  cfg,
  secret,
  account,
  code,
  issuer,
  limit,
}: {
  cfg: NetConfig;
  secret: string;
  /** The account that holds the trustline — see {@link SendParams.account}. */
  account: string;
  code: string;
  issuer: string;
  limit?: string;
}): Promise<{ hash: string }> {
  const server = getServer(cfg);
  const keypair = Keypair.fromSecret(secret);
  const source = await server.loadAccount(account);

  let fee = BASE_FEE;
  try {
    fee = String(await server.fetchBaseFee());
  } catch {
    /* fallback */
  }

  const builder = new TransactionBuilder(source, { fee, networkPassphrase: cfg.passphrase }).addOperation(
    Operation.changeTrust({ asset: new Asset(code, issuer), limit }),
  );
  // The same signature the payments carry. There is no memo to displace here — a
  // trustline has no counterparty and no reference — so this is purely the wallet
  // saying, on chain, that it built the transaction.
  const memoOp = buildMemo();
  if (memoOp) builder.addMemo(memoOp);

  const tx = builder.setTimeout(180).build();
  tx.sign(keypair);

  try {
    const res = await server.submitTransaction(tx);
    return { hash: res.hash };
  } catch (err) {
    throw new Error(parseHorizonError(err));
  }
}

/**
 * Resolve the canonical issuer for an asset code on this network by asking
 * Horizon which issuer has the most holders. Avoids hard-coding issuers that
 * differ between mainnet/testnet (and lets testnet variants resolve too).
 * Returns null when no issuer for that code exists on the network.
 */
export async function resolveAssetIssuer(cfg: NetConfig, code: string): Promise<string | null> {
  const server = getServer(cfg);
  try {
    const res = await server.assets().forCode(code).limit(200).call();
    const recs = ((res as any).records ?? []) as any[];
    if (!recs.length) return null;
    const score = (r: any) =>
      Number(r.accounts?.authorized ?? 0) +
      Number(r.accounts?.authorized_to_maintain_liabilities ?? 0) +
      Number(r.num_claimable_balances ?? 0);
    recs.sort((a, b) => score(b) - score(a));
    return recs[0]?.asset_issuer ?? null;
  } catch {
    return null;
  }
}

/**
 * Cosmos Explorer's network for the wallet's Stellar network (`constants/explorer.ts`). It knows
 * the two built-in ones; a custom network has no explorer, and its links are empty.
 */
function explorerNetwork(cfg: NetConfig): CosmosExplorerNetwork | null {
  if (cfg.id === 'public') return 'stellar';
  if (cfg.id === 'testnet') return 'stellar-testnet';
  return null;
}

export function explorerTxUrl(cfg: NetConfig, hash: string): string {
  const net = explorerNetwork(cfg);
  return net ? `${COSMOS_EXPLORER_URL}/${net}/tx/${hash}` : '';
}

export function explorerAccountUrl(cfg: NetConfig, pub: string): string {
  const net = explorerNetwork(cfg);
  return net ? `${COSMOS_EXPLORER_URL}/${net}/account/${pub}` : '';
}

/* --------------------------- operation history -------------------------- */

/** A single money movement for an account, normalized for display. Newest first. */
export interface HistoryOp {
  id: string;
  kind: 'sent' | 'received' | 'swap' | 'create' | 'other' | 'fee';
  createdAt: string; // ISO
  code: string; // primary (received/sent) asset code
  amount: string;
  fromCode?: string; // swap only: the asset spent
  fromAmount?: string;
  counterparty: string | null; // the other account (null for self-swaps)
  hash: string;
  failed: boolean; // the operation's transaction failed on submit
  feeKind?: 'swap' | 'liquidity'; // when kind === 'fee': what the commission is for
  // Set only on a row the wallet recorded itself (lib/activityJournal.ts); absent, it is Stellar's.
  network?: NetworkId; // where the transaction is
  explorer?: string | null; // its link, on its own network's explorer
  fromNetwork?: NetworkId; // a swap: where it was paid
  toNetwork?: NetworkId; // a swap: where it arrives
  estimated?: boolean; // a swap's output is still the quote's estimate
  status?: 'pending' | 'refunded'; // a swap still on its way, or paid back
}

function assetCodeOf(type?: string, code?: string): string {
  return !type || type === 'native' ? 'XLM' : code || '?';
}

/** Normalize a Horizon payment record into a HistoryOp (null for ones we don't show). */
function normalizeHistoryOp(r: any, pub: string): HistoryOp | null {
  // Commission/fee payments carry a TEXT memo like "Cosmos Liquidity Commission" or
  // "Cosmos Swap Commission". The memo rides along when the payments query joins the
  // transaction (see getHistory); if it isn't present the text is '' and nothing is
  // relabelled (safe fallback).
  // The SDK renames the joined transaction to `transaction_attr` (a plain object) and
  // keeps `transaction` as a lazy-loader FUNCTION — so read the memo from _attr first.
  const txObj = r.transaction_attr && typeof r.transaction_attr === 'object'
    ? r.transaction_attr
    : typeof r.transaction === 'object' && r.transaction
      ? r.transaction
      : null;
  const memoText = txObj && txObj.memo != null ? String(txObj.memo) : '';
  const isFee = /commission|comisi[oó]n/i.test(memoText);
  // Distinguish the commission kind so the row can say "Comisión de swap/liquidez".
  const feeKind: HistoryOp['feeKind'] = isFee
    ? /liquid/i.test(memoText) ? 'liquidity' : /swap/i.test(memoText) ? 'swap' : undefined
    : undefined;
  // With includeFailed, ops carry `transaction_successful`; false = the tx was rejected.
  const base = { id: String(r.id), createdAt: r.created_at, hash: r.transaction_hash, failed: r.transaction_successful === false, feeKind };
  switch (r.type) {
    case 'payment': {
      const sent = r.from === pub;
      return { ...base, kind: isFee ? 'fee' : sent ? 'sent' : 'received', code: assetCodeOf(r.asset_type, r.asset_code), amount: r.amount, counterparty: sent ? r.to : r.from };
    }
    case 'create_account': {
      const sent = r.funder === pub;
      return { ...base, kind: sent ? 'sent' : 'create', code: 'XLM', amount: r.starting_balance, counterparty: sent ? r.account : r.funder };
    }
    case 'path_payment_strict_send':
    case 'path_payment_strict_receive': {
      const destCode = assetCodeOf(r.asset_type, r.asset_code);
      const srcCode = assetCodeOf(r.source_asset_type, r.source_asset_code);
      if (r.from === pub && r.to === pub) {
        return { ...base, kind: 'swap', code: destCode, amount: r.amount, fromCode: srcCode, fromAmount: r.source_amount, counterparty: null };
      }
      const sent = r.from === pub;
      return { ...base, kind: isFee ? 'fee' : sent ? 'sent' : 'received', code: sent ? srcCode : destCode, amount: sent ? (r.source_amount ?? r.amount) : r.amount, counterparty: sent ? r.to : r.from };
    }
    case 'account_merge':
      return { ...base, kind: 'other', code: 'XLM', amount: '', counterparty: r.into ?? null };
    default:
      return null;
  }
}

/**
 * Recent money movements for an account (payments, path-payments/swaps, account creation),
 * newest first. Best-effort: returns [] on any error (offline / account not found).
 */
export async function getHistory(cfg: NetConfig, pub: string, limit = 40): Promise<HistoryOp[]> {
  try {
    const server = getServer(cfg);
    // includeFailed surfaces operations whose transaction was rejected on submit.
    // join('transactions') embeds each op's transaction so we can read its memo
    // (used to flag commission/"Cosmos Liquidity Pool" fee payments).
    const res: any = await server.payments().forAccount(pub).includeFailed(true).join('transactions').order('desc').limit(limit).call();
    const recs: any[] = res.records ?? [];
    const out: HistoryOp[] = [];
    for (const r of recs) {
      const item = normalizeHistoryOp(r, pub);
      if (item) out.push(item);
    }
    return out;
  } catch {
    return [];
  }
}

/* ----------------------------- price feed ------------------------------ */

export interface PriceInfo {
  usd: number;
  change24h: number; // percent
}

// Stellar-ecosystem assets, plus the native coins of the other chains the phrase holds
// (Solana, Monad) so their balances count toward the portfolio. Base is dev-mode-overridable
// (see lib/endpoints).
const COINGECKO_PATH =
  '/api/v3/simple/price?ids=stellar,usd-coin,euro-coin,aquarius,solana,monad&vs_currencies=usd&include_24hr_change=true';

// USDT does not exist as a native Stellar asset — Stellar's fiat stables are USDC & EURC.
const CG_IDS: Record<string, string> = {
  XLM: 'stellar',
  USDC: 'usd-coin',
  EURC: 'euro-coin',
  AQUA: 'aquarius',
  SOL: 'solana',
  MON: 'monad',
};

/** Best-effort price fetch. Returns {} on failure (offline / rate-limited). */
export async function getPrices(): Promise<Record<string, PriceInfo>> {
  try {
    const res = await fetch(coingeckoBase() + COINGECKO_PATH, { headers: { accept: 'application/json' } });
    if (!res.ok) return {};
    const data = await res.json();
    const out: Record<string, PriceInfo> = {};
    for (const [sym, id] of Object.entries(CG_IDS)) {
      const row = data[id];
      if (row) out[sym] = { usd: row.usd ?? 0, change24h: row.usd_24h_change ?? 0 };
    }
    return out;
  } catch {
    return {};
  }
}
