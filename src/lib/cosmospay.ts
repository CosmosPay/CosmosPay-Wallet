/**
 * CosmosPay HTTP client.
 *
 * Everything goes to the APISIX gateway (COSMOS_GATEWAY_URL), which fronts the
 * community server. Calls are authenticated with the account's CosmosPay API key
 * (`Authorization: Bearer <apiKey>`), or with the shared public key for a wallet
 * that has none. Paths are URI-versioned (`/v1/...`) and the responses are the
 * raw shapes documented below (no envelope). The developer platform is not in
 * the path of anything here: it issues developers' keys and shows data, and
 * nothing a wallet does may depend on it being up.
 *
 * SECURITY — connecting an account carries NO client secret. This wallet is open
 * source, so any embedded credential would be readable by everyone. Instead the
 * account's keys come from the wallet sign-in (`/v1/wallet/auth/*`), gated by two
 * factors the legitimate user controls: the emailed (or provider-proven) identity
 * and a signature from the wallet's own Stellar key.
 *
 * The wallet stays non-custodial: createSwap returns an unsigned XDR which we
 * sign locally (see signXdr in stellar.ts) and hand back via submitSwap — the
 * CosmosPay API submits it to Horizon, the wallet never does.
 *
 * Configuration is read from `import.meta.env.PUBLIC_*`. When unset (the dev
 * default) the base URLs are empty, so requests go same-origin (`/api`, `/v1`)
 * and the Vite dev proxy (astro.config.ts) forwards them to the local backends
 * server-side — which sidesteps CORS. Set absolute URLs via a `.env` file for
 * production / native builds. See `.env.example`. Never put secrets in PUBLIC_*
 * vars — they ship to the client.
 */
// Endpoint bases (dev-platform + APISIX gateway) live in lib/endpoints: resolved
// per request as developer-mode override -> PUBLIC_* env -> same-origin default,
// so a dev can repoint them live from Settings without rebuilding. The gateway
// still exposes the payments API behind an entry prefix (default `/cosmos-api`).
import type { NetworkId } from '@/constants/networks';
import type { LedgerName } from '@/lib/stellar';
import type { CrossChainSwapRecord } from '@/lib/activityJournal';
import { gatewayApi, walletApiBase } from '@/lib/endpoints';
import { newTraceId } from '@/lib/trace';

/** Default slippage tolerance for swaps (0.5%). */
export const DEFAULT_SLIPPAGE_BPS = 50;

/**
 * Circle USDC issuers per Stellar network. `destAssetIssuer` is optional on the
 * API (the gateway can resolve it from the org's plan) but we pass it explicitly
 * for determinism. Unknown networks resolve to `undefined` (let the server pick).
 */
export const USDC_ISSUER: Record<string, string> = {
  public: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
  testnet: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
};

export function usdcIssuer(networkId: string): string | undefined {
  return USDC_ISSUER[networkId];
}

/* ------------------------------- types --------------------------------- */

/** Both swap keys for an account: dev (testnet) + prod (mainnet). The wallet uses the one
 *  matching its current network. Either can be null if that environment's mint failed. */
export interface CosmosKeys {
  dev: string | null;
  prod: string | null;
}

export interface PathHop {
  code: string;
  issuer: string | null;
}

export interface SwapQuote {
  network: string;
  source: { asset: string; issuer: string | null; amount: string };
  fee: { asset: string; issuer: string | null; amount: string; bps: number; wallet: string };
  swap: { asset: string; issuer: string | null; amount: string };
  destination: {
    asset: string;
    issuer: string | null;
    estimated: string;
    minimum: string;
    slippageBps: number;
  };
  path: PathHop[];
}

export interface Swap {
  id: string;
  status: string;
  network: string;
  source: string;
  destination: string;
  sendAsset: string;
  sendAssetIssuer: string | null;
  sendAmount: string;
  feeAmount: string;
  feeBps: number;
  swapAmount: string;
  destAsset: string;
  destAssetIssuer: string | null;
  destEstimated: string;
  destMin: string;
  slippageBps: number;
  path: PathHop[];
  memo: string | null;
  xdr: string;
  uri: string | null;
  txHash: string | null;
  qr: string | null;
  createdAt: string;
  updatedAt: string;
  /** With the shared public key: the swap's record token, which names it as a route's paid leg. */
  publicToken?: string;
}

export interface SubmitResult {
  submitted: boolean;
  status: string;
  txHash: string | null;
  reason: string | null;
  resultCodes: unknown;
  swap: Swap;
}

export interface QuoteSwapInput {
  /** Omitted = Stellar. solana → Jupiter, monad → Kuru Flow (mainnet only). */
  chain?: 'stellar' | CrossChainTarget;
  amount: string;
  sourceAssetCode?: string;
  sourceAssetIssuer?: string;
  destAssetCode: string;
  destAssetIssuer?: string;
  slippageBps?: number;
}

export interface CreateSwapInput extends QuoteSwapInput {
  source: string;
  destination?: string;
  memo?: string;
}

import { parseShape, type Check } from '@/lib/apiShape';
import { ApiRequestError, apiError } from '@/lib/apiError';
import { PAGE_SIZE, RECORD_TOKEN_HEADER, RETRY_AFTER_CAP_S } from '@/constants/api';
import type { Usdt0Route } from '@/lib/usdt0';
import type { RampMarket, RampOrder, RampQuote, RampSession, RampTokenPage } from '@/lib/p2pRamp';
import type { RampSide } from '@/constants/ramp';
import type { PaymentRequest, PaymentRequestInput } from '@/lib/qrCharge';
import type { TransferAccountInput, TransferAccountWire } from '@/lib/transferAccount';
import {
  AuthorizePayoutShape,
  BankAccountListShape,
  BankAccountShape,
  LiquidityOpListShape,
  LiquidityOperationShape,
  LiquidityPoolListShape,
  LiquidityPoolShape,
  LiquidityPositionListShape,
  LiquiditySubmitResultShape,
  PayIntentShape,
  PaymentRequestShape,
  PayinListShape,
  PayinQuoteShape,
  PayinShape,
  PayoutListShape,
  PayoutQuoteShape,
  PayoutShape,
  RailsShape,
  RampMarketShape,
  RampQuoteShape,
  RampSessionListShape,
  RampSessionShape,
  RampTokenPageShape,
  ReceiverListShape,
  ReceiverShape,
  RegisteredWalletListShape,
  RegisteredWalletShape,
  SignMessageShape,
  SubmitResultShape,
  SwapListShape,
  SwapQuoteShape,
  SwapShape,
  TransferAccountShape,
  CrossChainAssetListShape,
  CrossChainQuoteShape,
  CrossChainSwapShape,
  CrossChainSwapListShape,
  CrossChainSwapStatusShape,
  Usdt0QuoteShape,
  Usdt0RoutesShape,
  Usdt0TransferShape,
  Usdt0TransferStatusShape,
  Usdt0SubmitResultShape,
  CctpQuoteShape,
  CctpTransferShape,
  CctpSubmitResultShape,
  CctpTransferStatusShape,
  RecoveryShareFiledShape,
  RecoveryShareListShape,
  ChainSwapShape,
  ChainSwapSubmitResultShape,
  TosShape,
  TrustlineTxShape,
  VirtualAccountListShape,
  VirtualAccountShape,
} from '@/lib/cosmospayShapes';
import { tNow } from '@/lib/i18n';
import { report, reportError } from '@/lib/telemetry';
import { EVENT, SLOW_REQUEST_MS, TRACE_HEADER, TRACE_PROP } from '@/constants/telemetry';
import {
  BackupUpdatedShape,
  SignInAuthorizationShape,
  SignInClaimShape,
  SignInCodeResultShape,
  SignInCodeSentShape,
  SignInFinishShape,
  SignInPollShape,
  SignInProvidersShape,
  WalletAddressesUpdatedShape,
} from '@/lib/signInShapes';
import {
  RecoveryAccountListShape,
  RecoveryEmailResultShape,
  RecoveryEmailStartedShape,
  RecoveryIdentityShape,
  RecoveryRegisteredShape,
  RecoverySetupShape,
  RecoverySignatureShape,
  Sep10ChallengeShape,
  Sep10TokenShape,
} from '@/lib/recoveryShapes';
import type { SignInMethod, SignInProvider } from '@/constants/signIn';
import {
  EasyRecoveryClaimShape,
  EasyRecoveryOfferedShape,
  EasyRecoverySessionShape,
  EasyRecoveryStatusShape,
  type EasyRecoveryStatus,
} from '@/lib/easyRecoveryShapes';

/** SEP-30's view of a protected account, as either server reports it. */
export interface RecoveryAccount {
  address: string;
  identities: { role: string; authenticated?: boolean }[];
  signers: { key: string; added_at: string }[];
}

/* ------------------------------ transport ------------------------------ */

interface Envelope {
  data?: unknown;
  code?: number;
  status?: string;
  message?: string;
}

/**
 * A gateway path with its ids removed, e.g. `/v1/kyc/receivers/:id/wallets`.
 *
 * What the activity feed groups on has to be the ROUTE, not the URL: with the id left
 * in, "which endpoint is failing" becomes one row per receiver and the answer is
 * invisible. It is also the privacy line — an id names one of the user's own records,
 * and a wallet with no Cosmos Pay account reports anonymously.
 *
 * The test is shape, not a route table: a table here would be a second copy of the
 * gateway's routes, kept in sync by hand, in a client that ships weeks behind it.
 */
function apiRoute(url: string): string {
  try {
    // A relative base for the same-origin dev case, where `url` has no origin at all.
    const { pathname } = new URL(url, 'http://wallet.local');
    return pathname
      .split('/')
      .map((seg) => (/^(?:[a-z]{2,5}_)?[A-Za-z0-9_-]{12,}$/.test(seg) ? ':id' : seg))
      .join('/');
  } catch {
    return 'unknown';
  }
}

/**
 * Report what a gateway call did, once the outcome is known.
 *
 * Failures at `error`, because a refused call is what the user meets as a screen that
 * will not load; a call that merely took too long is `warn` and a separate event, so
 * "it hangs" — which no error log can answer — has something behind it. A 2xx is not
 * reported at all: the point is the exceptions, and one row per successful read would
 * bury them and cost a request per screen.
 */
/**
 * File what one call did, under the trace id that call sent.
 *
 * `traceId` is what makes the event joinable to the gateway's own log line for the same
 * request. It is not an identity — a fresh random value per call — so unlike the fields in
 * ACCOUNT_PROPS it travels on the anonymous route too, which is the route where a failure
 * is hardest to chase and this is the only handle on it.
 */
