/**
 * WalletConnect's state: the sessions this wallet holds with sites, and the proposals and
 * requests waiting for the person. A slice of the store (`src/state/store.ts` composes it and
 * hands it the one thing it cannot do itself: sign, behind the signing gate).
 *
 * The rules are not here: what may be paired, offered and routed is `src/lib/walletConnect.ts`;
 * what a request asks, and whether it may be signed, `src/lib/evmReview.ts` — the reading the
 * extension's approval window makes too. This file only moves events between the SDK
 * (`src/lib/walletConnectClient.ts`) and the approval sheets (`src/features/walletconnect/`).
 *
 * A session is bound to the wallet, mode and account it was approved for (`WcBinding`, kept in
 * `lib/storage.ts`): after a wallet switch or a mode change it is kept but cannot sign — every
 * request is checked against the wallet as it is NOW (`wcRouteRequest`, `wcBindingCurrent`) —
 * until the person comes back to it or disconnects it in Settings → Connected sites.
 *
 * Besides EVM signatures a session may carry the wallet's Solana account (the `solana` namespace)
 * and EIP-5792's batched calls; their requests are handled by `src/state/walletConnectRpc.ts`.
 *
 * Listening only happens while the wallet is unlocked. A request that arrives while it is locked
 * stays with the SDK and is shown on the next unlock (`getPendingSessionRequests`); a proposal
 * that arrives then is not (the SDK keeps no Verify verdict for it) and the site shows its QR again.
 *
 * A site on the same phone opens the wallet by LINK instead of a QR (`src/lib/walletConnectLinks.ts`):
 * the link is held until the wallet is unlocked, a loader stands in for what it announced until
 * that arrives (`wcWait`), and once the person answers, the wallet hands them back to the site
 * (`wcReturnAction`). A 1-Click Auth request (`session_authenticate`, `src/lib/walletConnectAuth.ts`)
 * connects and signs the site in with one approval. Every call to the SDK is bounded in time and
 * a failure for want of a network says so (`src/lib/walletConnectNet.ts`): nothing spins forever.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChainNet } from '@/constants/chains';
import { WC_AUTO_LOOK_GAP_MS, WC_AUTO_LOOK_POLL_MS, WC_BINDINGS_KEY, WC_LINK_WAIT_MS, WC_NAMESPACE, WC_QUEUE_MAX, WC_RELAY_DOWN_NOTICE_MS, WC_SDK_TIMEOUT_MS } from '@/constants/walletConnect';
import { EVENT } from '@/constants/telemetry';
import { storageGet, storageSet } from '@/lib/storage';
import { reportError } from '@/lib/telemetry';
import { readText } from '@/lib/clipboard';
import { readPageCodes, readTabQr } from '@/lib/screenQr';
import { forgetWcLink, loadSeenWcLinks, rememberWcLink, wcLinkToOffer } from '@/lib/wcAutoLink';
import {
  WC_ERR,
  WC_PROPOSAL_ERRORS,
  chainIdOf,
  offeredChains,
  parseWcUri,
  wcBindingCurrent,
  wcMoveProblem,
  wcMovedNamespaces,
  wcProposalProblem,
  wcRouteRequest,
  wcSupported,
  wcSwitchTarget,
  wcVerifyState,
  type WcBinding,
  type WcError,
  type WcMoveProblem,
  type WcProposalProblem,
  type WcVerify,
} from '@/lib/walletConnect';
import type { EvmReview } from '@/lib/evmReview';
import type { SolanaReview } from '@/lib/solanaReview';
import type { SolanaDappResult } from '@/lib/solanaDappSign';
import type { CallsReview } from '@/lib/walletConnectCalls';
import type { DappBatchResult } from '@/lib/evmDappSend';
import { WC_CALLS_METHODS } from '@/constants/walletConnectCalls';
import { WC_SOLANA_NAMESPACE } from '@/constants/walletConnectSolana';
import { isWcSolanaChain, wcSolanaNamespace, wcSolanaSupported } from '@/lib/walletConnectSolana';
import { approveCalls, approveSolana, onCallsRequest, onSolanaRequest, wcFailureText, type WcRpcContext } from '@/state/walletConnectRpc';
import {
  wcApprovedNamespaces,
  wcClient,
  wcDispatchEnvelope,
  wcErrorResponse,
  wcOnRelay,
  wcResult,
  type WcAuthEvent,
  type WcProposalEvent,
  type WcRequestEvent,
  type WcSession,
} from '@/lib/walletConnectClient';
import type { WcAuthReview } from '@/lib/walletConnectAuth';
import { WC_REQUEST_KINDS, isWcRequestKind, parseWcLink, wcItemKey, wcLinkAwaits, wcReturnAction, type WcLink } from '@/lib/walletConnectLinks';
import { deviceOnline, onDeviceNetwork, onWcLink, returnToSite, wcSelfPage } from '@/lib/walletConnectNative';
import { wcNetFailure, wcWithin } from '@/lib/walletConnectNet';
import { buildKind, osName } from '@/lib/platform';

/** A site, as it describes itself. Its name is its claim; its host is what the person checks. */
export interface WcPeer {
  name: string;
  url: string;
  host: string;
  /** How the site's app is opened again (its metadata's `redirect`), for the way back after a link. */
  redirect?: { native?: string; universal?: string };
}

/** What every request carries, whatever it asks. */
interface WcRequestBase {
  id: number;
  topic: string;
  peer: WcPeer;
  verify: WcVerify;
  /** As the site sent them: what the request is checked against again before it is signed. */
  chain: string;
  method: string;
  params: unknown;
}

export type WcPending =
  | {
      kind: 'proposal';
      id: number;
      peer: WcPeer;
      verify: WcVerify;
      /** The chain ids the session would hold. */
      chains: number[];
      /** The session would hold the wallet's Solana account too. */
      solana: boolean;
      problem: WcProposalProblem | null;
      /**
       * A sign-in asked with the connection (`connect({ authentication })`, the SDK's newer 1-Click
       * Auth): each request read like a `session_authenticate` one, signed on approval and sent
       * with it. Null for a plain proposal.
       */
      auth: WcProposalAuth | null;
    }
  | (WcRequestBase & { kind: 'request'; review: EvmReview })
  // A Solana request, and an EIP-5792 batch: each read its own way, with the same refusal fields.
  | (WcRequestBase & { kind: 'solana'; review: SolanaReview })
  | (WcRequestBase & { kind: 'calls'; review: CallsReview })
  | {
      /** A 1-Click Auth: connect and sign in with one approval (`src/lib/walletConnectAuth.ts`). */
      kind: 'auth';
      id: number;
      peer: WcPeer;
      verify: WcVerify;
      review: WcAuthReview;
      /** As the site sent them: what the request is read against again before it is signed. */
      payload: unknown;
      expiry: number | null;
      verifiedOrigin: string | null;
    };

