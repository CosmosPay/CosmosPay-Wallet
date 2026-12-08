import { useEffect, useMemo, useRef, useState } from 'react';
import type { WalletStore } from '@/state/store';
import { ScreenHeader } from '@/ui/ScreenHeader';
import { PrimaryButton } from '@/ui/Buttons';
import { Dropdown } from '@/ui/Dropdown';
import { Sheet } from '@/ui/Sheet';
import { Spinner } from '@/ui/Spinner';
import { ChevronDownIcon, CloseIcon, ExchangeIcon, GearIcon, ShieldIcon } from '@/ui/Icons';
import { cx } from '@/lib/cx';
import { isDesktopLayout } from '@/lib/layout';
import { STELLAR_DECIMALS, fromMinorUnits, sanitizeDecimalInput } from '@/lib/amount';
import { spendableXlm } from '@/lib/balances';
import { registrySnapshot } from '@/lib/assetRegistry';
import { DEFAULT_SLIPPAGE_BPS, type CctpQuote, type CrossChainQuote, type SwapQuote, type Usdt0Quote } from '@/lib/cosmospay';
import { bridgedAmount } from '@/lib/usdt0';
import { relayAnswers, relayXlmNeed, type RelayQuote } from '@/lib/usdt0Relay';
import { cctpRouteFor, cheapestRoute, isUsdcOnStellar, type DexCctpQuote } from '@/lib/cctp';
import { CCTP_MIN_AMOUNT, USDC_STELLAR } from '@/constants/cctp';
import { ApiRequestError } from '@/lib/apiError';
import { USDT0_STELLAR } from '@/constants/usdt0';
import { balanceAfterSwap, buildSwapCatalog, canPayWith, estimateOut, receivableFrom, routeFor, type SwapRoute, type SwapToken } from '@/lib/swapCatalog';
import { ceilDecimal, delivers, fieldDecimals, findPay, firstPay, floorDecimal, type ReceivePoint } from '@/lib/swapReceive';
import { SwapTokenPicker, TokenMark } from '@/features/money/SwapTokenPicker';
import { useCoinFeeReserve } from '@/hooks/useCoinFeeReserve';
import { CHAIN_SWAP_SLIPPAGE_BPS, CHAIN_TOKENS_BY_NET, NATIVE_RESERVE, type ChainToken } from '@/constants/chains';
import { BRIDGE_DECIMALS, CROSS_CHAIN_SLIPPAGE_BPS, QUOTE_DEBOUNCE_MS, QUOTE_REFRESH_MS } from '@/constants/swap';
import { NETWORKS, SEND_FEE_RESERVE, type NetworkId, type NetworkToken } from '@/constants/networks';
import '@/styles/ui/swap-widget.css';
import '@/styles/features/money/swap.css';

/** Slippage choices in basis points; '' is the route's own default (Auto). */
const SLIPPAGES = ['', '50', '100', '200'] as const;
type Slippage = (typeof SLIPPAGES)[number];

type Quoted =
  | { kind: 'dex'; q: SwapQuote }
  | { kind: 'near'; q: CrossChainQuote }
  | { kind: 'usdt0'; q: Usdt0Quote }
  /** Out of Stellar through the USDT0 relay: only when the cross-chain route refused the pair. */
  | { kind: 'relay'; q: RelayQuote }
  /** Stellar's USDC to USDC elsewhere through the USDC bridge, when it delivers more. */
  | { kind: 'cctp'; q: CctpQuote }
  /** Any other Stellar asset: Stellar's market to USDC, then the USDC bridge. */
  | { kind: 'dexCctp'; q: DexCctpQuote };
/** `pay` is the amount the quote was asked for: the typed one, or the one a search found. */
type QuoteState = { status: 'idle' | 'loading' | 'ready' | 'error'; data: Quoted | null; error: string; key: string; pay: string };
/** Which figure the person typed: what to pay (the rest is quoted) or what to receive (the amount to pay is searched for). */
type Side = 'pay' | 'get';

const LEGACY = (c: NetworkId): c is 'solana' | 'monad' => c === 'solana' || c === 'monad';

/** What a quote delivers: its estimate, or the bridge's own figure. */
const outOf = (q: Quoted): string =>
  q.kind === 'dex'
    ? q.q.destination.estimated
    : q.kind === 'usdt0' || q.kind === 'cctp'
      ? q.q.amountReceived
      : q.kind === 'relay' || q.kind === 'dexCctp'
        ? q.q.amount
        : q.q.destination.amount;

/* ------------------------------- SWAP ------------------------------- */
/**
 * Swap, the way the developer platform's swap works (its SwapWidget): "You pay" and "You receive"
 * panels — a big amount and a token button naming its network — a flip between them, the quote
 * following the amount and tokens on its own (either amount can be typed: typing what to receive
 * searches for what to pay with real quotes, lib/swapReceive.ts), its details folded under the rate, the slippage in
 * the header's settings, and one button whose words say what is missing.
 *
 * Every token on every network (lib/swapCatalog.ts): Stellar, Solana and Monad through their own
 * market; everything else, and every pair across networks, through NEAR Intents (a deposit
 * address the wallet pays from its own address); Stellar's USDT0 to an EVM network through the
 * bridge (one Soroban transaction, 1:1, its fee in XLM). When the cross-chain route refuses a pair
 * out of Stellar, the swap goes through the USDT0 relay instead (lib/usdt0Relay.ts): Stellar's market
 * to USDT0, the bridge, the cross-chain route from there; dearer and slower, and said so on screen.
 * USDC on a network the USDC bridge reaches (lib/cctp.ts), paid from Stellar, is quoted on both
 * routes at once and goes by whichever delivers more: the bridge straight from Stellar's USDC, or
 * Stellar's market to USDC first for any other asset.
 * The wallet pays from networks it signs on and
 * receives on its own address — wherever the output lands is this wallet's. A test network swaps
 * on Stellar's market only. The flows, their checks and signatures are the store's.
 */