function reportCall(url: string, startedAt: number, status: number, traceId: string, err?: unknown): void {
  const durationMs = Math.round(Date.now() - startedAt);
  const props = { route: apiRoute(url), status, durationMs, [TRACE_PROP]: traceId };
  if (err) {
    reportError(EVENT.apiError, err, props);
    return;
  }
  if (durationMs >= SLOW_REQUEST_MS) {
    report(EVENT.apiSlow, { level: 'warn', category: 'metric', durationMs, props });
  }
}

/**
 * POST JSON and parse the response. When `unwrap` is set, the dev-platform
 * envelope is unwrapped to `.data`. Throws a clear Error on a non-2xx response,
 * preferring the envelope's `.message`.
 *
 * `shape` is REQUIRED: it asserts, at runtime, the fields the caller is about to act
 * on. The `as T` below is what it always was — but now it is a cast over a value
 * whose load-bearing fields have actually been checked, instead of a bare promise to
 * the compiler. See lib/cosmospayShapes.ts.
 */
async function postJson<T>(
  url: string,
  body: unknown,
  headers: Record<string, string>,
  unwrap: boolean,
  shape: Check<unknown>,
  method: 'POST' | 'PUT' = 'POST',
): Promise<T> {
  const startedAt = Date.now();
  // Minted per CALL, not per operation: a retry is a different request and must not claim
  // to be the same one. See lib/trace.ts.
  const traceId = newTraceId();
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json', [TRACE_HEADER]: traceId, ...headers },
      body: JSON.stringify(body),
    });
  } catch (e) {
    // A transport failure, not an HTTP one: no status, and it is the shape an offline
    // wallet takes. Status 0 is how the feed tells the two apart.
    reportCall(url, startedAt, 0, traceId, e);
    throw e;
  }

  let json: unknown = null;
  try {
    json = await res.json();
  } catch {
    /* empty / non-JSON body */
  }

  if (!res.ok) {
    const err = apiError(url, res, json, RETRY_AFTER_CAP_S);
    reportCall(url, startedAt, res.status, traceId, err);
    throw err;
  }
  reportCall(url, startedAt, res.status, traceId);

  const payload =
    unwrap && json && typeof json === 'object' && 'data' in (json as Envelope) ? (json as Envelope).data : json;
  parseShape(url, shape, payload);
  return payload as T;
}

/* ---------------------------- wallet sign-in ----------------------------- */

/**
 * The wallet's own sign-in — `/v1/wallet/*` on the community server, through the gateway.
 * The protocol and why each step exists are in `lib/signIn.ts`; these are only the calls,
 * each with its contract. Each presents the SHARED public key (`signInHeaders`): these
 * routes exist for a wallet that has no key of its own yet, and APISIX admits nothing
 * without one.
 */

/** Who a sign-in proved. `email` is always one the provider or the inbox verified. */
export interface SignInIdentity {
  email: string;
  name: string | null;
  avatar: string | null;
  method: SignInMethod;
}

/** A backup the community server keeps for this account: the sealed seed and where it restores to. */
export interface StoredBackup {
  /** Absent from servers older than the per-wallet backups: `stellar`. */
  chain?: string;
  stellarAddress: string;
  box: string;
  updatedAt: string;
}

/** A finished sign-in. `sessionToken` is good for `finish` only, and only for a while. */
export interface SignInReady {
  status: 'ready';
  identity: SignInIdentity;
  account: 'existing' | 'new';
  backup: StoredBackup | null;
  /**
   * Every wallet the account keeps a backup of, newest first (`backup` is the first). Absent
   * from a server older than per-wallet backups, where `backup` is the only one.
   */
  backups?: StoredBackup[];
  sessionToken: string;
  expiresInSeconds: number;
  /**
   * Authentik's ID token — present only when the sign-in went through Authentik AND the
   * inbox was proven with a code after it. It is what the two recovery servers accept as
   * this person's identity, each checking it against Authentik's keys itself; see
   * `identityTokens` in `lib/recovery.ts`. Never written anywhere.
   */
  idToken?: string;
}

export type SignInClaim =
  | SignInReady
  | { status: 'verify_email'; claimToken: string; expiresInSeconds: number; email: string }
  | { status: 'pending' }
  | { status: 'failed'; error: string }
  | { status: 'expired' };

export type SignInCodeResult =
  | SignInReady
  | { status: 'invalid'; attemptsLeft: number }
  | { status: 'expired' }
  | { status: 'locked' };

export type SignInFinish =
  | { status: 'ready'; account: 'created' | 'linked'; organizationId: string; keys: { dev: string | null; prod: string | null } }
  | { status: 'backup_conflict'; stellarAddress: string };

/** `GET {walletApiBase}/auth/providers` — what this deployment can offer. */
export async function signInProviders(
  accessKey: string | null = null,
): Promise<{
  providers: string[];
  sources?: { id: string; name: string }[];
  email: boolean;
  mfaSettingsUrl?: string | null;
}> {
  return getPlatformJson(`${walletApiBase()}/auth/providers`, SignInProvidersShape, signInHeaders(accessKey));
}

/** `POST {walletApiBase}/auth/oauth/authorize`. */
export async function signInAuthorize(
  body: {
    provider: SignInProvider;
    /** One of the offer's `sources` — only ever sent to a server that listed it. */
    source?: string;
    codeChallenge: string;
    codeChallengeMethod: string;
    /** The web build's return page (`signInReturnUrl`), when the server lists it. */
    returnTo?: string;
  },
  accessKey: string | null = null,
): Promise<{ state: string; authorizationUrl: string; expiresAt: string }> {
  return postJson(`${walletApiBase()}/auth/oauth/authorize`, body, signInHeaders(accessKey), true, SignInAuthorizationShape);
}

/** `GET {walletApiBase}/auth/oauth/session/{state}` — a status, never an identity. */
export async function signInPoll(
  state: string,
  accessKey: string | null = null,
): Promise<{ status: string; error?: string; bound?: boolean }> {
  return getPlatformJson(
    `${walletApiBase()}/auth/oauth/session/${encodeURIComponent(state)}`,
    SignInPollShape,
    signInHeaders(accessKey),
  );
}

/**
 * `POST {walletApiBase}/auth/oauth/claim` — the verifier is the credential.
 *
 * `purpose: 'recovery'` routes the claim through an emailed code even for an email with no
 * account, and only then does the answer carry the ID token: a provider proves who
 * consented, not who opened the sign-in, and a recovery identity is worth a wallet.
 */
export async function signInClaim(
  body: { state: string; codeVerifier: string; purpose?: 'sign-in' | 'recovery'; binding?: string },
  accessKey: string | null = null,
): Promise<SignInClaim> {
  return postJson(`${walletApiBase()}/auth/oauth/claim`, body, signInHeaders(accessKey), true, SignInClaimShape);
}

/** `POST {walletApiBase}/auth/email/start`. */
export async function signInEmailStart(
  email: string,
  accessKey: string | null = null,
): Promise<{ claimToken: string; expiresInSeconds: number }> {
  return postJson(`${walletApiBase()}/auth/email/start`, { email }, signInHeaders(accessKey), true, SignInCodeSentShape);
}

/** `POST {walletApiBase}/auth/email/verify` — wrong codes are counted server-side. */
export async function signInEmailVerify(
  body: { claimToken: string; code: string },
  accessKey: string | null = null,
): Promise<SignInCodeResult> {
  return postJson(`${walletApiBase()}/auth/email/verify`, body, signInHeaders(accessKey), true, SignInCodeResultShape);
}

/**
 * The sign-in session token, in the header the community server reads it from.
 *
 * Not `Authorization`: through APISIX that header is the API key's, and the gateway strips
 * `Authorization` and `apikey` before proxying — a session token sent there never arrives and
 * `finish` / `recovery/setup` answer 401.
 */
const walletSession = (token: string): Record<string, string> => ({ 'X-Wallet-Session': token });

/** `POST {walletApiBase}/auth/finish` — the session token plus a signature by `stellarAddress`. */
export async function signInFinish(
  sessionToken: string,
  body: {
    stellarAddress: string;
    signedAt: string;
    signature: string;
    backup?: string;
    replaceBackup?: boolean;
    network?: LedgerName;
  },
  accessKey: string | null = null,
): Promise<SignInFinish> {
  return postJson(
    `${walletApiBase()}/auth/finish`,
    body,
    { ...walletSession(sessionToken), ...signInHeaders(accessKey) },
    true,
    SignInFinishShape,
  );
}

/* ----------------------------- easy recovery ----------------------------- */
/* The mailbox a wallet crosses devices through (src/lib/easyRecovery.ts). Every call carries
   the shared public key, like the sign-in: the new device has no account yet. */

const easyRecoveryBase = () => `${walletApiBase()}/easy-recovery/sessions`;

/** `POST …/easy-recovery/sessions` — the new device opens a session for its public key. */
export async function easyRecoveryOpen(
  receiverKey: string,
  accessKey: string | null = null,
): Promise<{ id: string; expiresAt: string }> {
  return postJson(easyRecoveryBase(), { receiverKey }, signInHeaders(accessKey), true, EasyRecoverySessionShape);
}

/** `GET …/easy-recovery/sessions/:id` — where the session is. Never its contents. */
export async function easyRecoveryStatus(
  sessionId: string,
  accessKey: string | null = null,
): Promise<{ status: EasyRecoveryStatus; expiresAt: string }> {
  return getPlatformJson(
    `${easyRecoveryBase()}/${encodeURIComponent(sessionId)}`,
    EasyRecoveryStatusShape,
    signInHeaders(accessKey),
  );
}

/** `POST …/easy-recovery/sessions/:id/offer` — the old device leaves the sealed wallet and its code. */
export async function easyRecoveryOffer(
  sessionId: string,
  body: { ciphertext: string; code: string },
  accessKey: string | null = null,
): Promise<void> {
  await postJson(
    `${easyRecoveryBase()}/${encodeURIComponent(sessionId)}/offer`,
    body,
    signInHeaders(accessKey),
    true,
    EasyRecoveryOfferedShape,
  );
}

/** `POST …/easy-recovery/sessions/:id/claim` — the code the person typed; the payload if it is right. */
export async function easyRecoveryClaim(
  sessionId: string,
  code: string,
  accessKey: string | null = null,
): Promise<string> {
  const res = await postJson<{ ciphertext: string }>(
    `${easyRecoveryBase()}/${encodeURIComponent(sessionId)}/claim`,
    { code },
    signInHeaders(accessKey),
    true,
    EasyRecoveryClaimShape,
  );
  return res.ciphertext;
}

