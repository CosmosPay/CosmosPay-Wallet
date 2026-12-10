import { useEffect, useId, useMemo, useState } from 'react';
import type { WalletStore } from '@/state/store';
import type { WcPending } from '@/state/useWalletConnect';
import { EVM_APPROVE_TITLE_KEYS } from '@/constants/evmDapp';
import { evmReviewNotes } from '@/lib/evmReview';
import { evmDappChain } from '@/lib/evmDapp';
import { evmTokenBalanceAt } from '@/lib/chainRpc';
import { networkNameOn } from '@/lib/testnets';
import { shortAddr } from '@/lib/format';
import { isDesktopLayout } from '@/lib/layout';
import { Sheet } from '@/ui/Sheet';
import { Notice } from '@/ui/Notice';
import { CheckRow } from '@/ui/CheckRow';
import { KVRow } from '@/ui/KVRow';
import { PrimaryButton, GhostButton } from '@/ui/Buttons';
import { Spinner } from '@/ui/Spinner';
import { CloseIcon, LinkIcon } from '@/ui/Icons';
import { WcReview } from '@/features/walletconnect/WcReview';
import { WcSolanaRequest } from '@/features/walletconnect/WcSolanaRequest';
import { WcCallsRequest } from '@/features/walletconnect/WcCallsRequest';
import { WcAuth } from '@/features/walletconnect/WcAuth';
import { WC_SOLANA_TITLE_KEYS } from '@/constants/walletConnectSolana';
import '@/styles/features/walletconnect/wc-host.css';

/**
 * Where a site's WalletConnect proposal, 1-Click Auth or request is answered, over whatever screen
 * is open: the oldest waiting one, in a sheet (from the bottom on a phone, in the middle of a PC
 * window). Closed while the signing gate's prompt is up — the sheet is a modal dialog, and the
 * prompt under it would be unreachable — and back when it is answered.
 *
 * With nothing to answer it is also where the wallet says what it is waiting for: the loader a
 * link from a site on the same phone opens until the site's request arrives (or why it did not),
 * and the offer to move the sites connected with the wallet the person just switched away from.
 */
export function WcHost({ store }: { store: WalletStore }) {
  const pending = store.wcPending;
  const titleId = useId();
  const placement = isDesktopLayout() ? 'center' : 'bottom';
  const open = !store.confirmReq;
  if (!pending) {
    if (store.wcMove) {
      return (
        <Sheet open={open} onClose={store.wcKeepSessions} labelledBy={titleId} placement={placement}>
          <MoveBody store={store} titleId={titleId} />
        </Sheet>
      );
    }
    if (store.wcWait) {
      return (
        <Sheet open={open} onClose={store.wcDismissWait} labelledBy={titleId} placement={placement}>
          <WaitBody store={store} titleId={titleId} />
        </Sheet>
      );
    }
    return null;
  }
  const reject = () =>
    void (pending.kind === 'proposal'
      ? store.wcRejectProposal(pending.id)
      : pending.kind === 'auth'
        ? store.wcRejectAuth(pending.id)
        : store.wcRejectRequest(pending.id));
  return (
    <Sheet open={open} onClose={reject} labelledBy={titleId} placement={placement}>
      {pending.kind === 'proposal' ? (
        <ProposalBody key={`p${pending.id}`} store={store} pending={pending} titleId={titleId} onReject={reject} />
      ) : pending.kind === 'solana' ? (
        <WcSolanaRequest
          key={`s${pending.id}`}
          store={store}
          pending={pending}
          onReject={reject}
          head={<RequestHead store={store} titleId={titleId} title={store.t(WC_SOLANA_TITLE_KEYS[pending.review.method])} pending={pending} onReject={reject} />}
          notice={<OfflineNotice store={store} />}
        />
      ) : pending.kind === 'calls' ? (
        <WcCallsRequest
          key={`c${pending.id}`}
          store={store}
          pending={pending}
          onReject={reject}
          head={<RequestHead store={store} titleId={titleId} title={store.t('wc.calls.title')} pending={pending} onReject={reject} />}
          notice={<OfflineNotice store={store} />}
        />
      ) : pending.kind === 'auth' ? (
        <AuthBody key={`a${pending.id}`} store={store} pending={pending} titleId={titleId} onReject={reject} />
      ) : (
        <RequestBody key={`r${pending.id}`} store={store} pending={pending} titleId={titleId} onReject={reject} />
      )}
    </Sheet>
  );
}

