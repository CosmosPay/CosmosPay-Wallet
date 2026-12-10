/**
 * EIP-5792 (the Wallet Call API) over WalletConnect, the parts with no SDK and no network in them:
 * what the wallet says it can do (`wallet_getCapabilities`), how a batch is read and when it is
 * refused (`wallet_sendCalls`), and how its status is told (`wallet_getCallsStatus`). The sending
 * is `sendDappBatch` (`src/lib/evmDappSend.ts`); the state, `src/state/walletConnectRpc.ts`.
 *
 * The decision, and why. The 0x account is an EOA: one transaction runs one call. Making several
 * calls atomic would take a smart account or an EIP-7702 delegation of the account to a contract,
 * which hands the account's control to that contract's code on every chain it is signed for; the
 * wallet does not do that. So, as EIP-5792 v2 lets an EOA do honestly:
 *   - `atomic` is reported `unsupported` on every chain the session holds;
 *   - a batch with `atomicRequired: true` is refused with 5760 before anything is shown;
 *   - any other batch is ONE approval listing every call, each read by `reviewEvmRequest` exactly
 *     as an `eth_sendTransaction` is (the same refusals, warnings and acknowledgement), then sent
 *     as one transaction per call, in order; its id answers `wallet_getCallsStatus` with every
 *     receipt and `atomic: false`.
 * A site that requires atomicity (AppKit's lab hides its "Send Calls (Atomic Batch)" test unless
 * `atomic` is `supported` or `ready`) falls back to `eth_sendTransaction`, as EIP-5792 tells it to.
 *
 * Pure, so `tests/unit/walletConnectCalls.test.ts` reaches it.
 */
import type { ChainNet } from '@/constants/chains';
import { EVM_ERR } from '@/constants/evmDapp';
import {
  WC_CALLS_ATOMIC_STATUS,
  WC_CALLS_ERR,
  WC_CALLS_ID_MAX_CHARS,
  WC_CALLS_KEEP_MAX,
  WC_CALLS_KEEP_MS,
  WC_CALLS_MAX,
  WC_CALLS_STATUS,
  WC_CALLS_VERSION,
} from '@/constants/walletConnectCalls';
import type { EvmReceipt } from '@/lib/chainRpc';
import { parseChainId, parseQuantity } from '@/lib/evmDappChains';
import { evmReviewNotes, reviewEvmRequest, type EvmReview, type EvmWarning } from '@/lib/evmReview';
import { isEvmAddress } from '@/lib/evmTx';

/** A batch the wallet will not take: the EIP-5792 / EIP-1193 `code` and an English `message` for the site; `key` is what the person reads. */
export class CallsRefused extends Error {
  readonly code: number;
  readonly key: string;
  constructor(code: number, message: string, key = 'wc.calls.err.refused') {
    super(message);
    this.code = code;
    this.key = key;
    this.name = 'CallsRefused';
  }
}

