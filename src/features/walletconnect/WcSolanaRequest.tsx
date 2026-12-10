import { useMemo, useState, type ReactNode } from 'react';
import type { WalletStore } from '@/state/store';
import type { WcPending } from '@/state/useWalletConnect';
import { solanaIxWarning, solanaReviewNotes, type SolanaIx, type SolanaTxReview } from '@/lib/solanaReview';
import { formatUnits } from '@/lib/evmDapp';
import { shortAddr } from '@/lib/format';
import { cx } from '@/lib/cx';
import { Notice } from '@/ui/Notice';
import { CheckRow } from '@/ui/CheckRow';
import { KVRow } from '@/ui/KVRow';
import { PrimaryButton, GhostButton } from '@/ui/Buttons';
import { Spinner } from '@/ui/Spinner';
import '@/styles/features/walletconnect/wc-review.css';

type Pending = Extract<WcPending, { kind: 'solana' }>;
type TFn = WalletStore['t'];

const SOL_DECIMALS = 9;
const short = (a: string) => shortAddr(a, 8, 6);

/**
 * A Solana request a site made over WalletConnect (`src/lib/solanaReview.ts` reads it): the
 * network and account, then the message as it will be signed, or each transaction as the wallet
 * decoded it (who pays the fee and at most how much, the other signers, every instruction in
 * words, red where it outlives the click). Warnings, the acknowledgement and the answer sit under
 * the scrolling rows, as on the EVM sheet (`src/features/walletconnect/WcHost.tsx`, whose sheet
 * and head this is rendered in).
 */