type Proposal = Extract<WcPending, { kind: 'proposal' }>;
type Request = Extract<WcPending, { kind: 'request' }>;
type Auth = Extract<WcPending, { kind: 'auth' }>;

/** The device or the relay is offline: said before the person answers, not after it fails. */
function OfflineNotice({ store }: { store: WalletStore }) {
  return store.wcOffline ? <Notice tone="danger">{store.t('wc.offline')}</Notice> : null;
}

/** The loader a link opens until the site's request arrives, or why it did not. */
function WaitBody({ store, titleId }: { store: WalletStore; titleId: string }) {
  const t = store.t;
  const wait = store.wcWait;
  if (!wait) return null;
  return (
    <div className="wc-body col">
      <div className="sheet-head">
        <h2 id={titleId} className="sheet-title">
          {t(wait.kind === 'pair' ? 'wc.wait.pair' : 'wc.wait.request')}
        </h2>
        <button type="button" className="sheet-close ink" aria-label={t('a11y.close')} onClick={store.wcDismissWait}>
          <CloseIcon />
        </button>
      </div>
      {wait.failed ? (
        <>
          <Notice tone="danger">{t(wait.offline ? 'wc.wait.failedOffline' : 'wc.wait.failed')}</Notice>
          <PrimaryButton onClick={store.wcDismissWait}>{t('common.done')}</PrimaryButton>
        </>
      ) : (
        <>
          <div className="row g8 wc-wait" role="status" aria-live="polite">
            <Spinner size={16} tone="text" />
            <span>{t('wc.waiting')}</span>
          </div>
          <OfflineNotice store={store} />
        </>
      )}
    </div>
  );
}

/**
 * Offer the sites connected with the wallet the person left to follow them to this one: both
 * accounts for a site that also holds the Solana one. The sites that cannot follow are counted
 * with the reason, and stay with the wallet they were approved for.
 */
function MoveBody({ store, titleId }: { store: WalletStore; titleId: string }) {
  const t = store.t;
  const move = store.wcMove;
  const [busy, setBusy] = useState(false);
  if (!move) return null;
  // Only sessions that cannot follow (`move.stuck`): the sheet says why, and there is nothing to move.
  const movable = move.topics.length > 0;
  const confirm = async () => {
    setBusy(true);
    await store.wcMoveSessions();
    setBusy(false);
  };
  return (
    <div className="wc-body col">
      <div className="sheet-head">
        <h2 id={titleId} className="sheet-title">
          {t('wc.move.title')}
        </h2>
        <button type="button" className="sheet-close ink" aria-label={t('a11y.close')} onClick={store.wcKeepSessions}>
          <CloseIcon />
        </button>
      </div>
      <div className="wc-card">
        <KVRow label={t('approve.evm.rowAccount')} value={shortAddr(move.account, 8, 6)} mono />
        {move.solanaAccount && <KVRow label={t('wc.sol.rowAccount')} value={shortAddr(move.solanaAccount, 8, 6)} mono />}
      </div>
      {movable && <p className="wc-note">{t('wc.move.body', { n: move.topics.length })}</p>}
      {move.stuck.solana > 0 && <Notice tone="info">{t('wc.move.stuck.solana', { n: move.stuck.solana })}</Notice>}
      {move.stuck.other > 0 && <Notice tone="info">{t('wc.move.stuck.other', { n: move.stuck.other })}</Notice>}
      {movable && <OfflineNotice store={store} />}
      <div className="wc-actions">
        <GhostButton onClick={store.wcKeepSessions} className="f1">
          {t('wc.move.keep')}
        </GhostButton>
        {movable && (
          <PrimaryButton onClick={() => void confirm()} disabled={busy} className="f1">
            {busy ? <Spinner /> : t('wc.move.confirm')}
          </PrimaryButton>
        )}
      </div>
    </div>
  );
}

function Head({ store, titleId, title, peer, onReject }: { store: WalletStore; titleId: string; title: string; peer: WcPending['peer']; onReject: () => void }) {
  const t = store.t;
  return (
    <>
      <div className="sheet-head">
        <h2 id={titleId} className="sheet-title">
          {title}
        </h2>
        <button type="button" className="sheet-close ink" aria-label={t('a11y.close')} onClick={onReject}>
          <CloseIcon />
        </button>
      </div>
      <div className="wc-peer">
        <span className="wc-peer-mark" aria-hidden="true">
          <LinkIcon />
        </span>
        <span className="wc-peer-text min0">
          <span className="wc-peer-name">{peer.name || peer.host}</span>
          <span className="wc-peer-host">{peer.host || peer.url}</span>
        </span>
        {store.wcWaiting > 0 && <span className="wc-peer-more">{t('wc.more', { n: store.wcWaiting })}</span>}
      </div>
    </>
  );
}

