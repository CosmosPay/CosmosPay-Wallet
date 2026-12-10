/**
 * A Solana request a site made over WalletConnect, read against the wallet as it is NOW: the
 * message as it will be signed, or each transaction decoded into what it does (who pays the fee
 * and how much at most, which instructions move this account's SOL or tokens, which programs it
 * calls that the wallet cannot read) and what must be refused or acknowledged before signing. The
 * Solana counterpart of `src/lib/evmReview.ts`, on the same principle: decode before signing,
 * refuse what hands the account over, acknowledge what outlives the click.
 *
 * Refused, never signed:
 *   - a transaction that does not need this account's signature, or that does not parse to its
 *     last byte;
 *   - a System `Assign` of this account (it would belong to a program from then on);
 *   - a durable nonce (`AdvanceNonceAccount`): a signature that never expires, held by the site;
 *   - a fee above `WC_SOLANA_FEE_CAP_LAMPORTS` when this wallet pays it (signatures plus the
 *     priority fee the compute budget asks for, at the most compute it may use);
 *   - a "message" that reads as a transaction: its signature would be the transaction's.
 *
 * Acknowledged (the person ticks it): an instruction of a program the wallet cannot read, a token
 * allowance, an authority handed over, a burn, an account created with this wallet's SOL, a token
 * transfer of a mint the registry does not list, a message that is not text.
 *
 * Pure: the lookup tables a v0 transaction loads are read by the caller (`solanaRequestTables`
 * names them) and handed in, so `tests/unit/walletConnectSolana.test.ts` reaches all of it. The signing
 * is `src/lib/solanaDappSign.ts`.
 */
import { base58, base64 } from '@scure/base';
import { CHAIN_TOKENS_BY_NET, type ChainNet, type ChainToken } from '@/constants/chains';
import { EVM_ERR } from '@/constants/evmDapp';
import {
  SOLANA_DEFAULT_IX_COMPUTE_UNITS,
  SOLANA_LAMPORTS_PER_SIGNATURE,
  SOLANA_MAX_COMPUTE_UNITS,
  SOLANA_MAX_TX_BYTES,
  WC_SOLANA_FEE_CAP_LAMPORTS,
  WC_SOLANA_MAX_MESSAGE_BYTES,
  WC_SOLANA_MAX_TXS,
  WC_SOLANA_SIGN_METHODS,
  type WcSolanaSignMethod,
} from '@/constants/walletConnectSolana';
import { messagePreview } from '@/lib/evmDapp';
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  COMPUTE_BUDGET_PROGRAM_ID,
  MEMO_PROGRAM_IDS,
  SYSTEM_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  isSolanaTxOrMessage,
  parseSolanaMessage,
  parseSolanaTx,
  type SolanaMessage,
} from '@/lib/solanaTx';

/* ------------------------------------------------------------------ refusals */

/**
 * A request the wallet will not sign: `key` is the i18n key the sheet shows, `message` the English
 * text the site gets with `code` (the JSON-RPC / provider codes the EVM requests use too).
 */
export class SolanaDappRefused extends Error {
  readonly key: string;
  readonly code: number;
  constructor(key: string, message: string, code: number = EVM_ERR.invalidParams) {
    super(message);
    this.key = key;
    this.code = code;
    this.name = 'SolanaDappRefused';
  }
}

function refuse(key: string, message: string, code?: number): never {
  throw new SolanaDappRefused(key, message, code);
}
function badParams(message: string): never {
  throw new SolanaDappRefused('approve.evm.err.params', message);
}

/* -------------------------------------------------------------- instructions */

/** A token amount as far as the instruction says: its mint and decimals when it names them. */
interface TokenAmount {
  amount: bigint;
  mint: string | null;
  decimals: number | null;
  /** The registry's symbol for the mint, when the registry lists it in this mode. */
  symbol: string | null;
}

/** One instruction, decoded as far as the wallet can read it. */
export type SolanaIx =
  | { kind: 'solTransfer'; from: string; to: string; lamports: bigint }
  | ({ kind: 'tokenTransfer'; source: string; destination: string; authority: string } & TokenAmount)
  | ({ kind: 'tokenApprove'; account: string; delegate: string; owner: string } & TokenAmount)
  | { kind: 'tokenRevoke'; account: string }
  | { kind: 'tokenSetAuthority'; account: string; authority: string; newAuthority: string | null }
  | { kind: 'tokenClose'; account: string; destination: string; authority: string }
  | ({ kind: 'tokenBurn'; account: string; authority: string } & TokenAmount)
  | { kind: 'syncNative'; account: string }
  | { kind: 'createAta'; payer: string; owner: string; mint: string; symbol: string | null }
  | { kind: 'createAccount'; from: string; account: string; lamports: bigint; owner: string }
  | { kind: 'computeBudget' }
  | { kind: 'memo'; text: string; hex: boolean }
  | { kind: 'program'; program: string; accounts: number; data: Uint8Array };