export function WcSolanaRequest({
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
  const notes = useMemo(() => solanaReviewNotes(review), [review]);
  const blocked = pending.verify === 'threat' || !!review.refusal;
  const send = review.method === 'solana_signAndSendTransaction';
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
            <KVRow label={t('approve.rowNetwork')} value={store.networkName('solana')} />
            <KVRow label={t('wc.sol.rowAccount')} value={review.account ? short(review.account) : '—'} mono />
          </div>
          {review.message && (
            <div className="wc-review-block">
              <div className="wc-review-label">{t(review.message.hex ? 'approve.evm.messageHex' : 'approve.messageToSign')}</div>
              <pre className="wc-review-raw">{review.message.text}</pre>
            </div>
          )}
          {review.txs.map((tx, i) => (
            <SolanaTxRows key={i} tx={tx} index={i} total={review.txs.length} us={review.account ?? ''} t={t} store={store} />
          ))}
        </div>
      </div>
      {review.refusal && <Notice tone="danger">{t(review.refusal)}</Notice>}
      {notes.warnings.map((w) => (
        <Notice key={w.key} tone="danger">
          {t(w.key)}
        </Notice>
      ))}
      {notes.needsAck && !blocked && (
        <CheckRow on={ack} onToggle={() => setAck((a) => !a)} className="wc-ack">
          {t('approve.evm.ack')}
        </CheckRow>
      )}
      <p className="wc-note">{t(send ? 'wc.sol.noteSend' : 'approve.noteSign')}</p>
      {notice}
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

export function SolanaTxRows({ tx, index, total, us, t, store }: { tx: SolanaTxReview; index: number; total: number; us: string; t: TFn; store: WalletStore }) {
  const sol = (lamports: bigint) => `${store.num.decimal(formatUnits(lamports, SOL_DECIMALS))} SOL`;
  return (
    <div className="wc-review-block">
      {total > 1 && <div className="wc-review-label">{t('wc.sol.txN', { n: index + 1, total })}</div>}
      <div className="wc-review-card">
        <KVRow label={t('wc.sol.rowFeePayer')} value={tx.paysFee ? t('wc.sol.you') : short(tx.feePayer)} mono={!tx.paysFee} />
        {tx.paysFee && <KVRow label={t('approve.evm.rowFeeCap')} value={sol(tx.feeMax)} />}
        {tx.otherSigners.length > 0 && <KVRow label={t('wc.sol.rowOtherSigners')} value={tx.otherSigners.map(short).join(', ')} mono />}
      </div>
      {tx.instructions.map((ix, i) => (
        <IxRows key={i} ix={ix} us={us} t={t} sol={sol} store={store} />
      ))}
    </div>
  );
}

function IxRows({ ix, us, t, sol, store }: { ix: SolanaIx; us: string; t: TFn; sol: (l: bigint) => string; store: WalletStore }) {
  const who = (a: string) => (a === us ? t('wc.sol.you') : short(a));
  const tokenOf = (symbol: string | null, mint: string | null) => symbol ?? (mint ? short(mint) : '—');
  const amountOf = (amount: bigint, decimals: number | null, symbol: string | null) =>
    decimals === null ? t('approve.evm.rawUnits', { n: amount.toString() }) : `${store.num.decimal(formatUnits(amount, decimals))}${symbol ? ` ${symbol}` : ''}`;
  const critical = solanaIxWarning(ix, us) !== null;
  return (
    <div className={cx('wc-review-op', critical && 'is-critical')}>
      <div className="wc-review-op-type">{t(`wc.sol.ix.${ix.kind}`)}</div>
      {ix.kind === 'solTransfer' && (
        <>
          <KVRow label={t('approve.evm.rowOwner')} value={who(ix.from)} mono={ix.from !== us} />
          <KVRow label={t('approve.evm.rowTo')} value={who(ix.to)} mono={ix.to !== us} />
          <KVRow label={t('approve.evm.rowAmount')} value={sol(ix.lamports)} />
        </>
      )}
      {ix.kind === 'tokenTransfer' && (
        <>
          <KVRow label={t('approve.evm.rowToken')} value={tokenOf(ix.symbol, ix.mint)} />
          <KVRow label={t('approve.evm.rowTo')} value={short(ix.destination)} mono />
          <KVRow label={t('approve.evm.rowAmount')} value={amountOf(ix.amount, ix.decimals, ix.symbol)} />
        </>
      )}
      {ix.kind === 'tokenApprove' && (
        <>
          <KVRow label={t('approve.evm.rowToken')} value={tokenOf(ix.symbol, ix.mint)} />
          <KVRow label={t('approve.evm.rowSpender')} value={short(ix.delegate)} mono />
          <KVRow label={t('approve.evm.rowAmount')} value={amountOf(ix.amount, ix.decimals, ix.symbol)} />
        </>
      )}
      {(ix.kind === 'tokenRevoke' || ix.kind === 'syncNative') && <KVRow label={t('wc.sol.rowTokenAccount')} value={short(ix.account)} mono />}
      {ix.kind === 'tokenSetAuthority' && (
        <>
          <KVRow label={t('wc.sol.rowTokenAccount')} value={short(ix.account)} mono />
          <KVRow label={t('wc.sol.rowNewAuthority')} value={ix.newAuthority ? who(ix.newAuthority) : t('wc.sol.none')} mono={!!ix.newAuthority && ix.newAuthority !== us} />
        </>
      )}
      {ix.kind === 'tokenClose' && (
        <>
          <KVRow label={t('wc.sol.rowTokenAccount')} value={short(ix.account)} mono />
          <KVRow label={t('approve.evm.rowRecipient')} value={who(ix.destination)} mono={ix.destination !== us} />
        </>
      )}
      {ix.kind === 'tokenBurn' && (
        <>
          <KVRow label={t('approve.evm.rowToken')} value={tokenOf(ix.symbol, ix.mint)} />
          <KVRow label={t('approve.evm.rowAmount')} value={amountOf(ix.amount, ix.decimals, ix.symbol)} />
        </>
      )}
      {ix.kind === 'createAta' && (
        <>
          <KVRow label={t('approve.evm.rowToken')} value={tokenOf(ix.symbol, ix.mint)} />
          <KVRow label={t('wc.sol.rowOwner')} value={who(ix.owner)} mono={ix.owner !== us} />
        </>
      )}
      {ix.kind === 'createAccount' && (
        <>
          <KVRow label={t('wc.sol.rowNewAccount')} value={short(ix.account)} mono />
          <KVRow label={t('approve.evm.rowAmount')} value={sol(ix.lamports)} />
          <KVRow label={t('wc.sol.rowProgram')} value={short(ix.owner)} mono />
        </>
      )}
      {ix.kind === 'memo' && <pre className="wc-review-raw">{ix.text}</pre>}
      {ix.kind === 'program' && (
        <>
          <KVRow label={t('wc.sol.rowProgram')} value={short(ix.program)} mono />
          <KVRow label={t('wc.sol.rowAccounts')} value={String(ix.accounts)} />
          <KVRow label={t('approve.evm.rowDataSize')} value={t('approve.evm.bytes', { n: String(ix.data.length) })} />
        </>
      )}
    </div>
  );
}