/** The sign-in requests a proposal carries, as read and as sent (read again on approval). */
export interface WcProposalAuth {
  reviews: WcAuthReview[];
  payloads: unknown[];
  expiry: number | null;
  verifiedOrigin: string | null;
}

type PendingProposal = Extract<WcPending, { kind: 'proposal' }>;
type PendingAuth = Extract<WcPending, { kind: 'auth' }>;
/** Any request a session sent (`WC_REQUEST_KINDS`): every kind carries the refusal fields a rejection answers with. */
type PendingAny = Extract<WcPending, { kind: (typeof WC_REQUEST_KINDS)[number] }>;
const isRequest = (p: WcPending): p is PendingAny => isWcRequestKind(p.kind);

/**
 * What a link that opened the wallet announced and the wallet waits for: a proposal or a 1-Click
 * Auth after a pairing link, a request (the one `requestId` names, or the next) after a request
 * link. `failed` when it did not arrive in `WC_LINK_WAIT_MS` or the pairing failed; `offline` when
 * that was for want of a network.
 */
export interface WcWait {
  kind: 'pair' | 'request' | 'any';
  requestId: number | null;
  failed: boolean;
  offline: boolean;
}

/**
 * Sessions approved for the account the person just switched away from: those that can follow
 * them (`topics`, to `account` and, for a session that also holds it, `solanaAccount`), and how
 * many cannot and why (`wcMoveProblem`): those stay bound to the account they were approved for.
 */
export interface WcMove {
  topics: string[];
  account: string;
  /** The Solana address the moved sessions would name; null when none of them holds Solana. */
  solanaAccount: string | null;
  stuck: Record<WcMoveProblem, number>;
}

export interface WcSessionView {
  topic: string;
  peer: WcPeer;
  /** The account it was approved for. */
  account: string | null;
  chains: number[];
  /** It holds the wallet's Solana account too. */
  solana: boolean;
  /** Approved for the wallet, mode and account active now: only then can it sign. */
  current: boolean;
}

export interface WalletConnectDeps {
  /** This build has a project id (`wcEnabled`). */
  enabled: boolean;
  /** A session is open (the wallet is unlocked). */
  active: boolean;
  walletId: string | null;
  env: ChainNet;
  /** The wallet's 0x account in the current mode. */
  account: string | null;
  t: (key: string, params?: Record<string, string | number>) => string;
  flash: (msg: string, kind?: 'ok' | 'err' | 'info') => void;
  /**
   * Sign or send what `review` asks, behind the signing gate. Null when the person did not get
   * past the gate (the request stays waiting); throws when it is refused or fails.
   */
  sign: (review: EvmReview, peer: WcPeer) => Promise<string | null>;
  /** The wallet's Solana address in the current mode. */
  solanaAccount: string | null;
  /** Sign (or sign and send) a Solana request, behind the gate; null when the gate was not passed. */
  signSolana: (review: SolanaReview, peer: WcPeer) => Promise<SolanaDappResult | null>;
  /** Send an EIP-5792 batch, one transaction per call, behind ONE pass of the gate; null when it was not passed. */
  sendCalls: (review: CallsReview, peer: WcPeer) => Promise<DappBatchResult | null>;
  /**
   * Sign every `personal_sign` in `reviews` behind ONE pass of the signing gate (a 1-Click Auth's
   * message, once per network). Null when the gate was not passed; throws when refused or failed.
   */
  signMessages: (reviews: EvmReview[], peer: WcPeer) => Promise<string[] | null>;
}

function peerOf(meta: { name?: unknown; url?: unknown; redirect?: unknown } | undefined): WcPeer {
  const url = typeof meta?.url === 'string' ? meta.url : '';
  let host = '';
  try {
    host = new URL(url).host;
  } catch {
    host = url;
  }
  const name = typeof meta?.name === 'string' && meta.name.trim() ? meta.name.trim() : host;
  const r = meta?.redirect && typeof meta.redirect === 'object' ? (meta.redirect as { native?: unknown; universal?: unknown }) : null;
  const redirect = r ? { native: typeof r.native === 'string' ? r.native : undefined, universal: typeof r.universal === 'string' ? r.universal : undefined } : undefined;
  return { name, url, host, redirect };
}

function chainsOfSession(s: WcSession): number[] {
  const ns = s.namespaces?.eip155;
  const chains = ns?.chains ?? ns?.accounts?.map((a) => a.split(':').slice(0, 2).join(':')) ?? [];
  return [...new Set(chains)].map((c) => chainIdOf(c)).filter((n): n is number => n !== null);
}

/** The request review (`lib/evmReview.ts`), loaded when a request arrives: it carries the curve. */
const reviewLib = () => import('@/lib/evmReview');

/** The 1-Click Auth reading (`lib/walletConnectAuth.ts`), loaded when one arrives: it carries the SDK's formatter. */
const authLib = () => import('@/lib/walletConnectAuth');

/** An SDK call, bounded: past `WC_SDK_TIMEOUT_MS` it is an error, never a hang. */
const sdk = <T>(p: Promise<T>, what: string): Promise<T> => wcWithin(p, WC_SDK_TIMEOUT_MS, what);