/** `PUT {walletApiBase}/backup` — a signature by the backup's own address is the credential. */
export async function putBackup(
  body: {
    stellarAddress: string;
    box: string;
    signedAt: string;
    signature: string;
    network?: LedgerName;
  },
  accessKey: string | null = null,
): Promise<{ status: 'updated' }> {
  return postJson(`${walletApiBase()}/backup`, body, signInHeaders(accessKey), true, BackupUpdatedShape, 'PUT');
}

/** What `PUT {walletApiBase}/addresses` takes. See `lib/walletAddresses.ts`. */
export interface WalletAddressesBody {
  /** The sign-in address. */
  account: string;
  /** The sign-in chain, omitted on Stellar (as the backup call does). */
  chain?: string;
  signedAt: string;
  /** The account's key over the addresses challenge. */
  signature: string;
  /** Each address with ITS key's signature over the same challenge. */
  addresses: { chain: string; address: string; signature: string }[];
}

/**
 * `PUT {walletApiBase}/addresses` — the wallet's address on every chain the server counts.
 * Same gateway, headers and realm as `putBackup`: the signatures are the credential.
 */
export async function putWalletAddresses(body: WalletAddressesBody, accessKey: string | null = null): Promise<unknown> {
  return postJson(`${walletApiBase()}/addresses`, body, signInHeaders(accessKey), true, WalletAddressesUpdatedShape, 'PUT');
}

/* ------------------- account recovery (SEP-10 + SEP-30) ------------------ */

/*
 * These take their base URL as an argument, unlike every call above it: there are two
 * recovery servers and the whole design rests on them being separate deployments, so
 * "which server" is a parameter here rather than a module-level getter. `lib/recovery.ts`
 * is what decides which; nothing in this file knows there are two.
 *
 * `base` is the SEP-30 BASE URL — the thing the spec's paths hang off, so `${base}/accounts`
 * is `GET /accounts` — and it is always the one the server's own stellar.toml publishes
 * (`[[RECOVERY_SERVERS]] ENDPOINT`). Building a prefix in here, as this file used to, was
 * the single thing that made the wallet unable to talk to any recovery server but ours.
 *
 * SEP-10 is passed its endpoint whole, for the same reason: `WEB_AUTH_ENDPOINT` is a URL a
 * server publishes, not a path a client assembles.
 *
 * The token is the caller's to hold: a SEP-10 one proves the account's key, an identity one
 * proves an inbox THAT server checked. They are not interchangeable and the server decides
 * which each route accepts — see the community server's recovery-core module (a separate
 * repository, so named rather than linked).
 */

const bearer = (token: string): Record<string, string> => ({ Authorization: `Bearer ${token}` });

/**
 * A challenge to prove control of `account`. Never signed before `lib/sep10.ts` reads it.
 *
 * `endpoint` is the server's published `WEB_AUTH_ENDPOINT`, whole.
 */
export async function sep10Challenge(endpoint: string, account: string): Promise<{ transaction: string; network_passphrase: string }> {
  return getPlatformJson(withQuery(endpoint, { account }), Sep10ChallengeShape);
}

/** Exchange a signed challenge for this server's token. */
export async function sep10Token(endpoint: string, transaction: string): Promise<{ token: string }> {
  return postJson(endpoint, { transaction }, {}, true, Sep10TokenShape);
}

/**
 * Trade Authentik's ID token for THIS server's identity token.
 *
 * The server verifies the ID token against Authentik's published keys itself, and takes
 * each one once — so the same login proves the inbox to both servers independently, and a
 * token copied out of a log afterwards buys nothing. Neither server shares a secret with
 * the sign-in or with each other.
 */
export async function recoveryIdentityFromIdToken(
  base: string,
  idToken: string,
): Promise<{ token: string; expires_in: number }> {
  return postJson(`${base}/identity`, { id_token: idToken }, {}, false, RecoveryIdentityShape);
}

/**
 * Ask ONE server to email its own code. The answer is the same whether or not the inbox
 * recovers anything there — so it says nothing about which accounts exist.
 */
export async function recoveryEmailStart(
  base: string,
  email: string,
): Promise<{ claim_token: string; expires_in: number }> {
  return postJson(`${base}/identity/email/start`, { email }, {}, false, RecoveryEmailStartedShape);
}

export type RecoveryEmailResult =
  | { status: 'ready'; token: string; expires_in: number }
  | { status: 'invalid'; attempts_left: number }
  | { status: 'expired' }
  | { status: 'locked' };

/** Answer that server's code. Wrong answers are counted on its side. */
export async function recoveryEmailVerify(base: string, claimToken: string, code: string): Promise<RecoveryEmailResult> {
  return postJson(
    `${base}/identity/email/verify`,
    { claim_token: claimToken, code },
    {},
    false,
    RecoveryEmailResultShape,
  );
}

/** Register (or re-register) an account, and learn the signer this server holds for it. */
export async function recoveryRegister(
  base: string,
  token: string,
  address: string,
  identities: { role: string; auth_methods: { type: string; value: string }[] }[],
): Promise<RecoveryAccount> {
  return postJson(
    `${base}/accounts/${encodeURIComponent(address)}`,
    { identities },
    bearer(token),
    true,
    RecoveryRegisteredShape,
  );
}

/**
 * Change WHICH identities may recover this account, on a server that already holds it.
 *
 * SEP-30's `PUT /accounts/<address>`, and it exists because the alternative does not
 * work: the registered identity is invisible from outside — a `GET` reports each
 * identity's role and whether the caller is authenticated as it, never the address it
 * was registered with — so an email that drifts out of step with the account's own
 * cannot be detected, only overwritten. Deregistering and registering again would do it
 * at the cost of the signer, and the signer is on the ledger.
 *
 * It replaces the identity list outright, as the spec says: what is sent is the whole of
 * who may recover, never an addition to it.
 */
export async function recoveryUpdateIdentities(
  base: string,
  token: string,
  address: string,
  identities: { role: string; auth_methods: { type: string; value: string }[] }[],
): Promise<RecoveryAccount> {
  return postJson(
    `${base}/accounts/${encodeURIComponent(address)}`,
    { identities },
    bearer(token),
    true,
    RecoveryRegisteredShape,
    'PUT',
  );
}

/**
 * File THIS server's half of a backup's recovery key (`lib/backupRecovery.ts`). The
 * account's SEP-10 token is the credential; `email` is who may take the half back. A Cosmos
 * extension beside SEP-30, under its base: `${base}/shares/<address>`.
 */
export async function recoveryShareFile(base: string, token: string, address: string, share: string, email: string): Promise<void> {
  await postJson(
    `${base}/shares/${encodeURIComponent(address)}`,
    { share, email },
    bearer(token),
    false,
    RecoveryShareFiledShape,
    'PUT',
  );
}

/** One page of THIS server's halves for the inbox its identity token proves. */
export async function recoveryShares(
  base: string,
  token: string,
  after?: string,
): Promise<{ shares: { address: string; share: string }[] }> {
  return getPlatformJson(withQuery(`${base}/shares`, { after }), RecoveryShareListShape, bearer(token));
}

/** One protected account as THIS server describes it, or null when it does not know it. */
export async function recoveryAccount(base: string, token: string, address: string): Promise<RecoveryAccount | null> {
  try {
    return await getPlatformJson<RecoveryAccount>(
      `${base}/accounts/${encodeURIComponent(address)}`,
      RecoveryRegisteredShape,
      bearer(token),
    );
  } catch (e) {
    // 404 is an answer, not a failure: this server does not act for that account.
    if (e instanceof ApiRequestError && e.status === 404) return null;
    throw e;
  }
}

/**
 * Tell this server to stop answering for the account. The signer stays on chain until the
 * account removes it, which only the account can do.
 *
 * A 404 is success: nothing to forget is the state this asks for. Any other failure throws,
 * because a server that still holds the identity is a fact the caller should know.
 */
export async function recoveryForget(base: string, token: string, address: string): Promise<void> {
  const url = `${base}/accounts/${encodeURIComponent(address)}`;
  const res = await fetch(url, { method: 'DELETE', headers: { ...bearer(token), [TRACE_HEADER]: newTraceId() } });
  if (res.ok || res.status === 404) return;
  let json: unknown = null;
  try {
    json = await res.json();
  } catch {
    /* empty / non-JSON body */
  }
  throw apiError(url, res, json, RETRY_AFTER_CAP_S);
}

/**
 * One PAGE of the accounts this caller may recover — the listing someone with no device
 * needs.
 *
 * `after` is SEP-30's cursor: the last address of the previous page. The caller walks it
 * (`recoverableAccounts` in `lib/recovery.ts`) rather than this function, because the
 * walk has to stop on the same terms for both servers and only the caller holds both.
 */
export async function recoveryAccounts(base: string, token: string, after?: string): Promise<{ accounts: RecoveryAccount[] }> {
  return getPlatformJson(withQuery(`${base}/accounts`, { after }), RecoveryAccountListShape, bearer(token));
}

/** Ask this server to co-sign. The answer is a SIGNATURE; the wallet assembles the rest. */
export async function recoverySign(
  base: string,
  token: string,
  address: string,
  signer: string,
  transaction: string,
): Promise<{ signature: string; network_passphrase: string }> {
  return postJson(
    `${base}/accounts/${encodeURIComponent(address)}/sign/${encodeURIComponent(signer)}`,
    { transaction },
    bearer(token),
    true,
    RecoverySignatureShape,
  );
}

/**
 * Ask the operator to build the setup transaction and pay the signers' reserve.
 *
 * This one goes to the MAIN community server (the sign-in's), not to a recovery server:
 * sponsoring is the operator's money, and the two recovery servers are the hosts that must
 * not also be able to spend it. The envelope comes back signed by the sponsor and unsigned
 * by the account — the wallet's guard reads it before the key goes anywhere near it.
 */
export async function recoverySetupSponsored(
  sessionToken: string,
  // `stellarAddress`, not `account`: the field name is the server's, and the two repos
  // only find a rename like that at runtime.
  // `network` picks the ledger the operator builds and sponsors on; none is its default.
  body: { stellarAddress: string; signers: [string, string]; signedAt: string; signature: string; network?: LedgerName },
  accessKey: string | null,
): Promise<{ transaction: string; sponsor: string; network_passphrase: string }> {
  return postJson(
    `${walletApiBase()}/recovery/setup`,
    body,
    { ...walletSession(sessionToken), ...signInHeaders(accessKey) },
    true,
    RecoverySetupShape,
  );
}

/**
 * GET a dev-platform route with no key, unwrapping its envelope.
 *
 * Separate from `getJson` because that one takes an API key and this whole flow exists
 * for a wallet that does not have one; separate from `postJson` only in method.
 */
