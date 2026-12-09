/**
 * WalletConnect v2, the wallet side (`src/lib/walletConnect.ts`, `src/lib/walletConnectClient.ts`,
 * `src/state/useWalletConnect.ts`): how a website that is not in this browser — the P2P
 * marketplace's window above all — reaches the 0x account from the web wallet, the desktop and
 * mobile apps and the extension alike. The site shows a QR (a `wc:` pairing URI); the wallet
 * scans or pastes it, approves a session, and answers its requests through the relay.
 */
// No imports here: scripts/build-extension.ts loads this file under plain Node, where the `@/`
// alias does not resolve.

/**
 * Cosmos's own project on dashboard.walletconnect.com (a "Wallet" project), compiled in like the
 * gateway's default URL: every build — CI, a laptop, the stores — connects with it unless
 * `PUBLIC_WALLETCONNECT_PROJECT_ID` names another (a self-hosted build's own) or `off`. Not a
 * secret: it ships in every client, and the dashboard's domain allowlist is what confines it.
 */
export const WC_DEFAULT_PROJECT_ID = 'a4a9322c6efd4b491c0b194fe68d0e65';

/**
 * The CAIP-2 namespace of the EVM chains the wallet offers. Solana is a namespace of its own
 * (`constants/walletConnectSolana.ts`).
 */
export const WC_NAMESPACE = 'eip155';

/**
 * The methods an EVM session may carry. `eth_signTypedData` (no version) is read as v4, the shape
 * every current site sends under it; `wallet_switchEthereumChain` is answered for a chain the
 * session already holds; the last three are EIP-5792's calls (`WC_CALLS_METHODS` in
 * `constants/walletConnectCalls.ts`, which a unit test keeps in this list). Everything else a site
 * asks is refused as unsupported.
 */
export const WC_METHODS = [
  'eth_sendTransaction',
  'personal_sign',
  'eth_signTypedData_v4',
  'eth_signTypedData',
  'wallet_switchEthereumChain',
  'wallet_getCapabilities',
  'wallet_sendCalls',
  'wallet_getCallsStatus',
] as const;
export type WcMethod = (typeof WC_METHODS)[number];

/** The methods that sign: each opens the approval (the rest are answered without one). */
export const WC_SIGN_METHODS: readonly WcMethod[] = ['eth_sendTransaction', 'personal_sign', 'eth_signTypedData_v4', 'eth_signTypedData'];

export const WC_EVENTS = ['chainChanged', 'accountsChanged'] as const;

/**
 * What the wallet tells a site about itself. The icon is the deployed web wallet's, the only
 * address every build can point a site at. The phone apps add how to open them again
 * (`WC_REDIRECT`, through `wcMetadataFor` in `src/lib/walletConnectLinks.ts`).
 */
export const WC_METADATA = {
  name: 'Cosmos Pay Wallet',
  description: 'Cosmos Pay Wallet, a non-custodial multi-network wallet.',
  url: 'https://cosmospay.lat/wallet/',
  icons: ['https://cosmospay.lat/wallet/logo-512.png'],
} as const;

/**
 * The hosts the SDK talks to: the relay (a WebSocket) and the Verify API. Every build's
 * connect-src lists them (`scripts/build-extension.ts`, `src-tauri/tauri.conf.json`); the web
 * build sends no CSP. `tests/unit/walletConnect.test.ts` keeps those lists in step with this one.
 */
export const WC_RELAY_ORIGINS: readonly string[] = ['wss://relay.walletconnect.org', 'wss://relay.walletconnect.com'];
export const WC_VERIFY_ORIGINS: readonly string[] = ['https://verify.walletconnect.org', 'https://verify.walletconnect.com'];

/** A pairing URI is a few hundred characters; anything far longer is not one. */
export const WC_URI_MAX_CHARS = 2048;

/** Proposals and requests waiting for an answer, at most; past it the oldest is refused. */
export const WC_QUEUE_MAX = 20;