function refuse(code: number, message: string, key?: string): never {
  throw new CallsRefused(code, message, key);
}
function badParams(message: string): never {
  throw new CallsRefused(EVM_ERR.invalidParams, message);
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const hexChain = (id: number) => `0x${id.toString(16)}`;

/** A capabilities object whose every entry is marked optional: the wallet supports none. */
function onlyOptional(caps: unknown): boolean {
  if (caps === undefined || caps === null) return true;
  if (!isObject(caps)) badParams('Invalid "capabilities".');
  return Object.values(caps).every((c) => isObject(c) && c.optional === true);
}

/* ----------------------------------------------------------- capabilities */

export type WcCapabilities = Record<string, { atomic: { status: string } }>;

/**
 * `wallet_getCapabilities` for `account`: per chain asked (all the session holds when none is),
 * the `atomic` capability as an EOA has it. A chain the session does not hold is left out, never
 * an error (EIP-5792); another address than the session's is 4100.
 */
export function wcCapabilities(params: unknown, held: readonly number[], account: string): WcCapabilities {
  const [address, chainIds] = Array.isArray(params) ? params : [];
  if (typeof address !== 'string' || !isEvmAddress(address)) badParams('Expected an address.');
  if (!sameAddress(address, account)) refuse(EVM_ERR.unauthorized, 'The address is not connected.');
  if (chainIds !== undefined && !Array.isArray(chainIds)) badParams('Expected a list of chain ids.');
  const asked = Array.isArray(chainIds) ? chainIds.map((c) => parseChainId(c)).filter((n): n is number => n !== null) : [...held];
  const out: WcCapabilities = {};
  for (const id of asked) if (held.includes(id)) out[hexChain(id)] = { atomic: { status: WC_CALLS_ATOMIC_STATUS } };
  return out;
}

/* ----------------------------------------------------------- sendCalls */

export interface WcCall {
  to: string | null;
  data: string;
  value: bigint;
}

/** `wallet_sendCalls` as the wallet read it. */
export interface SendCallsRequest {
  version: string;
  /** The site's id for the batch; null when the wallet is to make one up. */
  id: string | null;
  chainId: number;
  calls: WcCall[];
}

/**
 * Read `wallet_sendCalls`'s parameters for a request that arrived on `chainId` from `account`'s
 * session. Throws `CallsRefused` with the EIP's code: -32602 for a malformed batch, 4100 for
 * another `from`, 5710 for another chain, 5700 for a capability not marked optional (the wallet
 * supports none), 5740 past `WC_CALLS_MAX` calls, 5760 when atomicity is required.
 */
export function parseSendCalls(params: unknown, chainId: number, account: string): SendCallsRequest {
  const p = Array.isArray(params) ? params[0] : undefined;
  if (!isObject(p)) return badParams('Expected a batch object.');
  if (typeof p.version !== 'string' || !p.version) badParams('Missing "version".');
  const named = parseChainId(p.chainId);
  if (named === null) badParams('Invalid "chainId".');
  if (named !== chainId) refuse(WC_CALLS_ERR.unsupportedChain, 'The batch names another chain than the session request.');
  if (p.from !== undefined && p.from !== null && (typeof p.from !== 'string' || !isEvmAddress(p.from) || !sameAddress(p.from, account))) {
    refuse(EVM_ERR.unauthorized, 'The "from" address is not the connected account.');
  }
  if (p.atomicRequired !== undefined && typeof p.atomicRequired !== 'boolean') badParams('Invalid "atomicRequired".');
  if (p.id !== undefined && p.id !== null && (typeof p.id !== 'string' || !p.id || p.id.length > WC_CALLS_ID_MAX_CHARS)) badParams('Invalid "id".');
  if (!Array.isArray(p.calls) || p.calls.length === 0) badParams('Expected a list of calls.');
  const rawCalls: unknown[] = p.calls;
  if (!onlyOptional(p.capabilities) || rawCalls.some((c) => isObject(c) && !onlyOptional(c.capabilities))) {
    refuse(WC_CALLS_ERR.unsupportedCapability, 'The batch requires a capability this wallet does not support.', 'wc.calls.err.capability');
  }
  if (rawCalls.length > WC_CALLS_MAX) refuse(WC_CALLS_ERR.tooLarge, `At most ${WC_CALLS_MAX} calls per batch.`);
  if (p.atomicRequired === true) refuse(WC_CALLS_ERR.atomicUnsupported, 'This wallet cannot execute calls atomically.', 'wc.calls.err.atomic');
  const calls = rawCalls.map((c): WcCall => {
    if (!isObject(c)) return badParams('Expected a call object.');
    if (c.to !== undefined && c.to !== null && typeof c.to !== 'string') badParams('Invalid "to".');
    if (c.data !== undefined && c.data !== null && typeof c.data !== 'string') badParams('Invalid "data".');
    const value = c.value === undefined || c.value === null ? 0n : parseQuantity(c.value);
    if (value === null) return badParams('Invalid "value".');
    return { to: typeof c.to === 'string' ? c.to : null, data: typeof c.data === 'string' ? c.data : '0x', value };
  });
  return { version: p.version, id: typeof p.id === 'string' ? p.id : null, chainId, calls };
}

/**
 * A batch as the approval shows it: every call read by `reviewEvmRequest` as the
 * `eth_sendTransaction` it will be, and the first refusal among them as the batch's own (the
 * fields `EvmReview` has, so one rejection path answers both).
 */
export interface CallsReview {
  env: ChainNet;
  account: string | null;
  chainId: number;
  /** The site's id, or null. */
  id: string | null;
  calls: EvmReview[];
  refusal: string | null;
  refusalMessage: string;
  refusalCode: number;
}

export function reviewCalls(request: SendCallsRequest, account: string | null, env: ChainNet): CallsReview {
  const calls = request.calls.map((c) =>
    reviewEvmRequest({
      method: 'eth_sendTransaction',
      params: [{ from: account ?? undefined, to: c.to ?? undefined, data: c.data, value: `0x${c.value.toString(16)}` }],
      chainId: request.chainId,
      account,
      env,
    }),
  );
  const refused = calls.find((c) => c.refusal);
  return {
    env,
    account,
    chainId: request.chainId,
    id: request.id,
    calls,
    refusal: refused?.refusal ?? null,
    refusalMessage: refused?.refusalMessage ?? '',
    refusalCode: refused?.refusalCode ?? EVM_ERR.invalidParams,
  };
}

/** What the batch's approval says beyond its rows: every call's warnings, each once, and whether any needs the acknowledgement. */
export function callsReviewNotes(review: CallsReview): { needsAck: boolean; warnings: EvmWarning[] } {
  const warnings: EvmWarning[] = [];
  let needsAck = false;
  for (const call of review.calls) {
    const notes = evmReviewNotes(call, null);
    needsAck ||= notes.needsAck;
    for (const w of notes.warnings) if (!warnings.some((x) => x.key === w.key)) warnings.push(w);
  }
  return { needsAck, warnings };
}

/* ------------------------------------------------------------- batches */

/** A batch the wallet sent for a site, kept for `wallet_getCallsStatus`. */
export interface CallsBatch {
  id: string;
  /** The site that sent it, by host: ids are unique per site, and only that site is answered. */
  site: string;
  chainId: number;
  from: string;
  /** How many calls the batch carried. */
  calls: number;
  /** The hashes of the calls sent, in order; fewer than `calls` when the batch stopped early. */
  hashes: string[];
  /** When it was sent (ms since the epoch). */
  at: number;
}

/** A batch id nobody can guess (EIP-5792 asks it be unpredictable): 32 random bytes, hex. */
export function newBatchId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return `0x${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** The batches still worth keeping at `now`: the last 24 hours, the newest `WC_CALLS_KEEP_MAX`. */
export function keptBatches(batches: readonly CallsBatch[], now: number): CallsBatch[] {
  return batches
    .filter((b) => now - b.at < WC_CALLS_KEEP_MS && b.at <= now)
    .sort((a, b) => b.at - a.at)
    .slice(0, WC_CALLS_KEEP_MAX);
}

/** Read the kept batches back; anything that is not one is dropped. */
export function readBatches(raw: string | null): CallsBatch[] {
  let list: unknown;
  try {
    list = raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  return list.filter(
    (b): b is CallsBatch =>
      isObject(b) &&
      typeof b.id === 'string' &&
      typeof b.site === 'string' &&
      typeof b.chainId === 'number' &&
      typeof b.from === 'string' &&
      typeof b.calls === 'number' &&
      Array.isArray(b.hashes) &&
      b.hashes.every((h) => typeof h === 'string') &&
      typeof b.at === 'number',
  );
}

/** The batch `wallet_getCallsStatus` asks about, for `site`; 5730 when there is none. */
export function batchFor(params: unknown, batches: readonly CallsBatch[], site: string): CallsBatch {
  const id = Array.isArray(params) ? params[0] : undefined;
  if (typeof id !== 'string' || !id) return badParams('Expected a batch id.');
  const batch = batches.find((b) => b.id === id && b.site === site);
  if (!batch) return refuse(WC_CALLS_ERR.unknownId, 'Unknown batch id.');
  return batch;
}

/** `wallet_getCallsStatus`'s answer. */
export interface CallsStatus {
  version: string;
  id: string;
  chainId: string;
  status: number;
  atomic: false;
  receipts: EvmReceipt[];
}

/**
 * A batch's status from its receipts (one per hash, null while not mined): pending while any is
 * missing; confirmed when every call was sent and succeeded; reverted when every one sent
 * reverted; partial otherwise (some succeeded, some reverted or were never sent).
 */
export function callsStatus(batch: CallsBatch, receipts: readonly (EvmReceipt | null)[]): CallsStatus {
  const mined = receipts.filter((r): r is EvmReceipt => r !== null);
  const ok = (r: EvmReceipt) => BigInt(r.status) === 1n;
  let status: number;
  if (!batch.hashes.length) status = WC_CALLS_STATUS.offchainFailure;
  else if (mined.length < batch.hashes.length) status = WC_CALLS_STATUS.pending;
  else if (batch.hashes.length === batch.calls && mined.every(ok)) status = WC_CALLS_STATUS.confirmed;
  else if (!mined.some(ok)) status = WC_CALLS_STATUS.reverted;
  else status = WC_CALLS_STATUS.partial;
  return { version: WC_CALLS_VERSION, id: batch.id, chainId: hexChain(batch.chainId), status, atomic: false, receipts: mined };
}