async function getPlatformJson<T>(url: string, shape: Check<unknown>, headers: Record<string, string> = {}): Promise<T> {
  const res = await fetch(url, { headers: { [TRACE_HEADER]: newTraceId(), ...headers } });

  let json: unknown = null;
  try {
    json = await res.json();
  } catch {
    /* empty / non-JSON body */
  }

  if (!res.ok) throw apiError(url, res, json, RETRY_AFTER_CAP_S);

  const payload = json && typeof json === 'object' && 'data' in (json as Envelope) ? (json as Envelope).data : json;
  parseShape(url, shape, payload);
  return payload as T;
}

function authHeaders(apiKey: string): Record<string, string> {
  return { Authorization: `Bearer ${apiKey}` };
}

/**
 * What a sign-in call presents.
 *
 * On the platform these routes take no credential at all. Behind the gateway
 * they sit past APISIX key-auth, so they need one — and the one a wallet has
 * before it has an account is the SHARED public key, which is exactly what those
 * routes are marked to admit.
 *
 * It goes in `apikey`, not `Authorization`, because `finish` already spends
 * `Authorization` on the sign-in's session token and one header cannot carry
 * both. APISIX accepts either, which is the only reason this works at all.
 *
 * Nothing is presented on the platform path: a header it does not read can only
 * ever confuse a log.
 */
function signInHeaders(accessKey: string | null): Record<string, string> {
  return accessKey ? { apikey: accessKey } : {};
}

/** Quote a swap. The commission is enforced server-side by the org's plan. */
export async function quoteSwap(apiKey: string, input: QuoteSwapInput): Promise<SwapQuote> {
  return postJson<SwapQuote>(
    `${gatewayApi()}/v1/swaps/quote`,
    input,
    authHeaders(apiKey),
    false,
    SwapQuoteShape,
  );
}

/** Create a swap. The returned Swap carries the unsigned `xdr` to sign locally. */
export async function createSwap(apiKey: string, input: CreateSwapInput): Promise<Swap> {
  return postJson<Swap>(`${gatewayApi()}/v1/swaps`, input, authHeaders(apiKey), false, SwapShape);
}

/* ------------------------- cross-chain swaps ---------------------------- */
/*
 * Stellar ⇄ Solana ⇄ Monad, settled by NEAR Intents behind the gateway. The wallet pays
 * a deposit address from its account on the origin chain — a payment it builds and
 * signs itself — and NEAR Intents pays the output to the wallet's own address on the
 * destination chain (all three derive from the same recovery phrase). Mainnet only —
 * the gateway refuses a testnet key.
 */

/** The chains besides Stellar the gateway swaps ON: a Jupiter (Solana) or Kuru (Monad) swap. */
export type CrossChainTarget = 'solana' | 'monad';
/** Any end of a cross-chain swap: every network NEAR Intents settles (`constants/networks.ts`). */
export type CrossChainNetwork = NetworkId;

export interface CrossChainAsset {
  chain: CrossChainNetwork;
  symbol: string;
  assetId: string;
  decimals: number;
  /** SPL mint / ERC-20 / Stellar issuer; null for the native coin. */
  contract: string | null;
  /** NEAR Intents' own USD price, when it has one: the fallback for a token no feed prices. */
  priceUsd?: number | null;
}

export interface CrossChainQuote {
  fee: { amount: string; bps: number; asset: string };
  destination: { amount: string; minimum: string; asset: string };
  timeEstimateSeconds: number;
}

export interface CrossChainSwapInput {
  originChain: CrossChainNetwork;
  originAsset: string;
  destinationChain: CrossChainNetwork;
  destinationAsset: string;
  amount: string;
  recipient: string;
  refundTo: string;
  slippageBps?: number;
}

export interface CrossChainSwap {
  id: string;
  status: string;
  originChain: string;
  destinationChain: string;
  amountIn: string;
  amountOutEstimated: string;
  depositAddress: string;
  /** Required on Stellar: attach it as a MEMO_TEXT. */
  depositMemo: string | null;
  recipient: string;
  refundTo: string;
  timeEstimateSeconds: number;
  /** With the shared public key: the swap's record token. */
  publicToken?: string;
}

/**
 * The earlier leg of a chained route (Cosmos Starlane), the one that paid Cosmos's commission.
 * A later leg created with it charges none: the gateway checks it really continues that leg (same
 * account, asset and amount, or the deposit address the bridge pays) and refuses it otherwise,
 * never charging instead. On the shared public key it is named with its `publicToken`.
 */
export interface RouteAfter {
  kind: 'swap' | 'cross-chain-swap';
  id: string;
  recordToken?: string;
}

/** The leg `routeAfter` names, from what its create answered. */
export function routeAfter(kind: RouteAfter['kind'], leg: { id: string; publicToken?: string }): RouteAfter {
  return leg.publicToken ? { kind, id: leg.id, recordToken: leg.publicToken } : { kind, id: leg.id };
}

/** What NEAR Intents can swap, on every chain. */
export async function listCrossChainAssets(apiKey: string): Promise<CrossChainAsset[]> {
  const res = await getJson<{ data: CrossChainAsset[] }>(
    `${gatewayApi()}/v1/cross-chain-swaps/assets`,
    apiKey,
    CrossChainAssetListShape,
  );
  return res.data;
}

/**
 * `routeLeg`: price it as a later leg of a chained route, whose commission an earlier leg pays (no
 * commission). Only a price: the create charges none only with `routeAfter`.
 */
export async function quoteCrossChainSwap(apiKey: string, input: CrossChainSwapInput & { routeLeg?: boolean }): Promise<CrossChainQuote> {
  return postJson<CrossChainQuote>(
    `${gatewayApi()}/v1/cross-chain-swaps/quote`,
    input,
    authHeaders(apiKey),
    false,
    CrossChainQuoteShape,
  );
}

/** Open the swap: the answer carries the deposit address (and memo) to pay. */
export async function createCrossChainSwap(apiKey: string, input: CrossChainSwapInput & { routeAfter?: RouteAfter }): Promise<CrossChainSwap> {
  return postJson<CrossChainSwap>(
    `${gatewayApi()}/v1/cross-chain-swaps`,
    input,
    authHeaders(apiKey),
    false,
    CrossChainSwapShape,
  );
}

/**
 * Point NEAR Intents at the payment that funded the swap (optional; it speeds it up). A swap made
 * with the shared public key carries its `publicToken`: the server will require it there.
 */
export async function reportCrossChainDeposit(apiKey: string, id: string, txHash: string, recordToken?: string | null): Promise<CrossChainSwap> {
  return postJson<CrossChainSwap>(
    `${gatewayApi()}/v1/cross-chain-swaps/${encodeURIComponent(id)}/deposit`,
    { txHash },
    { ...authHeaders(apiKey), ...recordHeaders(recordToken) },
    false,
    CrossChainSwapShape,
  );
}

/**
 * The account's cross-chain swaps, newest first, with where each one stands. The account's own
 * key only: the gateway refuses the list to the shared public key.
 */
export async function listCrossChainSwaps(apiKey: string, take: number): Promise<{ data: CrossChainSwapRecord[] }> {
  return getJson<{ data: CrossChainSwapRecord[] }>(withQuery(`${gatewayApi()}/v1/cross-chain-swaps`, { take }), apiKey, CrossChainSwapListShape);
}

/**
 * A cross-chain swap's status as the gateway's observer last saw it: how the wallet learns that
 * a swap on its way arrived, went back or failed (lib/pendingSwaps.ts). With the shared public
 * key only the swap's own `publicToken` reads it; anything else is 404.
 */
export async function getCrossChainSwapStatus(apiKey: string, id: string, recordToken?: string | null): Promise<{ id: string; status: string }> {
  return getJson<{ id: string; status: string }>(
    `${gatewayApi()}/v1/cross-chain-swaps/${encodeURIComponent(id)}`,
    apiKey,
    CrossChainSwapStatusShape,
    recordHeaders(recordToken),
  );
}

/* ------------------------------ USDT0 bridge ----------------------------- */
/*
 * USDT0 out of Stellar through the bridge's OFT (lib/usdt0.ts): 1:1 to the networks the routes
 * list, the bridge's fee paid in XLM. The gateway builds one Soroban transaction for the holder,
 * the wallet checks it (the `usdt0` intent in lib/txGuard.ts), signs it and hands it back.
 * Mainnet only: USDT0 does not exist on testnet.
 */

export interface Usdt0Routes {
  available: boolean;
  routes: Usdt0Route[];
}

export interface Usdt0Quote {
  to: string;
  eid: number;
  receives: 'USDT' | 'USDT0';
  amount: string;
  /** The plan's commission rate and amount, in USDT0, taken out of `amount`. */
  feeBps: number;
  feeAmount: string;
  amountSent: string;
  /** What arrives: also the on-chain floor of the transaction. */
  amountReceived: string;
  /** Decimals past the bridge's sixth: they stay in the account. */
  dust?: string;
  /** The bridge's fee in XLM, and the ceiling the transaction may offer for it. */
  nativeFee: string;
  nativeFeeLimit: string;
}

export interface Usdt0TransferInput {
  source: string;
  to: string;
  recipient: string;
  amount: string;
  idempotencyKey?: string;
  /** The leg that paid the route's commission: this transfer then charges none. */
  routeAfter?: RouteAfter;
}

export interface Usdt0Transfer {
  id: string;
  status: string;
  to: string;
  recipient: string;
  amountSent: string;
  amountReceived: string;
  xdr: string;
  txHash?: string | null;
  scanUrl?: string | null;
  failureReason?: string | null;
  /** Only on the shared public key: the record's token, which its submit must carry. */
  publicToken?: string;
}

/** Where USDT0 can go from Stellar. */
export async function listUsdt0Routes(apiKey: string): Promise<Usdt0Routes> {
  return getJson<Usdt0Routes>(`${gatewayApi()}/v1/usdt0/routes`, apiKey, Usdt0RoutesShape);
}

/** Price a transfer: what arrives, the commission and the bridge's XLM fee. */
export async function quoteUsdt0(apiKey: string, input: { to: string; amount: string; source?: string; routeLeg?: boolean }): Promise<Usdt0Quote> {
  return postJson<Usdt0Quote>(`${gatewayApi()}/v1/usdt0/quote`, input, authHeaders(apiKey), false, Usdt0QuoteShape);
}

/** Build the transfer: the unsigned transaction the holder signs. */
export async function createUsdt0Transfer(apiKey: string, input: Usdt0TransferInput): Promise<Usdt0Transfer> {
  return postJson<Usdt0Transfer>(`${gatewayApi()}/v1/usdt0/transfers`, input, authHeaders(apiKey), false, Usdt0TransferShape);
}