/** A transaction a site asked to sign, as the wallet read it. */
export interface SolanaTxReview {
  version: 'legacy' | 0;
  feePayer: string;
  /** This wallet pays the fee. */
  paysFee: boolean;
  /** The most this wallet may pay in fees, in lamports (0 when another account pays them). */
  feeMax: bigint;
  /** The signers besides this wallet: their signatures are the site's to supply. */
  otherSigners: string[];
  blockhash: string;
  instructions: SolanaIx[];
  /** The transaction exactly as the site sent it: what gets signed. */
  wire: Uint8Array;
}

const u32 = (b: Uint8Array, at: number): number => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16)) + b[at + 3] * 0x1000000;
const u64 = (b: Uint8Array, at: number): bigint => {
  let v = 0n;
  for (let i = 7; i >= 0; i -= 1) v = (v << 8n) | BigInt(b[at + i]);
  return v;
};
const key32 = (b: Uint8Array, at: number): string => base58.encode(b.subarray(at, at + 32));

/** The registry's symbol for `mint` in `env`, or null. */
function symbolOf(mint: string | null, tokens: readonly ChainToken[]): string | null {
  return (mint && tokens.find((t) => t.asset === mint)?.symbol) || null;
}

/**
 * A message's accounts, in the order its instructions index them: the static keys, then the
 * entries its lookup tables load, every table's writable ones before every table's read-only ones.
 */
function resolveAccounts(m: SolanaMessage, tables: ReadonlyMap<string, readonly string[]>): string[] {
  const keys = [...m.keys];
  for (const pick of ['writable', 'readonly'] as const) {
    for (const l of m.lookups) {
      const entries = tables.get(l.table);
      if (!entries) refuse('wc.sol.err.tables', 'An address lookup table the transaction uses could not be read.', EVM_ERR.internal);
      for (const i of l[pick]) {
        if (i >= entries.length) refuse('wc.sol.err.tables', 'The transaction names an entry its lookup table does not have.');
        keys.push(entries[i]);
      }
    }
  }
  return keys;
}

