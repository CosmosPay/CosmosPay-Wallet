/**
 * WalletConnect's 1-Click Auth (`session_authenticate`): a site asks to connect AND to be signed
 * in (a CAIP-122 / SIWE message, EIP-4361 for EVM) in one request, and the wallet answers with
 * one signed CACAO per network it approves; the SDK builds the session from them.
 *
 * Pure, and loaded only when such a request arrives (it carries the SDK's message formatter):
 * `src/state/useWalletConnect.ts` reads the request here, shows it (`src/features/walletconnect/WcAuth.tsx`),
 * reads it AGAIN against the wallet as it is when the person approves, and then signs each
 * message through the same `personal_sign` reading every other site's message goes through
 * (`authSignReviews` → `reviewEvmRequest`, `src/lib/evmReview.ts`): one reading, whichever way
 * a message arrives. `tests/unit/walletConnectAuth.test.ts` signs real CACAOs and has the SDK
 * check them.
 *
 * What it refuses, and why:
 *
 * - **A message for another site.** The SIWE `domain` is what the signature logs the person into.
 *   It must be the host of the site asking — the Verify API's attested origin when there is one,
 *   its metadata URL otherwise. A site that asks for a signature naming another domain is asking
 *   for that other site's session: refused, never warned.
 * - **What it cannot show.** A message whose text has characters that hide what it says (the
 *   `personal_sign` rule, `messagePreview`), or that the formatter refuses (a statement with a
 *   line break could forge the fields under it), is refused rather than shown as hex.
 * - **What has expired**, and what names no network the wallet signs on in its mode.
 */
import { formatMessage, getMethodsFromRecap, getRecapFromResources, populateAuthPayload, buildAuthObject } from '@walletconnect/utils';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import type { ChainNet } from '@/constants/chains';
import { WC_AUTH_TYPES, WC_METHODS, WC_NAMESPACE } from '@/constants/walletConnect';
import { messagePreview } from '@/lib/evmDapp';
import { reviewEvmRequest, type EvmReview } from '@/lib/evmReview';
import { bytesToHex } from '@/lib/evmTx';
import { chainIdOf, wcChains } from '@/lib/walletConnect';

/** A 1-Click Auth payload as the site sent it (`AuthTypes.PayloadParams`). */
export interface WcAuthPayload {
  domain: string;
  aud?: string;
  uri?: string;
  version: string;
  nonce: string;
  iat: string;
  nbf?: string;
  exp?: string;
  statement?: string;
  requestId?: string;
  resources?: string[];
  chains: string[];
  type?: string;
}

/** Why a 1-Click Auth request cannot be signed. Each has an i18n key `wc.auth.problem.<problem>`. */
export type WcAuthProblem = 'account' | 'chains' | 'methods' | 'domain' | 'expired' | 'format' | 'type';

/** A 1-Click Auth request as the wallet read it, for the sheet and for the signature. */
export interface WcAuthReview {
  domain: string;
  /** The SIWE `URI` (the resource the signature is for). */
  uri: string;
  statement: string | null;
  nonce: string;
  issuedAt: string;
  expiresAt: string | null;
  notBefore: string | null;
  /** The networks the wallet signs it for: those the site named that the wallet signs on in its mode. */
  chains: number[];
  /** What the session may then ask (the recap's methods, narrowed to the wallet's). Empty: sign-in only. */
  methods: string[];
  /** The message exactly as it is signed for the first network; the others differ only in "Chain ID". */
  message: string;
  /** The payload narrowed to what the wallet offers: what every message and CACAO is built from. */
  payload: WcAuthPayload | null;
  problem: WcAuthProblem | null;
}

export interface WcAuthInput {
  /** `params.authPayload` from the event. */
  payload: unknown;
  /** `params.expiryTimestamp`: seconds since the epoch, when the request stops being answerable. */
  expiry?: unknown;
  /** The site: its metadata URL, and the Verify API's attested origin when there is one. */
  siteUrl: string;
  verifiedOrigin?: string | null;
  env: ChainNet;
  /** The wallet's 0x account in its current mode. */
  account: string | null;
  nowMs?: number;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** The payload's fields, typed; null when a required one is missing. */
function readPayload(raw: unknown): WcAuthPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  const domain = str(p.domain);
  const nonce = str(p.nonce);
  const iat = str(p.iat);
  const chains = Array.isArray(p.chains) && p.chains.every((c) => typeof c === 'string') ? (p.chains as string[]) : null;
  const resources = p.resources === undefined ? undefined : Array.isArray(p.resources) && p.resources.every((r) => typeof r === 'string') ? (p.resources as string[]) : null;
  if (!domain || !nonce || !iat || !chains || resources === null) return null;
  return {
    domain,
    aud: str(p.aud),
    uri: str(p.uri),
    version: str(p.version) ?? '1',
    nonce,
    iat,
    nbf: str(p.nbf),
    exp: str(p.exp),
    statement: str(p.statement),
    requestId: str(p.requestId),
    resources,
    chains,
    type: str(p.type),
  };
}

/** The host a URL names (`lab.reown.com`, `localhost:3000`), lowercased; null when it is not a URL. */
function hostOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const h = new URL(url).host.toLowerCase();
    return h || null;
  } catch {
    return null;
  }
}

