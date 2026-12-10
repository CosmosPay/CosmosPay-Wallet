/**
 * The WalletConnect requests beyond the EVM signatures, handed here by `src/state/useWalletConnect.ts`:
 *
 *   - the `solana` namespace: routed by `src/lib/walletConnectSolana.ts`, read by
 *     `src/lib/solanaReview.ts` (with the lookup tables a v0 transaction loads, read from the
 *     mode's node first), approved on its own sheet, signed by the store behind the gate;
 *   - EIP-5792's calls: `wallet_getCapabilities` and `wallet_getCallsStatus` answered without a
 *     sheet, `wallet_sendCalls` read call by call (`src/lib/walletConnectCalls.ts`) and approved
 *     ONCE for the whole batch, whose record is kept for its status.
 *
 * Same rules as the hook: a request is checked against the session, the binding and the wallet as
 * it is when it arrives, and again when it is approved; the acknowledgement is enforced here, not
 * only by the disabled button; a refusal answers the site with its code and says why to the person.
 * And the same way back: a request that came by a link (`src/lib/walletConnectLinks.ts`) ends the
 * link's wait when it arrives and hands the person back to the site once answered, whether it was
 * answered on its sheet (`returnAfter`) or without one (`answered`).
 */
import type { ChainNet } from '@/constants/chains';
import { EVM_ERR } from '@/constants/evmDapp';
import { WC_CALLS_ERR, WC_CALLS_KEY } from '@/constants/walletConnectCalls';
import { storageGet, storageSet } from '@/lib/storage';
import { WC_ERR, chainIdOf, wcChains, wcRouteRequest, wcVerifyState, type WcError } from '@/lib/walletConnect';
import { wcSolanaAccounts, wcSolanaRoute } from '@/lib/walletConnectSolana';
import { wcClient, type WcRequestEvent, type WcSession } from '@/lib/walletConnectClient';
import type { CallsBatch } from '@/lib/walletConnectCalls';
import type { SolanaReview } from '@/lib/solanaReview';
import type { WalletConnectDeps, WcPeer, WcPending } from '@/state/useWalletConnect';

type PendingSolana = Extract<WcPending, { kind: 'solana' }>;
type PendingCalls = Extract<WcPending, { kind: 'calls' }>;
type Answer = { ok: true; value: unknown } | { ok: false; error: WcError };

/** What the hook lends this module: its view of the wallet now, its queue, and the way back to the site. */
export interface WcRpcContext {
  deps: () => WalletConnectDeps;
  /** The session `topic` was approved for the wallet, mode and account active now. */
  bindingCurrent: (topic: string) => boolean;
  enqueue: (p: WcPending) => boolean;
  /** Whether request `id` is (still) waiting. */
  queued: (id: number) => boolean;
  /** Take request `id` off the queue. */
  finish: (id: number) => void;
  respond: (topic: string, id: number, answer: Answer) => Promise<void>;
  /** Request `id` was answered with no sheet: a link that announced it ends, and the person goes back to the site. */
  answered: (id: number, peer: WcPeer) => void;
  /** A request answered on its sheet: back to the site when it came by a link. */
  returnAfter: (p: { kind: string; id: number; peer: WcPeer }) => void;
  /** Whether a failure was for want of a network (the relay down, the device offline, a timeout). */
  netFailure: (e: unknown) => boolean;
}

/** A refusal's text for the person: its i18n key when it carries one, else its message. */
export function wcFailureText(e: unknown, t: WalletConnectDeps['t'], fallback: string): string {
  const key = (e as { key?: unknown } | null)?.key;
  return typeof key === 'string' ? t(key) : fallback;
}

const siteOf = (peer: WcPeer) => peer.host || peer.name;

/* ------------------------------------------------------------------ Solana */

/**
 * Read a Solana request as the wallet is now: the lookup tables its v0 transactions load come
 * from the mode's node, owned by the lookup-table program or not read at all (an unread table is
 * a refusal in the review, never a guess).
 */
export async function readSolana(method: string, params: unknown, account: string | null, env: ChainNet): Promise<SolanaReview> {
  const lib = await import('@/lib/solanaReview');
  const tables = new Map<string, string[]>();
  const names = lib.solanaRequestTables(method, params);
  if (names.length) {
    try {
      const [{ solanaAccounts }, { ADDRESS_LOOKUP_TABLE_PROGRAM_ID, lookupTableAddresses }] = await Promise.all([import('@/lib/chainRpc'), import('@/lib/solanaTx')]);
      for (const [address, state] of await solanaAccounts(names, { net: env })) {
        if (state?.owner === ADDRESS_LOOKUP_TABLE_PROGRAM_ID) tables.set(address, lookupTableAddresses(state.data));
      }
    } catch {
      /* the review refuses what it cannot resolve */
    }
  }
  return lib.reviewSolanaRequest({ method, params, account, env, tables });
}

