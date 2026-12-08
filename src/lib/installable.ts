/**
 * What makes the web wallet installable on a phone: the manifest and icons linked from
 * src/app/WalletDocument.astro, and the service worker in public/app-sw.js, registered here.
 *
 * Without them a phone's browser only offered a bookmark on the home screen, which opened the
 * wallet in a browser tab (the user's report, 2026-12-08). Chrome on Android offers "Install
 * app" to a page with a manifest and a worker that handles `fetch`; Safari on an iPhone installs
 * from Share → Add to Home Screen and reads the manifest and the PNG apple-touch-icon (it ignores
 * an SVG one).
 *
 * The web build only: the extension has its own worker and the desktop and phone apps are
 * installed already. The worker caches nothing (see its header), so registering it changes no
 * request the wallet makes.
 */
import { buildKind } from '@/lib/platform';

export const APP_WORKER = 'app-sw.js';

export function registerAppWorker(): void {
  if (buildKind() !== 'web') return;
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator) || !window.isSecureContext) return;
  // BASE_URL ends with '/': the worker's scope is the wallet's own path (/wallet/ in production).
  navigator.serviceWorker.register(import.meta.env.BASE_URL + APP_WORKER, { scope: import.meta.env.BASE_URL }).catch(() => {
    /* refused (a private window, a blocked origin): the wallet works the same, uninstallable */
  });
}