/** A request's head and the Verify verdict, for the bodies kept in their own files (Solana, EIP-5792 batches). */
function RequestHead({ store, titleId, title, pending, onReject }: { store: WalletStore; titleId: string; title: string; pending: WcPending; onReject: () => void }) {
  return (
    <>
      <Head store={store} titleId={titleId} title={title} peer={pending.peer} onReject={onReject} />
      <VerifyNotice verify={pending.verify} t={store.t} />
    </>
  );
}

/** The Verify API's verdict, as the guide asks: a threat blocks, a mismatch and an unknown warn. */
function VerifyNotice({ verify, t }: { verify: WcPending['verify']; t: WalletStore['t'] }) {
  if (verify === 'match') return <p className="wc-verified">{t('wc.verify.match')}</p>;
  return <Notice tone="danger">{t(`wc.verify.${verify}`)}</Notice>;
}

function ProposalBody({ store, pending, titleId, onReject }: { store: WalletStore; pending: Proposal; titleId: string; onReject: () => void }) {
  const t = store.t;
  const [busy, setBusy] = useState(false);
  const account = store.addressOn('eth');
  const solanaAccount = pending.solana ? store.addressOn('solana') : null;
  // A sign-in asked with the connection (the SDK's newer 1-Click Auth): its message is shown and
  // signed with the approval, and a problem in it blocks the whole proposal. The session it makes
  // holds the Solana account too when the site asked for it, as a plain proposal's does.
  const auth = pending.auth;
  const authProblem = auth?.reviews.find((r) => r.problem)?.problem ?? null;
  const blocked = pending.verify === 'threat' || !!pending.problem || !!authProblem;
  const approve = async () => {
    setBusy(true);
    await store.wcApproveProposal(pending.id);
    setBusy(false);
  };
  return (
    <div className="wc-body col">
      <Head store={store} titleId={titleId} title={t(auth ? 'wc.auth.title' : 'wc.proposalTitle')} peer={pending.peer} onReject={onReject} />
      <VerifyNotice verify={pending.verify} t={t} />
      <div className="wc-card">
        <KVRow label={t('approve.evm.rowAccount')} value={account ? shortAddr(account, 8, 6) : '—'} mono />
        {solanaAccount && <KVRow label={t('wc.sol.rowAccount')} value={shortAddr(solanaAccount, 8, 6)} mono />}
        <KVRow
          label={t('wc.networks')}
          value={[
            ...pending.chains.map((id) => {
              const c = evmDappChain(store.chainNet, id);
              return c ? networkNameOn(c.network, store.chainNet) : String(id);
            }),
            ...(solanaAccount ? [store.networkName('solana')] : []),
          ].join(', ') || '—'}
        />
      </div>
      {auth && (
        <div className="wc-scroll">
          {auth.reviews.map((review, i) => (
            <WcAuth key={i} review={review} t={t} />
          ))}
        </div>
      )}
      <p className="wc-note">{t(auth ? 'wc.auth.note' : 'wc.proposalNote')}</p>
      {pending.problem && <Notice tone="danger">{t(`wc.problem.${pending.problem}`)}</Notice>}
      {!pending.problem && authProblem && <Notice tone="danger">{t(`wc.auth.problem.${authProblem}`)}</Notice>}
      <OfflineNotice store={store} />
      <div className="wc-actions">
        <GhostButton onClick={onReject} className="f1">
          {t('approve.reject')}
        </GhostButton>
        <PrimaryButton onClick={() => void approve()} disabled={busy || blocked} className="f1">
          {busy ? <Spinner /> : t(auth ? 'wc.auth.approve' : 'approve.connect')}
        </PrimaryButton>
      </div>
    </div>
  );
}

