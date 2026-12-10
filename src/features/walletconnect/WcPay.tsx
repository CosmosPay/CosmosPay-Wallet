import { useEffect, useMemo, useState } from 'react';
import type { WalletStore } from '@/state/store';
import type { WcPayAmount, WcPayPayment, WcPayReview } from '@/state/useWalletConnectPay';
import { WC_PAY_FORM_DONE, WC_PAY_FORM_ERROR } from '@/constants/walletConnectPay';
import { evmReviewNotes } from '@/lib/evmReview';
import { solanaReviewNotes } from '@/lib/solanaReview';
import { payFormMessage, type WcPayStellarReview } from '@/lib/walletConnectPay';
import { shortAddr } from '@/lib/format';
import { ScreenHeader } from '@/ui/ScreenHeader';
import { Notice } from '@/ui/Notice';
import { KVRow } from '@/ui/KVRow';
import { CheckRow } from '@/ui/CheckRow';
import { ChoiceCard } from '@/ui/ChoiceCard';
import { PrimaryButton, GhostButton } from '@/ui/Buttons';
import { Spinner } from '@/ui/Spinner';
import { ScanIcon, WalletIcon } from '@/ui/Icons';
import { WcReview } from '@/features/walletconnect/WcReview';
import { SolanaTxRows } from '@/features/walletconnect/WcSolanaRequest';
import '@/styles/features/walletconnect/wc-pay.css';

type TFn = WalletStore['t'];

/**
 * Pay a shop's WalletConnect Pay link (screen `wc-pay`; the flow is `src/state/useWalletConnectPay.ts`):
 * who is charging and how much, the ways this wallet can pay it, the gateway's information form when
 * it asks for one, then every action it needs read like a site's request (`WcReview`, the Solana
 * rows, a Stellar envelope's rows as the signing guard decoded them) with the same warnings and
 * acknowledgement, signed behind one pass of the gate, and the
 * payment followed until the gateway says how it ended. On trial behind `WC_PAY_ENABLED`.
 */
