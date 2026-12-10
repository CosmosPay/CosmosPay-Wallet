/**
 * A site's WalletConnect link, found without pasting (the user's call, 2026-12-09: "debería
 * reconocerme esos links de forma automática"). On a PC the wallet cannot point a camera at the
 * site's QR on the same screen, so the extension looks where the link already is, when it opens
 * and every few seconds while it stays open: the clipboard (a site's "copy link"), the active
 * tab's page through the content script (its `wc:` links and the QR pictures in view), and a
 * capture of the tab it was opened over (`lib/screenQr.ts`). A link found there goes through the
 * same `wcPair` as a pasted one, and the person still approves the site in the proposal sheet:
 * finding a link connects nothing.
 *
 * What is kept is only which links were already acted on, by pairing topic, until each expires
 * (`WC_SEEN_LINKS_KEY`), so a link left on the clipboard or on the page is offered once.
 */
import { WC_LINK_DEFAULT_TTL_MS, WC_SCAN_MAX_IMAGES, WC_SEEN_LINKS_KEY, WC_SEEN_LINKS_MAX } from '@/constants/walletConnect';
import { storageGet, storageSet } from '@/lib/storage';
import { parseWcUri, type WcPairingUri } from '@/lib/walletConnect';

/** Seen links: pairing topic → when the memory of it ends (ms). */
export type SeenWcLinks = Record<string, number>;

/** The stored record as seen links, dropping anything malformed or already over. */
export function readSeenWcLinks(raw: string | null, nowMs: number): SeenWcLinks {
  let parsed: unknown;
  try {
    parsed = raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const out: SeenWcLinks = {};
  for (const [topic, until] of Object.entries(parsed as Record<string, unknown>)) {
    if (/^[0-9a-f]{64}$/.test(topic) && typeof until === 'number' && Number.isFinite(until) && until > nowMs) {
      out[topic] = until;
    }
  }
  return out;
}

/** `seen` with `link` added, remembered until the link expires; the oldest beyond the cap go. */
export function withSeenWcLink(seen: SeenWcLinks, link: WcPairingUri, nowMs: number): SeenWcLinks {
  const until = link.expiry !== null ? link.expiry * 1000 : nowMs + WC_LINK_DEFAULT_TTL_MS;
  const entries = Object.entries({ ...seen, [link.topic]: Math.max(until, nowMs + 1000) })
    .sort((a, b) => b[1] - a[1])
    .slice(0, WC_SEEN_LINKS_MAX);
  return Object.fromEntries(entries);
}

/**
 * The first candidate that is a live pairing link the wallet has not acted on yet, or null.
 * A candidate is whatever was found (clipboard text, a decoded QR): `parseWcUri` decides, so an
 * expired link, a v1 link or any other text is passed over, never guessed at.
 */
export function wcLinkToOffer(
  candidates: readonly (string | null | undefined)[],
  seen: SeenWcLinks,
  nowMs: number,
): WcPairingUri | null {
  for (const c of candidates) {
    const link = c ? parseWcUri(c, nowMs) : null;
    if (link && !(seen[link.topic] > nowMs)) return link;
  }
  return null;
}

/** What the content script answered, as far as it can be used: a page writes what it likes. */
export interface PageCodes {
  links: string[];
  /** PNG data URLs of the pictures where a QR may be. */
  images: string[];
}

const PNG_DATA_URL = 'data:image/png;base64,';
const PAGE_IMAGE_MAX_CHARS = 4_000_000;

/** The content script's answer, keeping only `wc:` text and PNG data URLs of a sane size. */
export function pageCodesOf(reply: unknown): PageCodes {
  const r = reply && typeof reply === 'object' ? (reply as Record<string, unknown>) : {};
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  return {
    links: strings(r.links).filter((x) => x.startsWith('wc:') && x.length <= 2048).slice(0, 10),
    images: strings(r.images)
      .filter((x) => x.startsWith(PNG_DATA_URL) && x.length <= PAGE_IMAGE_MAX_CHARS)
      .slice(0, WC_SCAN_MAX_IMAGES),
  };
}

/** The seen links as stored now. */
export async function loadSeenWcLinks(nowMs: number = Date.now()): Promise<SeenWcLinks> {
  return readSeenWcLinks(await storageGet(WC_SEEN_LINKS_KEY), nowMs);
}

/** Forget `topic`, so its link is offered again: a pairing that never reached the site. */
export async function forgetWcLink(topic: string, nowMs: number = Date.now()): Promise<void> {
  try {
    const seen = await loadSeenWcLinks(nowMs);
    delete seen[topic];
    await storageSet(WC_SEEN_LINKS_KEY, JSON.stringify(seen));
  } catch {
    /* the link expires on its own */
  }
}

/** Remember that `link` was acted on (found, pasted or scanned), so it is not offered again. */
export async function rememberWcLink(link: WcPairingUri, nowMs: number = Date.now()): Promise<void> {
  try {
    await storageSet(WC_SEEN_LINKS_KEY, JSON.stringify(withSeenWcLink(await loadSeenWcLinks(nowMs), link, nowMs)));
  } catch {
    /* at worst the same link is offered once more */
  }
}