/**
 * Where the wallet records which wallet and mode each session was approved for (`lib/storage.ts`),
 * so the settings can say it and a request can be refused after a switch. WalletKit keeps the
 * sessions themselves (IndexedDB, its own prefix).
 */
export const WC_BINDINGS_KEY = 'cosmos.wc.bindings';

/* ---------------------------------------------- links, 1-Click Auth, Link Mode ---------- */
/*
 * How a site on the same phone reaches the wallet without a QR (`src/lib/walletConnectLinks.ts`,
 * `src/lib/walletConnectNative.ts`): AppKit opens the wallet's deep link or universal link with
 * the pairing URI (`<link>wc?uri=wc:…`), or with `requestId` to bring the wallet to the front for
 * a request it sent; with Link Mode the request itself rides in the link (`wc_ev`), no relay.
 */

/**
 * The custom scheme the Android and iOS apps register (`plugins.deep-link` in
 * `src-tauri/tauri.conf.json`). Unique to Cosmos: the bundle id, without its dots. Registered in
 * the WalletConnect explorer listing as the wallet's "mobile link" (`cosmospaywallet://`).
 */
export const WC_LINK_SCHEME = 'cosmospaywallet';

/** The host and path of the universal link (App Link on Android): the web wallet's `wc` page. */
export const WC_LINK_HOST = 'cosmospay.lat';
export const WC_LINK_PATH = '/wallet/wc';

/**
 * What the wallet tells a site about how to open it again (WalletConnect's metadata `redirect`).
 * Only the phone apps announce it (`wcMetadataFor`): they are the builds that register the
 * scheme and claim the universal link, and the only ones with Link Mode's transport.
 */
export const WC_REDIRECT = {
  native: `${WC_LINK_SCHEME}://`,
  universal: `https://${WC_LINK_HOST}${WC_LINK_PATH}`,
  linkMode: true,
} as const;

/** A Link Mode envelope (`wc_ev`) is a request base64url-encoded; far longer is not one. */
export const WC_ENVELOPE_MAX_CHARS = 32_768;

/**
 * How long a link waits for what it announced (a proposal, a 1-Click Auth request, a request)
 * before the wallet says it did not arrive. WalletConnect's targets are 5 s on a normal network
 * and 15 s on 3G; past this the person is told instead of watching a spinner.
 */
export const WC_LINK_WAIT_MS = 25_000;

/**
 * The longest any one call to the SDK may take (pair, approve, reject, respond, update). The
 * SDK has its own timeouts, but some of its waits (a subscription on a socket that is silently
 * gone) have none the person would sit through: past this it is an error, never a hang.
 */
export const WC_SDK_TIMEOUT_MS = 15_000;

/**
 * How long the relay's socket may be down before the sheets say the wallet is offline: it drops
 * and comes back on its own (a missed ping, the app back from the background).
 */
export const WC_RELAY_DOWN_NOTICE_MS = 2_000;

/** The 1-Click Auth (CAIP-122 / SIWE) message types the wallet signs: EIP-191 only. */
export const WC_AUTH_TYPES: readonly string[] = ['caip122', 'eip4361'];

/**
 * Schemes the wallet never hands to the OS as "the site's app" after answering it, whatever the
 * site's metadata says (`safeReturnUrl`): the web (a page, not an app, and a new tab of it is not
 * the one the person came from), local files and content, Android's intent and app links, script
 * and data URLs, and the two that would only open this wallet again.
 */
export const WC_RETURN_REFUSED_SCHEMES: readonly string[] = [
  'http',
  'https',
  'file',
  'content',
  'intent',
  'android-app',
  'javascript',
  'vbscript',
  'data',
  'blob',
  'about',
  'chrome',
  'ftp',
  'ws',
  'wss',
  'mailto',
  'tel',
  'sms',
  'wc',
  WC_LINK_SCHEME,
];