function RequestBody({ store, pending, titleId, onReject }: { store: WalletStore; pending: Request; titleId: string; onReject: () => void }) {
  const t = store.t;
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const review = pending.review;
  // An allowance on a registry token: the balance it would cover, so one that takes all of it
  // says so — the extension window reads the same (`allowanceCoversAll`).
  const [allowanceBalance, setAllowanceBalance] = useState<bigint | null>(null);
  useEffect(() => {
    const call = review.call;
    if (!review.chain || !review.account || call?.kind !== 'erc20' || !call.grant) return;
    let live = true;
    evmTokenBalanceAt(review.chain.rpc, call.token.asset, review.account)
      .then((b) => live && setAllowanceBalance(b))
      .catch(() => live && setAllowanceBalance(null));
    return () => {
      live = false;
    };
  }, [review]);
  const notes = useMemo(() => evmReviewNotes(review, allowanceBalance), [review, allowanceBalance]);
  const blocked = pending.verify === 'threat' || !!review.refusal || !review.request;
  const send = review.request?.kind === 'sendTransaction';
  const approve = async () => {
    setBusy(true);
    await store.wcApproveRequest(pending.id, ack);
    setBusy(false);
  };
  return (
    <div className="wc-body col">
      <Head store={store} titleId={titleId} title={t(EVM_APPROVE_TITLE_KEYS[review.method] ?? 'approve.evm.title.unknown')} peer={pending.peer} onReject={onReject} />
      <VerifyNotice verify={pending.verify} t={t} />
      <div className="wc-scroll">
        <WcReview review={review} t={t} num={store.num} />
      </div>
      {review.refusal && <Notice tone="danger">{t(review.refusal)}</Notice>}
      {notes.warnings.map((w) => (
        <Notice key={w.key} tone="danger">
          {t(w.key, w.params)}
        </Notice>
      ))}
      {notes.needsAck && !blocked && (
        <CheckRow on={ack} onToggle={() => setAck((a) => !a)} className="wc-ack">
          {t('approve.evm.ack')}
        </CheckRow>
      )}
      <p className="wc-note">{t(send ? 'approve.evm.noteSend' : 'approve.noteSign')}</p>
      <OfflineNotice store={store} />
      <div className="wc-actions">
        <GhostButton onClick={onReject} className="f1">
          {t('approve.reject')}
        </GhostButton>
        <PrimaryButton onClick={() => void approve()} disabled={busy || blocked || (notes.needsAck && !ack)} className="f1">
          {busy ? <Spinner /> : t(send ? 'approve.send' : 'approve.approve')}
        </PrimaryButton>
      </div>
    </div>
  );
}

/**
 * A 1-Click Auth: the proposal's facts (who, the Verify verdict, the account and the networks) and
 * the sign-in message (`WcAuth.tsx`), answered with one approval. A request the wallet cannot sign
 * (`review.problem`: another site's domain, an expired one, a message that hides what it says) is
 * shown with only "Reject" open; `wcApproveAuth` reads it again either way.
 */
function AuthBody({ store, pending, titleId, onReject }: { store: WalletStore; pending: Auth; titleId: string; onReject: () => void }) {
  const t = store.t;
  const [busy, setBusy] = useState(false);
  const account = store.addressOn('eth');
  const review = pending.review;
  const blocked = pending.verify === 'threat' || !!review.problem;
  const approve = async () => {
    setBusy(true);
    await store.wcApproveAuth(pending.id);
    setBusy(false);
  };
  return (
    <div className="wc-body col">
      <Head store={store} titleId={titleId} title={t('wc.auth.title')} peer={pending.peer} onReject={onReject} />
      <VerifyNotice verify={pending.verify} t={t} />
      <div className="wc-card">
        <KVRow label={t('approve.evm.rowAccount')} value={account ? shortAddr(account, 8, 6) : '—'} mono />
        <KVRow
          label={t('wc.networks')}
          value={review.chains.map((id) => {
            const c = evmDappChain(store.chainNet, id);
            return c ? networkNameOn(c.network, store.chainNet) : String(id);
          }).join(', ') || '—'}
        />
      </div>
      <div className="wc-scroll">
        <WcAuth review={review} t={t} />
      </div>
      {review.problem && <Notice tone="danger">{t(`wc.auth.problem.${review.problem}`)}</Notice>}
      <p className="wc-note">{t('wc.auth.note')}</p>
      <OfflineNotice store={store} />
      <div className="wc-actions">
        <GhostButton onClick={onReject} className="f1">
          {t('approve.reject')}
        </GhostButton>
        <PrimaryButton onClick={() => void approve()} disabled={busy || blocked} className="f1">
          {busy ? <Spinner /> : t('wc.auth.approve')}
        </PrimaryButton>
      </div>
    </div>
  );
}