/** Read one instruction. `us` is this wallet's address; `tokens` the registry's tokens in the mode. */
function decodeIx(
  program: string,
  accounts: string[],
  data: Uint8Array,
  us: string,
  tokens: readonly ChainToken[],
): SolanaIx {
  const generic = (): SolanaIx => ({ kind: 'program', program, accounts: accounts.length, data });
  const tokenAmount = (amount: bigint, mint: string | null, decimals: number | null): TokenAmount => ({ amount, mint, decimals, symbol: symbolOf(mint, tokens) });

  if (program === SYSTEM_PROGRAM_ID) {
    if (data.length < 4) return generic();
    const tag = u32(data, 0);
    if (tag === 4) refuse('wc.sol.err.nonce', 'Durable nonce transactions are not signed: they never expire.');
    // Assign hands the account to a program; Allocate gives it data, after which it can no longer pay fees.
    if ((tag === 1 || tag === 8) && accounts[0] === us) refuse('wc.sol.err.assign', 'The transaction would hand this account to a program.', EVM_ERR.unauthorized);
    if (tag === 2 && data.length === 12 && accounts.length >= 2) return { kind: 'solTransfer', from: accounts[0], to: accounts[1], lamports: u64(data, 4) };
    if (tag === 0 && data.length === 52 && accounts.length >= 2) {
      return { kind: 'createAccount', from: accounts[0], account: accounts[1], lamports: u64(data, 4), owner: key32(data, 20) };
    }
    return generic();
  }

  if (program === TOKEN_PROGRAM_ID || program === TOKEN_2022_PROGRAM_ID) {
    const tag = data[0];
    const a = accounts;
    if (tag === 3 && data.length === 9 && a.length >= 3) return { kind: 'tokenTransfer', source: a[0], destination: a[1], authority: a[2], ...tokenAmount(u64(data, 1), null, null) };
    if (tag === 12 && data.length === 10 && a.length >= 4) {
      return { kind: 'tokenTransfer', source: a[0], destination: a[2], authority: a[3], ...tokenAmount(u64(data, 1), a[1], data[9]) };
    }
    if (tag === 4 && data.length === 9 && a.length >= 3) return { kind: 'tokenApprove', account: a[0], delegate: a[1], owner: a[2], ...tokenAmount(u64(data, 1), null, null) };
    if (tag === 13 && data.length === 10 && a.length >= 4) {
      return { kind: 'tokenApprove', account: a[0], delegate: a[2], owner: a[3], ...tokenAmount(u64(data, 1), a[1], data[9]) };
    }
    if (tag === 5 && data.length === 1 && a.length >= 2) return { kind: 'tokenRevoke', account: a[0] };
    if (tag === 6 && a.length >= 2 && ((data.length === 3 && data[2] === 0) || (data.length === 35 && data[2] === 1))) {
      return { kind: 'tokenSetAuthority', account: a[0], authority: a[1], newAuthority: data[2] === 1 ? key32(data, 3) : null };
    }
    if (tag === 9 && data.length === 1 && a.length >= 3) return { kind: 'tokenClose', account: a[0], destination: a[1], authority: a[2] };
    if (tag === 8 && data.length === 9 && a.length >= 3) return { kind: 'tokenBurn', account: a[0], authority: a[2], ...tokenAmount(u64(data, 1), a[1], null) };
    if (tag === 15 && data.length === 10 && a.length >= 3) return { kind: 'tokenBurn', account: a[0], authority: a[2], ...tokenAmount(u64(data, 1), a[1], data[9]) };
    if (tag === 17 && data.length === 1 && a.length >= 1) return { kind: 'syncNative', account: a[0] };
    return generic();
  }

  if (program === ASSOCIATED_TOKEN_PROGRAM_ID) {
    // Create (no data, or 0) and CreateIdempotent (1): [payer, account, owner, mint, system, token program].
    if ((data.length === 0 || (data.length === 1 && data[0] <= 1)) && accounts.length >= 6) {
      return { kind: 'createAta', payer: accounts[0], owner: accounts[2], mint: accounts[3], symbol: symbolOf(accounts[3], tokens) };
    }
    return generic();
  }

  if (program === COMPUTE_BUDGET_PROGRAM_ID) return { kind: 'computeBudget' };
  if (MEMO_PROGRAM_IDS.includes(program)) return { kind: 'memo', ...messagePreview(data) };
  return generic();
}

/**
 * The most a transaction's fees may come to, in lamports: every signature's fee, plus the
 * priority fee its compute-unit price asks for at the most compute it may use (its own limit, or
 * the default per instruction up to the transaction's maximum).
 */
export function solanaFeeMax(m: SolanaMessage, programs: readonly string[]): bigint {
  let limit: bigint | null = null;
  let microLamports = 0n;
  let others = 0n;
  m.instructions.forEach((ix, i) => {
    if (programs[i] !== COMPUTE_BUDGET_PROGRAM_ID) {
      others += 1n;
      return;
    }
    if (ix.data[0] === 2 && ix.data.length === 5) limit = BigInt(u32(ix.data, 1));
    if (ix.data[0] === 3 && ix.data.length === 9) microLamports = u64(ix.data, 1);
  });
  const fallback = others * SOLANA_DEFAULT_IX_COMPUTE_UNITS;
  const units = limit ?? (fallback < SOLANA_MAX_COMPUTE_UNITS ? fallback : SOLANA_MAX_COMPUTE_UNITS);
  const priority = (units * microLamports + 999_999n) / 1_000_000n;
  return BigInt(m.required) * SOLANA_LAMPORTS_PER_SIGNATURE + priority;
}

/** The lookup tables a v0 transaction loads (none for a legacy one, or one that does not parse). */
export function solanaTxTables(wire: Uint8Array): string[] {
  try {
    return parseSolanaMessage(parseSolanaTx(wire).message).lookups.map((l) => l.table);
  } catch {
    return [];
  }
}

/**
 * Read one transaction a site sent, for `us` in `env`. Throws a `SolanaDappRefused` for anything in
 * the header's refusal list; everything else comes back decoded.
 */
