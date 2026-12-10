/**
 * WalletConnect on the same phone, the parts with no SDK and no platform in them: which links
 * open the wallet and what each one asks (`parseWcLink`), what the wallet tells a site about
 * how to open it (`wcMetadataFor`), and how the person gets back to the site after answering
 * (`wcReturnAction`). The side effects — the OS handing the app a link, opening the site again,
 * Link Mode's transport — are `src/lib/walletConnectNative.ts`; the state that uses both is
 * `src/state/useWalletConnect.ts`. `tests/unit/walletConnectLinks.test.ts` pins each rule.
 *
 * Three ways in, all of them a link the OS or the browser hands over:
 *
 * - **pairing**: `cosmospaywallet://wc?uri=wc:…` (the deep link AppKit builds from the explorer
 *   listing's mobile link), `https://cosmospay.lat/wallet/wc?uri=…` (the universal link, which
 *   opens the app where it is installed and the web wallet where it is not), or a bare `wc:`.
 * - **a request on a session the wallet already has**: the same addresses with `requestId` (and
 *   `sessionTopic`), or none at all: the site only brings the wallet to the front, and the
 *   request itself arrives over the relay.
 * - **Link Mode**: the universal link with `wc_ev` (the request, encrypted for the session or,
 *   for a 1-Click Auth, the plain envelope the SDK reads) and `topic`. No relay: the answer goes
 *   back the same way, as a link to the site's own universal link.
 */
import type { BuildKind, OsName } from '@/lib/platform';
import {
  WC_ENVELOPE_MAX_CHARS,
  WC_LINK_HOST,
  WC_LINK_PATH,
  WC_LINK_SCHEME,
  WC_METADATA,
  WC_REDIRECT,
  WC_RETURN_REFUSED_SCHEMES,
  WC_URI_MAX_CHARS,
} from '@/constants/walletConnect';
import { parseWcUri } from '@/lib/walletConnect';

/** What a link that opened the wallet asks for. */
export type WcLink =
  /** Pair with the site behind this `wc:` URI: a proposal or a 1-Click Auth request follows. */
  | { kind: 'pair'; uri: string }
  /** A Link Mode envelope, for the SDK to read as if the relay had delivered it. */
  | { kind: 'envelope'; topic: string; message: string }
  /** A request a session already sent; `requestId` when the site named it. */
  | { kind: 'request'; requestId: number | null; topic: string | null }
  /** Only "come to the front": whatever the site sent arrives over the relay. */
  | { kind: 'open' };

const HEX64 = /^[0-9a-f]{64}$/i;
const BASE64URL = /^[A-Za-z0-9_-]+={0,2}$/;

/** `/wallet/wc` and `/wallet/wc/` alike; the page is a directory on every host the web build is served from. */
const samePath = (path: string, want: string): boolean => path.replace(/\/+$/, '') === want.replace(/\/+$/, '');

/**
 * Whether `url` is one of the wallet's own link addresses: the custom scheme (`<scheme>://wc`
 * or a bare `<scheme>://`), the universal link, or — on the web build — this page's own `wc`
 * page (`selfPage`, e.g. `http://localhost:4500/wc`), which is where the universal link lands
 * when no app claims it.
 */
function isOwnLink(url: URL, selfPage?: string): boolean {
  if (url.protocol === `${WC_LINK_SCHEME}:`) {
    // `cosmospaywallet://wc?…` parses with `wc` as its host; a bare `cosmospaywallet://` has none.
    const where = (url.host || url.pathname.replace(/^\/+/, '')).replace(/\/+$/, '');
    return where === '' || where === 'wc';
  }
  if (url.protocol === 'https:' && url.host === WC_LINK_HOST && samePath(url.pathname, WC_LINK_PATH)) return true;
  if (!selfPage) return false;
  try {
    const self = new URL(selfPage);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === self.origin && samePath(url.pathname, self.pathname);
  } catch {
    return false;
  }
}

/**
 * Read a link the wallet was opened with. Null for anything that is not one of the wallet's own
 * addresses, and for one whose parameters do not read: what reaches the SDK is what was checked,
 * as with a pasted URI (`parseWcUri`). A link carrying a pairing URI that does not parse is null,
 * never "open": the person should not be told something is coming when nothing is.
 */
