/**
 * WalletConnect's side effects on the platform: the links that open the wallet, the way back to
 * the site after answering it, and Link Mode's transport. The rules — which links, which way
 * back — are `src/lib/walletConnectLinks.ts`; this file only carries them out, and is the one
 * place each platform's API is touched.
 *
 * - **Links in.** On the phone apps the OS hands them to `tauri-plugin-deep-link` (the custom
 *   scheme and the universal link, `plugins.deep-link` in `src-tauri/tauri.conf.json`): the one
 *   the app was launched with and every one after. On the web build the universal link lands on
 *   the `wc` page (`src/pages/wc.astro`), so the page's own address is the link; it is then taken
 *   out of the address bar, so a reload does not pair again and the URI is not left in history.
 *   The extension and the desktop app register nothing.
 * - **The way back** is the site's app by its link (`tauri-plugin-opener`; `capabilities/mobile.json`
 *   lets the phone apps open a custom scheme, and `safeReturnUrl` decides which), or the wallet's
 *   own task sent to the back on Android (`app_background`, the wallet's plugin), so the browser
 *   the site is open in is in front again.
 * - **Link Mode's transport.** The SDK answers a request that came by link by opening the site's
 *   universal link with the answer in it, through `global.Linking.openURL` — React Native's API,
 *   the only one it knows. The phone apps provide that one function, over the opener, for
 *   `https:` links only; nothing else of React Native is pretended.
 */
import { buildKind, isMobileApp } from '@/lib/platform';
import { nativeInvoke } from '@/lib/nativeBridge';
import type { WcReturn } from '@/lib/walletConnectLinks';

type LinkListener = (url: string) => void;

let started = false;
let listener: LinkListener | null = null;
const inbox: string[] = [];
const recent = new Map<string, number>();

/** A link the OS delivered twice in a moment (the launch intent, then its event) is one link. */
const DUPLICATE_WINDOW_MS = 3000;

function deliver(url: string): void {
  const now = Date.now();
  for (const [u, at] of recent) if (now - at > DUPLICATE_WINDOW_MS) recent.delete(u);
  if (recent.has(url)) return;
  recent.set(url, now);
  if (listener) listener(url);
  else inbox.push(url);
}

/** The web build's own `wc` page (where the universal link lands without the app), for `parseWcLink`. */
export function wcSelfPage(): string | undefined {
  if (buildKind() !== 'web' || typeof window === 'undefined') return undefined;
  const base = import.meta.env?.BASE_URL ?? '/';
  return new URL(`${base.endsWith('/') ? base : `${base}/`}wc`, window.location.origin).href;
}

function start(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  if (isMobileApp()) {
    void (async () => {
      const { getCurrent, onOpenUrl } = await import('@tauri-apps/plugin-deep-link');
      await onOpenUrl((urls) => urls.forEach(deliver));
      const first = await getCurrent();
      for (const u of first ?? []) deliver(u);
    })().catch(() => {
      /* no plugin answering (an older build): links simply do not arrive */
    });
    return;
  }
  const self = wcSelfPage();
  if (!self) return;
  const here = new URL(window.location.href);
  if (here.pathname.replace(/\/+$/, '') !== new URL(self).pathname) return;
  deliver(here.href);
  try {
    const base = import.meta.env?.BASE_URL ?? '/';
    window.history.replaceState(window.history.state, '', base.endsWith('/') ? base : `${base}/`);
  } catch {
    /* a host that refuses replaceState keeps the URL; the link was read either way */
  }
}

/**
 * Receive the links that open the wallet: the ones that arrived before anyone listened first,
 * then each as it comes. One listener at a time (the WalletConnect slice); returns the unsubscribe.
 */
export function onWcLink(fn: LinkListener): () => void {
  listener = fn;
  start();
  for (const url of inbox.splice(0)) fn(url);
  return () => {
    if (listener === fn) listener = null;
  };
}

/** Open the site again, or step out of its way, after answering it (`wcReturnAction`). */
export async function returnToSite(action: WcReturn): Promise<boolean> {
  try {
    if (action.kind === 'url') {
      const { openUrl } = await import('@tauri-apps/plugin-opener');
      await openUrl(action.url);
      return true;
    }
    if (action.kind === 'background') {
      await nativeInvoke('app_background');
      return true;
    }
  } catch {
    /* the site's app is not installed, or the platform refused: the person goes back by hand */
  }
  return false;
}

/**
 * Link Mode's transport on the phone apps: the one function of React Native's `Linking` the SDK
 * calls to send an answer back by link (`global.Linking.openURL(url)`), over the opener and for
 * the site's `https:` universal link only. Installed before the SDK starts; a no-op elsewhere,
 * where the SDK then answers over the relay as it always has.
 */
export function installLinkModeTransport(): void {
  if (!isMobileApp()) return;
  const g = globalThis as unknown as { Linking?: unknown };
  if (g.Linking !== undefined) return;
  g.Linking = {
    async openURL(url: string): Promise<void> {
      if (!/^https:\/\//i.test(String(url))) throw new Error('Link Mode answers go to an https link only.');
      const { openUrl } = await import('@tauri-apps/plugin-opener');
      await openUrl(url);
    },
  };
}

/** Whether the device says it has a network (a phone dropping every packet still says yes). */
export const deviceOnline = (): boolean => (typeof navigator === 'undefined' ? true : navigator.onLine !== false);

/** Follow the device's own online / offline events. Returns the unsubscribe. */
export function onDeviceNetwork(fn: (online: boolean) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const on = () => fn(true);
  const off = () => fn(false);
  window.addEventListener('online', on);
  window.addEventListener('offline', off);
  return () => {
    window.removeEventListener('online', on);
    window.removeEventListener('offline', off);
  };
}