export function reviewSolanaTx(wire: Uint8Array, us: string, env: ChainNet, tables: ReadonlyMap<string, readonly string[]>): SolanaTxReview {
  if (wire.length > SOLANA_MAX_TX_BYTES) badParams('The transaction is larger than a Solana transaction can be.');
  let m: SolanaMessage;
  try {
    m = parseSolanaMessage(parseSolanaTx(wire).message);
  } catch {
    return badParams('The transaction could not be read.');
  }
  const signers = m.keys.slice(0, m.required);
  if (!signers.includes(us)) refuse('wc.sol.err.notSigner', 'The transaction does not need the signature of this account.', EVM_ERR.unauthorized);
  const keys = resolveAccounts(m, tables);
  const at = (i: number) => {
    if (i >= keys.length) badParams('An instruction names an account the transaction does not have.');
    return keys[i];
  };
  const tokens = CHAIN_TOKENS_BY_NET[env].solana;
  const programs = m.instructions.map((ix) => at(ix.program));
  const instructions = m.instructions.map((ix, i) => decodeIx(programs[i], ix.accounts.map(at), ix.data, us, tokens));
  const paysFee = signers[0] === us;
  const feeMax = paysFee ? solanaFeeMax(m, programs) : 0n;
  if (feeMax > WC_SOLANA_FEE_CAP_LAMPORTS) refuse('approve.evm.err.fee', 'The network fee is above the wallet cap.', EVM_ERR.internal);
  return {
    version: m.version,
    feePayer: signers[0],
    paysFee,
    feeMax,
    otherSigners: signers.filter((s) => s !== us),
    blockhash: m.blockhash,
    instructions,
    wire,
  };
}

/* ------------------------------------------------------------------ requests */

/** A message a site asked to sign, as it will be signed (the bytes) and as it is shown. */
export interface SolanaMessageReview {
  bytes: Uint8Array;
  text: string;
  hex: boolean;
}

/**
 * A Solana request as the wallet read it: the message or the transactions, the account that signs,
 * and, when it cannot be approved, why (`refusal`, an i18n key; `refusalMessage` and `refusalCode`
 * for the site), the shape `EvmReview` has, so one rejection path answers both.
 */
export interface SolanaReview {
  method: WcSolanaSignMethod;
  env: ChainNet;
  account: string | null;
  message: SolanaMessageReview | null;
  txs: SolanaTxReview[];
  refusal: string | null;
  refusalMessage: string;
  refusalCode: number;
}