export function parseWcLink(text: string, opts: { selfPage?: string; nowMs?: number } = {}): WcLink | null {
  const raw = String(text ?? '').trim();
  if (!raw || raw.length > WC_ENVELOPE_MAX_CHARS + WC_URI_MAX_CHARS) return null;
  if (/^wc:/i.test(raw)) {
    const pairing = parseWcUri(raw, opts.nowMs);
    return pairing ? { kind: 'pair', uri: pairing.uri } : null;
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (!isOwnLink(url, opts.selfPage)) return null;
  const q = url.searchParams;

  const envelope = q.get('wc_ev');
  if (envelope !== null) {
    const topic = (q.get('topic') ?? '').toLowerCase();
    if (!HEX64.test(topic) || !envelope || envelope.length > WC_ENVELOPE_MAX_CHARS || !BASE64URL.test(envelope)) return null;
    return { kind: 'envelope', topic, message: envelope };
  }

  const uri = q.get('uri');
  if (uri !== null) {
    if (uri.length > WC_URI_MAX_CHARS) return null;
    const pairing = parseWcUri(uri, opts.nowMs);
    // A `uri` that is itself a link is refused: `parseWcUri` reads one level, this is that level.
    return pairing && /^wc:/i.test(uri.trim()) ? { kind: 'pair', uri: pairing.uri } : null;
  }

  const rid = q.get('requestId');
  const topic = q.get('sessionTopic') ?? q.get('topic');
  if (rid !== null || topic !== null) {
    const requestId = rid !== null && /^\d{1,19}$/.test(rid) ? Number(rid) : null;
    const sessionTopic = topic !== null && HEX64.test(topic) ? topic.toLowerCase() : null;
    if (requestId === null && sessionTopic === null) return null;
    return { kind: 'request', requestId: requestId !== null && Number.isSafeInteger(requestId) ? requestId : null, topic: sessionTopic };
  }
  return { kind: 'open' };
}

/* ---------------------------------------------------------- what a link announced */

/**
 * The kinds a session's request becomes in the wallet: an EVM signature or transaction, a Solana
 * request, an EIP-5792 batch (`WcPending` in `src/state/useWalletConnect.ts`). For a link they are
 * one thing, "a request": a request link announces any of them, and each goes back the same way.
 */
export const WC_REQUEST_KINDS = ['request', 'solana', 'calls'] as const;

export const isWcRequestKind = (kind: string): boolean => (WC_REQUEST_KINDS as readonly string[]).includes(kind);

/**
 * Whether an item that arrived is what a link announced: after a pairing link, the proposal or the
 * 1-Click Auth it starts; after a request link, a request of any kind (the one `requestId` names,
 * or the next one); after a bare "come to the front", whatever comes first.
 */
export function wcLinkAwaits(wait: { kind: 'pair' | 'request' | 'any'; requestId: number | null }, item: { kind: string; id: number }): boolean {
  if (wait.kind === 'any') return true;
  const request = isWcRequestKind(item.kind);
  if (wait.kind === 'pair') return !request;
  return request && (wait.requestId === null || wait.requestId === item.id);
}

/** The key an item's way back is kept under: a request's kind does not change which request it is. */
export const wcItemKey = (item: { kind: string; id: number }): string => `${isWcRequestKind(item.kind) ? 'request' : item.kind}:${item.id}`;

/* ----------------------------------------------------------------- metadata */

/** WalletConnect's `Metadata`, as the wallet sends it. */
export interface WcWalletMetadata {
  name: string;
  description: string;
  url: string;
  icons: string[];
  redirect?: { native?: string; universal?: string; linkMode?: boolean };
}

/**
 * What the wallet tells a site about itself on this build. Only the phone apps carry `redirect`:
 * they are the builds that register the scheme and claim the universal link (a site that opened
 * `cosmospaywallet://` for the web wallet would open nothing), and the only ones with Link
 * Mode's transport — a site that sent the web wallet its requests by link would wait for answers
 * that never come back the same way.
 */
export function wcMetadataFor(kind: BuildKind): WcWalletMetadata {
  const base: WcWalletMetadata = { ...WC_METADATA, icons: [...WC_METADATA.icons] };
  return kind === 'app' ? { ...base, redirect: { ...WC_REDIRECT } } : base;
}

/* ------------------------------------------------------------------- return */

/** The site's app link, when it is one the wallet may open: a custom scheme, not a refused one (`WC_RETURN_REFUSED_SCHEMES`). */
export function safeReturnUrl(url: unknown): string | null {
  if (typeof url !== 'string' || !url.trim() || url.length > 512) return null;
  const raw = url.trim();
  const m = /^([a-z][a-z0-9+.-]*):/i.exec(raw);
  if (!m) return null;
  const scheme = m[1].toLowerCase();
  if (WC_RETURN_REFUSED_SCHEMES.includes(scheme)) return null;
  // No whitespace or control characters anywhere: what is opened is what was read.
  if (/[\s\u0000-\u001f\u007f]/.test(raw)) return null;
  return raw;
}

/** How the person gets back to the site after answering it. */
export type WcReturn =
  /** Open the site's app by its own link (`redirect.native`). */
  | { kind: 'url'; url: string }
  /** Android: send the wallet to the back, so the browser or app the site is in is in front again. */
  | { kind: 'background' }
  /** iOS, and the web wallet: no way back into the site's tab exists, so the wallet says where to go. */
  | { kind: 'note' }
  | { kind: 'none' };

/**
 * After a proposal, a 1-Click Auth or a request that came IN BY A LINK is answered (a QR scan
 * never redirects: the site is on another device): on the phone apps, the site's app when its
 * metadata names a link the wallet may open, otherwise back to whatever was in front before
 * (Android) or a note saying where to go (iOS). The web wallet (the universal link opened in a
 * tab of its own when the app is not installed) can only say so too. The extension and the
 * desktop app are never opened by a link.
 */
export function wcReturnAction(redirect: { native?: unknown } | undefined, kind: BuildKind, os: OsName | null): WcReturn {
  if (kind === 'web') return { kind: 'note' };
  if (kind !== 'app') return { kind: 'none' };
  const url = safeReturnUrl(redirect?.native);
  if (url) return { kind: 'url', url };
  if (os === 'android') return { kind: 'background' };
  return { kind: 'note' };
}
