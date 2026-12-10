/**
 * WalletConnect Pay's flow (screen `wc-pay`, `src/features/walletconnect/WcPay.tsx`): a shop's
 * payment link, scanned or pasted, paid from this wallet. On trial behind `WC_PAY_ENABLED`.
 *
 *   link → the gateway lists the ways this wallet's accounts can pay (`getPaymentOptions`)
 *        → the person picks one → the information form the gateway asks for, when it does
 *        → its actions (`getRequiredPaymentActions`), each routed (`payRoutes`) and read like a
 *          site's request (`reviewEvmRequest`, `readSolana`; a Stellar envelope through the signing
 *          guard, `reviewStellarPay`) → the person approves what is shown
 *        → signed behind ONE pass of the gate (the store's `signActions`)
 *        → `confirmPayment`, asked again after `pollInMs` until the gateway says it is final.
 *
 * The rules are `src/lib/walletConnectPay.ts`. Every gateway call is bounded in time; a result for
 * a payment the person already left (closed, locked, another link) is dropped (`seq`).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChainNet } from '@/constants/chains';
import { EVENT } from '@/constants/telemetry';
import { WC_PAY_FOLLOW_MS, WC_PAY_SDK_TIMEOUT_MS } from '@/constants/walletConnectPay';
import { reportError } from '@/lib/telemetry';
import type { EvmReview } from '@/lib/evmReview';
import type { SolanaReview } from '@/lib/solanaReview';
import type { Screen } from '@/lib/screens';
import type { NetConfig } from '@/lib/stellar';
import {
  WC_PAY_FINAL,
  chainOfAccount,
  parsePayLink,
  payAccounts,
  payAmountDecimal,
  payExpiryMs,
  payFormUrl,
  payPollDelay,
  payRoutes,
  payStellarBound,
  reviewStellarPay,
  type WcPayStatus,
  type WcPayStellarReview,
} from '@/lib/walletConnectPay';
import { wcPayClient, type WcPayConfirm, type WcPayOption, type WcPayOptions } from '@/lib/walletConnectClient';
import { WcTimeoutError, wcWithin } from '@/lib/walletConnectNet';
import { readSolana } from '@/state/walletConnectRpc';

/** One action, read: an EVM request, a Solana transaction or a Stellar envelope, in the shape the screen renders. */
export type WcPayReview = { family: 'evm'; review: EvmReview } | { family: 'solana'; review: SolanaReview } | { family: 'stellar'; review: WcPayStellarReview };

/** An amount as the screen shows it. */
export interface WcPayAmount {
  /** Whole units, a decimal string; null when the gateway's figure did not parse. */
  value: string | null;
  symbol: string;
  network: string | null;
}

/** The payment the link names, as the gateway describes it. */
export interface WcPayPayment {
  link: string;
  paymentId: string;
  merchant: string;
  amount: WcPayAmount | null;
  /** When it expires, ms since the epoch. */
  expiresAt: number | null;
}

/** A way to pay it: an account of this wallet, and what it would pay. */
export interface WcPayChoice {
  id: string;
  account: string;
  amount: WcPayAmount;
  etaS: number;
  /** The gateway needs information about the payer first (its hosted form). */
  needsInfo: boolean;
}

export type WcPayView =
  | { step: 'loading' }
  | { step: 'options'; payment: WcPayPayment; choices: WcPayChoice[] }
  | { step: 'form'; payment: WcPayPayment; choice: WcPayChoice; url: string }
  | { step: 'actions'; payment: WcPayPayment; choice: WcPayChoice }
  | { step: 'review'; payment: WcPayPayment; choice: WcPayChoice; reviews: WcPayReview[]; refusal: string | null }
  | { step: 'paying'; payment: WcPayPayment; choice: WcPayChoice }
  | { step: 'result'; payment: WcPayPayment; status: WcPayStatus; txId: string | null }
  | { step: 'error'; key: string; payment: WcPayPayment | null };

