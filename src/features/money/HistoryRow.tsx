import type { WalletStore } from '@/state/store';
import { shortAddr } from '@/lib/format';
import { explorerTxUrl, type HistoryOp } from '@/lib/stellar';
import { staggerClass } from '@/lib/stagger';
import { useCopied } from '@/hooks/useCopied';
import { ExternalLink } from '@/ui/ExternalLink';
import { CheckIcon, CopyIcon, DotsIcon, ExchangeIcon, FeeIcon, ReceiveIcon, SentIcon } from '@/ui/Icons';
import { cx } from '@/lib/cx';
import '@/styles/features/money/rows.css';

/** Title i18n key per kind, and the finer key per fee kind. */
const TITLES: Record<string, string> = {
  sent: 'history.sent',
  received: 'history.received',
  swap: 'history.swap',
  create: 'history.created',
};
const FEE_TITLES: Record<string, string> = { liquidity: 'history.feeLiquidity', swap: 'history.feeSwap' };

/**
 * One operation: a line icon (green in, neutral out, blue for a swap), the title over
 * who it was with — that address copies — and the
 * amount over the time. The row opens the operation on the explorer: the title is the link,
 * stretched over the row, so the copy button beside it is not a button inside a link.
 */
export function HistoryRow({ item, store, index = 0, dense = false }: { item: HistoryOp; store: WalletStore; index?: number; dense?: boolean }) {
  const t = store.t;
  const [copied, copy] = useCopied();
  // A row the wallet recorded carries its own network's link; Stellar's rows get Stellar's.
  const url = item.explorer !== undefined ? item.explorer : explorerTxUrl(store.network, item.hash);
  const time = new Date(item.createdAt).toLocaleTimeString(store.locale, { hour: '2-digit', minute: '2-digit' });
  const amount = store.num.amount(parseFloat(item.amount || '0'), 4);
  const title =
    item.kind === 'fee' ? t(FEE_TITLES[item.feeKind ?? ''] ?? 'history.fee') : t(TITLES[item.kind] ?? 'history.other');
  const inbound = item.kind === 'received' || item.kind === 'create';
  const outbound = item.kind === 'sent' || item.kind === 'fee';
  // A swap nets in, so it signs '+'; fees are money out. An output still estimated reads "≈".
  const sign = item.kind === 'swap' || inbound ? '+' : outbound ? '−' : '';
  const amountText = item.amount || item.kind === 'swap' ? `${item.estimated ? '≈ ' : ''}${sign}${amount} ${item.code}` : '';
  const who = item.counterparty;
  // Where it happened, when that is not Stellar alone: "Ethereum → Stellar", or the one network.
  const from = item.fromNetwork ?? item.network;
  const to = item.toNetwork ?? item.network;
  const where =
    from && to && from !== to ? `${store.networkName(from)} → ${store.networkName(to)}` : from && from !== 'stellar' ? store.networkName(from) : '';
  const base =
    item.kind === 'swap'
      ? `${item.fromCode} → ${item.code}`
      : who
        ? t(inbound ? 'history.from' : 'history.to', { who: shortAddr(who, 6, 4) })
        : '';
  const sub = [base, where].filter(Boolean).join(' · ');
  const state = item.status ? t(item.status === 'pending' ? 'history.pending' : 'history.refunded') : null;
  // A commission has its own mark; a failed operation always carries the danger tone.
  const isFee = item.kind === 'fee';
  const tone = item.failed ? 'is-failed' : item.kind === 'swap' ? 'is-swap' : inbound ? 'is-in' : isFee ? 'is-fee' : 'is-out';
  const Mark = item.kind === 'swap' ? ExchangeIcon : inbound ? ReceiveIcon : isFee ? FeeIcon : outbound ? SentIcon : DotsIcon;

  return (
    <div className={cx('activity-row', staggerClass(index, dense))}>
      <span className={cx('activity-mark', tone)} aria-hidden="true">
        <Mark />
      </span>
      <div className="activity-main">
        {url ? (
          <ExternalLink href={url} className="activity-title activity-link">
            {title}
            {item.failed && <span className="activity-failed"> · {t('history.failed')}</span>}
            {state && <span className="activity-state"> · {state}</span>}
          </ExternalLink>
        ) : (
          <span className="activity-title">
            {title}
            {item.failed && <span className="activity-failed"> · {t('history.failed')}</span>}
            {state && <span className="activity-state"> · {state}</span>}
          </span>
        )}
        {sub && (
          <span className="activity-sub">
            <span className="activity-sub-text">{sub}</span>
            {who && item.kind !== 'swap' && (
              <button
                type="button"
                onClick={() => copy(who)}
                className={cx('activity-copy', copied && 'is-copied')}
                aria-label={copied ? t('common.copied') : t('history.copyAddress')}
              >
                {copied ? <CheckIcon /> : <CopyIcon />}
              </button>
            )}
          </span>
        )}
      </div>
      <div className="activity-end">
        {amountText && (
          <span className={cx('activity-amount', item.failed ? 'is-failed' : sign === '+' ? 'is-up' : sign === '−' && !isFee && 'is-down')}>
            {amountText}
          </span>
        )}
        <time className="activity-time" dateTime={item.createdAt}>{time}</time>
      </div>
    </div>
  );
}
