import { useId, useMemo, useState } from 'react';
import type { NetworkId } from '@/constants/networks';
import type { SwapToken } from '@/lib/swapCatalog';
import { tokenMatches, tokenNetworks } from '@/lib/swapCatalog';
import { cx } from '@/lib/cx';
import { isHomeCoin } from '@/lib/logos';
import { AssetLogo, NetworkLogo } from '@/ui/AssetLogo';
import { NetworkSelect } from '@/ui/NetworkSelect';
import { Sheet } from '@/ui/Sheet';
import { SearchField } from '@/ui/SearchField';
import { CheckIcon, CloseIcon } from '@/ui/Icons';
import '@/styles/ui/swap-widget.css';

/** Rows shown at once: a search narrows the rest (two hundred tokens scroll badly on a phone). */
const MAX_ROWS = 250;

/**
 * The swap form's "select a token" sheet (the developer platform's TokenPicker): every token the
 * side can take, on every network, with a search over symbol, network, issuer and address; the
 * ones the wallet holds first, with what it holds, then the rest. On the pay side a held row leads
 * with what can be paid (a coin keeps its reserve) and its total under it, on every row alike.
 * Beside the search, a network filter (ui/NetworkSelect, as on Home) narrows the list to one
 * network, so USDC on Base is a pick and a word, not two words to type. A sheet from the bottom on
 * a phone; on a PC window a dialog in the middle, like the platform's — the list is long, a panel
 * under a button would not hold it.
 */
export function SwapTokenPicker({
  open,
  title,
  tokens,
  selectedKey,
  heldOf,
  spendableOf,
  networkName,
  onPick,
  onClose,
  labels,
  networkLabels,
  desktop,
}: {
  open: boolean;
  title: string;
  tokens: readonly SwapToken[];
  selectedKey: string | null;
  heldOf: (t: SwapToken) => string | null;
  /** The pay side: what each held token can pay, shown over its total. */
  spendableOf?: (t: SwapToken) => string | null;
  networkName: (id: NetworkId) => string;
  onPick: (t: SwapToken) => void;
  onClose: () => void;
  labels: { search: string; clear: string; close: string; held: string; all: string; none: string };
  /** The network filter's copy; `held` and `allSub` say how many assets / networks hold something. */
  networkLabels: {
    title: string;
    search: string;
    noMatch: string;
    top: string;
    rest: string;
    all: string;
    allButton: string;
    allSub: (networks: number) => string;
    held: (assets: number) => string;
    none: string;
    button: (network: string) => string;
  };
  desktop: boolean;
}) {
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState<'all' | NetworkId>('all');
  const titleId = useId();
  const reset = () => {
    setQuery('');
    setChosen('all');
  };
  const close = () => {
    reset();
    onClose();
  };
  const networks = tokenNetworks(tokens, (t) => heldOf(t) !== null);
  // A network this side does not offer (the other side's pick) filters nothing.
  const net = chosen !== 'all' && networks.some((n) => n.id === chosen) ? chosen : 'all';
  const shown = useMemo(
    () => tokens.filter((t) => (net === 'all' || t.chain === net) && tokenMatches(t, query, networkName)),
    [tokens, net, query, networkName],
  );
  const held = shown.filter((t) => heldOf(t) !== null);
  const rest = shown.filter((t) => heldOf(t) === null).slice(0, MAX_ROWS);

  const row = (t: SwapToken) => {
    const on = t.key === selectedKey;
    const amount = heldOf(t);
    const free = amount === null ? null : spendableOf?.(t) ?? null;
    return (
      <button
        key={t.key}
        type="button"
        role="radio"
        aria-checked={on}
        onClick={() => {
          reset();
          onPick(t);
        }}
        className={cx('swapw-pick-item', on && 'is-on')}
      >
        <TokenMark token={t} size="row" />
        <span className="swapw-pick-text">
          <span className="swapw-pick-sym">{t.symbol}</span>
          <span className="swapw-pick-sub">
            {networkName(t.chain)}
            {t.issuerName ? ` · ${t.issuerName}` : ''}
          </span>
        </span>
        {amount !== null && (
          <span className="swapw-pick-amounts">
            <span className="swapw-pick-bal">{free ?? amount}</span>
            {free !== null && <span className="swapw-pick-total">{amount}</span>}
          </span>
        )}
        <span className="swapw-pick-check" aria-hidden="true">
          {on && <CheckIcon />}
        </span>
      </button>
    );
  };

  return (
    <Sheet open={open} onClose={close} labelledBy={titleId} placement={desktop ? 'center' : 'bottom'}>
      <div className="sheet-head">
        <h2 id={titleId} className="sheet-title">
          {title}
        </h2>
        <button type="button" className="sheet-close ink" aria-label={labels.close} onClick={close}>
          <CloseIcon />
        </button>
      </div>
      <div className="swapw-pick-body">
        <div className="swapw-pick-tools">
          <SearchField
            value={query}
            onChange={setQuery}
            placeholder={labels.search}
            label={labels.search}
            clearLabel={labels.clear}
            autoFocus={desktop}
            compact
            className="swapw-pick-search"
          />
          <NetworkSelect
            value={net}
            onChange={setChosen}
            options={networks.map((n) => ({
              id: n.id,
              name: networkName(n.id),
              sub: n.held > 0 ? networkLabels.held(n.held) : networkLabels.none,
              section: n.held > 0 ? 'top' : 'rest',
            }))}
            all={{
              name: networkLabels.all,
              button: networkLabels.allButton,
              sub: networkLabels.allSub(networks.filter((n) => n.held > 0).length),
            }}
            labels={{
              title: networkLabels.title,
              search: networkLabels.search,
              noMatch: networkLabels.noMatch,
              close: labels.close,
              clear: labels.clear,
              top: networkLabels.top,
              rest: networkLabels.rest,
              button: networkLabels.button(net === 'all' ? networkLabels.all : networkName(net)),
            }}
          />
        </div>
        <div role="radiogroup" aria-label={title} className="swapw-pick-list">
          {held.length > 0 && <div className="swapw-pick-head">{labels.held}</div>}
          {held.map(row)}
          {rest.length > 0 && <div className="swapw-pick-head">{labels.all}</div>}
          {rest.map(row)}
          {shown.length === 0 && <p className="swapw-pick-none">{labels.none}</p>}
        </div>
      </div>
    </Sheet>
  );
}

/** A token's mark: its logo, with its network's on the corner unless it is that network's coin. */
export function TokenMark({ token, size }: { token: SwapToken; size: 'button' | 'row' }) {
  return (
    <span className={cx('swapw-mark', `is-${size}`)}>
      <AssetLogo code={token.symbol} size={size === 'button' ? 28 : 36} />
      {!isHomeCoin(token.chain, token.symbol) && (
        <span className="swapw-mark-net" aria-hidden="true">
          <NetworkLogo network={token.chain} size={20} />
        </span>
      )}
    </span>
  );
}
