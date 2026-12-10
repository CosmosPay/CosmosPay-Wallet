/**
 * Cosmos Wallet — content script (isolated world).
 *
 * Two jobs:
 *  1. Inject inpage.js into the page's MAIN world so `window.cosmosWallet` exists.
 *  2. Bridge the page and the extension over a long-lived Port:
 *       page (postMessage 'cosmos-cs')  ->  port.postMessage  ->  service worker
 *       service worker (port.postMessage)  ->  page (postMessage 'cosmos-inpage')
 *
 * A Port (not tabs.sendMessage) keeps the service worker alive during the user's
 * approval and needs no host permissions — the content script always may talk to
 * its own extension.
 *
 * And one answer: while the wallet is open and unlocked it asks the active tab for a
 * WalletConnect code (3, below; `src/lib/screenQr.ts` → `readPageCodes`).
 */
(() => {
  // 1) inject the provider into the page.
  try {
    const s = document.createElement('script');
    s.src = chrome.runtime.getURL('inpage.js');
    s.async = false;
    (document.head || document.documentElement).prepend(s);
    s.onload = () => s.remove();
  } catch {
    /* some pages forbid script injection — ignore */
  }

  // Ids forwarded to the SW that haven't been answered yet. If the port dies mid-flight
  // (most often a service-worker restart during a long approval), these are replayed
  // via 'resume' on the next connection so the reply — parked in session storage by the
  // SW if it arrived with no live port — reaches the page instead of being lost.
  const inflight = new Set();

  let port = null;
  function ensurePort() {
    if (port) return port;
    port = chrome.runtime.connect({ name: 'cosmos' });
    port.onMessage.addListener((msg) => {
      if (!msg || msg.id == null) return;
      inflight.delete(msg.id);
      window.postMessage({ target: 'cosmos-inpage', id: msg.id, result: msg.result, error: msg.error }, window.location.origin);
    });
    port.onDisconnect.addListener(() => {
      port = null;
      if (!inflight.size) return;
      try {
        ensurePort().postMessage({ id: 'resume.' + Date.now(), method: 'resume', params: { ids: [...inflight] }, origin: window.location.origin });
      } catch {
        /* the page is going away */
      }
    });
    return port;
  }

  // REMOVED — search-page auto-dispatch of web+stellar: URIs.
  //
  // This used to sniff Google/Bing/DDG/Yahoo result pages for a `?q=web+stellar:…`
  // and hand it straight to the wallet, opening a focused payment-approval window
  // with no user gesture. Any page could trigger it with a single navigation
  // (`location.href = 'https://duckduckgo.com/?q=web%2Bstellar%3Apay%3F…'`), and the
  // approval window then labelled the request "Barra de direcciones" — telling the
  // user *they* had typed it. That is a payment prompt an attacker can summon at
  // will, wearing the most trusted label the UI has.
  //
  // The omnibox keyword (`pay <uri>`, see sw.js) covers the real use case and is
  // genuinely user-initiated. Do not reintroduce a heuristic here.

  // 2) page -> extension
  window.addEventListener('message', (ev) => {
    if (ev.source !== window) return;
    const d = ev.data;
    if (!d || d.target !== 'cosmos-cs' || d.id == null) return;
    try {
      inflight.add(d.id);
      ensurePort().postMessage({ id: d.id, method: d.method, params: d.params, origin: window.location.origin });
    } catch (e) {
      window.postMessage({ target: 'cosmos-inpage', id: d.id, error: String((e && e.message) || e) }, window.location.origin);
    }
  });

  // 3) A WalletConnect code on this page, for the wallet (`src/lib/screenQr.ts`). In a side
  //    panel the wallet cannot capture the tab (that needs a click on its icon there), so it
  //    asks here. Only this extension's own pages can send a runtime message to its content
  //    script, and they ask only while the wallet is open and unlocked. What goes back is the
  //    `wc:` links on the page and the square pictures in view (where a QR would be), drawn
  //    on a white canvas — never any other text of the page. The wallet decodes the pictures
  //    on the device and keeps nothing but which links it acted on. The message literal and
  //    the limits are mirrored in `src/constants/walletConnect.ts` (`WC_SCAN_MESSAGE`), and
  //    `tests/unit/wcAutoLink.test.ts` keeps the two equal.
  const WC_SCAN = 'cosmos.wc.scan';
  const SCAN_MAX_IMAGES = 6;
  const SCAN_MIN_SIDE = 96;
  const SCAN_MAX_SIDE = 1024;
  const SCAN_MAX_SVG_NODES = 6000;
  const WC_LINK = /wc:[0-9a-f]{64}@2\?[^\s"'<>]+/gi;
  // Pictures already handed to the wallet window that asked (`token`): the same picture says
  // the same thing, so it is not drawn and sent again every few seconds.
  let scanToken = null;
  const sentPictures = new Set();

  const hashOf = (text) => {
    let h = 5381;
    for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
    return text.length + ':' + (h >>> 0).toString(36);
  };

  /** Elements matching `selector` in the document and in every open shadow root under it. */
  function deepAll(root, selector, out, depth) {
    for (const el of root.querySelectorAll(selector)) out.push(el);
    if (depth >= 8) return out;
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) deepAll(el.shadowRoot, selector, out, depth + 1);
    return out;
  }

  /** In view, at least SCAN_MIN_SIDE on each side, and close to square: where a QR is. */
  function qrShaped(r) {
    const ratio = r.width / r.height;
    return r.width >= SCAN_MIN_SIDE && r.height >= SCAN_MIN_SIDE && ratio > 0.8 && ratio < 1.25 &&
      r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
  }

  /** A PNG of `draw` on white (a QR's light modules are often transparent); throws when tainted. */
  function pngOf(draw, w, h) {
    const k = Math.min(1, SCAN_MAX_SIDE / Math.max(w, h));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * k));
    c.height = Math.max(1, Math.round(h * k));
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    draw(ctx, c.width, c.height);
    return c.toDataURL('image/png');
  }

  /** The SVG as drawn: its computed colours written into a copy, since page CSS does not travel. */
  function paintInto(src, dst) {
    const st = getComputedStyle(src);
    for (const prop of ['fill', 'stroke', 'stroke-width', 'opacity', 'fill-opacity', 'stroke-opacity']) {
      const v = st.getPropertyValue(prop);
      if (v) dst.setAttribute(prop, v);
    }
    for (let i = 0; i < src.children.length && i < dst.children.length; i++) paintInto(src.children[i], dst.children[i]);
  }

  function svgPicture(svg, r) {
    if (svg.getElementsByTagName('*').length > SCAN_MAX_SVG_NODES) return Promise.resolve(null);
    const copy = svg.cloneNode(true);
    paintInto(svg, copy);
    copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    copy.setAttribute('width', String(r.width));
    copy.setAttribute('height', String(r.height));
    const xml = new XMLSerializer().serializeToString(copy);
    const sig = 'svg' + hashOf(xml);
    if (sentPictures.has(sig)) return Promise.resolve(null);
    return new Promise((resolve) => {
      const img = new Image();
      const timer = setTimeout(() => resolve(null), 1500);
      img.onload = () => {
        clearTimeout(timer);
        try {
          resolve({ sig, png: pngOf((ctx, w, h) => ctx.drawImage(img, 0, 0, w, h), r.width * 2, r.height * 2) });
        } catch {
          resolve(null);
        }
      };
      img.onerror = () => {
        clearTimeout(timer);
        resolve(null);
      };
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
    });
  }

  function rasterPicture(el) {
    try {
      const w = el instanceof HTMLCanvasElement ? el.width : el.naturalWidth;
      const h = el instanceof HTMLCanvasElement ? el.height : el.naturalHeight;
      if (!w || !h) return null;
      // A picture from another origin taints the canvas, and toDataURL throws: skipped.
      const png = pngOf((ctx, cw, ch) => ctx.drawImage(el, 0, 0, cw, ch), w, h);
      const sig = 'px' + hashOf(png);
      return sentPictures.has(sig) ? null : { sig, png };
    } catch {
      return null;
    }
  }

  async function scanForCodes(token) {
    if (token !== scanToken) {
      scanToken = token;
      sentPictures.clear();
    }
    if (document.visibilityState !== 'visible' || !document.body) return { links: [], images: [] };
    const links = new Set();
    for (const a of deepAll(document, 'a[href]', [], 0)) {
      const href = a.getAttribute('href') || '';
      let m = null;
      try {
        m = decodeURIComponent(href).match(WC_LINK);
      } catch {
        m = href.match(WC_LINK);
      }
      if (m) m.forEach((x) => links.add(x));
    }
    const text = document.body.textContent || '';
    if (text.length < 4_000_000 && text.includes('wc:')) (text.match(WC_LINK) || []).forEach((x) => links.add(x));

    const shaped = [];
    for (const el of deepAll(document, 'svg, canvas, img', [], 0)) {
      // An SVG inside another is part of that picture.
      if (el instanceof SVGElement && el.ownerSVGElement) continue;
      const r = el.getBoundingClientRect();
      if (qrShaped(r)) shaped.push({ el, r });
    }
    shaped.sort((a, b) => b.r.width * b.r.height - a.r.width * a.r.height);
    const images = [];
    for (const { el, r } of shaped) {
      if (images.length >= SCAN_MAX_IMAGES) break;
      const pic = el instanceof SVGElement ? await svgPicture(el, r) : rasterPicture(el);
      if (!pic) continue;
      if (sentPictures.size > 200) sentPictures.clear();
      sentPictures.add(pic.sig);
      images.push(pic.png);
    }
    return { links: [...links].slice(0, 10), images };
  }

  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (sender.id !== chrome.runtime.id || !msg || msg.type !== WC_SCAN || typeof msg.token !== 'string') return undefined;
    scanForCodes(msg.token).then(reply, () => reply({ links: [], images: [] }));
    return true;
  });
})();
