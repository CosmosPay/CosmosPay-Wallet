/**
 * The sign-in in progress — where a Google/GitHub/email sign-in has got to, and what it
 * ended with. The protocol is `lib/signIn.ts`; this slice holds only its React state.
 *
 * Its own slice because it is a state machine the store must not have to re-derive:
 * `opening` → `waiting` (the consent screen is in another window) → `claiming`, or
 * `code` (an emailed code is outstanding) → `verifying`. Every action RETURNS the finished
 * sign-in (or null) and decides nothing about it: whether a `ready` becomes a new wallet, a
 * restore or the target of a migration is the store's call, because only the store knows
 * which screen asked.
 *
 * The finished sign-in is not kept here, and not anywhere on disk: it carries a session
 * token that can create an account, so it lives in the store's draft for as long as the
 * screen that uses it, and no longer.
 */
import { useCallback, useRef, useState } from 'react';
import { reserveExternalTab, type ExternalTab } from '@/lib/openExternal';
import {
  SignInError,
  claimSignIn,
  clearSignInCode,
  clearSignInHandshake,
  loadSignInCode,
  loadSignInHandshake,
  openSignIn,
  saveSignInCode,
  saveSignInHandshake,
  mfaSettingsLink,
  waitForSignIn,
  type SignInHandshake,
} from '@/lib/signIn';
import { signInEmailStart, signInEmailVerify, signInProviders, type SignInReady } from '@/lib/cosmospay';
import { signInReturnUrl, waitForBinding } from '@/lib/signInBinding';
import { report, reportError } from '@/lib/telemetry';
import { EVENT } from '@/constants/telemetry';
import {
  SIGN_IN_BINDING_WAIT_MS,
  SIGN_IN_PROVIDERS,
  type SignInMethod,
  type SignInOffer,
  type SignInPendingCode,
  type SignInPhase,
  type SignInProvider,
  SIGN_IN_SOURCE_ID,
} from '@/constants/signIn';
import type { TFn } from '@/lib/i18n';

/**
 * An emailed code the server is waiting for. Kept on disk until it is used or dropped
 * (`saveSignInCode`): reading the inbox closes an MV3 popup, and the code must still be
 * typeable when it is opened again. The code itself is never stored.
 */
export type PendingCode = SignInPendingCode;