export function WcPay({ store }: { store: WalletStore }) {
  const t = store.t;
  const v = store.wcPay;
  const leave = () => {
    store.wcPayClose();
    store.goBack();
  };
  return (
    <div className="scr screen col pb-24 wc-pay">
      <ScreenHeader title={t('wc.pay.title')} onBack={leave} />
      {!v && (
        <>
          <Notice>{t('wc.pay.none')}</Notice>
          <GhostButton onClick={() => store.setScreen('scan')} className="wc-pay-scan">
            <ScanIcon />
            {t('wc.scan')}
          </GhostButton>
        </>
      )}
      {v?.step === 'loading' && <Busy text={t('wc.pay.loading')} />}
      {v && 'payment' in v && v.payment && v.step !== 'result' && <Summary payment={v.payment} store={store} />}
      {v?.step === 'options' && (
        <div className="col g8 wc-pay-choices">
          <div className="wc-pay-label">{t('wc.pay.choose')}</div>
          {v.choices.map((c) => (
            <ChoiceCard
              key={c.id}
              icon={<WalletIcon />}
              title={amountText(c.amount, store)}
              desc={[c.amount.network, c.needsInfo ? t('wc.pay.needsInfo') : null].filter(Boolean).join(' · ')}
              onClick={() => store.wcPayChoose(c.id)}
            />
          ))}
        </div>
      )}
      {v?.step === 'form' && <InfoForm url={v.url} store={store} />}
      {v?.step === 'actions' && <Busy text={t('wc.pay.preparing')} />}
      {v?.step === 'review' && <Review key={v.choice.id} store={store} view={v} />}
      {v?.step === 'paying' && <Busy text={t('wc.pay.paying')} />}
      {v?.step === 'result' && (
        <>
          <Summary payment={v.payment} store={store} />
          <Notice tone={v.status === 'succeeded' || v.status === 'processing' || v.status === 'requires_action' ? 'info' : 'danger'}>
            {t(`wc.pay.status.${v.status}`)}
          </Notice>
          {v.txId && (
            <div className="wc-pay-card">
              <KVRow label={t('wc.pay.rowTx')} value={shortAddr(v.txId, 10, 8)} mono />
            </div>
          )}
          <div className="spacer" />
          <PrimaryButton onClick={leave}>{t('common.done')}</PrimaryButton>
        </>
      )}
      {v?.step === 'error' && (
        <>
          <Notice tone="danger">{t(v.key)}</Notice>
          <div className="spacer" />
          <div className="wc-pay-actions">
            <GhostButton onClick={leave} className="f1">
              {t('common.cancel')}
            </GhostButton>
            {v.key !== 'wc.pay.err.confirm' && (
              <PrimaryButton onClick={store.wcPayRetry} className="f1">
                {t('wc.pay.retry')}
              </PrimaryButton>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function Busy({ text }: { text: string }) {
  return (
    <div className="row g8 wc-pay-busy" role="status" aria-live="polite">
      <Spinner size={16} tone="text" />
      <span>{text}</span>
    </div>
  );
}

function amountText(a: WcPayAmount, store: WalletStore): string {
  return a.value === null ? a.symbol : `${store.num.decimal(a.value)} ${a.symbol}`.trim();
}

/** Who is charging, how much, and how long the payment stays open. */
function Summary({ payment, store }: { payment: WcPayPayment; store: WalletStore }) {
  const t = store.t;
  const left = useCountdown(payment.expiresAt);
  return (
    <div className="wc-pay-card">
      <KVRow label={t('wc.pay.rowMerchant')} value={payment.merchant} />
      {payment.amount && <KVRow label={t('wc.pay.rowAmount')} value={amountText(payment.amount, store)} />}
      {left !== null && <KVRow label={t('wc.pay.rowExpires')} value={left > 0 ? clock(left) : t('wc.pay.expired')} />}
    </div>
  );
}

/** Seconds left until `expiresAt` (ms), ticking; null when there is no expiry. */
function useCountdown(expiresAt: number | null): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (expiresAt === null) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [expiresAt]);
  return expiresAt === null ? null : Math.max(0, Math.floor((expiresAt - now) / 1000));
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

/**
 * The gateway's hosted form (the payer's details its compliance asks for), in a frame. Only a
 * message from the form's own origin counts; it says done or failed.
 */
function InfoForm({ url, store }: { url: string; store: WalletStore }) {
  const t = store.t;
  useEffect(() => {
    const origin = new URL(url).origin;
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== origin) return;
      const res = payFormMessage(e.data, WC_PAY_FORM_DONE, WC_PAY_FORM_ERROR);
      if (res) store.wcPayFormResult(res === 'done');
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [url, store]);
  return (
    <>
      <p className="wc-pay-note">{t('wc.pay.formNote')}</p>
      <iframe className="wc-pay-form" src={url} title={t('wc.pay.formTitle')} referrerPolicy="no-referrer" />
      <GhostButton onClick={store.wcPayBackToOptions}>{t('wc.pay.otherWay')}</GhostButton>
    </>
  );
}

type ReviewView = Extract<NonNullable<WalletStore['wcPay']>, { step: 'review' }>;

/** What will be signed, read like a site's request, then the acknowledgement and the answer. */
function Review({ store, view }: { store: WalletStore; view: ReviewView }) {
  const t = store.t;
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const notes = useMemo(() => view.reviews.map(notesOf), [view.reviews]);
  const needsAck = notes.some((n) => n.needsAck);
  const blocked = !!view.refusal || !view.reviews.length;
  const pay = async () => {
    setBusy(true);
    await store.wcPayApprove(ack);
    setBusy(false);
  };
  return (
    <>
      <div className="wc-pay-card">
        <KVRow label={t('wc.pay.rowPayWith')} value={amountText(view.choice.amount, store)} />
        {view.choice.amount.network && <KVRow label={t('approve.rowNetwork')} value={view.choice.amount.network} />}
      </div>
      {view.reviews.length > 0 && <div className="wc-pay-label">{t('wc.pay.steps', { n: view.reviews.length })}</div>}
      {view.reviews.map((r, i) => (
        <ActionRows key={i} item={r} index={i} store={store} />
      ))}
      {view.refusal && <Notice tone="danger">{t(view.refusal)}</Notice>}
      {notes.flatMap((n, i) =>
        n.warnings.map((w) => (
          <Notice key={`${i}-${w.key}`} tone="danger">
            {t(w.key, w.params)}
          </Notice>
        )),
      )}
      {needsAck && !blocked && (
        <CheckRow on={ack} onToggle={() => setAck((a) => !a)} className="wc-pay-ack">
          {t('approve.evm.ack')}
        </CheckRow>
      )}
      <p className="wc-pay-note">{t('wc.pay.reviewNote')}</p>
      <div className="wc-pay-actions">
        <GhostButton onClick={store.wcPayBackToOptions} className="f1">
          {t('wc.pay.otherWay')}
        </GhostButton>
        <PrimaryButton onClick={() => void pay()} disabled={busy || blocked || (needsAck && !ack)} className="f1">
          {busy ? <Spinner /> : t('wc.pay.pay')}
        </PrimaryButton>
      </div>
    </>
  );
}

function notesOf(r: WcPayReview): { needsAck: boolean; warnings: { key: string; params?: Record<string, string> }[] } {
  if (r.family === 'evm') return evmReviewNotes(r.review, null);
  if (r.family === 'solana') return solanaReviewNotes(r.review);
  // A Stellar envelope is either refused by the guard (its reason is on its rows) or one bounded payment.
  return { needsAck: false, warnings: [] };
}

function ActionRows({ item, index, store }: { item: WcPayReview; index: number; store: WalletStore }) {
  const t: TFn = store.t;
  return (
    <div className="wc-pay-step">
      <div className="wc-pay-step-n">{t('wc.pay.step', { n: index + 1 })}</div>
      {item.family === 'evm' ? (
        <WcReview review={item.review} t={t} num={store.num} />
      ) : item.family === 'solana' ? (
        item.review.txs.map((tx, i) => (
          <SolanaTxRows key={i} tx={tx} index={i} total={item.review.txs.length} us={item.review.account ?? ''} t={t} store={store} />
        ))
      ) : (
        <StellarRows review={item.review} t={t} />
      )}
    </div>
  );
}

/**
 * A Stellar envelope as the signing guard decoded it on the wallet's own network: each operation's
 * rows, the network fee and the network; the guard's reason when it refused it.
 */
function StellarRows({ review, t }: { review: WcPayStellarReview; t: TFn }) {
  return (
    <>
      {review.tx && (
        <div className="wc-pay-card">
          {review.tx.operations.flatMap((op, i) => op.rows.map((row, j) => <KVRow key={`${i}-${j}`} label={row.label} value={row.value} />))}
          <KVRow label={t('approve.rowFee')} value={`${review.tx.feeXlm} XLM`} />
          <KVRow label={t('approve.rowNetwork')} value={review.tx.networkLabel} />
        </div>
      )}
      {review.reason && <Notice tone="danger">{review.reason}</Notice>}
    </>
  );
}
