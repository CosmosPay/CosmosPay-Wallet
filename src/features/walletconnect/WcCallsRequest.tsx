import { useMemo, useState, type ReactNode } from 'react';
import type { WalletStore } from '@/state/store';
import type { WcPending } from '@/state/useWalletConnect';
import { callsReviewNotes } from '@/lib/walletConnectCalls';
import { networkNameOn } from '@/lib/testnets';
import { shortAddr } from '@/lib/format';
import { Notice } from '@/ui/Notice';
import { CheckRow } from '@/ui/CheckRow';
import { KVRow } from '@/ui/KVRow';
import { PrimaryButton, GhostButton } from '@/ui/Buttons';
import { Spinner } from '@/ui/Spinner';
import { WcReview } from '@/features/walletconnect/WcReview';
import '@/styles/features/walletconnect/wc-review.css';

type Pending = Extract<WcPending, { kind: 'calls' }>;

/**
 * An EIP-5792 batch (`wallet_sendCalls`) a site made over WalletConnect: ONE approval listing every
 * call, each read as the `eth_sendTransaction` it will be (`src/lib/walletConnectCalls.ts`), and
 * said plainly: the calls go one by one, so one that fails leaves the ones before it sent. Rendered
 * in `src/features/walletconnect/WcHost.tsx`'s sheet, under its head.
 */
export function WcCallsRequest({
  store,
  pending,
  head,
  notice,
  onReject,
}: {
  store: WalletStore;
  pending: Pending;
  head: ReactNode;
  /** What the host says before the answer (the device or the relay offline). */
  notice?: ReactNode;
  onReject: () => void;
}) {
  const t = store.t;
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const review = pending.review;
  const notes = useMemo(() => callsReviewNotes(review), [review]);
  const blocked = pending.verify === 'threat' || !!review.refusal;
  const chain = review.calls[0]?.chain ?? null;
  const total = review.calls.length;
  const approve = async () => {
    setBusy(true);
    await store.wcApproveRequest(pending.id, ack);
    setBusy(false);
  };
  return (
    <div className="wc-body col">
      {head}
      <div className="wc-scroll">
        <div className="wc-review col">
          <div className="wc-review-card">
            <KVRow label={t('approve.rowNetwork')} value={chain ? networkNameOn(chain.network, review.env) : '—'} />
            <KVRow label={t('approve.evm.rowAccount')} value={review.account ? shortAddr(review.account, 8, 6) : '—'} mono />
            <KVRow label={t('wc.calls.rowCalls')} value={String(total)} />
          </div>
          {review.calls.map((call, i) => (
            <div key={i} className="wc-review-block">
              <div className="wc-review-label">{t('wc.calls.callN', { n: i + 1, total })}</div>
              <WcReview review={call} t={t} num={store.num} bare />
            </div>
          ))}
        </div>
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
      <p className="wc-note">{t('wc.calls.note')}</p>
      {notice}
      <div className="wc-actions">
        <GhostButton onClick={onReject} className="f1">
          {t('approve.reject')}
        </GhostButton>
        <PrimaryButton onClick={() => void approve()} disabled={busy || blocked || (notes.needsAck && !ack)} className="f1">
          {busy ? <Spinner /> : t('approve.send')}
        </PrimaryButton>
      </div>
    </div>
  );
}