export interface WalletConnectPayDeps {
  /** The build offers it (`WC_PAY_ENABLED` and a project id). */
  enabled: boolean;
  /** A session is open (the wallet is unlocked). */
  active: boolean;
  env: ChainNet;
  evmAccount: string | null;
  solanaAccount: string | null;
  /** The Stellar account (G…) and the network the wallet is on: what an envelope is decoded with. */
  stellarAccount: string | null;
  stellarNet: NetConfig;
  theme: 'light' | 'dark';
  t: (key: string, params?: Record<string, string | number>) => string;
  flash: (msg: string, kind?: 'ok' | 'err' | 'info') => void;
  go: (s: Screen) => void;
  /** Sign every action, in order, behind ONE pass of the gate; null when the gate was not passed. */
  signActions: (items: WcPayReview[], merchant: string) => Promise<string[] | null>;
}

const bounded = <T>(p: Promise<T>, what: string): Promise<T> => wcWithin(p, WC_PAY_SDK_TIMEOUT_MS, `pay ${what}`);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function amountOf(a: WcPayOption['amount'] | undefined | null): WcPayAmount | null {
  if (!a?.display) return null;
  return { value: payAmountDecimal(a.value, a.display.decimals), symbol: a.display.assetSymbol || '', network: a.display.networkName ?? null };
}

/** The failure's i18n key: no network, the gateway's time ran out, or it refused. */
function failureKey(e: unknown): string {
  if (e instanceof WcTimeoutError || (typeof navigator !== 'undefined' && navigator.onLine === false)) return 'wc.err.offline';
  return 'wc.pay.err.gateway';
}