/** The DID a CACAO is issued by: `did:pkh:eip155:<chain>:<account>`. */
export const authIssuer = (chainId: number, account: string): string => `did:pkh:${WC_NAMESPACE}:${chainId}:${account}`;

/**
 * Read a 1-Click Auth request against the wallet as it is now. Never throws: a request that
 * cannot be signed carries its `problem`, and the sheet shows it with only "Reject" open.
 */
export function readAuthRequest(input: WcAuthInput): WcAuthReview {
  const now = input.nowMs ?? Date.now();
  const p = readPayload(input.payload);
  const empty: WcAuthReview = {
    domain: p?.domain ?? '',
    uri: p?.aud ?? '',
    statement: p?.statement ?? null,
    nonce: p?.nonce ?? '',
    issuedAt: p?.iat ?? '',
    expiresAt: p?.exp ?? null,
    notBefore: p?.nbf ?? null,
    chains: [],
    methods: [],
    message: '',
    payload: null,
    problem: null,
  };
  const refuse = (problem: WcAuthProblem): WcAuthReview => ({ ...empty, problem });
  // `aud` is the SIWE `URI`. A CACAO carries `aud` and not `uri`, so a payload without it signs a
  // message nobody could check afterwards.
  if (!p || !p.aud) return refuse('format');
  if (p.type !== undefined && !WC_AUTH_TYPES.includes(p.type)) return refuse('type');
  if (!input.account) return refuse('account');

  // The domain the signature logs into is the site's own: the attested origin, else its metadata.
  const site = hostOf(input.verifiedOrigin) ?? hostOf(input.siteUrl);
  if (!site || p.domain.trim().toLowerCase() !== site) return refuse('domain');

  const expiry = typeof input.expiry === 'number' && Number.isFinite(input.expiry) ? input.expiry * 1000 : null;
  const exp = p.exp ? Date.parse(p.exp) : null;
  if ((expiry !== null && expiry <= now) || (exp !== null && (!Number.isFinite(exp) || exp <= now))) return refuse('expired');

  const ours = new Set(wcChains(input.env));
  const chainList = [...new Set(p.chains)].filter((c) => ours.has(c));
  if (!chainList.length) return refuse('chains');

  // The recap names what the session may ask afterwards; none of it being the wallet's is a
  // request the wallet cannot honour (decided here, on the recap, not on the SDK's error text).
  try {
    const asked = getRecapFromResources(p.resources);
    const requested = asked ? getMethodsFromRecap(asked).filter((m: unknown): m is string => typeof m === 'string') : [];
    if (requested.length && !requested.some((m) => (WC_METHODS as readonly string[]).includes(m))) return refuse('methods');
  } catch {
    return refuse('format');
  }

  let payload: WcAuthPayload;
  try {
    payload = populateAuthPayload({ authPayload: p as Parameters<typeof populateAuthPayload>[0]['authPayload'], chains: chainList, methods: [...WC_METHODS] }) as WcAuthPayload;
  } catch {
    return refuse('format');
  }
  const chains = (payload.chains ?? chainList).filter((c) => ours.has(c));
  const chainIds = chains.map((c) => chainIdOf(c)).filter((n): n is number => n !== null);
  if (!chainIds.length) return refuse('chains');

  let methods: string[] = [];
  let message: string;
  try {
    const recap = getRecapFromResources(payload.resources);
    methods = recap ? getMethodsFromRecap(recap).filter((m: unknown): m is string => typeof m === 'string') : [];
    message = formatMessage(payload, authIssuer(chainIds[0], input.account));
  } catch {
    return refuse('format');
  }
  // What hides from the reader is not signed: the `personal_sign` rule.
  if (messagePreview(utf8ToBytes(message)).hex) return refuse('format');

  return {
    ...empty,
    statement: payload.statement ?? null,
    chains: chainIds,
    methods,
    message,
    payload: { ...payload, chains },
    problem: null,
  };
}

/** One message to sign: the network it is for, its issuer and its text. */
export interface WcAuthMessage {
  chainId: number;
  iss: string;
  message: string;
}

/** The messages a review is signed as, one per network (they differ only in "Chain ID"). */
export function authMessages(review: WcAuthReview, account: string): WcAuthMessage[] {
  if (!review.payload || review.problem) return [];
  const payload = review.payload;
  return review.chains.map((chainId) => {
    const iss = authIssuer(chainId, account);
    return { chainId, iss, message: formatMessage(payload, iss) };
  });
}

/**
 * Each message as the `personal_sign` request it is, read by `reviewEvmRequest` (the reading the
 * extension's window and every WalletConnect request get): the same parsing and refusals, the
 * same account check, the chain in the wallet's mode. A refusal in any of them refuses all.
 */
export function authSignReviews(messages: WcAuthMessage[], account: string, env: ChainNet): EvmReview[] {
  return messages.map((m) =>
    reviewEvmRequest({ method: 'personal_sign', params: [bytesToHex(utf8ToBytes(m.message)), account], chainId: m.chainId, account, env }),
  );
}

/** A signed CACAO for each message (EIP-191 signatures, in the order of `messages`). */
export function authCacaos(payload: WcAuthPayload, messages: WcAuthMessage[], signatures: string[]) {
  if (messages.length !== signatures.length) throw new Error('One signature per message.');
  return messages.map((m, i) => buildAuthObject(payload as Parameters<typeof buildAuthObject>[0], { t: 'eip191', s: signatures[i] }, m.iss));
}
