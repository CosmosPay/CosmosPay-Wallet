/**
 * The WalletConnect SDK (WalletKit over the Sign protocol), loaded only when it is used.
 *
 * It is a few hundred kilobytes and opens a WebSocket to the relay, so nothing here is imported
 * statically: the entry chunk and the extension popup's first paint never carry it, and a build
 * with `PUBLIC_WALLETCONNECT_PROJECT_ID=off` (or an id that is not one) never loads it at all —
 * the feature is hidden there (`wcEnabled`), never a broken button. One client per page, as the SDK asks; its sessions live
 * in IndexedDB under the SDK's own prefix and survive a reload.
 *
 * The rules live elsewhere: what may be paired, offered and routed is `src/lib/walletConnect.ts`,
 * what a request asks and whether it may be signed is `src/lib/evmReview.ts`.
 */
import type { WalletKitTypes } from '@reown/walletkit';
import { WC_DEFAULT_PROJECT_ID } from '@/constants/walletConnect';
import { buildKind } from '@/lib/platform';
import type { WcError, WcSupported } from '@/lib/walletConnect';
import { wcMetadataFor } from '@/lib/walletConnectLinks';
import { installLinkModeTransport } from '@/lib/walletConnectNative';

const ENV = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};

/**
 * The project id WalletConnect's dashboard issues (dashboard.walletconnect.com, a "Wallet"
 * project). Not a secret — it ships in every client — but it is OURS: the relay counts usage
 * against it. Anything that is not 32 hex characters is treated as absent.
 */
export function wcProjectId(): string {
  const id = (ENV.PUBLIC_WALLETCONNECT_PROJECT_ID || WC_DEFAULT_PROJECT_ID).trim();
  return /^[0-9a-f]{32}$/i.test(id) ? id : '';
}

/** Whether this build offers WalletConnect at all. */
export const wcEnabled = (): boolean => wcProjectId() !== '';

type Kit = Awaited<ReturnType<(typeof import('@reown/walletkit'))['WalletKit']['init']>>;

let client: Promise<Kit> | null = null;

/** The one client, initialised on first use. A failed start is forgotten, so the next use retries. */
export function wcClient(): Promise<Kit> {
  const projectId = wcProjectId();
  if (!projectId) return Promise.reject(new Error('WalletConnect is not configured.'));
  client ??= (async () => {
    const [{ Core }, { WalletKit }] = await Promise.all([import('@walletconnect/core'), import('@reown/walletkit')]);
    // Link Mode answers by link on the phone apps; the SDK looks for the transport when it answers.
    installLinkModeTransport();
    const core = new Core({ projectId });
    // The phone apps also say how a site opens them again, and that they take Link Mode (`wcMetadataFor`).
    return WalletKit.init({ core, metadata: wcMetadataFor(buildKind()) });
  })().catch((e: unknown) => {
    client = null;
    throw e;
  });
  return client;
}

type PayClient = InstanceType<(typeof import('@walletconnect/pay'))['WalletConnectPay']>;

let payClient: Promise<PayClient> | null = null;

/**
 * WalletConnect Pay's client (`src/state/useWalletConnectPay.ts`), on its own: a payment needs no
 * relay socket and no session, so it does not start WalletKit. Its app id is the project id, the
 * "WalletConnect Pay ID" the dashboard shows once Pay is set up for the project (before that the
 * gateway answers "Invalid API key"). Loaded on first use (it carries a WebAssembly module); a
 * failed start is forgotten, so the next use retries.
 */
export function wcPayClient(): Promise<PayClient> {
  const projectId = wcProjectId();
  if (!projectId) return Promise.reject(new Error('WalletConnect is not configured.'));
  payClient ??= (async () => {
    const { WalletConnectPay } = await import('@walletconnect/pay');
    if (!WalletConnectPay.isAvailable()) throw new Error('WalletConnect Pay is not available here.');
    return new WalletConnectPay({ appId: projectId, logger: 'silent' });
  })().catch((e: unknown) => {
    payClient = null;
    throw e;
  });
  return payClient;
}

export type WcPayOptions = Awaited<ReturnType<PayClient['getPaymentOptions']>>;
export type WcPayOption = WcPayOptions['options'][number];
export type WcPayConfirm = Awaited<ReturnType<PayClient['confirmPayment']>>;

export type WcProposalEvent = WalletKitTypes.SessionProposal;
export type WcRequestEvent = WalletKitTypes.SessionRequest;
export type WcAuthEvent = WalletKitTypes.SessionAuthenticate;
export type WcSession = ReturnType<Kit['getActiveSessions']>[string];
export type WcKit = Kit;

/**
 * Hand the SDK a Link Mode envelope, as if the relay had delivered it (what the SDK itself does
 * on React Native when the app is opened by the link): a session it belongs to is marked as
 * answered by link, so the answer goes back the same way.
 */
export function wcDispatchEnvelope(kit: Kit, topic: string, message: string): void {
  const sign = kit.engine.signClient;
  const sessionExists = sign.session.keys.includes(topic);
  if (sessionExists) void sign.session.update(topic, { transportType: 'link_mode' }).catch(() => {});
  kit.core.dispatchEnvelope({ topic, message, sessionExists });
}

/** Follow the relay's socket: up or down. Returns the unsubscribe. */
export function wcOnRelay(kit: Kit, fn: (up: boolean) => void): () => void {
  const up = () => fn(true);
  const down = () => fn(false);
  kit.core.relayer.on('relayer_connect', up);
  kit.core.relayer.on('relayer_disconnect', down);
  return () => {
    kit.core.relayer.off('relayer_connect', up);
    kit.core.relayer.off('relayer_disconnect', down);
  };
}

/** The SDK's own namespace builder (CAIP-25's required/optional rules), from what the wallet supports per namespace. */
export async function wcApprovedNamespaces(proposal: WcProposalEvent['params'], supported: Record<string, WcSupported>) {
  const { buildApprovedNamespaces } = await import('@walletconnect/utils');
  return buildApprovedNamespaces({ proposal, supportedNamespaces: supported });
}

/** A JSON-RPC result for request `id`. */
export const wcResult = (id: number, result: unknown) => ({ id, jsonrpc: '2.0' as const, result });

/** A JSON-RPC error for request `id`. */
export const wcErrorResponse = (id: number, error: WcError) => ({ id, jsonrpc: '2.0' as const, error: { code: error.code, message: error.message } });