export function useWalletConnectPay(d: WalletConnectPayDeps) {
  const [view, setView] = useState<WcPayView | null>(null);
  const deps = useRef(d);
  deps.current = d;
  const seq = useRef(0);
  /** What the gateway answered for the payment on screen: its options and the accounts offered. */
  const ctx = useRef<{ res: WcPayOptions; offered: string[]; payment: WcPayPayment } | null>(null);
  /** The last link opened, for "try again" when even its options failed. */
  const lastLink = useRef<string | null>(null);

  /** A step for the payment `n` only: a later link, a close or a lock makes `n` stale. */
  const show = useCallback((n: number, next: WcPayView) => {
    if (seq.current === n) setView(next);
  }, []);

  const reset = useCallback(() => {
    seq.current += 1;
    ctx.current = null;
    lastLink.current = null;
    setView(null);
  }, []);

  // A lock ends the payment: nothing of it outlives the session.
  useEffect(() => {
    if (!d.active) reset();
  }, [d.active, reset]);

  const load = useCallback(
    async (link: string) => {
      const n = ++seq.current;
      ctx.current = null;
      lastLink.current = link;
      setView({ step: 'loading' });
      const { env, evmAccount, solanaAccount, stellarAccount } = deps.current;
      const offered = payAccounts(env, evmAccount, solanaAccount, stellarAccount);
      if (!offered.length) return show(n, { step: 'error', key: 'wc.pay.err.noAccounts', payment: null });
      try {
        const client = await wcPayClient();
        const res = await bounded(client.getPaymentOptions({ paymentLink: link, accounts: offered, includePaymentInfo: true }), 'options');
        const info = res.info;
        const payment: WcPayPayment = {
          link,
          paymentId: res.paymentId,
          merchant: info?.merchant?.name?.trim() || deps.current.t('wc.pay.unknownMerchant'),
          amount: amountOf(info?.amount),
          expiresAt: payExpiryMs(info?.expiresAt),
        };
        ctx.current = { res, offered, payment };
        if (info && WC_PAY_FINAL.includes(info.status)) return show(n, { step: 'result', payment, status: info.status, txId: null });
        const choices: WcPayChoice[] = res.options.flatMap((o) => {
          const amount = amountOf(o.amount);
          return amount ? [{ id: o.id, account: o.account, amount, etaS: o.etaS, needsInfo: !!(o.collectData ?? res.collectData) }] : [];
        });
        if (!choices.length) {
          return show(n, { step: 'error', key: env === 'testnet' ? 'wc.pay.err.noOptionsTestnet' : 'wc.pay.err.noOptions', payment });
        }
        show(n, { step: 'options', payment, choices });
      } catch (e) {
        reportError(EVENT.walletConnectError, e, { where: 'pay.options' });
        show(n, { step: 'error', key: failureKey(e), payment: null });
      }
    },
    [show],
  );

  /** Open the payment behind `text` (scanned or pasted). False when it is not a payment link. */
  const wcPayOpen = useCallback(
    (text: string): boolean => {
      const { enabled, active, go } = deps.current;
      const link = enabled ? parsePayLink(text) : null;
      if (!link || !active) return false;
      go('wc-pay');
      void load(link);
      return true;
    },
    [load],
  );

  /** Read the chosen option's actions, for the person to approve. */
  const readActions = useCallback(
    async (n: number, choice: WcPayChoice) => {
      const c = ctx.current;
      if (!c) return;
      show(n, { step: 'actions', payment: c.payment, choice });
      try {
        const client = await wcPayClient();
        const actions = await bounded(client.getRequiredPaymentActions({ paymentId: c.payment.paymentId, optionId: choice.id }), 'actions');
        const { env, evmAccount, solanaAccount, stellarAccount, stellarNet } = deps.current;
        const routes = payRoutes(actions, choice.account, c.offered, env);
        const refused = routes.find((r) => !r.ok);
        if (refused && !refused.ok) return show(n, { step: 'review', payment: c.payment, choice, reviews: [], refusal: refused.key });
        const { reviewEvmRequest } = await import('@/lib/evmReview');
        const reviews: WcPayReview[] = [];
        for (const r of routes) {
          if (!r.ok) continue;
          if (r.family === 'evm') reviews.push({ family: 'evm', review: reviewEvmRequest({ method: r.method, params: r.params, chainId: r.chainId, account: evmAccount, env }) });
          else if (r.family === 'solana') reviews.push({ family: 'solana', review: await readSolana(r.method, r.params, solanaAccount, env) });
          else {
            // Bounded by the way to pay the person chose, as the options screen showed it.
            const bound = payStellarBound(c.res.options.find((o) => o.id === choice.id)?.amount, chainOfAccount(choice.account));
            reviews.push({ family: 'stellar', review: reviewStellarPay(stellarNet, r.xdr, stellarAccount, bound) });
          }
        }
        const bad = reviews.find((r) => r.review.refusal);
        show(n, { step: 'review', payment: c.payment, choice, reviews, refusal: bad ? bad.review.refusal : null });
      } catch (e) {
        reportError(EVENT.walletConnectError, e, { where: 'pay.actions' });
        show(n, { step: 'error', key: failureKey(e), payment: c.payment });
      }
    },
    [show],
  );

  /** Pick a way to pay: the gateway's information form first when it asks for one. */
  const wcPayChoose = useCallback(
    (id: string) => {
      const c = ctx.current;
      const v = view;
      if (!c || v?.step !== 'options') return;
      const choice = v.choices.find((x) => x.id === id);
      const option = c.res.options.find((o) => o.id === id);
      if (!choice || !option) return;
      const n = seq.current;
      const collect = option.collectData ?? c.res.collectData;
      if (collect) {
        // A form the wallet would have to draw itself (no hosted page) is not offered on this trial.
        const url = payFormUrl(collect.url, deps.current.theme);
        if (!url) return show(n, { step: 'error', key: 'wc.pay.err.form', payment: c.payment });
        return show(n, { step: 'form', payment: c.payment, choice, url });
      }
      void readActions(n, choice);
    },
    [view, show, readActions],
  );

  /** The hosted form said it is done (or failed). */
  const wcPayFormResult = useCallback(
    (ok: boolean) => {
      const c = ctx.current;
      const v = view;
      if (!c || v?.step !== 'form') return;
      const n = seq.current;
      if (!ok) return show(n, { step: 'error', key: 'wc.pay.err.formFailed', payment: c.payment });
      void readActions(n, v.choice);
    },
    [view, show, readActions],
  );

  /** Back from the form or the review to the list of ways to pay. */
  const wcPayBackToOptions = useCallback(() => {
    const c = ctx.current;
    const v = view;
    if (!c || !v || !('payment' in v) || !v.payment) return;
    const n = ++seq.current;
    const choices: WcPayChoice[] = c.res.options.flatMap((o) => {
      const amount = amountOf(o.amount);
      return amount ? [{ id: o.id, account: o.account, amount, etaS: o.etaS, needsInfo: !!(o.collectData ?? c.res.collectData) }] : [];
    });
    show(n, { step: 'options', payment: c.payment, choices });
  }, [view, show]);

  /**
   * Approve the reviewed actions: signed behind one pass of the gate, then confirmed, and followed
   * until the gateway says the payment is final (or `WC_PAY_FOLLOW_MS` passes: then it is said to
   * be still processing). `ack` is the person's acknowledgement, required as on the site sheets.
   */
  const wcPayApprove = useCallback(
    async (ack: boolean) => {
      const c = ctx.current;
      const v = view;
      if (!c || v?.step !== 'review' || v.refusal || !v.reviews.length) return;
      const n = seq.current;
      const [{ evmReviewNotes }, { solanaReviewNotes }] = await Promise.all([import('@/lib/evmReview'), import('@/lib/solanaReview')]);
      // A Stellar payment that passed the guard is one bounded payment: nothing to acknowledge.
      const needsAck = v.reviews.some((r) => (r.family === 'evm' ? evmReviewNotes(r.review, null).needsAck : r.family === 'solana' ? solanaReviewNotes(r.review).needsAck : false));
      if (needsAck && !ack) return;
      const { t, flash, signActions } = deps.current;
      let data: string[] | null;
      try {
        data = await signActions(v.reviews, c.payment.merchant);
      } catch (e) {
        reportError(EVENT.walletConnectError, e, { where: 'pay.sign' });
        const key = (e as { key?: unknown } | null)?.key;
        flash(typeof key === 'string' ? t(key) : t('wc.pay.err.sign'), 'err');
        return;
      }
      if (data === null || seq.current !== n) return; // the gate was not passed: the review stays
      show(n, { step: 'paying', payment: c.payment, choice: v.choice });
      try {
        const client = await wcPayClient();
        const params = { paymentId: c.payment.paymentId, optionId: v.choice.id, data };
        const until = Date.now() + WC_PAY_FOLLOW_MS;
        let res: WcPayConfirm = await bounded(client.confirmPayment(params), 'confirm');
        // The docs' way to follow it: confirm again, with the same data, after `pollInMs`.
        while (!res.isFinal && Date.now() < until && seq.current === n) {
          await sleep(payPollDelay(res.pollInMs));
          if (seq.current !== n) return;
          res = await bounded(client.confirmPayment(params), 'confirm');
        }
        show(n, { step: 'result', payment: c.payment, status: res.status, txId: res.info?.txId ?? null });
      } catch (e) {
        reportError(EVENT.walletConnectError, e, { where: 'pay.confirm' });
        // Signed, maybe sent: never "failed" from here, the payment may still go through.
        show(n, { step: 'error', key: 'wc.pay.err.confirm', payment: c.payment });
      }
    },
    [view, show],
  );

  /** Leave the payment: whatever is in flight for it is dropped. */
  const wcPayClose = useCallback(() => reset(), [reset]);

  /** Read the same link again (after an error). */
  const wcPayRetry = useCallback(() => {
    if (lastLink.current) void load(lastLink.current);
  }, [load]);

  return {
    wcPayEnabled: d.enabled,
    wcPay: view,
    wcPayOpen,
    wcPayChoose,
    wcPayFormResult,
    wcPayBackToOptions,
    wcPayApprove,
    wcPayClose,
    wcPayRetry,
  };
}