export function Swap({ store }: { store: WalletStore }) {
  const t = store.t;
  const nf = store.num;
  const env = store.chainNet;
  const { loadIntentsAssets, loadUsdt0Routes, setSwapOrigin, addressOn } = store;
  useEffect(() => {
    void loadIntentsAssets();
    if (env === 'mainnet') void loadUsdt0Routes();
  }, [loadIntentsAssets, loadUsdt0Routes, env]);

  // Stellar's assets: the registry's verified ones and whatever the account holds, XLM always.
  const stellar = useMemo(() => {
    const out: { code: string; issuer: string | null; issuerName: string | null }[] = [{ code: 'XLM', issuer: null, issuerName: null }];
    const seen = new Set(['XLM:']);
    const add = (code: string, issuer: string | null, issuerName: string | null) => {
      const k = `${code}:${issuer ?? ''}`;
      if (!seen.has(k)) (seen.add(k), out.push({ code, issuer, issuerName }));
    };
    for (const b of store.account?.balances ?? []) if (!b.isNative) add(b.code, b.issuer, null);
    for (const a of registrySnapshot(store.network.id)) if (a.verified && a.issuer) add(a.code, a.issuer, a.issuerName);
    return out;
  }, [store.account, store.network.id]);

  const catalog = useMemo(
    () => buildSwapCatalog({ intents: store.intentsAssets, env, stellar, chainTokens: CHAIN_TOKENS_BY_NET[env], usdt0Routes: store.usdt0Routes }),
    [store.intentsAssets, store.usdt0Routes, env, stellar],
  );
  const signs = (c: NetworkId) => !!addressOn(c) && (c === 'stellar' || LEGACY(c) || NETWORKS[c].send);
  const receives = (c: NetworkId) => !!addressOn(c);
  const payable = useMemo(() => catalog.filter((x) => canPayWith(x, signs)), [catalog, addressOn]);

  // What the wallet holds of a token, in its units (null: not read). A Stellar account lists every
  // balance it has, so a code it does not list is a zero; elsewhere only the tokens read are known.
  const unitsOf = (tk: SwapToken): number | null => {
    if (tk.chain === 'stellar') {
      if (!store.account) return null;
      const b = store.account.balances.find((x) => x.code === tk.symbol && (x.isNative ? null : x.issuer) === tk.contract);
      return b ? parseFloat(b.balance) || 0 : 0;
    }
    const held = LEGACY(tk.chain) ? store.chainHoldings?.[tk.chain] : store.networkHoldings?.[tk.chain];
    if (!held) return null;
    const asset = tk.contract === null ? 'native' : NETWORKS[tk.chain].address === 'evm' ? tk.contract.toLowerCase() : tk.contract;
    const units = held[asset] ?? held[tk.contract ?? 'native'];
    return units === undefined ? null : parseFloat(fromMinorUnits(units, tk.decimals) ?? '0') || 0;
  };
  const heldOf = (tk: SwapToken) => {
    const n = unitsOf(tk);
    return n !== null && n > 0 ? nf.amount(n, 6) : null;
  };
  // What can be paid: XLM keeps its reserve, a network's coin its fee: on an EVM network the fee
  // at today's gas (`live`, from `useCoinFeeReserve`), else the network's fixed fee reserve.
  const spendable = (tk: SwapToken, live: bigint | null): number => {
    const n = unitsOf(tk) ?? 0;
    if (tk.chain === 'stellar') return tk.contract === null ? spendableXlm(store.account) : n;
    if (tk.contract !== null) return n;
    const reserve = LEGACY(tk.chain) ? NATIVE_RESERVE[tk.chain] : live ?? SEND_FEE_RESERVE[tk.chain] ?? 0n;
    return Math.max(0, n - (parseFloat(fromMinorUnits(reserve, tk.decimals) ?? '0') || 0));
  };
  // The pay side's list leads with what can be paid, and what is held under it.
  // Today's fee is read for the token being paid with; the others hold back the fixed reserve.
  const spendableOf = (tk: SwapToken) => (heldOf(tk) === null ? null : nf.amount(spendable(tk, tk.key === fromKey ? coinReserve : null), 6));

  // The pair: XLM to USDC on Stellar by default — the one that works on both networks — or the
  // coin of the network a Home holding opened from.
  const [fromKey, setFromKey] = useState<string | null>(null);
  const [toKey, setToKey] = useState<string | null>(null);
  const opened = useRef(store.swapOrigin);
  useEffect(() => {
    setSwapOrigin('stellar');
  }, [setSwapOrigin]);
  useEffect(() => {
    if (!catalog.length) return;
    setFromKey((k) =>
      k && payable.some((x) => x.key === k)
        ? k
        : (payable.find((x) => x.chain === opened.current && x.contract === null) ?? payable.find((x) => x.chain === 'stellar' && x.contract === null))?.key ?? null,
    );
  }, [catalog, payable]);
  const from = payable.find((x) => x.key === fromKey) ?? null;
  const coinReserve = useCoinFeeReserve(from && from.contract === null && from.chain !== 'stellar' && !LEGACY(from.chain) ? from.chain : null, env);
  const receivable =useMemo(() => (from ? receivableFrom(from, catalog, env, receives) : []), [from, catalog, env, addressOn]);
  useEffect(() => {
    if (!from) return;
    setToKey((k) =>
      k && receivable.some((x) => x.key === k)
        ? k
        : (receivable.find((x) => x.chain === from.chain && x.symbol === 'USDC') ?? receivable.find((x) => x.symbol === 'USDC') ?? receivable[0])?.key ?? null,
    );
  }, [from, receivable]);
  const to = receivable.find((x) => x.key === toKey) ?? null;
  const route: SwapRoute | null = from && to ? routeFor(from, to, env) : null;

  // `amount` is what is paid: the typed figure, or the one the last search found when the person
  // typed what to receive (`target`).
  const [amount, setAmount] = useState('');
  const [side, setSide] = useState<Side>('pay');
  const [target, setTarget] = useState('');
  const [slippage, setSlippage] = useState<Slippage>('');
  const [picker, setPicker] = useState<null | 'from' | 'to'>(null);
  const [details, setDetails] = useState(false);
  const [inverse, setInverse] = useState(false);
  const [flipped, setFlipped] = useState(false);
  // The slippage choice: under its gear on a PC window, a sheet from the bottom on a phone.
  const [slipOpen, setSlipOpen] = useState<'menu' | 'sheet' | null>(null);
  const slipRef = useRef<HTMLButtonElement>(null);

  // Where a search for the amount to pay starts: the amount found for the same inputs (a refresh
  // that still delivers costs one quote and moves nothing), else the pair's last quote, else the
  // listed prices (lib/swapReceive.ts).
  const lastPoint = useRef<{ pair: string; point: ReceivePoint } | null>(null);
  const lastFound = useRef<{ key: string; pay: string } | null>(null);
  const pairOf = (a: SwapToken, b: SwapToken) => `${a.key}>${b.key}`;
  const want = parseFloat(target) || 0;
  const payPlaces = Math.min(fieldDecimals(from?.decimals ?? STELLAR_DECIMALS), from?.chain === 'stellar' && route?.kind !== 'dex' ? BRIDGE_DECIMALS : STELLAR_DECIMALS);
  const getPlaces = fieldDecimals(to?.decimals ?? STELLAR_DECIMALS);
  const guessPay = (figure: number): number | null => {
    if (!from || !to) return null;
    const last = lastPoint.current?.pair === pairOf(from, to) ? lastPoint.current.point : null;
    return firstPay(figure, last, route?.kind === 'usdt0' ? 1 : estimateOut(1, from, to));
  };
  const avail = from ? spendable(from, coinReserve) : 0;
  const bps = (r: SwapRoute | null) =>
    slippage ? Number(slippage) : r?.kind === 'near' ? CROSS_CHAIN_SLIPPAGE_BPS : r?.kind === 'dex' && r.chain !== 'stellar' ? CHAIN_SWAP_SLIPPAGE_BPS : DEFAULT_SLIPPAGE_BPS;

  // The store's flows, by route and by where the swap pays from.
  const stellarRef = (tk: SwapToken) => ({ code: tk.symbol, issuer: tk.contract });
  const chainToken = (tk: SwapToken): ChainToken => ({ symbol: tk.symbol, asset: tk.contract ?? 'native', decimals: tk.decimals });
  const networkToken = (tk: SwapToken): NetworkToken =>
    tk.contract === null
      ? { symbol: tk.symbol, asset: 'native', decimals: tk.decimals }
      : NETWORKS[tk.chain].tokens.find((r) => r.asset.toLowerCase() === tk.contract!.toLowerCase()) ?? { symbol: tk.symbol, asset: tk.contract, decimals: tk.decimals };

  /** One quote for `pay` on the pair's route. */
  const fetchQuote = async (pay: string): Promise<Quoted | null> => {
    if (!from || !to || !route || route.kind === 'none') return null;
    if (route.kind === 'usdt0') {
      const q = await store.quoteUsdt0(pay, route.chain);
      return q ? { kind: 'usdt0', q } : null;
    }
    const s = bps(route);
    if (route.kind === 'dex') {
      const q =
        route.chain === 'stellar'
          ? await store.quoteSwap(pay, stellarRef(from), stellarRef(to), s)
          : await store.quoteChainSwap(route.chain as 'solana' | 'monad', pay, chainToken(from), chainToken(to), s);
      return q ? { kind: 'dex', q } : null;
    }
    if (!to.near) return null;
    // USDC out of Stellar: the USDC bridge (straight from Stellar's USDC, or after Stellar's market
    // for any other asset) and the cross-chain route are asked together, and the swap goes by
    // whichever delivers more. Only when neither quotes does the relay answer.
    const usdcBridge = from.chain === 'stellar' && env === 'mainnet' ? cctpRouteFor(to) : null;
    if (usdcBridge) {
      const paysUsdc = isUsdcOnStellar(stellarRef(from));
      const [bridge, near] = await Promise.allSettled([
        paysUsdc ? store.quoteCctp(pay, to.chain) : store.quoteViaUsdcBridge(pay, stellarRef(from), to.chain, bps({ kind: 'dex', chain: 'stellar' })),
        store.quoteCrossChain(pay, stellarRef(from), to.chain, to.near, s),
      ]);
      const viaBridge = bridge.status === 'fulfilled' ? bridge.value : null;
      const viaNear = near.status === 'fulfilled' ? near.value : null;
      const bridged: { value: Quoted; out: string }[] = !viaBridge
        ? []
        : 'toUsdc' in viaBridge
          ? [{ value: { kind: 'dexCctp', q: viaBridge }, out: viaBridge.amount }]
          : [{ value: { kind: 'cctp', q: viaBridge }, out: viaBridge.amountReceived }];
      const best = cheapestRoute<Quoted>([
        ...bridged,
        ...(viaNear ? [{ value: { kind: 'near' as const, q: viaNear }, out: viaNear.destination.amount }] : []),
      ]);
      if (best) return best;
      const refusal = near.status === 'rejected' ? near.reason : bridge.status === 'rejected' ? bridge.reason : null;
      if (near.status === 'rejected' && relayAnswers(near.reason)) {
        const r = await store.quoteViaUsdt0(pay, stellarRef(from), to.chain, to.near, s);
        if (r) return { kind: 'relay', q: r };
      }
      // Under the bridge's minimum, and too little for the relay too: say so, not the direct
      // route's refusal, which only says it does not take Stellar.
      if (bridge.status === 'rejected' && bridge.reason instanceof ApiRequestError && bridge.reason.code === 'invalid_amount') {
        throw new Error(t('swapw.belowMinimum', { amount: store.num.decimal(CCTP_MIN_AMOUNT) }));
      }
      if (refusal) throw refusal;
      return null;
    }
    if (from.chain === 'stellar') {
      // The direct route first, every time; the relay only answers its refusal, so the swap goes
      // back to the direct route on its own once that takes Stellar again.
      try {
        const q = await store.quoteCrossChain(pay, stellarRef(from), to.chain, to.near, s);
        return q ? { kind: 'near', q } : null;
      } catch (e) {
        if (!relayAnswers(e)) throw e;
        const r = await store.quoteViaUsdt0(pay, stellarRef(from), to.chain, to.near, s);
        if (!r) throw e;
        return { kind: 'relay', q: r };
      }
    }
    const q =
      LEGACY(from.chain)
          ? await store.quoteCrossChainFrom(from.chain, pay, chainToken(from), to.near, s)
          : await store.quoteCrossChainFromNetwork(from.chain, pay, networkToken(from), to.near, s);
    return q ? { kind: 'near', q } : null;
  };

  // The quote follows the inputs on its own, a moment after the last keystroke, and stays fresh
  // while it sits; an answer for inputs that have since changed is dropped.
  // Quoted whatever the balance, as swap apps do: the person sees what they would get, and the
  // button says what is missing.
  // When the person typed what to receive, every route is still quoted by the amount paid, so the
  // amount is searched for with real quotes (lib/swapReceive.ts) and the swap goes for the amount
  // found, with its quote: the "you pay" field and the quote on screen are what the guard holds.
  const typed = side === 'pay' ? (parseFloat(amount) || 0) > 0 : want > 0;
  const quotable = !!route && route.kind !== 'none' && typed && store.gatewayAccess;
  // The bridge is 1:1 with no slippage, so the setting does not ask it again.
  const quoteKey =
    quotable && from && to ? JSON.stringify([from.key, to.key, side, side === 'pay' ? amount : target, route?.kind === 'usdt0' ? 0 : bps(route)]) : '';
  const [quote, setQuote] = useState<QuoteState>({ status: 'idle', data: null, error: '', key: '', pay: '' });
  const latest = useRef('');
  const ask = (k: string) => {
    latest.current = k;
    setQuote((q) => ({ status: 'loading', data: q.key === k ? q.data : null, error: '', key: k, pay: q.key === k ? q.pay : '' }));
    const run: Promise<{ data: Quoted | null; pay: string }> =
      side === 'pay'
        ? fetchQuote(amount).then((data) => ({ data, pay: amount }))
        : findPay({
            target: want,
            first: lastFound.current?.key === k ? Number(lastFound.current.pay) : guessPay(want) ?? want,
            decimals: payPlaces,
            // A search that newer inputs left behind stops asking.
            quote: (pay) => (latest.current === k ? fetchQuote(pay) : Promise.resolve(null)),
            outOf: (q) => Number(outOf(q)),
          }).then((found) => ({ data: found?.quote ?? null, pay: found?.pay ?? '' }));
    run
      .then(({ data, pay }) => {
        if (latest.current !== k) return;
        if (data && from && to) lastPoint.current = { pair: pairOf(from, to), point: { pay: Number(pay), out: Number(outOf(data)) } };
        if (data && side === 'get') {
          lastFound.current = { key: k, pay };
          setAmount(pay);
        }
        setQuote({ status: data ? 'ready' : 'error', data, error: data ? '' : t('swap.quoteError'), key: k, pay });
      })
      .catch((e: unknown) => {
        if (latest.current === k) setQuote({ status: 'error', data: null, error: (e as Error).message || t('swap.quoteError'), key: k, pay: '' });
      });
  };
  useEffect(() => {
    if (!quoteKey) {
      latest.current = '';
      setQuote({ status: 'idle', data: null, error: '', key: '', pay: '' });
      return;
    }
    const h = setTimeout(() => ask(quoteKey), QUOTE_DEBOUNCE_MS);
    const r = setInterval(() => ask(quoteKey), QUOTE_REFRESH_MS);
    return () => {
      clearTimeout(h);
      clearInterval(r);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quoteKey]);

  // A quote is the screen's only while it answers these inputs AND the amount in the pay field.
  const fresh = quote.key === quoteKey && quote.pay === amount ? quote.data : null;
  const out = fresh ? outOf(fresh) : null;
  const minimum = !fresh
    ? null
    : fresh.kind === 'usdt0' || fresh.kind === 'cctp'
      ? fresh.q.amountReceived
      : fresh.kind === 'relay' || fresh.kind === 'dexCctp'
        ? fresh.q.minimum
        : fresh.q.destination.minimum;
  // What the pay field shows: the typed amount, the one found, or — while the search runs — its
  // first guess, dimmed.
  const payGuess = side === 'get' && !fresh ? ceilDecimal(guessPay(want) ?? 0, payPlaces) ?? '' : null;
  const payText = payGuess ?? amount;
  const amt = parseFloat(payText) || 0;
  const insufficient = amt > 0 && amt > avail;
  // Before the quote: NEAR Intents' listed prices, or 1:1 through the bridge.
  const bridged = side === 'pay' && route?.kind === 'usdt0' ? bridgedAmount(amount) : null;
  const estimate =
    side === 'pay' && !out && from && to ? (route?.kind === 'usdt0' ? (bridged ? Number(bridged) : null) : estimateOut(amt, from, to)) : null;
  const shownOut = side === 'get' ? target : out ?? (estimate !== null ? String(estimate) : '');
  const getText = side === 'get' ? target : shownOut ? floorDecimal(Number(shownOut), getPlaces) : '';
  // A search that could not land on the typed figure says what its quote delivers instead.
  const offTarget = side === 'get' && out !== null && !delivers(Number(out), want);
  // The receive side's foot: the balance the swap leaves (what the quote delivers, else the figure
  // on the receive side), or the balance as it is before an amount.
  const incoming = out !== null ? Number(out) : getText ? Number(getText) : null;
  const toAfter = to ? balanceAfterSwap(unitsOf(to), incoming) : null;
  const usd = (n: number | null) => (n === null || !Number.isFinite(n) ? null : `≈ ${nf.usd(n)}`);
  const payUsd = from?.priceUsd && amt > 0 ? usd(amt * from.priceUsd) : null;
  const getUsd = to?.priceUsd && shownOut ? usd(Number(shownOut) * to.priceUsd) : null;
  const rateOut = out ?? shownOut;
  const rate = rateOut && amt > 0 ? Number(rateOut) / amt : null;
  // Bridges chained with another leg are one product, Cosmos Starlane (the user's call,
  // 2026-12-07), charging one commission; a lone bridge keeps its own name.
  const venue =
    !route || route.kind === 'none'
      ? ''
      : fresh?.kind === 'relay'
        ? fresh.q.toUsdt0 || fresh.q.last
          ? t('swapw.venue.starlane')
          : t('swapw.venue.relay', { network: store.networkName(fresh.q.relay.chain) })
        : fresh?.kind === 'cctp'
          ? t('swapw.venue.cctp')
          : fresh?.kind === 'dexCctp'
            ? t('swapw.venue.starlane')
            : route.kind === 'near'
          ? t('swapw.venue.near')
          : route.kind === 'usdt0'
            ? t('swapw.venue.usdt0')
            : t(`swapw.venue.${route.chain}`);
  const num = (v: string | number, dp = 7) => nf.amount(Number(v) || 0, dp);
  // A chained route's commissions, leg by leg: it charges one, so the legs after it read 0 and are
  // left out rather than shown as "+ 0".
  const chainedFees = (
    fresh?.kind === 'dexCctp'
      ? [
          [fresh.q.toUsdc.fee.amount, from?.symbol ?? ''],
          [fresh.q.bridge.feeAmount, 'USDC'],
        ]
      : fresh?.kind === 'relay'
        ? [
            fresh.q.toUsdt0 ? [fresh.q.toUsdt0.fee.amount, from?.symbol ?? ''] : null,
            [fresh.q.bridge.feeAmount, 'USDT0'],
            fresh.q.last ? [fresh.q.last.fee.amount, fresh.q.last.fee.asset] : null,
          ]
        : []
  )
    .filter((p): p is [string, string] => !!p && Number(p[0]) > 0)
    .map(([amount, code]) => `${num(amount)} ${code}`);

  // Typing what to pay, by hand or with a balance shortcut, takes the pay side back.
  const typePay = (v: string) => {
    setSide('pay');
    setAmount(v);
  };
  const computedLine =
    side === 'pay'
      ? out && to ? `${t('swap.receiveEst')}: ${num(out)} ${to.symbol}` : ''
      : fresh && from ? `${t('swapw.pay')}: ${num(amount)} ${from.symbol}` : '';

  // The button: what is missing, or the action.
  const cta = (() => {
    if (!from || !to || !route) return { label: t('swapw.ctaSelect'), ok: false };
    if (route.kind === 'none') return { label: t(route.reason === 'same-token' ? 'swapw.ctaSame' : route.reason === 'mainnet-only' ? 'swapw.ctaMainnet' : 'swapw.ctaUnsupported'), ok: false };
    if (!store.gatewayAccess) return { label: t('swapw.ctaUnavailable'), ok: false };
    if (!typed) return { label: t('swapw.ctaAmount'), ok: false };
    if (insufficient) return { label: t('swapw.ctaInsufficient', { code: from.symbol }), ok: false };
    if (quote.status === 'error' && quote.key === quoteKey) return { label: t('swapw.ctaRetry'), ok: true, retry: true };
    if (!fresh) return { label: t('swapw.ctaQuoting'), ok: false };
    if (fresh.kind === 'usdt0') {
      // The bridge's fee is paid in XLM, on top of the USDT0: the account must hold it beside its reserve.
      const need = Number(fresh.q.nativeFeeLimit);
      if (spendableXlm(store.account) < need) return { label: t('swapw.ctaNeedXlm', { amount: num(need, 2) }), ok: false };
      return { label: t('swapw.ctaBridge', { network: store.networkName(to.chain) }), ok: true };
    }
    if (fresh.kind === 'cctp') return { label: t('swapw.ctaBridge', { network: store.networkName(to.chain) }), ok: true };
    if (fresh.kind === 'dexCctp') {
      // Leg 1 adds the USDC trustline when the account has none: its reserve, beside the XLM paid.
      const hasLine = !!store.account?.balances.some((b) => !b.isNative && b.code === USDC_STELLAR.code && b.issuer === USDC_STELLAR.issuer);
      const need = relayXlmNeed('0', hasLine);
      if (need > 0 && spendableXlm(store.account) - (from.contract === null ? amt : 0) < need) return { label: t('swapw.ctaNeedXlm', { amount: num(need, 2) }), ok: false };
    }
    if (fresh.kind === 'relay') {
      // The bridge's XLM fee, and the USDT0 trustline's reserve when leg 1 has to add it, beside
      // the XLM paid when XLM is what is swapped.
      const hasLine = !!store.account?.balances.some((b) => !b.isNative && b.code === USDT0_STELLAR.code && b.issuer === USDT0_STELLAR.issuer);
      const need = relayXlmNeed(fresh.q.bridge.nativeFeeLimit, hasLine || !fresh.q.toUsdt0);
      if (spendableXlm(store.account) - (from.contract === null ? amt : 0) < need) return { label: t('swapw.ctaNeedXlm', { amount: num(need, 2) }), ok: false };
    }
    return { label: t('swapw.ctaSwap'), ok: true };
  })();

  const submit = () => {
    if ('retry' in cta && cta.retry) return ask(quoteKey);
    if (!cta.ok || !from || !to || !route || !fresh || store.busy) return;
    if (fresh.kind === 'usdt0' && route.kind === 'usdt0') {
      void store.submitUsdt0(amount, route.chain, fresh.q);
      return;
    }
    const s = bps(route);
    if (fresh.kind === 'dex' && route.kind === 'dex') {
      if (route.chain === 'stellar') void store.submitSwap(amount, stellarRef(from), stellarRef(to), fresh.q, s);
      else void store.submitChainSwap(route.chain as 'solana' | 'monad', amount, chainToken(from), chainToken(to), fresh.q, s);
      return;
    }
    if (fresh.kind === 'cctp' && from.chain === 'stellar') {
      void store.submitCctp(amount, to.chain, fresh.q);
      return;
    }
    if (fresh.kind === 'dexCctp' && from.chain === 'stellar') {
      void store.submitViaUsdcBridge(amount, stellarRef(from), to.chain, fresh.q, bps({ kind: 'dex', chain: 'stellar' }));
      return;
    }
    if (fresh.kind === 'relay' && to.near && from.chain === 'stellar') {
      void store.submitViaUsdt0(amount, stellarRef(from), to.chain, to.near, fresh.q, s);
      return;
    }
    if (fresh.kind === 'near' && to.near) {
      if (from.chain === 'stellar') void store.submitCrossChain(amount, stellarRef(from), to.chain, to.near, fresh.q, s);
      else if (LEGACY(from.chain)) void store.submitCrossChainFrom(from.chain, amount, chainToken(from), to.near, fresh.q, s);
      else void store.submitCrossChainFromNetwork(from.chain, amount, networkToken(from), to.near, fresh.q, s);
    }
  };

  // Picking the received token to pay with swaps the two, as swap apps do; the other side stays
  // only while the pair still has a route.
  const pick = (tk: SwapToken) => {
    const which = picker;
    setPicker(null);
    if (which === 'from') {
      if (tk.key === toKey && from) setToKey(from.key);
      setFromKey(tk.key);
    } else {
      setToKey(tk.key);
    }
  };
  const flippable = !!to && payable.some((x) => x.key === to.key) && !!from && routeFor(to, from, env).kind !== 'none';
  const flip = () => {
    if (!flippable || !from || !to) return;
    setFlipped((f) => !f);
    setFromKey(to.key);
    setToKey(from.key);
    // The typed figure follows its token across, as swap apps do: what was paid is now what is
    // received (and the amount to pay is searched for), or the reverse.
    if (side === 'get') {
      setSide('pay');
      setAmount(target);
    } else if (typed) {
      setSide('get');
      setTarget(amount);
    }
  };

  const tokenButton = (which: 'from' | 'to', tk: SwapToken | null) => (
    <button
      type="button"
      onClick={() => setPicker(which)}
      aria-haspopup="dialog"
      aria-expanded={picker === which}
      aria-label={tk ? t('swapw.changeToken', { token: tk.symbol, network: store.networkName(tk.chain) }) : t('swapw.selectToken')}
      className={cx('swapw-token', !tk && 'is-empty')}
    >
      {tk ? (
        <>
          <TokenMark token={tk} size="button" />
          <span className="swapw-token-text">
            <span className="swapw-token-sym">{tk.symbol}</span>
            <span className="swapw-token-net">{store.networkName(tk.chain)}</span>
          </span>
        </>
      ) : (
        <span className="swapw-token-sym">{t('swapw.selectToken')}</span>
      )}
      <ChevronDownIcon className="swapw-token-chev" />
    </button>
  );

  const closeSlip = () => setSlipOpen(null);
  const slipOptions = (labelledBy: string) => (
    <div className="swapw-slip-options" role="group" aria-labelledby={labelledBy}>
      {SLIPPAGES.map((s) => (
        <button
          key={s || 'auto'}
          type="button"
          aria-pressed={slippage === s}
          onClick={() => {
            setSlippage(s);
            closeSlip();
          }}
          className={cx('swapw-slip-opt', slippage === s && 'is-on')}
        >
          {s ? `${nf.amount(Number(s) / 100, 2)}%` : t('swapw.slippageAuto')}
        </button>
      ))}
    </div>
  );
  const slippageMenu = (
    <div className="swapw-slip">
      <button
        ref={slipRef}
        type="button"
        onClick={() => setSlipOpen((o) => (o ? null : isDesktopLayout() ? 'menu' : 'sheet'))}
        aria-expanded={slipOpen !== null}
        aria-label={t('swapw.settings')}
        title={t('swapw.settings')}
        className="swapw-slip-btn"
      >
        <GearIcon />
      </button>
      <Dropdown open={slipOpen === 'menu'} onClose={closeSlip} anchorRef={slipRef} label={t('swapw.slippage')} className="swapw-slip-panel">
        <p className="swapw-slip-title" id="swapw-slip-title">
          {t('swapw.slippage')}
        </p>
        {slipOptions('swapw-slip-title')}
      </Dropdown>
      <Sheet open={slipOpen === 'sheet'} onClose={closeSlip} labelledBy="swapw-slip-sheet-title">
        <div className="sheet-head">
          <h2 id="swapw-slip-sheet-title" className="sheet-title">
            {t('swapw.slippage')}
          </h2>
          <button type="button" className="sheet-close ink" aria-label={t('a11y.close')} onClick={closeSlip}>
            <CloseIcon />
          </button>
        </div>
        {slipOptions('swapw-slip-sheet-title')}
      </Sheet>
    </div>
  );

  return (
    <form
      className="scr screen col pb-24 swapw"
      aria-label={t('swap.title')}
      onSubmit={(event) => {
        event.preventDefault();
        if (!store.busy && picker === null && slipOpen === null) void submit();
      }}
    >
      <div className="swapw-heading">
        <ScreenHeader title={t('swap.title')} desc={t('swapw.description')} onBack={store.goBack} />
        {slippageMenu}
      </div>

      <div className="swapw-panels">
        <section className={cx('swapw-panel', insufficient && 'has-error')} aria-labelledby="swapw-pay-label" aria-busy={(side === 'get' && quote.status === 'loading') || undefined}>
          <div className="swapw-panel-top">
            <label id="swapw-pay-label" htmlFor="swapw-pay">{t('swapw.pay')}</label>
            {tokenButton('from', from)}
          </div>
          <div className="swapw-panel-row">
            <input
              id="swapw-pay"
              value={payText}
              onChange={(e) => {
                const v = sanitizeDecimalInput(e.currentTarget.value.replace(',', '.'));
                if (v !== null) typePay(v);
              }}
              inputMode="decimal"
              placeholder="0"
              autoComplete="off"
              aria-invalid={insufficient || undefined}
              aria-describedby={from ? 'swapw-balance' : undefined}
              aria-errormessage={insufficient ? 'swapw-balance-error' : undefined}
              className={cx('swapw-amount', insufficient && 'is-invalid', !insufficient && payGuess !== null && 'is-estimate')}
            />
            {side === 'get' && quote.status === 'loading' && !payText ? (
              <span className="swapw-usd"><Spinner size={18} tone="text" /></span>
            ) : (
              payUsd && <span className="swapw-usd">{payUsd}</span>
            )}
          </div>
          {from && (
            <div className="swapw-panel-foot">
              <span id="swapw-balance">
                {t('swap.balance')}: {nf.amount(avail, 6)} {from.symbol}
              </span>
              <div className="swapw-quick-amounts">
                <button type="button" onClick={() => typePay(String(Math.floor(avail * 0.5 * 1e6) / 1e6))} disabled={avail <= 0} className="swapw-max" aria-label={t('swapw.halfBalance')}>50%</button>
                <button type="button" onClick={() => typePay(String(Math.floor(avail * 1e6) / 1e6))} disabled={avail <= 0} className="swapw-max">
                  {t('send.max')}
                </button>
              </div>
            </div>
          )}
          {insufficient && <p id="swapw-balance-error" className="swapw-balance-error" role="status">{t('swapw.ctaInsufficient', { code: from?.symbol ?? '' })}</p>}
        </section>

        <button type="button" onClick={flip} disabled={!flippable} aria-label={t('swap.invert')} title={t('swap.invert')} className={cx('swapw-flip', flipped && 'is-turned')}>
          <ExchangeIcon />
        </button>

        <section className="swapw-panel is-get" aria-labelledby="swapw-get" aria-busy={(side === 'pay' && quote.status === 'loading') || undefined}>
          <div className="swapw-panel-top">
            <label id="swapw-get" htmlFor="swapw-receive">{t('swap.receiveEst')}</label>
            {tokenButton('to', to)}
          </div>
          <div className="swapw-panel-row">
            <input
              id="swapw-receive"
              value={getText}
              onChange={(e) => {
                const v = sanitizeDecimalInput(e.currentTarget.value.replace(',', '.'), getPlaces);
                if (v === null) return;
                setSide('get');
                setTarget(v);
              }}
              inputMode="decimal"
              placeholder="0"
              autoComplete="off"
              aria-describedby={offTarget ? 'swapw-off-target' : undefined}
              className={cx('swapw-amount', side === 'pay' && !out && estimate !== null && 'is-estimate')}
            />
            {side === 'pay' && quote.status === 'loading' && !shownOut ? (
              <span className="swapw-usd"><Spinner size={18} tone="text" /></span>
            ) : (
              getUsd && <span className="swapw-usd">{getUsd}</span>
            )}
          </div>
          {offTarget && out !== null && to && (
            <p id="swapw-off-target" className="swapw-off-target" role="status">
              {t('swapw.quotedOut', { amount: num(out), code: to.symbol })}
            </p>
          )}
          {to && toAfter !== null && (
            <div className="swapw-panel-foot is-plain">
              <span>
                {incoming ? t('swapw.newBalance') : t('swap.balance')}: {incoming && out === null ? '≈ ' : ''}
                {nf.amount(toAfter, 6)} {to.symbol}
              </span>
            </div>
          )}
        </section>
      </div>
      {/* The figure the screen computed, for a screen reader: the other field changes on its own. */}
      <span className="sr-only" role="status">{computedLine}</span>

      <dl className="swapw-overview">
        <div><dt>{t('swapw.route')}</dt><dd>{venue || '—'}</dd></div>
        {route?.kind !== 'usdt0' && fresh?.kind !== 'cctp' && <div><dt>{t('swapw.slippage')}</dt><dd>{slippage ? `${nf.amount(Number(slippage) / 100, 2)}%` : `${t('swapw.slippageAuto')} · ${nf.amount(bps(fresh?.kind === 'dexCctp' ? { kind: 'dex', chain: 'stellar' } : route) / 100, 2)}%`}</dd></div>}
      </dl>

      {rate !== null && from && to && (
        <div className={cx('swapw-quote', details && 'is-open')}>
          <div className="swapw-quote-head">
            <button type="button" onClick={() => setInverse((v) => !v)} title={t('swapw.invertRate')} className="swapw-rate">
              <ExchangeIcon className={cx('swapw-rate-icon', inverse && 'is-turned')} />
              {inverse ? `1 ${to.symbol} = ${num(1 / rate, 8)} ${from.symbol}` : `1 ${from.symbol} = ${num(rate, 8)} ${to.symbol}`}
            </button>
            <button type="button" aria-expanded={details} aria-controls="swapw-details" onClick={() => setDetails((d) => !d)} className="swapw-quote-toggle">
              <span>{t('swapw.details')}</span>
              <ChevronDownIcon className={cx('swapw-quote-chev', details && 'is-open')} />
            </button>
          </div>
          <div id="swapw-details" className="swapw-quote-body" inert={!details}>
            <dl className="swapw-rows">
              {minimum !== null && (
                <div>
                  <dt>{t('swapw.minimum')}</dt>
                  <dd>
                    {num(minimum)} {to.symbol}
                  </dd>
                </div>
              )}
              {(fresh?.kind === 'usdt0' || fresh?.kind === 'cctp') && Number(fresh.q.feeAmount) > 0 && (
                <div>
                  <dt>{t('swap.fee')}</dt>
                  <dd>
                    {num(fresh.q.feeAmount)} {from.symbol} ({nf.amount(fresh.q.feeBps / 100, 2)}%)
                  </dd>
                </div>
              )}
              {(fresh?.kind === 'usdt0' || fresh?.kind === 'relay') && (
                <div>
                  <dt>{t('swapw.bridgeFee')}</dt>
                  <dd>{num(fresh.kind === 'usdt0' ? fresh.q.nativeFee : fresh.q.bridge.nativeFee)} XLM</dd>
                </div>
              )}
              {(fresh?.kind === 'cctp' || fresh?.kind === 'dexCctp') && (
                <div>
                  <dt>{t('swapw.bridgeFee')}</dt>
                  <dd>{num(fresh.kind === 'cctp' ? fresh.q.maxFee : fresh.q.bridge.maxFee)} USDC</dd>
                </div>
              )}
              {chainedFees.length > 0 && (
                <div>
                  <dt>{t(chainedFees.length > 1 ? 'swapw.relayFees' : 'swap.fee')}</dt>
                  <dd>{chainedFees.join(' + ')}</dd>
                </div>
              )}
              {(fresh?.kind === 'usdt0' || fresh?.kind === 'cctp') && Number(fresh.q.dust ?? 0) > 0 && (
                <div>
                  <dt>{t('swapw.dust')}</dt>
                  <dd>
                    {num(fresh.q.dust ?? 0)} {from.symbol}
                  </dd>
                </div>
              )}
              {fresh && fresh.kind !== 'usdt0' && fresh.kind !== 'relay' && fresh.kind !== 'cctp' && fresh.kind !== 'dexCctp' && (
                <div>
                  <dt>{t('swap.fee')}</dt>
                  <dd>
                    {num(fresh.q.fee.amount)} {fresh.kind === 'near' ? fresh.q.fee.asset : from.symbol} ({nf.amount(fresh.q.fee.bps / 100, 2)}%)
                  </dd>
                </div>
              )}
              {(fresh?.kind === 'near' || fresh?.kind === 'cctp' || fresh?.kind === 'dexCctp') && (
                <div>
                  <dt>{t('swapw.eta')}</dt>
                  <dd>{t('swapw.seconds', { n: fresh.kind === 'dexCctp' ? fresh.q.bridge.timeEstimateSeconds : fresh.q.timeEstimateSeconds })}</dd>
                </div>
              )}
              {fresh?.kind === 'relay' && (
                <div>
                  <dt>{t('swapw.eta')}</dt>
                  <dd>{t('swapw.relayEta')}</dd>
                </div>
              )}
              {!fresh && <div><dt>{t('swapw.estimateNotice')}</dt><dd>≈</dd></div>}
            </dl>
          </div>
        </div>
      )}

      <div className="swapw-foot kb-dock">
        <span className="sr-only" role="status">{cta.label}</span>
        <PrimaryButton type="submit" disabled={!cta.ok || store.busy}>
          {store.busy ? <Spinner /> : cta.label}
        </PrimaryButton>
        {quote.status === 'error' && quote.key === quoteKey && quote.error && (
          <p className="swapw-error" role="alert">
            {quote.error}
          </p>
        )}
        <p className="swapw-reassurance"><ShieldIcon />{t('swapw.walletDestination')}</p>
      </div>

      <SwapTokenPicker
        open={picker !== null}
        title={picker === 'to' ? t('swapw.pickReceive') : t('swapw.pickPay')}
        tokens={picker === 'to' ? receivable : payable}
        selectedKey={picker === 'to' ? toKey : fromKey}
        heldOf={heldOf}
        spendableOf={picker === 'from' ? spendableOf : undefined}
        networkName={store.networkName}
        onPick={pick}
        onClose={() => setPicker(null)}
        desktop={isDesktopLayout()}
        labels={{
          search: t('home.searchAssets'),
          clear: t('common.clearSearch'),
          close: t('a11y.close'),
          held: t('swapw.held'),
          all: t('swapw.all'),
          none: t('send.noAsset'),
        }}
        networkLabels={{
          title: t('home.filterNetworks'),
          search: t('networks.search'),
          noMatch: t('networks.noMatch'),
          top: t('home.netHeld'),
          rest: t('home.netOthers'),
          all: t('home.allNetworksLong'),
          allButton: t('home.filterNetworks'),
          allSub: (n) => (n === 1 ? t('home.netWithAssetsOne') : t('home.netWithAssets', { n: nf.fixed(n, 0) })),
          held: (n) => (n === 1 ? t('home.netAssetsOne') : t('home.netAssets', { n: nf.fixed(n, 0) })),
          none: t('home.netNone'),
          button: (network) => t('home.filterNetworksOn', { network }),
        }}
      />
    </form>
  );
}