export function useSignIn(
  t: TFn,
  flash: (msg: string, kind?: 'ok' | 'err' | 'info') => void,
  /**
   * The key every sign-in call presents to APISIX — the shared public key, which is the
   * only one a wallet has before it has an account.
   *
   * A getter, not a value: it is read at call time, so switching network between opening
   * a sign-in and finishing it presents the key for the network the wallet is actually on.
   * Async, because on a first run the key may still be on its way from the platform, and a
   * call sent without one is a 401 from the gateway that never reaches the server.
   */
  accessKey: () => Promise<string | null> = async () => null,
) {
  const [phase, setPhase] = useState<SignInPhase>('idle');
  const [url, setUrl] = useState<string | null>(null);
  const [pendingCode, setPendingCodeState] = useState<PendingCode | null>(null);
  /** The pending code, on screen and on disk together: one never outlives the other. */
  const setPendingCode = useCallback((code: PendingCode | null) => {
    setPendingCodeState(code);
    void (code ? saveSignInCode(code) : clearSignInCode()).catch(() => {});
  }, []);
  const [methods, setMethods] = useState<SignInOffer | null>(null);
  const abort = useRef(false);
  /** The provider's tab, while a sign-in started here is open in it: closed when it ends. */
  const tabRef = useRef<ExternalTab | null>(null);
  const closeTab = useCallback(() => {
    tabRef.current?.close();
    tabRef.current = null;
  }, []);

  /**
   * Ask the server what it offers. On failure, offer nothing rather than a guess.
   *
   * `quiet` is for a screen where the offer is an extra, not the point — Settings, which
   * only wants the MFA settings link. There a failure hides the row instead of painting
   * an error, and leaves the offer unset so the sign-in screen asks again for itself.
   */
  const loadMethods = useCallback(
    async (opts: { quiet?: boolean } = {}) => {
      try {
        const res = await signInProviders(await accessKey());
        const providers = SIGN_IN_PROVIDERS.filter((p) => res.providers.includes(p));
        setMethods({
          providers,
          // Only through Authentik, and only ids the server could have issued.
          sources: providers.includes('authentik')
            ? (res.sources ?? []).filter((s) => SIGN_IN_SOURCE_ID.test(s.id) && s.name.trim())
            : [],
          email: res.email,
          mfaSettingsUrl: mfaSettingsLink(res.mfaSettingsUrl),
        });
      } catch (e) {
        if (opts.quiet) return;
        setMethods({ providers: [], sources: [], email: false, mfaSettingsUrl: null });
        flash((e as Error).message || t('signin.error.unavailable'), 'err');
      }
    },
    [flash, t],
  );

  const fail = useCallback(
    (e: unknown, method: SignInMethod) => {
      // A cancel is the person's own choice and needs no red line.
      if (e instanceof SignInError && e.reason === 'cancelled') return;
      reportError(EVENT.signInFailed, e, { method, reason: e instanceof SignInError ? e.reason : 'error' });
      flash((e as Error).message || t('signin.error.failed'), 'err');
    },
    [flash, t],
  );

  const succeeded = useCallback((ready: SignInReady) => {
    // The method and what exists — never the email, the one field here that names a person.
    report(EVENT.signIn, {
      category: 'auth',
      props: { method: ready.identity.method, account: ready.account, hasBackup: !!ready.backup },
    });
    return ready;
  }, []);

  /**
   * Wait out a handshake and redeem it. Shared by starting and resuming, which on MV3 are
   * the same thing: opening the consent screen closes the popup, so the process that starts
   * a sign-in is rarely the one that finishes it.
   */
  const finishHandshake = useCallback(
    async (hs: SignInHandshake): Promise<SignInReady | null> => {
      try {
        setPhase('waiting');
        // The two `undefined`s keep the injectable sleep/poll seams at their defaults.
        const { bound } = await waitForSignIn(hs, () => abort.current, undefined, undefined, await accessKey());
        // After Authentik's emailed link the server sent this browser's return page a
        // binding: with it, an existing account needs no second email. When it never comes
        // (the link was opened in another browser) the claim goes on and the server emails
        // its code.
        const binding = bound ? await waitForBinding(hs.state, SIGN_IN_BINDING_WAIT_MS, () => abort.current) : null;
        if (abort.current) throw new SignInError('cancelled');
        setPhase('claiming');
        const claimed = await claimSignIn(hs, await accessKey(), binding);
        await clearSignInHandshake();
        if (claimed.status === 'verify_email') {
          setPendingCode({ claimToken: claimed.claimToken, email: claimed.email, via: hs.provider });
          setPhase('code');
          flash(t('signin.codeSentExisting'), 'info');
          return null;
        }
        setPhase('idle');
        return succeeded(claimed);
      } catch (e) {
        await clearSignInHandshake();
        setPhase('idle');
        fail(e, hs.provider);
        return null;
      } finally {
        setUrl(null);
        // Whatever the ending — signed in, refused, cancelled — the provider's tab has
        // nothing left to show, and the person is back here.
        closeTab();
      }
    },
    [fail, flash, succeeded, t, closeTab, setPendingCode],
  );

  /**
   * Start a provider sign-in. The tab is claimed in the first statement, before any
   * `await`, so a popup blocker still sees the click behind it (see `reserveExternalTab`);
   * the handshake is on disk before the browser opens, because on MV3 opening it is what
   * ends this process.
   */
  const startProvider = useCallback(
    async (provider: SignInProvider, source?: string): Promise<SignInReady | null> => {
      const tab = reserveExternalTab();
      tabRef.current = tab;
      abort.current = false;
      setPendingCode(null);
      setPhase('opening');
      let opened: Awaited<ReturnType<typeof openSignIn>>;
      try {
        opened = await openSignIn(provider, await accessKey(), source, signInReturnUrl());
        await saveSignInHandshake(opened.handshake);
      } catch (e) {
        tab.cancel();
        tabRef.current = null;
        setPhase('idle');
        fail(e, provider);
        return null;
      }
      setUrl(opened.authorizationUrl);
      if (!(await tab.open(opened.authorizationUrl))) flash(t('signin.openFailed'), 'info');
      return finishHandshake(opened.handshake);
    },
    [fail, finishHandshake, flash, t, setPendingCode],
  );

  /**
   * Pick up a sign-in a closed popup left open: a provider still to wait out, or a code the
   * inbox has (the prompt comes back with it). Null when there is none, or for a code — the
   * person types it.
   */
  const resume = useCallback(async (): Promise<SignInReady | null> => {
    const hs = await loadSignInHandshake();
    if (hs) {
      abort.current = false;
      return finishHandshake(hs);
    }
    const code = await loadSignInCode().catch(() => null);
    if (code) {
      setPendingCodeState(code);
      setPhase('code');
    }
    return null;
  }, [finishHandshake]);

  /** Email a sign-in code. */
  const startEmail = useCallback(
    async (email: string): Promise<boolean> => {
      setPhase('opening');
      try {
        const sent = await signInEmailStart(email.trim().toLowerCase(), await accessKey());
        setPendingCode({ claimToken: sent.claimToken, email: email.trim().toLowerCase(), via: 'email' });
        setPhase('code');
        return true;
      } catch (e) {
        setPhase('idle');
        fail(e, 'email');
        return false;
      }
    },
    [fail, setPendingCode],
  );

  /** Send the emailed code. `invalid` keeps the prompt; `expired` and `locked` close it. */
  const submitCode = useCallback(
    async (code: string): Promise<SignInReady | null> => {
      if (!pendingCode) return null;
      setPhase('verifying');
      try {
        const res = await signInEmailVerify({ claimToken: pendingCode.claimToken, code }, await accessKey());
        if (res.status === 'ready') {
          setPendingCode(null);
          setPhase('idle');
          return succeeded(res);
        }
        if (res.status === 'invalid') {
          setPhase('code');
          flash(t('signin.codeInvalid', { n: res.attemptsLeft }), 'err');
          return null;
        }
        setPendingCode(null);
        setPhase('idle');
        flash(t(res.status === 'locked' ? 'signin.codeLocked' : 'signin.codeExpired'), 'err');
        return null;
      } catch (e) {
        setPhase('code');
        fail(e, pendingCode.via);
        return null;
      }
    },
    [pendingCode, fail, flash, succeeded, t, setPendingCode],
  );

  /** Stop waiting, or drop the code prompt. Nothing server-side needs undoing: both expire. */
  const cancel = useCallback(() => {
    abort.current = true;
    closeTab();
    setPendingCode(null);
    setUrl(null);
    setPhase('idle');
    void clearSignInHandshake();
  }, [closeTab, setPendingCode]);

  return {
    signInPhase: phase,
    signInUrl: url,
    signInPendingCode: pendingCode,
    signInMethods: methods,
    loadSignInMethods: loadMethods,
    startProvider,
    resumeSignIn: resume,
    startEmail,
    submitCode,
    cancelSignIn: cancel,
  };
}