export function useWalletConnect(d: WalletConnectDeps) {
  // The queue lives in a ref (the event handlers need to know at once whether something was
  // added); the state mirrors it for rendering.
  const queueRef = useRef<WcPending[]>([]);
  const [queue, setQueue] = useState<WcPending[]>([]);
  const setQ = useCallback((next: WcPending[]) => {
    queueRef.current = next;
    setQueue(next);
  }, []);
  const [rawSessions, setRawSessions] = useState<WcSession[]>([]);
  const bindingsRef = useRef<Record<string, WcBinding>>({});
  const [bindings, setBindings] = useState<Record<string, WcBinding>>({});
  const [pairing, setPairing] = useState(false);
  // The pairing topic of the last link `wcPair` took, forgotten again if its proposal never comes.
  const pairTopicRef = useRef<string | null>(null);
  // Handlers registered once per unlock read the wallet as it is when an event arrives.
  const deps = useRef(d);
  deps.current = d;

  /* -------------------------------------- links, waits and the network (Gold) */

  /** What a link announced, while the wallet waits for it; `quiet` waits show no loader. */
  type WaitEntry = WcWait & { quiet: boolean; via: 'link' | 'linkMode'; seq: number };
  const waitRef = useRef<WaitEntry | null>(null);
  const [wait, setWaitView] = useState<WaitEntry | null>(null);
  const waitSeq = useRef(0);
  const setWait = useCallback((next: WaitEntry | null) => {
    waitRef.current = next;
    setWaitView(next);
  }, []);
  /** Items that came in by a link, and how: only those are handed back to the site once answered. */
  const viaRef = useRef(new Map<string, 'link' | 'linkMode'>());
  const [relayUp, setRelayUp] = useState(true);
  const relayUpRef = useRef(true);
  const [online, setOnline] = useState(deviceOnline);
  useEffect(() => onDeviceNetwork(setOnline), []);
  /** Whether a failure was for want of a network (the relay down, the device offline, a timeout). */
  const netFailure = (e: unknown) => wcNetFailure(e, relayUpRef.current, deviceOnline());

  const startWait = useCallback(
    (kind: WcWait['kind'], requestId: number | null, via: WaitEntry['via'], quiet: boolean): number => {
      const seq = ++waitSeq.current;
      setWait({ kind, requestId, failed: false, offline: false, quiet, via, seq });
      return seq;
    },
    [setWait],
  );
  const failWait = useCallback(
    (seq: number, offline: boolean) => {
      const w = waitRef.current;
      if (!w || w.seq !== seq) return;
      setWait(w.quiet ? null : { ...w, failed: true, offline });
    },
    [setWait],
  );
  /**
   * An item arrived: if it is what the link announced, the wait is over and the item goes back by
   * link once answered. True when it was (a request answered with no sheet uses that to go back).
   */
  const settleWait = useCallback(
    (p: { kind: WcPending['kind']; id: number }): boolean => {
      const w = waitRef.current;
      if (!w) return false;
      if (!wcLinkAwaits(w, p)) return false;
      viaRef.current.set(wcItemKey(p), w.via);
      setWait(null);
      return true;
    },
    [setWait],
  );
  // A wait that is not answered in time says so instead of spinning.
  useEffect(() => {
    if (!wait || wait.failed) return;
    const seq = wait.seq;
    const timer = setTimeout(() => failWait(seq, !relayUpRef.current || !deviceOnline()), WC_LINK_WAIT_MS);
    return () => clearTimeout(timer);
  }, [wait, failWait]);

  /**
   * After an item that came in by a link is answered: back to the site (its app, or whatever was
   * in front before on Android), or a note saying where to go (iOS). Link Mode's answer already
   * opens the site, and a QR's site is on another device: neither goes anywhere.
   */
  const returnAfter = useCallback((p: { kind: string; id: number; peer: WcPeer }) => {
    const via = viaRef.current.get(wcItemKey(p));
    viaRef.current.delete(wcItemKey(p));
    if (via !== 'link') return;
    const { t, flash } = deps.current;
    const note = () => flash(t('wc.backToSite', { site: p.peer.host || p.peer.name }), 'info');
    const action = wcReturnAction(p.peer.redirect, buildKind(), osName());
    if (action.kind === 'note') return note();
    if (action.kind === 'none') return;
    void returnToSite(action).then((ok) => {
      if (ok) return;
      if (action.kind === 'url' && osName() === 'android') void returnToSite({ kind: 'background' });
      else note();
    });
  }, []);

  const saveBindings = useCallback(async (next: Record<string, WcBinding>) => {
    bindingsRef.current = next;
    setBindings(next);
    await storageSet(WC_BINDINGS_KEY, JSON.stringify(next)).catch(() => {});
  }, []);

  const refreshSessions = useCallback(async () => {
    const kit = await wcClient();
    setRawSessions(Object.values(kit.getActiveSessions()));
  }, []);

  const enqueue = useCallback(
    (p: WcPending): boolean => {
      const q = queueRef.current;
      if (q.some((x) => wcItemKey(x) === wcItemKey(p)) || q.length >= WC_QUEUE_MAX) return false;
      setQ([...q, p]);
      settleWait(p);
      return true;
    },
    [setQ, settleWait],
  );
  const drop = useCallback((pred: (p: WcPending) => boolean) => setQ(queueRef.current.filter((p) => !pred(p))), [setQ]);

  const respond = useCallback(async (topic: string, id: number, result: { ok: true; value: unknown } | { ok: false; error: WcError }) => {
    const kit = await wcClient();
    await sdk(kit.respondSessionRequest({ topic, response: result.ok ? wcResult(id, result.value) : wcErrorResponse(id, result.error) }), 'respondSessionRequest');
  }, []);

  /** What `src/state/walletConnectRpc.ts` needs from this hook. */
  const rpc: WcRpcContext = useMemo(
    () => ({
      deps: () => deps.current,
      bindingCurrent: (topic) => {
        const { walletId, env, account } = deps.current;
        return wcBindingCurrent(bindingsRef.current[topic], walletId, env, account);
      },
      enqueue,
      queued: (id) => queueRef.current.some((x) => isRequest(x) && x.id === id),
      finish: (id) => drop((x) => isRequest(x) && x.id === id),
      respond,
      answered: (id, peer) => {
        if (settleWait({ kind: 'request', id })) returnAfter({ kind: 'request', id, peer });
      },
      returnAfter,
      netFailure: (e) => wcNetFailure(e, relayUpRef.current, deviceOnline()),
    }),
    [enqueue, drop, respond, settleWait, returnAfter],
  );

  /* ------------------------------------------------------------ events */

  /**
   * Listen to the SDK: once per unlock, and only when there is something to listen for — a
   * session kept from before (its binding is on record) or a pairing the person started. A wallet
   * that never used WalletConnect never loads the SDK nor opens the relay's socket.
   */
  const attachedRef = useRef<{ kit: Awaited<ReturnType<typeof wcClient>>; detach: () => void } | null>(null);
  const attaching = useRef<Promise<Awaited<ReturnType<typeof wcClient>>> | null>(null);

  const attach = useCallback((): Promise<Awaited<ReturnType<typeof wcClient>>> => {
    if (attachedRef.current) return Promise.resolve(attachedRef.current.kit);
    attaching.current ??= (async () => {
      const kit = await wcClient();

      const onProposal = async (ev: WcProposalEvent) => {
        const { env, account, solanaAccount } = deps.current;
        const p = ev.params;
        const peer = peerOf(p.proposer?.metadata);
        const solana = wcSolanaNamespace(env, solanaAccount);
        // A sign-in asked with the connection: read like a `session_authenticate` request.
        const asked = (p as { requests?: { authentication?: unknown } }).requests?.authentication;
        let auth: WcProposalAuth | null = null;
        if (Array.isArray(asked) && asked.length) {
          const lib = await authLib();
          const origin = (ev.verifyContext as { verified?: { origin?: unknown } } | undefined)?.verified?.origin;
          const verifiedOrigin = typeof origin === 'string' ? origin : null;
          const expiry = typeof p.expiryTimestamp === 'number' ? p.expiryTimestamp : null;
          const payloads = asked.slice(0, 4);
          auth = { reviews: payloads.map((payload) => lib.readAuthRequest({ payload, expiry, siteUrl: peer.url, verifiedOrigin, env, account })), payloads, expiry, verifiedOrigin };
        }
        setPairing(false);
        enqueue({
          kind: 'proposal',
          id: ev.id,
          peer,
          verify: wcVerifyState(ev.verifyContext),
          chains: offeredChains(p.requiredNamespaces, p.optionalNamespaces, env),
          solana: solana.offered(p.requiredNamespaces, p.optionalNamespaces).length > 0,
          problem: wcProposalProblem(p.requiredNamespaces, p.optionalNamespaces, env, account, [solana]),
          auth,
        });
      };
      const onProposalEvent = (ev: WcProposalEvent) => void onProposal(ev).catch((e) => reportError(EVENT.walletConnectError, e, { where: 'proposal' }));

      const onRequest = async (ev: WcRequestEvent) => {
        const { env, account, walletId, t, flash } = deps.current;
        const session = kit.getActiveSessions()[ev.topic];
        const peer = peerOf(session?.peer?.metadata);
        // Answered with no sheet (refused, or a chain switch): a link that announced it still
        // ends, and the person still goes back to the site.
        const answered = () => rpc.answered(ev.id, peer);
        const refuse = async (error: WcError, key: string) => {
          await respond(ev.topic, ev.id, { ok: false, error }).catch(() => {});
          flash(t(key, { site: peer.host || peer.name }), 'err');
          answered();
        };
        if (!session) return refuse(WC_ERR.unsupportedAccounts, 'wc.err.account');
        const { request, chainId } = ev.params;
        if (isWcSolanaChain(chainId)) return onSolanaRequest(rpc, ev, session, peer, refuse);
        const route = wcRouteRequest(session, chainId, request.method, request.params, env, account);
        if (!route.ok) return refuse(route.error, route.key);
        // A session approved for another wallet or mode never signs for the one active now.
        if (!wcBindingCurrent(bindingsRef.current[ev.topic], walletId, env, account)) return refuse(WC_ERR.unsupportedAccounts, 'wc.err.account');
        if ((WC_CALLS_METHODS as readonly string[]).includes(route.method)) return onCallsRequest(rpc, ev, session, peer, route.chainId, refuse);
        if (route.method === 'wallet_switchEthereumChain') {
          const target = wcSwitchTarget(session, route.params, env);
          if ('error' in target) return refuse(target.error, 'wc.err.chain');
          await sdk(kit.emitSessionEvent({ topic: ev.topic, event: { name: 'chainChanged', data: target.chainId }, chainId: `eip155:${target.chainId}` }), 'emitSessionEvent').catch(() => {});
          await respond(ev.topic, ev.id, { ok: true, value: null }).catch(() => {});
          answered();
          return;
        }
        const review = (await reviewLib()).reviewEvmRequest({ method: route.method, params: route.params, chainId: route.chainId, account, env });
        const added = enqueue({ kind: 'request', id: ev.id, topic: ev.topic, peer, verify: wcVerifyState(ev.verifyContext), chain: chainId, method: request.method, params: request.params, review });
        if (!added && !queueRef.current.some((x) => isRequest(x) && x.id === ev.id)) await refuse(WC_ERR.userRejected, 'wc.err.busy');
      };

      // A 1-Click Auth: read here, shown with the proposal's facts and the message, signed on approval.
      const onAuth = async (ev: WcAuthEvent) => {
        const { env, account } = deps.current;
        const p = ev.params;
        const peer = peerOf(p.requester?.metadata);
        const origin = (ev.verifyContext as { verified?: { origin?: unknown } } | undefined)?.verified?.origin;
        const verifiedOrigin = typeof origin === 'string' ? origin : null;
        const expiry = typeof p.expiryTimestamp === 'number' ? p.expiryTimestamp : null;
        const review = (await authLib()).readAuthRequest({ payload: p.authPayload, expiry, siteUrl: peer.url, verifiedOrigin, env, account });
        setPairing(false);
        const added = enqueue({ kind: 'auth', id: ev.id, peer, verify: wcVerifyState(ev.verifyContext), review, payload: p.authPayload, expiry, verifiedOrigin });
        if (!added && !queueRef.current.some((x) => x.kind === 'auth' && x.id === ev.id)) {
          await sdk(kit.rejectSessionAuthenticate({ id: ev.id, reason: WC_ERR.userRejected }), 'rejectSessionAuthenticate').catch(() => {});
        }
      };
      const onAuthEvent = (ev: WcAuthEvent) => void onAuth(ev).catch((e) => reportError(EVENT.walletConnectError, e, { where: 'authenticate' }));

      const onDelete = (ev: { topic: string }) => {
        drop((x) => isRequest(x) && x.topic === ev.topic);
        const next = { ...bindingsRef.current };
        delete next[ev.topic];
        void saveBindings(next);
        void refreshSessions().catch(() => {});
      };
      const onExpire = (ev: { id: number }) => drop((x) => x.id === ev.id);
      const onRequestEvent = (ev: WcRequestEvent) => void onRequest(ev).catch((e) => reportError(EVENT.walletConnectError, e, { where: 'request' }));

      kit.on('session_proposal', onProposalEvent);
      kit.on('session_request', onRequestEvent);
      kit.on('session_delete', onDelete);
      kit.on('proposal_expire', onExpire);
      kit.on('session_request_expire', onExpire);
      // Listening for it is also what tells the SDK to drop a 1-Click Auth site's fallback proposal.
      kit.on('session_authenticate', onAuthEvent);
      // The relay's socket drops and comes back on its own (a ping missed, the app resumed): the
      // notice waits a moment before saying so, the failure reading (`netFailure`) does not.
      let downTimer: ReturnType<typeof setTimeout> | undefined;
      const stopRelayEvents = wcOnRelay(kit, (up) => {
        relayUpRef.current = up;
        clearTimeout(downTimer);
        if (up) setRelayUp(true);
        else downTimer = setTimeout(() => setRelayUp(relayUpRef.current), WC_RELAY_DOWN_NOTICE_MS);
      });
      const stopRelay = () => {
        clearTimeout(downTimer);
        stopRelayEvents();
      };
      attachedRef.current = {
        kit,
        detach: () => {
          kit.off('session_proposal', onProposalEvent);
          kit.off('session_request', onRequestEvent);
          kit.off('session_delete', onDelete);
          kit.off('proposal_expire', onExpire);
          kit.off('session_request_expire', onExpire);
          kit.off('session_authenticate', onAuthEvent);
          stopRelay();
        },
      };
      // What arrived while the wallet was locked.
      for (const r of kit.getPendingSessionRequests()) onRequestEvent(r as unknown as WcRequestEvent);
      await refreshSessions();
      return kit;
    })().finally(() => {
      attaching.current = null;
    });
    return attaching.current;
  }, [enqueue, drop, refreshSessions, respond, saveBindings, settleWait, returnAfter, rpc]);

  const detach = useCallback(() => {
    attachedRef.current?.detach();
    attachedRef.current = null;
    setQ([]);
    setPairing(false);
    setWait(null);
    viaRef.current.clear();
    relayUpRef.current = true;
    setRelayUp(true);
  }, [setQ, setWait]);

  useEffect(() => {
    if (!d.enabled || !d.active) {
      detach();
      return;
    }
    let live = true;
    (async () => {
      const saved = await storageGet(WC_BINDINGS_KEY).catch(() => null);
      if (!live) return;
      try {
        const parsed = saved ? (JSON.parse(saved) as Record<string, WcBinding>) : {};
        bindingsRef.current = parsed;
        setBindings(parsed);
      } catch {
        /* a broken record binds nothing: those sessions cannot sign until reconnected */
      }
      if (Object.keys(bindingsRef.current).length) await attach();
      // Locked while it was starting: let go again.
      if (!live) detach();
    })().catch((e) => reportError(EVENT.walletConnectError, e, { where: 'init' }));
    return () => {
      live = false;
      detach();
    };
  }, [d.enabled, d.active, attach, detach]);

  /* ------------------------------------------------------------ actions */

  /** Pair with the site behind a checked `wc:` URI; what failed, when it did, for the caller to say. */
  const pairWith = useCallback(
    async (uri: string): Promise<'ok' | 'failed' | 'offline'> => {
      setPairing(true);
      try {
        // Listening first: the site's proposal can arrive before `pair` resolves.
        const kit = await sdk(attach(), 'start');
        await sdk(kit.pair({ uri }), 'pair');
        return 'ok';
      } catch (e) {
        setPairing(false);
        reportError(EVENT.walletConnectError, e, { where: 'pair' });
        return netFailure(e) ? 'offline' : 'failed';
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [attach],
  );

  /** Pair with the site behind a `wc:` URI (scanned or pasted). False when it is not one. */
  const wcPair = useCallback(async (text: string): Promise<boolean> => {
    const { t, flash, enabled } = deps.current;
    const parsed = enabled ? parseWcUri(text) : null;
    if (!parsed) {
      flash(t('wc.badUri'), 'err');
      return false;
    }
    if (!deps.current.active) return false;
    // Pasted, scanned or found: a link acted on once is not offered again by the extension's look.
    void rememberWcLink(parsed);
    pairTopicRef.current = parsed.topic;
    const res = await pairWith(parsed.uri);
    if (res !== 'ok') {
      void forgetWcLink(parsed.topic);
      flash(t(res === 'offline' ? 'wc.err.offline' : 'wc.pairFailed'), 'err');
    }
    return res === 'ok';
  }, [pairWith]);

  // Paired, and the site never sent its proposal: said, never a spinner left running (a link's
  // own wait says it on its loader instead).
  useEffect(() => {
    if (!pairing) return;
    const timer = setTimeout(() => {
      setPairing(false);
      // A pairing that never reached the site: its link may be offered again.
      if (pairTopicRef.current) void forgetWcLink(pairTopicRef.current);
      if (waitRef.current) return;
      const { t, flash } = deps.current;
      flash(t(!relayUpRef.current || !deviceOnline() ? 'wc.err.offline' : 'wc.err.noAnswer'), 'err');
    }, WC_LINK_WAIT_MS);
    return () => clearTimeout(timer);
  }, [pairing]);

  /* --------------------------------------------- links that open the wallet */

  /**
   * Act on a link that opened the wallet, once it is unlocked: pair and wait for the proposal or
   * 1-Click Auth (a loader meanwhile), hand a Link Mode envelope to the SDK, or wait for the request
   * a session sent. A bare "come to the front" waits quietly: no loader, but what arrives next
   * still goes back to the site once answered.
   */
  const openLink = useCallback(
    async (link: WcLink) => {
      if (link.kind === 'pair') {
        const seq = startWait('pair', null, 'link', false);
        const res = await pairWith(link.uri);
        if (res !== 'ok') failWait(seq, res === 'offline');
        return;
      }
      if (link.kind === 'envelope') {
        const seq = startWait('any', null, 'linkMode', false);
        try {
          wcDispatchEnvelope(await sdk(attach(), 'start'), link.topic, link.message);
        } catch (e) {
          failWait(seq, netFailure(e));
          reportError(EVENT.walletConnectError, e, { where: 'link' });
        }
        return;
      }
      if (link.kind === 'request') {
        const queued = queueRef.current.find(
          (x): x is PendingAny => isRequest(x) && (link.requestId !== null ? x.id === link.requestId : link.topic === null || x.topic === link.topic),
        );
        if (queued) viaRef.current.set(wcItemKey(queued), 'link');
        else startWait('request', link.requestId, 'link', false);
        return;
      }
      startWait('any', null, 'link', true);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [attach, pairWith, startWait, failWait],
  );

  // Links are taken as they come and held until the wallet is unlocked (a few at most).
  const heldLinks = useRef<WcLink[]>([]);
  const [linkTick, setLinkTick] = useState(0);
  useEffect(() => {
    if (!d.enabled) return;
    return onWcLink((url) => {
      const link = parseWcLink(url, { selfPage: wcSelfPage() });
      if (!link) return;
      heldLinks.current = [...heldLinks.current, link].slice(-3);
      setLinkTick((n) => n + 1);
    });
  }, [d.enabled]);
  useEffect(() => {
    if (!d.enabled || !d.active || !heldLinks.current.length) return;
    for (const link of heldLinks.current.splice(0)) void openLink(link).catch((e) => reportError(EVENT.walletConnectError, e, { where: 'link' }));
  }, [d.enabled, d.active, linkTick, openLink]);

  /** Put away a loader whose wait failed. */
  const wcDismissWait = useCallback(() => setWait(null), [setWait]);

  /*
   * The extension finds a site's link by itself (`lib/wcAutoLink.ts`): when it opens, each time
   * its window takes the focus back, and every `WC_AUTO_LOOK_POLL_MS` while it is in view (a side
   * panel stays open beside the site, and the site shows its QR after a click there). It reads the
   * clipboard, then the active tab's page through the content script, then a capture of the tab it
   * was opened over. A live link it has not acted on goes to `wcPair`, and the proposal sheet asks
   * the person as always. Never while a pairing or an answer is under way, and never more often
   * than `WC_AUTO_LOOK_GAP_MS`.
   */
  useEffect(() => {
    if (!d.enabled || !d.active || buildKind() !== 'ext') return;
    let live = true;
    let looking = false;
    let last = 0;
    // Names this window to the pages it asks, so a page sends each picture once.
    const token = crypto.randomUUID();
    const look = async () => {
      if (looking || Date.now() - last < WC_AUTO_LOOK_GAP_MS || queueRef.current.length) return;
      looking = true;
      last = Date.now();
      try {
        const seen = await loadSeenWcLinks();
        let link = wcLinkToOffer([await readText()], seen, Date.now());
        if (!link) link = wcLinkToOffer(await readPageCodes(token), seen, Date.now());
        if (!link) link = wcLinkToOffer(await readTabQr(), seen, Date.now());
        if (!link || !live || !deps.current.active) return;
        deps.current.flash(deps.current.t('wc.autoFound'), 'info');
        await wcPair(link.uri);
      } catch (e) {
        reportError(EVENT.walletConnectError, e, { where: 'auto-link' });
      } finally {
        looking = false;
      }
    };
    void look();
    window.addEventListener('focus', look);
    const poll = setInterval(() => {
      if (document.visibilityState === 'visible') void look();
    }, WC_AUTO_LOOK_POLL_MS);
    return () => {
      live = false;
      clearInterval(poll);
      window.removeEventListener('focus', look);
    };
  }, [d.enabled, d.active, wcPair]);

  const proposalOf = (id: number) => queueRef.current.find((p): p is PendingProposal => p.kind === 'proposal' && p.id === id);
  const requestOf = (id: number) => queueRef.current.find((p): p is PendingAny => isRequest(p) && p.id === id);
  const authOf = (id: number) => queueRef.current.find((p): p is PendingAuth => p.kind === 'auth' && p.id === id);

  /** Approve a proposal for the wallet as it is now; refused when it can no longer be honoured. */
  const wcApproveProposal = useCallback(
    async (id: number) => {
      const p = proposalOf(id);
      if (!p) return;
      const { env, account, solanaAccount, walletId, t, flash, signMessages } = deps.current;
      const kit = await wcClient();
      const raw = Object.values(kit.getPendingSessionProposals()).find((x) => x.id === id);
      const solana = wcSolanaNamespace(env, solanaAccount);
      const problem = raw ? wcProposalProblem(raw.requiredNamespaces, raw.optionalNamespaces, env, account, [solana]) : 'chains';
      const refuse = async (reason: WcError, msg: string) => {
        drop((x) => x.kind === 'proposal' && x.id === id);
        await sdk(kit.rejectSession({ id, reason }), 'rejectSession').catch(() => {});
        flash(msg, 'err');
      };
      if (p.verify === 'threat' || problem || !raw || !account || !walletId) {
        return refuse(problem ? WC_PROPOSAL_ERRORS[problem] : WC_ERR.userRejected, t('wc.notConnected'));
      }
      // The sign-in asked with it is signed first, read again as the wallet is now: a gate that is
      // not passed leaves the proposal waiting, as a request's does.
      let authentication: Awaited<ReturnType<Awaited<ReturnType<typeof authLib>>['authCacaos']>> | undefined;
      if (p.auth) {
        const lib = await authLib();
        const { payloads, expiry, verifiedOrigin } = p.auth;
        const reads = payloads.map((payload) => lib.readAuthRequest({ payload, expiry, siteUrl: p.peer.url, verifiedOrigin, env, account }));
        const bad = reads.find((r) => r.problem || !r.payload);
        if (bad) return refuse(WC_ERR.userRejected, t(`wc.auth.problem.${bad.problem ?? 'format'}`));
        const messages = reads.map((r) => lib.authMessages(r, account));
        const reviews = lib.authSignReviews(messages.flat(), account, env);
        const refused = reviews.find((r) => r.refusal || !r.request);
        if (!reviews.length || refused) return refuse(WC_ERR.userRejected, t(refused?.refusal ?? 'approve.evm.err.params'));
        let signatures: string[] | null;
        try {
          signatures = await signMessages(reviews, p.peer);
        } catch (e) {
          return refuse(WC_ERR.userRejected, wcFailureText(e, t, t('wc.connectFailed')));
        }
        if (signatures === null) return;
        let at = 0;
        authentication = reads.flatMap((r, i) => lib.authCacaos(r.payload!, messages[i], signatures.slice(at, (at += messages[i].length))));
      }
      drop((x) => x.kind === 'proposal' && x.id === id);
      try {
        // The Solana account goes with the EVM one whenever the site asked for it, with a sign-in
        // or without: `buildApprovedNamespaces` approves only the namespaces the proposal named.
        const supported = { eip155: wcSupported(env, account), ...(solanaAccount ? { solana: wcSolanaSupported(env, solanaAccount) } : {}) };
        const namespaces = await wcApprovedNamespaces(raw, supported);
        const session = await sdk(
          kit.approveSession({ id, namespaces, ...(authentication && { proposalRequestsResponses: { authentication } }) }),
          'approveSession',
        );
        await saveBindings({ ...bindingsRef.current, [session.topic]: { walletId, env, account } });
        await refreshSessions().catch(() => {});
        flash(t(authentication ? 'wc.auth.done' : 'wc.connected', { site: p.peer.host || p.peer.name }), 'ok');
        returnAfter(p);
      } catch (e) {
        flash(t(netFailure(e) ? 'wc.err.offline' : 'wc.connectFailed'), 'err');
        reportError(EVENT.walletConnectError, e, { where: 'approve' });
        await sdk(kit.rejectSession({ id, reason: WC_ERR.userRejected }), 'rejectSession').catch(() => {});
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [drop, refreshSessions, saveBindings, returnAfter],
  );

  const wcRejectProposal = useCallback(
    async (id: number) => {
      const p = proposalOf(id);
      drop((x) => x.kind === 'proposal' && x.id === id);
      const kit = await wcClient();
      await sdk(kit.rejectSession({ id, reason: WC_ERR.userRejected }), 'rejectSession').catch(() => {});
      if (p) returnAfter(p);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [drop, returnAfter],
  );

  /**
   * Approve a request: checked again against the wallet as it is NOW (it may have been switched,
   * locked and reopened, or moved to the other mode since the request arrived), then signed behind
   * the gate. A refusal answers the site with its code and says why here. `ack` is the person's
   * explicit acknowledgement, required here as on the sheet for whatever needs it.
   */
  const wcApproveRequest = useCallback(
    async (id: number, ack: boolean) => {
      const p = requestOf(id);
      if (!p) return;
      if (p.kind === 'solana') return approveSolana(rpc, p, ack);
      if (p.kind === 'calls') return approveCalls(rpc, p, ack);
      const { env, account, walletId, t, flash, sign } = deps.current;
      const kit = await wcClient();
      const session = kit.getActiveSessions()[p.topic];
      const finish = () => rpc.finish(id);
      const fail = async (error: WcError, msg: string) => {
        finish();
        await respond(p.topic, id, { ok: false, error }).catch(() => {});
        flash(msg, 'err');
      };
      const site = p.peer.host || p.peer.name;
      if (!session || !wcBindingCurrent(bindingsRef.current[p.topic], walletId, env, account)) return fail(WC_ERR.unsupportedAccounts, t('wc.err.account', { site }));
      if (p.verify === 'threat') return fail(WC_ERR.userRejected, t('wc.verify.threat'));
      const route = wcRouteRequest(session, p.chain, p.method, null, env, account);
      if (!route.ok) return fail(route.error, t(route.key, { site }));
      // Read again: the mode or the account may have changed since it arrived.
      const { reviewEvmRequest, evmReviewNotes, evmFailure } = await reviewLib();
      const review = reviewEvmRequest({ method: route.method, params: p.params, chainId: route.chainId, account, env });
      if (review.refusal || !review.request) {
        return fail({ code: review.refusalCode, message: review.refusalMessage || 'Refused.' }, t(review.refusal ?? 'approve.evm.err.params'));
      }
      // A disabled button is a hint; this is the enforcement (`evmReviewNotes`, as on the sheet).
      if (evmReviewNotes(review, null).needsAck && !ack) return;
      try {
        const value = await sign(review, p.peer);
        if (value === null) return; // the gate was not passed: the request keeps waiting
        finish();
        await respond(p.topic, id, { ok: true, value });
        flash(t(review.request.kind === 'sendTransaction' ? 'wc.sent' : 'wc.signed'), 'ok');
        returnAfter(p);
      } catch (e) {
        const failure = evmFailure(e);
        await fail(failure, netFailure(e) ? t('wc.err.offline') : wcFailureText(e, t, failure.message));
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [respond, returnAfter, rpc],
  );

  const wcRejectRequest = useCallback(
    async (id: number) => {
      const p = requestOf(id);
      if (!p) return;
      rpc.finish(id);
      const refusal = p.review.refusal ? { code: p.review.refusalCode, message: p.review.refusalMessage || 'Refused.' } : WC_ERR.userRejected;
      await respond(p.topic, id, { ok: false, error: refusal }).catch(() => {});
      returnAfter(p);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rpc, respond, returnAfter],
  );

  /* --------------------------------------------------- 1-Click Auth (Gold) */

  /**
   * Approve a 1-Click Auth: read again against the wallet as it is NOW, every message through the
   * `personal_sign` reading, then signed behind ONE pass of the gate (one message per network) and
   * sent as CACAOs; the SDK builds the session from them, bound like any other.
   */
  const wcApproveAuth = useCallback(
    async (id: number) => {
      const p = authOf(id);
      if (!p) return;
      const { env, account, walletId, t, flash, signMessages } = deps.current;
      const kit = await wcClient();
      const finish = () => drop((x) => x.kind === 'auth' && x.id === id);
      const site = p.peer.host || p.peer.name;
      const fail = async (msg: string) => {
        finish();
        await sdk(kit.rejectSessionAuthenticate({ id, reason: WC_ERR.userRejected }), 'rejectSessionAuthenticate').catch(() => {});
        flash(msg, 'err');
      };
      if (p.verify === 'threat') return fail(t('wc.verify.threat'));
      const lib = await authLib();
      const review = lib.readAuthRequest({ payload: p.payload, expiry: p.expiry, siteUrl: p.peer.url, verifiedOrigin: p.verifiedOrigin, env, account });
      if (review.problem || !review.payload || !account || !walletId) return fail(t(`wc.auth.problem.${review.problem ?? 'account'}`));
      const messages = lib.authMessages(review, account);
      const reviews = lib.authSignReviews(messages, account, env);
      const refused = reviews.find((r) => r.refusal || !r.request);
      if (!messages.length || refused) return fail(t(refused?.refusal ?? 'approve.evm.err.params'));
      try {
        const signatures = await signMessages(reviews, p.peer);
        if (signatures === null) return; // the gate was not passed: the request keeps waiting
        const auths = lib.authCacaos(review.payload, messages, signatures);
        const { session } = await sdk(kit.approveSessionAuthenticate({ id, auths }), 'approveSessionAuthenticate');
        finish();
        if (session) {
          await saveBindings({ ...bindingsRef.current, [session.topic]: { walletId, env, account } });
          await refreshSessions().catch(() => {});
        }
        flash(t('wc.auth.done', { site }), 'ok');
        returnAfter(p);
      } catch (e) {
        reportError(EVENT.walletConnectError, e, { where: 'authenticate' });
        await fail(netFailure(e) ? t('wc.err.offline') : wcFailureText(e, t, t('wc.connectFailed')));
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [drop, refreshSessions, saveBindings, returnAfter],
  );

  const wcRejectAuth = useCallback(
    async (id: number) => {
      const p = authOf(id);
      drop((x) => x.kind === 'auth' && x.id === id);
      const kit = await wcClient();
      await sdk(kit.rejectSessionAuthenticate({ id, reason: WC_ERR.userRejected }), 'rejectSessionAuthenticate').catch(() => {});
      if (p) returnAfter(p);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [drop, returnAfter],
  );

  /** End a session (the site is told), and forget what it was bound to. */
  const wcDisconnect = useCallback(
    async (topic: string) => {
      const { t, flash } = deps.current;
      const kit = await wcClient();
      await sdk(kit.disconnectSession({ topic, reason: WC_ERR.userDisconnected }), 'disconnectSession').catch(() => {});
      drop((p) => isRequest(p) && p.topic === topic);
      const next = { ...bindingsRef.current };
      delete next[topic];
      await saveBindings(next);
      await refreshSessions().catch(() => {});
      flash(t('wc.disconnected'), 'ok');
    },
    [drop, refreshSessions, saveBindings],
  );

  /* ------------------------------------- following an account switch (Gold) */

  /**
   * The person switched to another wallet (same mode) while sites were connected with the one they
   * left: those sessions are offered to follow (`wcMove`). They follow only on "Move": a session
   * never signs for an account nobody approved for it, so until then they stay bound to the
   * account they were approved for and refuse requests, as before.
   */
  const [move, setMove] = useState<WcMove | null>(null);
  const lastActive = useRef<{ walletId: string | null; env: ChainNet; account: string | null } | null>(null);
  const rawRef = useRef<WcSession[]>([]);
  rawRef.current = rawSessions;
  useEffect(() => {
    const prev = lastActive.current;
    const now = { walletId: d.walletId, env: d.env, account: d.account };
    lastActive.current = d.active ? now : null;
    if (!d.active) {
      setMove(null);
      return;
    }
    if (!prev || !now.account || !now.walletId || prev.env !== now.env) return;
    if (prev.walletId === now.walletId && (prev.account ?? '').toLowerCase() === now.account.toLowerCase()) return;
    const live = new Map(rawRef.current.map((x) => [x.topic, x]));
    const topics: string[] = [];
    const stuck: Record<WcMoveProblem, number> = { solana: 0, other: 0 };
    let solana = false;
    for (const [topic, b] of Object.entries(bindingsRef.current)) {
      const s = live.get(topic);
      if (!s || !wcBindingCurrent(b, prev.walletId, prev.env, prev.account)) continue;
      const problem = wcMoveProblem(s.namespaces, now.account, now.env, d.solanaAccount);
      if (problem) stuck[problem]++;
      else {
        topics.push(topic);
        solana ||= !!s.namespaces?.[WC_SOLANA_NAMESPACE];
      }
    }
    const any = topics.length || stuck.solana || stuck.other;
    setMove(any ? { topics, account: now.account, solanaAccount: solana ? d.solanaAccount : null, stuck } : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d.active, d.walletId, d.env, d.account]);

  /**
   * Move the offered sessions to the wallet active now: the site is told (`session_update`, and
   * `accountsChanged` on each namespace that lists it). A session that also holds the Solana
   * account moves both accounts or none (`wcMovedNamespaces`); one that cannot follow is said so.
   */
  const wcMoveSessions = useCallback(async () => {
    const m = move;
    setMove(null);
    const { env, account, solanaAccount, walletId, t, flash } = deps.current;
    if (!m || !account || !walletId || account.toLowerCase() !== m.account.toLowerCase()) return;
    const kit = await wcClient();
    const next = { ...bindingsRef.current };
    let moved = 0;
    let failure: unknown = null;
    let stuck: WcMoveProblem | null = null;
    let stuckCount = 0;
    for (const topic of m.topics) {
      const current = kit.getActiveSessions()[topic]?.namespaces;
      const namespaces = wcMovedNamespaces(current, account, env, solanaAccount);
      if (!namespaces) {
        stuck ??= wcMoveProblem(current, account, env, solanaAccount);
        stuckCount++;
        continue;
      }
      try {
        await sdk(kit.updateSession({ topic, namespaces }), 'updateSession');
        const told: [string, string][] = [[WC_NAMESPACE, account]];
        if (solanaAccount) told.push([WC_SOLANA_NAMESPACE, solanaAccount]);
        for (const [key, address] of told) {
          const ns = namespaces[key];
          const chainId = ns?.chains?.[0];
          if (!chainId || !ns.events.includes('accountsChanged')) continue;
          await sdk(kit.emitSessionEvent({ topic, event: { name: 'accountsChanged', data: [address] }, chainId }), 'emitSessionEvent').catch(() => {});
        }
        next[topic] = { walletId, env, account };
        moved++;
      } catch (e) {
        failure = e;
        reportError(EVENT.walletConnectError, e, { where: 'move' });
      }
    }
    await saveBindings(next);
    await refreshSessions().catch(() => {});
    if (failure) flash(t(netFailure(failure) ? 'wc.err.offline' : 'wc.moveFailed'), 'err');
    else if (stuck) flash(t(`wc.move.stuck.${stuck}`, { n: stuckCount }), 'err');
    else if (moved) flash(t('wc.moved', { n: moved }), 'ok');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [move, refreshSessions, saveBindings]);

  const wcKeepSessions = useCallback(() => setMove(null), []);

  const wcSessions: WcSessionView[] = useMemo(
    () =>
      rawSessions.map((s) => {
        const b = bindings[s.topic];
        return {
          topic: s.topic,
          peer: peerOf(s.peer?.metadata),
          account: b?.account ?? null,
          chains: chainsOfSession(s),
          solana: (s.namespaces?.solana?.accounts ?? []).length > 0,
          current: wcBindingCurrent(b, d.walletId, d.env, d.account),
        };
      }),
    [rawSessions, bindings, d.walletId, d.env, d.account],
  );

  return {
    wcEnabled: d.enabled,
    /** The proposal or request the person answers now (the oldest), and how many wait behind it. */
    wcPending: queue[0] ?? null,
    wcWaiting: Math.max(0, queue.length - 1),
    wcPairing: pairing,
    wcSessions,
    wcPair,
    wcApproveProposal,
    wcRejectProposal,
    wcApproveRequest,
    wcRejectRequest,
    wcDisconnect,
    /** What a link announced, while the wallet waits for it (a loader), or why it did not come. */
    wcWait: wait && !wait.quiet ? ({ kind: wait.kind, requestId: wait.requestId, failed: wait.failed, offline: wait.offline } as WcWait) : null,
    /** The device or the relay is offline: answers cannot reach the site until it is back. */
    wcOffline: !online || !relayUp,
    wcMove: move,
    wcApproveAuth,
    wcRejectAuth,
    wcDismissWait,
    wcMoveSessions,
    wcKeepSessions,
  };
}
