/**
 * The WalletConnect code on the active tab, read on the device (`lib/wcAutoLink.ts`). Two ways:
 *
 * - `readPageCodes` asks the tab's content script (`extension-src/content.js`) for the `wc:`
 *   links on its page and the pictures in view where a QR may be. It needs no grant, so it is
 *   what works in a side panel, which stays open beside the site and is never "opened over" it.
 * - `readTabQr` captures the visible tab under `activeTab`: the grant exists only for the tab the
 *   person was on when they clicked the wallet's icon, so it covers the popup on a page the
 *   content script cannot reach (one loaded before the extension was installed or reloaded).
 *
 * Every picture is decoded here and dropped: never stored, shown or sent, and only a QR's text
 * leaves this module. Extension builds only; anywhere else, or on any failure (no grant, a
 * browser page, no content script, no QR), the answer is an empty list.
 */
import { WC_SCAN_MESSAGE, WC_SCREEN_MAX_WIDTH } from '@/constants/walletConnect';
import { buildKind } from '@/lib/platform';
import { pageCodesOf } from '@/lib/wcAutoLink';

interface TabsApi {
  captureVisibleTab?: (windowId?: number, options?: { format?: 'png' | 'jpeg' }) => Promise<string>;
  query?: (query: { active: boolean; currentWindow: boolean }) => Promise<Array<{ id?: number }>>;
  sendMessage?: (tabId: number, message: unknown) => Promise<unknown>;
}

/** The extension's `tabs` API, or null outside the extension. */
function tabsApi(): TabsApi | null {
  if (buildKind() !== 'ext') return null;
  const g = globalThis as unknown as { chrome?: { tabs?: TabsApi }; browser?: { tabs?: TabsApi } };
  return (g.browser ?? g.chrome)?.tabs ?? null;
}

/**
 * A picture's bytes, read from its data URL here. Not with `fetch`: the extension's CSP has no
 * `data:` in `connect-src`, so a fetch of the capture is refused and the QR was never read.
 */
function dataUrlBlob(dataUrl: string): Blob | null {
  const m = /^data:([^;,]+);base64,(.*)$/s.exec(dataUrl);
  if (!m) return null;
  const bin = atob(m[2]);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: m[1] });
}

/** The text of the QR in a picture (a data URL), or null. */
async function qrTextOf(dataUrl: string): Promise<string | null> {
  try {
    const blob = dataUrlBlob(dataUrl);
    if (!blob) return null;
    const bitmap = await createImageBitmap(blob);
    const scale = Math.min(1, WC_SCREEN_MAX_WIDTH / bitmap.width);
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close();
    const { data } = ctx.getImageData(0, 0, w, h);
    // Loaded here, not with the popup: jsQR is only needed when there is a picture to read.
    const { default: jsQR } = await import('jsqr');
    return jsQR(data, w, h)?.data || null;
  } catch {
    return null;
  }
}

/**
 * The `wc:` links and QR texts on the active tab's page, from its content script. `token` names
 * the wallet window asking, so the page does not send the same picture to it twice.
 */
export async function readPageCodes(token: string): Promise<string[]> {
  const tabs = tabsApi();
  if (!tabs?.query || !tabs.sendMessage) return [];
  try {
    // Called on its own object: an extension API method taken off it can lose its binding.
    const [tab] = await tabs.query({ active: true, currentWindow: true });
    if (tab?.id == null) return [];
    const { links, images } = pageCodesOf(await tabs.sendMessage(tab.id, { type: WC_SCAN_MESSAGE, token }));
    const found = [...links];
    for (const image of images) {
      const text = await qrTextOf(image);
      if (text) found.push(text);
    }
    return found;
  } catch {
    // No content script there: a browser page, or one loaded before the extension.
    return [];
  }
}

/** The text of the QR on the visible tab, when the popup was opened over it. */
export async function readTabQr(): Promise<string[]> {
  const tabs = tabsApi();
  if (!tabs?.captureVisibleTab) return [];
  try {
    const text = await qrTextOf(await tabs.captureVisibleTab(undefined, { format: 'png' }));
    return text ? [text] : [];
  } catch {
    return [];
  }
}