/** A request on a Solana chain: answered (the account), refused, or read and queued for its sheet. */
export async function onSolanaRequest(
  ctx: WcRpcContext,
  ev: WcRequestEvent,
  session: WcSession,
  peer: WcPeer,
  refuse: (error: WcError, key: string) => Promise<void>,
): Promise<void> {
  const { env, solanaAccount } = ctx.deps();
  const { request, chainId } = ev.params;
  const route = wcSolanaRoute(session, chainId, request.method, env, solanaAccount);
  if (!route.ok) return refuse(route.error, route.key);
  if (!ctx.bindingCurrent(ev.topic) || !solanaAccount) return refuse(WC_ERR.unsupportedAccounts, 'wc.err.account');
  if (!route.sign) {
    await ctx.respond(ev.topic, ev.id, { ok: true, value: wcSolanaAccounts(solanaAccount) });
    return ctx.answered(ev.id, peer);
  }
  const review = await readSolana(route.method, request.params, solanaAccount, env);
  const added = ctx.enqueue({
    kind: 'solana',
    id: ev.id,
    topic: ev.topic,
    peer,
    verify: wcVerifyState(ev.verifyContext),
    chain: chainId,
    method: request.method,
    params: request.params,
    review,
  });
  if (!added && !ctx.queued(ev.id)) await refuse(WC_ERR.userRejected, 'wc.err.busy');
}

/** Approve a Solana request: read again against the wallet now, then signed (and sent) behind the gate. */
export async function approveSolana(ctx: WcRpcContext, p: PendingSolana, ack: boolean): Promise<void> {
  const { env, solanaAccount, t, flash, signSolana } = ctx.deps();
  const kit = await wcClient();
  const session = kit.getActiveSessions()[p.topic];
  const site = siteOf(p.peer);
  const fail = async (error: WcError, msg: string) => {
    ctx.finish(p.id);
    await ctx.respond(p.topic, p.id, { ok: false, error }).catch(() => {});
    flash(msg, 'err');
  };
  if (!session || !ctx.bindingCurrent(p.topic)) return fail(WC_ERR.unsupportedAccounts, t('wc.err.account', { site }));
  if (p.verify === 'threat') return fail(WC_ERR.userRejected, t('wc.verify.threat'));
  const route = wcSolanaRoute(session, p.chain, p.method, env, solanaAccount);
  if (!route.ok) return fail(route.error, t(route.key, { site }));
  const review = await readSolana(p.method, p.params, solanaAccount, env);
  if (review.refusal) return fail({ code: review.refusalCode, message: review.refusalMessage || 'Refused.' }, t(review.refusal));
  const { solanaReviewNotes, solanaFailure } = await import('@/lib/solanaReview');
  // A disabled button is a hint; this is the enforcement.
  if (solanaReviewNotes(review).needsAck && !ack) return;
  try {
    const value = await signSolana(review, p.peer);
    if (value === null) return; // the gate was not passed: the request keeps waiting
    ctx.finish(p.id);
    await ctx.respond(p.topic, p.id, { ok: true, value });
    flash(t(p.method === 'solana_signAndSendTransaction' ? 'wc.sent' : 'wc.signed'), 'ok');
    ctx.returnAfter(p);
  } catch (e) {
    const failure = solanaFailure(e);
    await fail(failure, ctx.netFailure(e) ? t('wc.err.offline') : wcFailureText(e, t, failure.message));
  }
}

/* ------------------------------------------------------------------ EIP-5792 */

async function loadBatches(): Promise<CallsBatch[]> {
  const { readBatches } = await import('@/lib/walletConnectCalls');
  return readBatches(await storageGet(WC_CALLS_KEY).catch(() => null));
}

async function saveBatch(batch: CallsBatch): Promise<void> {
  const { keptBatches } = await import('@/lib/walletConnectCalls');
  const next = keptBatches([batch, ...(await loadBatches())], Date.now());
  await storageSet(WC_CALLS_KEY, JSON.stringify(next)).catch(() => {});
}

/** The chain ids a session holds that the wallet signs on in `env`. */
function heldChains(session: WcSession, env: ChainNet): number[] {
  const ours = new Set(wcChains(env));
  return [...new Set(session.namespaces?.eip155?.chains ?? [])]
    .filter((c) => ours.has(c))
    .map((c) => chainIdOf(c))
    .filter((n): n is number => n !== null);
}

/**
 * An EIP-5792 request that `wcRouteRequest` let through (a chain of the session, its account, a
 * method it holds). The two reads are answered at once, and their errors go to the site alone;
 * a batch is read, refused with its EIP-5792 code (said to the person too), or queued for its sheet.
 */