/**
 * What the submit answers: whether the transaction is on the ledger (`submitted`), its status and
 * hash, the reason when it is not, and the transfer as it now stands. Not the transfer itself —
 * reading it as one is what turned a transfer that went through into an error on screen.
 */
export interface Usdt0SubmitResult {
  submitted: boolean;
  status: string;
  txHash?: string;
  reason?: string;
  transfer: Usdt0Transfer;
}

/**
 * A USDT0 transfer's status, refreshed by the gateway from the ledger and the bridge's explorer
 * (DELIVERED once credited on the destination). Same record-token rule as the swap's.
 */
export async function getUsdt0TransferStatus(apiKey: string, id: string, recordToken?: string | null): Promise<{ id: string; status: string }> {
  return getJson<{ id: string; status: string }>(
    `${gatewayApi()}/v1/usdt0/transfers/${encodeURIComponent(id)}`,
    apiKey,
    Usdt0TransferStatusShape,
    recordHeaders(recordToken),
  );
}

/** Hand back the signed transaction; the gateway relays it and waits for the ledger. */
export async function submitUsdt0Transfer(apiKey: string, id: string, signedXdr: string, recordToken?: string): Promise<Usdt0SubmitResult> {
  return postJson<Usdt0SubmitResult>(
    `${gatewayApi()}/v1/usdt0/transfers/${encodeURIComponent(id)}/submit`,
    { signedXdr },
    { ...authHeaders(apiKey), ...(recordToken ? { [RECORD_TOKEN_HEADER]: recordToken } : {}) },
    false,
    Usdt0SubmitResultShape,
  );
}

/* ------------------------------ USDC bridge ------------------------------ */
/*
 * Stellar's USDC to USDC on another network through Circle's cross-chain transfer protocol
 * (lib/cctp.ts): burned on Stellar, minted on the destination by Circle's forwarding service, its
 * fee taken out of what is minted. The gateway builds one Soroban transaction for the holder, the
 * wallet checks it (the `cctp` intent in lib/txGuard.ts), signs it and hands it back. Mainnet only.
 */

export interface CctpQuote {
  to: string;
  /** The destination's domain in the protocol: what the transaction names it by. */
  domain: number;
  /** What the person pays in total, commission included. */
  amount: string;
  /** The plan's commission rate and amount, in USDC, taken out of `amount`. */
  feeBps: number;
  feeAmount: string;
  /** What is burned: `amount` less the commission, cut to the protocol's six decimals. */
  amountBurned: string;
  /** Decimals past the sixth: they stay in the account. */
  dust?: string;
  /** Circle's fee ceiling (the mint on the destination and the protocol's fee), out of the burn. */
  maxFee: string;
  /** What arrives at worst: the burn less `maxFee`. */
  amountReceived: string;
  finality?: string;
  minFinalityThreshold: number;
  /** Solana only: the forwarder also opens the owner's USDC token account (its cost is in `maxFee`). */
  recipientSetup: boolean;
  timeEstimateSeconds: number;
}

export interface CctpTransferInput {
  source: string;
  to: string;
  recipient: string;
  amount: string;
  /** The fee ceiling the person saw: the gateway refuses to build above it. */
  maxFee?: string;
  /** The swap that paid the route's commission: this transfer then charges none. */
  routeAfter?: RouteAfter;
}

export interface CctpTransfer extends CctpQuote {
  source?: string;
  recipient?: string;
  feeWallet?: string | null;
  xdr: string;
  txHash: string;
  /** What the submit must carry: the gateway relays only the transactions it built for this caller. */
  submitToken: string;
  expirationLedger?: number;
  expiresAt?: string;
}

export interface CctpSubmitResult {
  hash: string;
  status: string;
  ledger: number | null;
  error: string | null;
}

export type CctpPhase = 'pending' | 'attesting' | 'forwarding' | 'complete' | 'failed';

export interface CctpTransferStatus {
  hash: string;
  status: CctpPhase | string;
  forwardTxHash: string | null;
  destinationTxHash: string | null;
  delayReason?: string | null;
  amountReceived: string | null;
}

/** Price a transfer: the commission, Circle's fee ceiling and what arrives at worst. */
export async function quoteCctp(apiKey: string, input: { to: string; amount: string; recipient?: string; routeLeg?: boolean }): Promise<CctpQuote> {
  return postJson<CctpQuote>(`${gatewayApi()}/v1/cctp/quote`, input, authHeaders(apiKey), false, CctpQuoteShape);
}

/** Build the transfer: the unsigned transaction the holder signs. */
export async function createCctpTransfer(apiKey: string, input: CctpTransferInput): Promise<CctpTransfer> {
  return postJson<CctpTransfer>(`${gatewayApi()}/v1/cctp/transfers`, input, authHeaders(apiKey), false, CctpTransferShape);
}

/**
 * Hand back the signed transaction with the transfer's `submitToken`; the gateway relays it and
 * waits for the ledger. `PENDING` means it is in the network but not yet final when the gateway
 * stopped waiting; `FAILED` / `ERROR` that it did not go through.
 */
export async function submitCctpTransfer(apiKey: string, signedXdr: string, submitToken: string): Promise<CctpSubmitResult> {
  return postJson<CctpSubmitResult>(
    `${gatewayApi()}/v1/cctp/transfers/submit`,
    { xdr: signedXdr, submitToken },
    authHeaders(apiKey),
    false,
    CctpSubmitResultShape,
  );
}

/** Where a burned transfer stands: attested, minting on the destination, or arrived. */
export async function getCctpTransfer(apiKey: string, hash: string): Promise<CctpTransferStatus> {
  return getJson<CctpTransferStatus>(`${gatewayApi()}/v1/cctp/transfers/${encodeURIComponent(hash)}`, apiKey, CctpTransferStatusShape);
}

/* ------------------------- Solana / Monad swaps -------------------------- */

/**
 * A Jupiter (Solana) or Kuru Flow (Monad) swap. `transaction` is what gets signed —
 * Solana: `{ encoding: 'base64', data }`, the unsigned wire bytes; Monad: the router
 * call `{ to, data, value, chainId }`. `approval`, on Monad only, is the exact ERC-20
 * approve to send first. `lib/chainSwap.ts` checks both before any signature exists.
 */
export interface ChainSwap {
  id: string;
  chain: CrossChainTarget;
  status: string;
  source: string;
  sendAsset: string;
  sendAmount: string;
  destAsset: string;
  destEstimated: string;
  destMin: string;
  transaction: { encoding?: string; data: string; to?: string; value?: string; chainId?: number };
  approval: { to: string; data: string; value: string; chainId: number } | null;
  txHash: string | null;
}

export interface ChainSwapSubmitResult {
  submitted: boolean;
  status: string;
  txHash: string;
  swap: ChainSwap;
}

/** Build a Solana / Monad swap for `source` (the output always comes back to it). */
export async function createChainSwap(
  apiKey: string,
  input: QuoteSwapInput & { chain: CrossChainTarget; source: string },
): Promise<ChainSwap> {
  return postJson<ChainSwap>(`${gatewayApi()}/v1/swaps`, input, authHeaders(apiKey), false, ChainSwapShape);
}

/** Hand back the signed swap: base64 wire bytes (Solana) or the raw 0x transaction (Monad). */
export async function submitChainSwap(apiKey: string, id: string, signedTransaction: string): Promise<ChainSwapSubmitResult> {
  return postJson<ChainSwapSubmitResult>(
    `${gatewayApi()}/v1/swaps/${encodeURIComponent(id)}/submit`,
    { signedTransaction },
    authHeaders(apiKey),
    false,
    ChainSwapSubmitResultShape,
  );
}

/** Submit a locally signed XDR for an existing swap. */
export async function submitSwap(
  apiKey: string,
  id: string,
  signedXdr: string,
): Promise<SubmitResult> {
  return postJson<SubmitResult>(
    `${gatewayApi()}/v1/swaps/${encodeURIComponent(id)}/submit`,
    { signedXdr },
    authHeaders(apiKey),
    false,
    SubmitResultShape,
  );
}

/* --------------------------- liquidity pools --------------------------- */
/*
 * Stellar AMM liquidity pools — the non-custodial twin of swaps. The gateway
 * prices a deposit/withdraw against the pool's on-chain reserves and returns an
 * unsigned XDR; the wallet signs it locally (signXdr) and hands it back via
 * submitLiquidity, which relays it to Horizon (hash-verified). Funds never pass
 * through Cosmos Pay. The plan commission is enforced server-side (the org's
 * plan), never a request field — same as swaps. Endpoints: `/v1/liquidity-pools`.
 */

/** One side of a pool (or a holder's stake): an asset and its amount. */
export interface LiquidityReserve {
  asset: string; // asset code, or "native"
  issuer: string | null;
  amount: string;
}

/** An on-chain liquidity pool (proxied from Horizon; nothing persisted). */
export interface LiquidityPool {
  id: string;
  network: string;
  feeBp: number; // pool fee in basis points (30 = 0.3%)
  totalTrustlines: string;
  totalShares: string;
  reserves: LiquidityReserve[];
}

export interface LiquidityPoolList {
  data: LiquidityPool[];
  cursor: string | null;
}

/** An account's stake in one pool, with its proportionally redeemable amounts. */
export interface LiquidityPosition {
  poolId: string;
  shares: string;
  totalShares: string;
  shareOfPoolBps: number; // 112 = 1.12%
  reserves: LiquidityReserve[];
  redeemable: LiquidityReserve[]; // what the shares redeem to (pre-slippage)
}

export interface LiquidityPositionList {
  account: string;
  network: string;
  data: LiquidityPosition[];
}