export interface SolanaReviewInput {
  method: string;
  params: unknown;
  /** The wallet's Solana address in its current mode; null when it has none. */
  account: string | null;
  env: ChainNet;
  /** The lookup tables the transactions load, by address (`solanaRequestTables`). */
  tables?: ReadonlyMap<string, readonly string[]>;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function decodeTx(raw: unknown): Uint8Array {
  if (typeof raw !== 'string' || !raw || raw.length > SOLANA_MAX_TX_BYTES * 2) return badParams('Expected a base64 transaction.');
  try {
    return base64.decode(raw);
  } catch {
    return badParams('The transaction is not base64.');
  }
}

/**
 * The transactions a request carries, as bytes: `transaction` (base64; the deprecated
 * instruction-list fields are never read, they cannot express a versioned transaction and the
 * wallet signs only what it decodes), or `transactions` for `signAllTransactions`.
 */
function requestTxs(method: WcSolanaSignMethod, p: Record<string, unknown>): Uint8Array[] {
  if (method === 'solana_signAllTransactions') {
    const list = p.transactions;
    if (!Array.isArray(list) || list.length === 0) return badParams('Expected a list of base64 transactions.');
    if (list.length > WC_SOLANA_MAX_TXS) refuse('wc.sol.err.tooMany', `At most ${WC_SOLANA_MAX_TXS} transactions per request.`);
    return list.map(decodeTx);
  }
  return [decodeTx(p.transaction)];
}

/** The lookup tables the request's transactions load, to read before `reviewSolanaRequest`. */
export function solanaRequestTables(method: string, params: unknown): string[] {
  if (!isObject(params) || !(WC_SOLANA_SIGN_METHODS as readonly string[]).includes(method) || method === 'solana_signMessage') return [];
  try {
    return [...new Set(requestTxs(method as WcSolanaSignMethod, params).flatMap(solanaTxTables))];
  } catch {
    return [];
  }
}

/** Read a Solana request against the wallet as it is now. Never throws: a refusal is a field. */
export function reviewSolanaRequest({ method: raw, params, account, env, tables = new Map() }: SolanaReviewInput): SolanaReview {
  const method = raw as WcSolanaSignMethod;
  const view: SolanaReview = { method, env, account, message: null, txs: [], refusal: null, refusalMessage: '', refusalCode: EVM_ERR.invalidParams };
  try {
    if (!(WC_SOLANA_SIGN_METHODS as readonly string[]).includes(raw)) refuse('approve.evm.err.method', `Unsupported method: ${raw}`, EVM_ERR.unsupported);
    if (!account) refuse('wc.sol.err.noAccount', 'This wallet has no Solana account yet.', EVM_ERR.unauthorized);
    if (!isObject(params)) badParams('Expected an object of parameters.');
    // The account a site names must be the session's; a request may also leave it out.
    if (params.pubkey !== undefined && params.pubkey !== account) {
      refuse('approve.evm.err.from', 'The request names another account than the connected one.', EVM_ERR.unauthorized);
    }
    if (method === 'solana_signMessage') {
      const raw58 = params.message;
      if (typeof raw58 !== 'string' || !raw58 || raw58.length > WC_SOLANA_MAX_MESSAGE_BYTES * 2) badParams('Expected a base58 message.');
      let bytes: Uint8Array;
      try {
        bytes = base58.decode(raw58);
      } catch {
        badParams('The message is not base58.');
      }
      if (bytes.length === 0 || bytes.length > WC_SOLANA_MAX_MESSAGE_BYTES) badParams('The message is empty or too long.');
      if (isSolanaTxOrMessage(bytes)) refuse('wc.sol.err.messageIsTx', 'The message is a Solana transaction; it is not signed as a message.', EVM_ERR.unauthorized);
      return { ...view, message: { bytes, ...messagePreview(bytes) } };
    }
    const txs = requestTxs(method, params).map((wire) => reviewSolanaTx(wire, account, env, tables));
    return { ...view, txs };
  } catch (e) {
    return { ...view, ...refusalOf(e) };
  }
}

function refusalOf(e: unknown): Pick<SolanaReview, 'refusal' | 'refusalMessage' | 'refusalCode'> {
  if (e instanceof SolanaDappRefused) return { refusal: e.key, refusalMessage: e.message, refusalCode: e.code };
  return { refusal: 'approve.evm.err.params', refusalMessage: e instanceof Error ? e.message : String(e), refusalCode: EVM_ERR.invalidParams };
}

/* --------------------------------------------------------------------- notes */

/** A warning the sheet shows in red: an i18n key. */
export interface SolanaWarning {
  key: string;
}

/**
 * Whether an instruction must be acknowledged before `us` signs it, and the warning it carries:
 * null for what moves only what the rows show (a SOL transfer, a registry token's transfer, a
 * memo, the compute budget, opening a token account, closing one into this wallet).
 */
export function solanaIxWarning(ix: SolanaIx, us: string): SolanaWarning | null {
  switch (ix.kind) {
    case 'program':
      return { key: 'wc.sol.warnProgram' };
    case 'tokenApprove':
      return ix.owner === us ? { key: 'approve.evm.warnAllowance' } : null;
    case 'tokenSetAuthority':
      return ix.authority === us ? { key: 'wc.sol.warnAuthority' } : null;
    case 'tokenBurn':
      return ix.authority === us ? { key: 'wc.sol.warnBurn' } : null;
    case 'tokenClose':
      return ix.authority === us && ix.destination !== us ? { key: 'wc.sol.warnClose' } : null;
    case 'createAccount':
      return ix.from === us ? { key: 'wc.sol.warnCreateAccount' } : null;
    case 'tokenTransfer':
      return ix.authority === us && !ix.symbol ? { key: 'wc.sol.warnUnknownToken' } : null;
    default:
      return null;
  }
}

export interface SolanaReviewNotes {
  needsAck: boolean;
  /** Everything the sheet paints red, each once, in the order the transactions name them. */
  warnings: SolanaWarning[];
}

export function solanaReviewNotes(review: SolanaReview): SolanaReviewNotes {
  const warnings: SolanaWarning[] = [];
  const add = (w: SolanaWarning | null) => {
    if (w && !warnings.some((x) => x.key === w.key)) warnings.push(w);
  };
  const us = review.account ?? '';
  for (const tx of review.txs) for (const ix of tx.instructions) add(solanaIxWarning(ix, us));
  if (review.message?.hex) add({ key: 'wc.sol.warnMessageHex' });
  return { needsAck: warnings.length > 0, warnings };
}

/** What a failed Solana approval tells the site: its code and an English message. */
export function solanaFailure(e: unknown): { code: number; message: string } {
  if (e instanceof SolanaDappRefused) return { code: e.code, message: e.message };
  return { code: EVM_ERR.internal, message: e instanceof Error ? e.message : String(e) };
}