export async function onCallsRequest(
  ctx: WcRpcContext,
  ev: WcRequestEvent,
  session: WcSession,
  peer: WcPeer,
  chainId: number,
  refuse: (error: WcError, key: string) => Promise<void>,
): Promise<void> {
  const { env, account } = ctx.deps();
  const { request } = ev.params;
  const lib = await import('@/lib/walletConnectCalls');
  const site = siteOf(peer);
  const answer = async (a: Answer) => {
    await ctx.respond(ev.topic, ev.id, a);
    ctx.answered(ev.id, peer);
  };
  const errorOf = (e: unknown): WcError =>
    e instanceof lib.CallsRefused ? { code: e.code, message: e.message } : { code: EVM_ERR.internal, message: e instanceof Error ? e.message : String(e) };
  if (!account) return refuse(WC_ERR.unsupportedAccounts, 'wc.err.account');

  if (request.method === 'wallet_getCapabilities' || request.method === 'wallet_getCallsStatus') {
    try {
      if (request.method === 'wallet_getCapabilities') return await answer({ ok: true, value: lib.wcCapabilities(request.params, heldChains(session, env), account) });
      const batch = lib.batchFor(request.params, await loadBatches(), site);
      const [{ evmReceiptAt }, { evmDappChain }] = await Promise.all([import('@/lib/chainRpc'), import('@/lib/evmDappChains')]);
      const chain = evmDappChain(env, batch.chainId);
      if (!chain) throw new lib.CallsRefused(WC_CALLS_ERR.unknownId, 'Unknown batch id.');
      const receipts = await Promise.all(batch.hashes.map((h) => evmReceiptAt(chain.rpc, h)));
      return await answer({ ok: true, value: lib.callsStatus(batch, receipts) });
    } catch (e) {
      return answer({ ok: false, error: errorOf(e) });
    }
  }

  try {
    const parsed = lib.parseSendCalls(request.params, chainId, account);
    if (parsed.id !== null && (await loadBatches()).some((b) => b.site === site && b.id === parsed.id)) {
      throw new lib.CallsRefused(WC_CALLS_ERR.duplicateId, 'A batch with this id was already sent.');
    }
    const review = lib.reviewCalls(parsed, account, env);
    const added = ctx.enqueue({
      kind: 'calls',
      id: ev.id,
      topic: ev.topic,
      peer,
      verify: wcVerifyState(ev.verifyContext),
      chain: ev.params.chainId,
      method: request.method,
      params: request.params,
      review,
    });
    if (!added && !ctx.queued(ev.id)) await refuse(WC_ERR.userRejected, 'wc.err.busy');
  } catch (e) {
    await refuse(errorOf(e), e instanceof lib.CallsRefused ? e.key : 'wc.calls.err.refused');
  }
}

/**
 * Approve a batch: read again against the wallet now, then every call sent, in order, behind ONE
 * pass of the gate. The site gets the batch id as soon as the calls are sent (EIP-5792: never
 * after waiting for them to be final); when one stops the batch, the ones before it stay sent,
 * the site still gets the id (its status says how far it got), and the person is told.
 */
export async function approveCalls(ctx: WcRpcContext, p: PendingCalls, ack: boolean): Promise<void> {
  const { env, account, t, flash, sendCalls } = ctx.deps();
  const kit = await wcClient();
  const session = kit.getActiveSessions()[p.topic];
  const site = siteOf(p.peer);
  const fail = async (error: WcError, msg: string) => {
    ctx.finish(p.id);
    await ctx.respond(p.topic, p.id, { ok: false, error }).catch(() => {});
    flash(msg, 'err');
  };
  if (!session || !account || !ctx.bindingCurrent(p.topic)) return fail(WC_ERR.unsupportedAccounts, t('wc.err.account', { site }));
  if (p.verify === 'threat') return fail(WC_ERR.userRejected, t('wc.verify.threat'));
  const route = wcRouteRequest(session, p.chain, p.method, null, env, account);
  if (!route.ok) return fail(route.error, t(route.key, { site }));
  const [lib, { evmFailure }] = await Promise.all([import('@/lib/walletConnectCalls'), import('@/lib/evmReview')]);
  let review;
  try {
    review = lib.reviewCalls(lib.parseSendCalls(p.params, route.chainId, account), account, env);
  } catch (e) {
    const error = e instanceof lib.CallsRefused ? { code: e.code, message: e.message } : evmFailure(e);
    return fail(error, wcFailureText(e, t, error.message));
  }
  if (review.refusal) return fail({ code: review.refusalCode, message: review.refusalMessage || 'Refused.' }, t(review.refusal));
  if (lib.callsReviewNotes(review).needsAck && !ack) return;
  const id = review.id ?? lib.newBatchId();
  if ((await loadBatches()).some((b) => b.site === site && b.id === id)) {
    return fail({ code: WC_CALLS_ERR.duplicateId, message: 'A batch with this id was already sent.' }, t('wc.calls.err.refused'));
  }
  try {
    const sent = await sendCalls(review, p.peer);
    if (sent === null) return; // the gate was not passed: the request keeps waiting
    ctx.finish(p.id);
    await saveBatch({ id, site, chainId: review.chainId, from: account, calls: review.calls.length, hashes: sent.hashes, at: Date.now() });
    await ctx.respond(p.topic, p.id, { ok: true, value: { id } });
    if (sent.error) flash(t('wc.calls.partial', { sent: sent.hashes.length, total: review.calls.length }), 'err');
    else flash(t('wc.sent'), 'ok');
    ctx.returnAfter(p);
  } catch (e) {
    // The first call failed: nothing was sent.
    const failure = evmFailure(e);
    await fail(failure, ctx.netFailure(e) ? t('wc.err.offline') : wcFailureText(e, t, failure.message));
  }
}