/** A persisted liquidity pool operation (deposit/withdraw) + its derived QR. */
export interface LiquidityOperation {
  id: string;
  kind: 'DEPOSIT' | 'WITHDRAW';
  status: string;
  network: string;
  source: string;
  poolId: string;
  assetA: string;
  assetAIssuer: string | null;
  assetB: string;
  assetBIssuer: string | null;
  amountA: string; // deposit: maxAmountA cap · withdraw: min received of A
  amountB: string;
  shares: string | null; // shares burned (withdraw only)
  minPrice: string | null;
  maxPrice: string | null;
  slippageBps: number;
  feeBps: number;
  feeAmountA: string;
  feeAmountB: string;
  feeWallet: string | null;
  commissionMemo: string | null;
  xdr: string; // unsigned envelope to sign locally
  uri: string;
  txHash: string;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface LiquiditySubmitResult {
  submitted: boolean;
  status: string;
  txHash?: string;
  reason?: string;
  resultCodes?: string[];
  operation: LiquidityOperation;
}

/** Query for browsing pools. Any filter is optional; omit for the newest pools. */
export interface ListPoolsInput {
  assetACode?: string;
  assetAIssuer?: string;
  assetBCode?: string;
  assetBIssuer?: string;
  account?: string;
  cursor?: string;
  limit?: number;
}

export interface DepositLiquidityInput {
  source: string;
  assetACode?: string;
  assetAIssuer?: string;
  assetBCode?: string;
  assetBIssuer?: string;
  maxAmountA: string;
  maxAmountB?: string; // derived from the pool ratio when omitted (funded pools)
  slippageBps?: number;
  memo?: string;
}

export interface WithdrawLiquidityInput {
  source: string;
  poolId: string;
  shares: string;
  slippageBps?: number;
  memo?: string;
}

/** Append the defined entries of `params` to a URL's query string. */
function withQuery(url: string, params: Record<string, string | number | undefined>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') qs.append(k, String(v));
  }
  const s = qs.toString();
  return s ? `${url}?${s}` : url;
}

/** Browse on-chain liquidity pools (Horizon proxy). */
export async function listLiquidityPools(apiKey: string, input: ListPoolsInput = {}): Promise<LiquidityPoolList> {
  return getJson<LiquidityPoolList>(withQuery(`${gatewayApi()}/v1/liquidity-pools`, { ...input }), apiKey, LiquidityPoolListShape);
}

/** Get a single liquidity pool by its 64-char hex id. */
export async function getLiquidityPool(apiKey: string, poolId: string): Promise<LiquidityPool> {
  return getJson<LiquidityPool>(`${gatewayApi()}/v1/liquidity-pools/${encodeURIComponent(poolId)}`, apiKey, LiquidityPoolShape);
}

/** An account's pool share positions with redeemable amounts. */
export async function liquidityPositions(apiKey: string, account: string): Promise<LiquidityPositionList> {
  return getJson<LiquidityPositionList>(withQuery(`${gatewayApi()}/v1/liquidity-pools/positions`, { account }), apiKey, LiquidityPositionListShape);
}

/** Build a pool deposit. The returned operation carries the unsigned `xdr` to sign. */
export async function depositLiquidity(apiKey: string, input: DepositLiquidityInput): Promise<LiquidityOperation> {
  return postJson<LiquidityOperation>(`${gatewayApi()}/v1/liquidity-pools/deposit`, input, authHeaders(apiKey), false, LiquidityOperationShape);
}

/** Build a pool withdrawal (burn shares). Returns the unsigned `xdr` to sign. */
export async function withdrawLiquidity(apiKey: string, input: WithdrawLiquidityInput): Promise<LiquidityOperation> {
  return postJson<LiquidityOperation>(`${gatewayApi()}/v1/liquidity-pools/withdraw`, input, authHeaders(apiKey), false, LiquidityOperationShape);
}

/** Submit a locally signed XDR for an existing liquidity operation. */
export async function submitLiquidity(apiKey: string, id: string, signedXdr: string): Promise<LiquiditySubmitResult> {
  return postJson<LiquiditySubmitResult>(
    `${gatewayApi()}/v1/liquidity-pools/operations/${encodeURIComponent(id)}/submit`,
    { signedXdr },
    authHeaders(apiKey),
    false,
    LiquiditySubmitResultShape,
  );
}

/* ----------------------------- pay links ------------------------------- */

export interface PayLinkInput {
  destination: string;
  amount?: string;
  assetCode?: string;
  assetIssuer?: string;
  memo?: string;
  msg?: string;
}

/** A CosmosPay "pay" intent: a shareable SEP-7 pay URI + QR so anyone can pay you. */
export interface PayIntent {
  id: string;
  status: string;
  network: string;
  destination: string;
  amount: string | null;
  asset: string;
  assetIssuer: string | null;
  memo: string;
  msg: string | null;
  uri: string; // web+stellar:pay?...
  qr: string; // PNG data URL
}

/**
 * Create a shareable pay link (SEP-7 `pay` intent). The server tracks it (status/memo) so
 * the payment reconciles, and returns the URI + QR to hand to a friend. Needs `payments:write`.
 */
export async function createPayLink(apiKey: string, input: PayLinkInput): Promise<PayIntent> {
  return postJson<PayIntent>(`${gatewayApi()}/v1/payment-intents/pay`, input, authHeaders(apiKey), false, PayIntentShape);
}

/* --------------------------- fiat (BlindPay) --------------------------- */
/*
 * Fiat on/off-ramp via BlindPay. Flow: create a KYC `receiver` (kept as the wallet's
 * default) → accept ToS + register the Stellar wallet → then onramp (fiat→crypto) and
 * offramp (crypto→fiat, needs a bank account). All endpoints need the matching scope
 * (kyc / onramp / offramp), which the wallet keys now carry. LatAm-first (PIX/PSE).
 */

/** GET helper for the gateway (the payments API returns raw shapes, no envelope).
 *  `shape` is required for the same reason it is on postJson; `headers` adds to the key's
 *  (a record's token, `recordHeaders`). */
async function getJson<T>(url: string, apiKey: string, shape: Check<unknown>, headers: Record<string, string> = {}): Promise<T> {
  const startedAt = Date.now();
  const traceId = newTraceId();
  let res: Response;
  try {
    res = await fetch(url, { headers: { ...authHeaders(apiKey), ...headers, [TRACE_HEADER]: traceId } });
  } catch (e) {
    reportCall(url, startedAt, 0, traceId, e);
    throw e;
  }
  let json: unknown = null;
  try {
    json = await res.json();
  } catch {
    /* empty / non-JSON */
  }
  if (!res.ok) {
    const err = apiError(url, res, json, RETRY_AFTER_CAP_S);
    reportCall(url, startedAt, res.status, traceId, err);
    throw err;
  }
  reportCall(url, startedAt, res.status, traceId);
  parseShape(url, shape, json);
  return json as T;
}

/**
 * Read one page of a list endpoint and return its rows plus the matching-row count.
 *
 * Every list under `/v1` now answers `{ data, total, take, skip }`; several used to
 * answer a bare array, and the wallet's readers still accept both because an installed
 * copy can be pointed at an older gateway. What they cannot keep doing is ignoring
 * `total`: the page is clamped at {@link PAGE_SIZE}, so a bare `.data` read is a silent
 * truncation — the user simply stops seeing their eleventh bank account, with nothing
 * on screen or in the console saying a page boundary was involved.
 *
 * So `total` comes back to the caller, which is what lets a screen say "showing 100 of
 * 137" instead of quietly lying. `total` is the number of MATCHING rows, never
 * `data.length`: on a full page those are equal, which is exactly why paginating on
 * `data.length` can never detect the last page.
 */
async function getPage<T>(
  url: string,
  apiKey: string,
  shape: Check<unknown>,
  take = PAGE_SIZE,
): Promise<{ items: T[]; total: number }> {
  const res = await getJson<T[] | { data?: T[]; total?: number }>(withQuery(url, { take }), apiKey, shape);
  if (Array.isArray(res)) return { items: res, total: res.length };
  const items = res.data ?? [];
  return { items, total: typeof res.total === 'number' ? res.total : items.length };
}

export type ReceiverKycType = 'light' | 'standard' | 'enhanced';

/**
 * A KYC receiver (BlindPay). The community-server returns camelCase
 * (`kycStatus`, `disabled`, `name`); we also tolerate snake_case (`kyc_status`,
 * `status`) so older/raw shapes still map. `disabled` gates approval: an
 * approved-but-disabled receiver is not usable.
 */
export interface Receiver {
  id: string;
  type: 'individual' | 'business';
  email: string;
  country: string;
  name?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  kycStatus?: string | null;
  kyc_status?: string | null;
  status?: string | null;
  disabled?: boolean;
}

export interface CreateReceiverInput {
  type?: 'individual' | 'business';
  kyc_type?: ReceiverKycType;
  email: string;
  country: string; // ISO-2, e.g. 'BR', 'CO', 'AR'
  first_name?: string;
  last_name?: string;
  date_of_birth?: string; // ISO
  tax_id?: string;
  address_line_1?: string;
  city?: string;
  state_province_region?: string;
  postal_code?: string;
  // Standard KYC documents — each is a `file_url` from uploadKycDoc().
  id_doc_country?: string;
  id_doc_type?: string; // 'PASSPORT' | 'ID_CARD' | 'DRIVERS_LICENSE'
  id_doc_front_file?: string;
  id_doc_back_file?: string;
  selfie_file?: string;
}

/** Create a receiver (starts KYC). Defaults to an individual `standard` KYC (needs a photo
 *  ID + selfie — upload them first with uploadKycDoc and pass the returned file_urls). */
export async function createReceiver(apiKey: string, input: CreateReceiverInput): Promise<Receiver> {
  const body = { type: 'individual', kyc_type: 'standard', ...input };
  return postJson<Receiver>(`${gatewayApi()}/v1/kyc/receivers`, body, authHeaders(apiKey), false, ReceiverShape);
}

/** Upload a KYC document (multipart) and return its `file_url`. Needs `kyc:write`. */
export async function uploadKycDoc(apiKey: string, file: Blob, bucket = 'onboarding'): Promise<{ file_url: string }> {
  const form = new FormData();
  form.append('file', file);
  form.append('bucket', bucket);
  // Note: no Content-Type header — the browser sets the multipart boundary itself.
  const res = await fetch(`${gatewayApi()}/v1/kyc/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, [TRACE_HEADER]: newTraceId() },
    body: form,
  });
  let json: unknown = null;
  try {
    json = await res.json();
  } catch {
    /* non-JSON */
  }
  if (!res.ok) {
    const env = (json ?? {}) as { message?: string; error?: string };
    throw new Error(env.message || env.error || tNow('api.uploadFailed', { status: res.status }));
  }
  return json as { file_url: string };
}

export async function listReceivers(apiKey: string): Promise<{ items: Receiver[]; total: number }> {
  return getPage<Receiver>(`${gatewayApi()}/v1/kyc/receivers`, apiKey, ReceiverListShape);
}

export async function getReceiver(apiKey: string, id: string): Promise<Receiver> {
  return getJson<Receiver>(`${gatewayApi()}/v1/kyc/receivers/${encodeURIComponent(id)}`, apiKey, ReceiverShape);
}

/** Message the wallet must sign to prove ownership when registering its Stellar address. */
export async function receiverSignMessage(apiKey: string, receiverId: string): Promise<{ message: string }> {
  return getJson<{ message: string }>(
    `${gatewayApi()}/v1/kyc/receivers/${encodeURIComponent(receiverId)}/wallets/sign-message`,
    apiKey,
    SignMessageShape,
  );
}

/** A blockchain wallet registered to a receiver. `id` is the LOCAL cuid used as
 *  `blockchain_wallet_id` in onramp quotes (NOT the BlindPay `bw_...`). */
export interface RegisteredWallet {
  id: string;
  blindpayId?: string;
  name?: string | null;
  network: string;
  address?: string | null;
}

export async function addReceiverWallet(
  apiKey: string,
  receiverId: string,
  body: { name: string; network: string; address: string; signature_tx_hash?: string },
): Promise<RegisteredWallet> {
  return postJson<RegisteredWallet>(
    `${gatewayApi()}/v1/kyc/receivers/${encodeURIComponent(receiverId)}/wallets`,
    body,
    authHeaders(apiKey),
    false,
    RegisteredWalletShape,
  );
}

/** List the Stellar/blockchain wallets registered to a receiver. */
export async function listReceiverWallets(
  apiKey: string,
  receiverId: string,
): Promise<{ items: RegisteredWallet[]; total: number }> {
  return getPage<RegisteredWallet>(
    `${gatewayApi()}/v1/kyc/receivers/${encodeURIComponent(receiverId)}/wallets`,
    apiKey,
    RegisteredWalletListShape,
  );
}

export async function requestTos(apiKey: string, receiverId: string, redirectUrl: string): Promise<{ url?: string }> {
  return postJson<{ url?: string }>(
    `${gatewayApi()}/v1/kyc/receivers/${encodeURIComponent(receiverId)}/tos`,
    { redirect_url: redirectUrl, channel: 'email' },
    authHeaders(apiKey),
    false,
    TosShape,
  );
}

export async function enableReceiver(apiKey: string, receiverId: string, tosId: string): Promise<Receiver> {
  return postJson<Receiver>(
    `${gatewayApi()}/v1/kyc/receivers/${encodeURIComponent(receiverId)}/enable`,
    { tos_id: tosId },
    authHeaders(apiKey),
    false,
    ReceiverShape,
  );
}

/** Cosmos-Pay view of a BlindPay bank account. The server returns the rail under
 *  `rail` (camelCase mirror); `type` is tolerated for older/alternate shapes. */
export interface BankAccount {
  id: string;
  blindpayId?: string;
  name?: string | null;
  rail?: string | null;
  type?: string | null;
  country?: string | null;
  createdAt?: string;
}

/** Add a payout bank account to a receiver (e.g. PIX in Brazil). */
export async function addBankAccount(apiKey: string, receiverId: string, body: Record<string, unknown>): Promise<BankAccount> {
  return postJson<BankAccount>(
    `${gatewayApi()}/v1/kyc/receivers/${encodeURIComponent(receiverId)}/bank-accounts`,
    body,
    authHeaders(apiKey),
    false,
    BankAccountShape,
  );
}

export async function listBankAccounts(
  apiKey: string,
  receiverId: string,
): Promise<{ items: BankAccount[]; total: number }> {
  return getPage<BankAccount>(
    `${gatewayApi()}/v1/kyc/receivers/${encodeURIComponent(receiverId)}/bank-accounts`,
    apiKey,
    BankAccountListShape,
  );
}

/** Delete a payout/deposit bank account from a receiver. */
export async function deleteBankAccount(apiKey: string, receiverId: string, accountId: string): Promise<void> {
  const res = await fetch(
    `${gatewayApi()}/v1/kyc/receivers/${encodeURIComponent(receiverId)}/bank-accounts/${encodeURIComponent(accountId)}`,
    { method: 'DELETE', headers: { ...authHeaders(apiKey), [TRACE_HEADER]: newTraceId() } },
  );
  if (!res.ok) {
    let json: unknown = null;
    try {
      json = await res.json();
    } catch {
      /* empty / non-JSON body */
    }
    // Was a Spanish literal, which meant a French user reading a German UI got told in
    // Spanish that their bank account could not be deleted. `apiError` carries the
    // status and the gateway's own machine code, and translates the fallback copy.
    throw apiError(res.url, res, json, RETRY_AFTER_CAP_S);
  }
}

export type FiatToken = 'USDC' | 'USDT' | 'USDB';
/** BlindPay payin (onramp) payment methods. */
export type PayinMethod = 'ach' | 'wire' | 'pix' | 'ted' | 'spei' | 'transfers' | 'pse' | 'international_swift' | 'rtp';

/** BlindPay network string for a Stellar environment (dev = testnet, prod = mainnet). */
export function blindpayNetwork(env: 'dev' | 'prod'): 'stellar' | 'stellar_testnet' {
  return env === 'prod' ? 'stellar' : 'stellar_testnet';
}

/**
 * The offramp `authorize` response is forwarded verbatim from BlindPay and isn't typed
 * by the community-server, so the unsigned-XDR field name isn't fixed. Probe the common
 * candidates (and one level of nesting) and return the first base64-ish transaction string.
 */
export function extractUnsignedXdr(obj: unknown): string | null {
  if (!obj || typeof obj !== 'object') return null;
  const o = obj as Record<string, unknown>;
  // `transaction_hash` is BlindPay's (misnamed) field carrying the unsigned XDR.
  const keys = ['unsigned_transaction', 'unsignedTransaction', 'transaction_hash', 'transaction', 'xdr', 'tx', 'raw_transaction', 'serialized_transaction', 'unsigned_tx'];
  for (const k of keys) {
    const v = o[k];
    if (typeof v === 'string' && v.length > 40) return v;
  }
  for (const nest of ['data', 'result', 'payout', 'authorization']) {
    const found = extractUnsignedXdr(o[nest]);
    if (found) return found;
  }
  return null;
}

/* ---- onramp (fiat -> crypto) ---- */
/** Per-method payer constraints. PIX is optional; Transfers (AR) and PSE (CO) need theirs. */
export interface PayerRules {
  pix_allowed_tax_ids?: string[];
  transfers_allowed_tax_id?: string;
  pse_allowed_tax_ids?: string[];
  pse_full_name?: string;
  pse_document_type?: 'CC' | 'NIT';
  pse_document_number?: string;
  pse_email?: string;
  pse_phone?: string;
  pse_bank_code?: string;
}

export interface PayinQuoteInput {
  blockchain_wallet_id: string; // LOCAL wallet cuid (from listReceiverWallets / addReceiverWallet)
  currency_type: 'sender' | 'receiver';
  payment_method: PayinMethod;
  token: FiatToken;
  request_amount: number; // minor units (cents)
  cover_fees?: boolean;
  payer_rules?: PayerRules;
}

export interface PayinQuote {
  id: string;
  expires_at?: number;
  sender_amount?: number; // minor units
  receiver_amount?: number; // minor units
  commercial_quotation?: number;
}

export async function onrampQuote(apiKey: string, input: PayinQuoteInput): Promise<PayinQuote> {
  return postJson<PayinQuote>(`${gatewayApi()}/v1/onramp/quotes`, input, authHeaders(apiKey), false, PayinQuoteShape);
}

/** Payment instructions returned to the payer (only the keys for that rail are present). */
export interface PayinInstructions {
  memo_code?: string;
  blindpay_bank_details?: Record<string, unknown>;
  pix_code?: string;
  clabe?: string;
  cbu?: string;
  pse_payment_link?: string;
  pse_full_name?: string;
  pse_tax_id?: string;
  pse_document_type?: string;
  virtual_account?: Record<string, unknown>;
  [k: string]: unknown;
}

export interface Payin {
  id: string;
  blindpayId?: string;
  status?: string | null;
  token?: string | null;
  network?: string | null;
  paymentMethod?: string | null;
  senderAmount?: string | null;
  receiverAmount?: string | null;
  instructions?: PayinInstructions | null;
  createdAt?: string;
}

export async function createPayin(apiKey: string, payinQuoteId: string): Promise<Payin> {
  return postJson<Payin>(`${gatewayApi()}/v1/onramp/payins`, { payin_quote_id: payinQuoteId }, authHeaders(apiKey), false, PayinShape);
}

/* ---- offramp (crypto -> fiat) ---- */
export interface PayoutQuoteInput {
  bank_account_id: string; // LOCAL bank-account cuid
  currency_type: 'sender' | 'receiver';
  cover_fees: boolean;
  request_amount: number; // minor units
  network: string; // 'stellar' | 'stellar_testnet'
  token: FiatToken;
  description?: string;
}

export interface PayoutQuote {
  id: string;
  expires_at?: number;
  sender_amount?: number; // minor units (crypto sent)
  receiver_local_amount?: number; // minor units (local fiat received) — normalized by the gateway
  receiver_amount?: number; // BlindPay's raw local-fiat field (fallback when receiver_local_amount is 0)
}

export async function offrampQuote(apiKey: string, input: PayoutQuoteInput): Promise<PayoutQuote> {
  return postJson<PayoutQuote>(`${gatewayApi()}/v1/offramp/quotes`, input, authHeaders(apiKey), false, PayoutQuoteShape);
}

/** Build the unsigned Stellar tx for a payout. Pass-through from BlindPay — see extractUnsignedXdr. */
export async function authorizePayout(
  apiKey: string,
  body: { quote_id: string; sender_wallet_address: string; chain: 'stellar' | 'solana' },
): Promise<Record<string, unknown>> {
  return postJson<Record<string, unknown>>(`${gatewayApi()}/v1/offramp/payouts/authorize`, body, authHeaders(apiKey), false, AuthorizePayoutShape);
}

export interface Payout {
  id: string;
  blindpayId?: string;
  status?: string | null;
  token?: string | null;
  network?: string | null;
  rail?: string | null;
  senderAmount?: string | null;
  receiverAmount?: string | null;
  senderWalletAddress?: string | null;
  createdAt?: string;
}

/** Submit the payout with the signed Stellar XDR (`signed_transaction`). */
export async function createPayout(
  apiKey: string,
  body: { quote_id: string; sender_wallet_address: string; chain: 'stellar' | 'solana'; signed_transaction: string },
): Promise<Payout> {
  return postJson<Payout>(`${gatewayApi()}/v1/offramp/payouts`, body, authHeaders(apiKey), false, PayoutShape);
}


/* ======================= operation history ============================== */

/**
 * What the gateway did, after the wallet asked it to.
 *
 * Every money flow in this client is currently write-only: `createSwap` returns an
 * envelope, `submitSwap` says whether it landed, and then the wallet forgets. Anything
 * that resolves later — a payin waiting on a bank transfer, a payout in compliance
 * review, a swap the network is still confirming — simply vanishes from the user's
 * view, and the only place they can look is a block explorer that knows nothing about
 * the fiat half.
 *
 * These reads are scoped to the API key's organization server-side, so there is no
 * account parameter: the key already says whose rows these are.
 */

export interface SwapRow {
  id: string;
  status: string;
  sendAsset: string;
  sendAmount: string;
  destAsset: string;
  destEstimated: string;
  txHash?: string | null;
  createdAt?: string;
}

/** `status` narrows server-side, so an unfinished-only view costs no client filtering. */
export async function listSwaps(apiKey: string, status?: string): Promise<{ items: SwapRow[]; total: number }> {
  return getPage<SwapRow>(withQuery(`${gatewayApi()}/v1/swaps`, { status }), apiKey, SwapListShape);
}

export interface PayinRow {
  id: string;
  status?: string | null;
  token?: string | null;
  paymentMethod?: string | null;
  /** Minor units — see `fromMinorUnits` in lib/amount.ts. */
  senderAmount?: number | null;
  receiverAmount?: number | null;
  createdAt?: string;
}

export async function listPayins(apiKey: string): Promise<{ items: PayinRow[]; total: number }> {
  return getPage<PayinRow>(`${gatewayApi()}/v1/onramp/payins`, apiKey, PayinListShape);
}

export interface PayoutRow {
  id: string;
  status?: string | null;
  token?: string | null;
  rail?: string | null;
  senderAmount?: string | null;
  receiverAmount?: number | null;
  createdAt?: string;
}

export async function listPayouts(apiKey: string): Promise<{ items: PayoutRow[]; total: number }> {
  return getPage<PayoutRow>(`${gatewayApi()}/v1/offramp/payouts`, apiKey, PayoutListShape);
}

export interface LiquidityOpRow {
  id: string;
  kind: string;
  status: string;
  poolId: string;
  assetA: string;
  assetB: string;
  amountA: string;
  amountB: string;
  txHash?: string | null;
  createdAt?: string;
}

export async function listLiquidityOps(apiKey: string, kind?: 'deposit' | 'withdraw'): Promise<{ items: LiquidityOpRow[]; total: number }> {
  return getPage<LiquidityOpRow>(withQuery(`${gatewayApi()}/v1/liquidity-pools/operations`, { kind }), apiKey, LiquidityOpListShape);
}

/* ===================== deposits: trustline + virtual accounts ============ */

/**
 * An unsigned trustline envelope for the asset the onramp is about to deliver.
 *
 * The wallet can build a `changeTrust` itself — `stellarAddTrustline` does — and for a
 * user adding an asset by hand that is the right thing. This one is different: it is
 * the gateway naming the exact `(code, issuer)` its own onramp will pay out in. A
 * hand-built trustline to a plausible-looking USDC issuer is a deposit that arrives
 * nowhere, and the issuer is the one field a user cannot check by eye.
 *
 * Still signed locally, and still through `assertSafeToSign` — the envelope comes from
 * the gateway, which by this wallet's rules makes it a counterparty like any other.
 */
export async function onrampTrustlineTx(apiKey: string, address: string): Promise<{ xdr: string }> {
  return postJson<{ xdr: string }>(`${gatewayApi()}/v1/onramp/trustline`, { address }, authHeaders(apiKey), false, TrustlineTxShape);
}

/**
 * A virtual account: permanent bank details a receiver can be paid into repeatedly.
 *
 * The difference from a payin is who initiates. A payin is quoted, then funded once,
 * against instructions that expire; a virtual account is an account number the user can
 * save and their employer can pay into every month, with the conversion happening on
 * arrival. For a payroll or remittance user that is the whole product, and the wallet
 * currently makes them re-quote every time.
 *
 * Fields vary by rail and country, so only `id` is contracted — the rest is rendered as
 * whatever came back, the same treatment the bank-account forms already give BlindPay.
 */
export type VirtualAccount = { id: string } & Record<string, unknown>;

export async function listVirtualAccounts(apiKey: string, receiverId: string): Promise<{ items: VirtualAccount[]; total: number }> {
  return getPage<VirtualAccount>(
    `${gatewayApi()}/v1/onramp/receivers/${encodeURIComponent(receiverId)}/virtual-accounts`,
    apiKey,
    VirtualAccountListShape,
  );
}

export async function createVirtualAccount(apiKey: string, receiverId: string, body: Record<string, unknown>): Promise<VirtualAccount> {
  return postJson<VirtualAccount>(
    `${gatewayApi()}/v1/onramp/receivers/${encodeURIComponent(receiverId)}/virtual-accounts`,
    body,
    authHeaders(apiKey),
    false,
    VirtualAccountShape,
  );
}

/* ============================== rail catalogue =========================== */

/**
 * The rails the platform actually offers, and the fields one of them needs.
 *
 * `src/constants/fiat.ts` has carried both as hardcoded tables, which means adding a
 * country or a rail has been a wallet release — shipped through two app stores and MV3
 * review, for a change the operator made in a dashboard. These two reads move that to
 * configuration.
 *
 * Both are BlindPay passthroughs and BlindPay does not publish their content shape, so
 * the contract is `unchecked` and the interpreting happens in `lib/fiatRails.ts`, in
 * one function, with the local table as the fallback. Guessing a schema in a contract
 * would turn an unfamiliar response into a thrown ApiShapeError that takes the deposit
 * screen down; guessing it in a normaliser turns it into "use the table we shipped".
 */
export async function listRails(apiKey: string): Promise<unknown> {
  return getJson<unknown>(`${gatewayApi()}/v1/kyc/rails`, apiKey, RailsShape);
}

export async function railBankDetails(apiKey: string, rail: string): Promise<unknown> {
  return getJson<unknown>(withQuery(`${gatewayApi()}/v1/kyc/bank-details`, { rail }), apiKey, RailsShape);
}

/* ============== P2P: buying and selling with local money ============== */

/**
 * `/v1/onramp/p2p` buys a token with local money paid to P2P sellers; `/v1/offramp/p2p` sells
 * one for local money paid by P2P buyers (the shapes and the checks are `lib/p2pRamp.ts`). The
 * market and the token lists are the same for every caller, so the API admits the shared
 * public key there; a quote and a session belong to an account and need its key. The key's
 * environment picks the market: a `dev` key reads the sandbox, a `prod` key the real one.
 */
const rampBase = (side: RampSide): string => `${gatewayApi()}/v1/${side === 'buy' ? 'onramp' : 'offramp'}/p2p`;

/** What can be bought or sold right now: currencies with their methods, the networks, a token to start from. */
export async function rampMarket(apiKey: string, side: RampSide): Promise<RampMarket> {
  return getJson<RampMarket>(`${rampBase(side)}/market`, apiKey, RampMarketShape);
}

/** One network's tokens, main assets first; `q` searches a symbol fragment or an exact address. */
export async function rampTokens(
  apiKey: string,
  side: RampSide,
  input: { chainId: number; q?: string; take?: number; skip?: number },
): Promise<RampTokenPage> {
  return getJson<RampTokenPage>(withQuery(`${rampBase(side)}/tokens`, { ...input }), apiKey, RampTokenPageShape);
}

/**
 * The firm price of an order. A deployment the marketplace has not issued integrator ids to
 * answers 503: the form then keeps the market estimate and stops asking.
 */
export async function rampQuote(apiKey: string, side: RampSide, order: RampOrder): Promise<RampQuote> {
  return postJson<RampQuote>(`${rampBase(side)}/quotes`, order, authHeaders(apiKey), false, RampQuoteShape);
}

/** Record the order and get the hosted window that takes it. */
export async function createRampSession(apiKey: string, side: RampSide, order: RampOrder): Promise<RampSession> {
  return postJson<RampSession>(`${rampBase(side)}/sessions`, order, authHeaders(apiKey), false, RampSessionShape);
}

/** The orders this account opened on this side, newest first. */
export async function listRampSessions(apiKey: string, side: RampSide, take: number): Promise<{ items: RampSession[]; total: number }> {
  return getPage<RampSession>(`${rampBase(side)}/sessions`, apiKey, RampSessionListShape, take);
}

/* ================== QR charges: getting paid in local money ================== */

/**
 * A payment request (`lib/qrCharge.ts`): an amount of local money a payer settles on a hosted page
 * through a P2P purchase that delivers to the requester's own address. Made with the account's key
 * or the shared public key; the shared key reads and cancels it again only with the `publicToken`
 * the create answered, sent as the record's token.
 */
const recordHeaders = (recordToken?: string | null): Record<string, string> => (recordToken ? { [RECORD_TOKEN_HEADER]: recordToken } : {});

/** Make a charge: the request, its page `url` and an estimate of the token it brings. */
export async function createPaymentRequest(apiKey: string, input: PaymentRequestInput): Promise<PaymentRequest> {
  return postJson<PaymentRequest>(`${gatewayApi()}/v1/onramp/p2p/payment-requests`, input, authHeaders(apiKey), false, PaymentRequestShape);
}

/** Read a charge again: its status, and once paid, what arrived. */
export async function getPaymentRequest(apiKey: string, id: string, recordToken?: string | null): Promise<PaymentRequest> {
  return getJson<PaymentRequest>(
    `${gatewayApi()}/v1/onramp/p2p/payment-requests/${encodeURIComponent(id)}`,
    apiKey,
    PaymentRequestShape,
    recordHeaders(recordToken),
  );
}

/** Stop an open charge from being paid. One that is no longer open answers 409 `request_closed`. */
export async function cancelPaymentRequest(apiKey: string, id: string, recordToken?: string | null): Promise<PaymentRequest> {
  return postJson<PaymentRequest>(
    `${gatewayApi()}/v1/onramp/p2p/payment-requests/${encodeURIComponent(id)}/cancel`,
    {},
    { ...authHeaders(apiKey), ...recordHeaders(recordToken) },
    false,
    PaymentRequestShape,
  );
}

/* ============ Bank transfers: the seller's own receiving account ============ */

/**
 * The seller's bank transfer account (`lib/transferAccount.ts`): a receiving account in their own
 * name, verified on a hosted page, whose alias and CVU their QR charges are paid to by bank
 * transfer. An account's key only: the shared public key is answered 403 `account_required`.
 */
export async function getTransferAccount(apiKey: string): Promise<TransferAccountWire> {
  return getJson<TransferAccountWire>(`${gatewayApi()}/v1/onramp/transfer/account`, apiKey, TransferAccountShape);
}

/** Activate it (or try again after a rejection): 201 with the account, 409 `account_exists` when one is already under way. */
export async function createTransferAccount(apiKey: string, input: TransferAccountInput): Promise<TransferAccountWire> {
  return postJson<TransferAccountWire>(`${gatewayApi()}/v1/onramp/transfer/account`, input, authHeaders(apiKey), false, TransferAccountShape);
}
