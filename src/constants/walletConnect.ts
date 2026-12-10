/**
 * WalletConnect v2, the wallet side (`src/lib/walletConnect.ts`, `src/lib/walletConnectClient.ts`,
 * `src/state/useWalletConnect.ts`): how a website that is not in this browser — the P2P
 * marketplace's window above all — reaches the 0x account from the web wallet, the desktop and
 * mobile apps and the extension alike. The site shows a QR (a `wc:` pairing URI); the wallet
 * scans or pastes it, approves a session, and answers its requests through the relay.
 */

/**
 * Cosmos's own project on dashboard.walletconnect.com (a "Wallet" project), compiled in like the
 * gateway's default URL: every build — CI, a laptop, the stores — connects with it unless
 * `PUBLIC_WALLETCONNECT_PROJECT_ID` names another (a self-hosted build's own) or `off`. Not a
 * secret: it ships in every client, and the dashboard's domain allowlist is what confines it.
 */
export const WC_DEFAULT_PROJECT_ID = 'a4a9322c6efd4b491c0b194fe68d0e65';

/** The CAIP-2 namespace of every chain the wallet offers: EVM only. */
export const WC_NAMESPACE = 'eip155';

/**
 * The methods a session may carry. `eth_signTypedData` (no version) is read as v4, the shape
 * every current site sends under it; `wallet_switchEthereumChain` is answered for a chain the
 * session already holds. Everything else a site asks is refused as unsupported.
 */
export const WC_METHODS = ['eth_sendTransaction', 'personal_sign', 'eth_signTypedData_v4', 'eth_signTypedData', 'wallet_switchEthereumChain'] as const;
export type WcMethod = (typeof WC_METHODS)[number];

/** The methods that sign: each opens the approval (the rest are answered without one). */
export const WC_SIGN_METHODS: readonly WcMethod[] = ['eth_sendTransaction', 'personal_sign', 'eth_signTypedData_v4', 'eth_signTypedData'];

export const WC_EVENTS = ['chainChanged', 'accountsChanged'] as const;

/**
 * What the wallet tells a site about itself. The icon is the deployed web wallet's, the only
 * address every build can point a site at.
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

/**
 * The `wc:` links the wallet already acted on, by pairing topic, each until its link expires
 * (`lib/wcAutoLink.ts`): a link still on the clipboard or still on the page is not offered twice.
 */
export const WC_SEEN_LINKS_KEY = 'cosmos.wc.seenLinks';

/** How long a seen link without its own expiry is remembered (the SDK's proposal lifetime). */
export const WC_LINK_DEFAULT_TTL_MS = 5 * 60 * 1000;

/** At most this many seen links are remembered; the oldest go first. */
export const WC_SEEN_LINKS_MAX = 50;

/** Between two automatic looks for a link (the extension's focus events can come in bursts). */
export const WC_AUTO_LOOK_GAP_MS = 2000;

/**
 * How long a pairing waits for the site's proposal. A relay that refuses the wallet's origin
 * (a project allowlist without it) never errors back, so without a limit the wallet waited in
 * silence; past it the person is told, and the link can be tried again.
 */
export const WC_PROPOSAL_WAIT_MS = 20_000;

/**
 * While the extension is open and unlocked it looks at the active tab again this often: a site
 * shows its QR after a click on the site, which a side panel beside it never hears about.
 */
export const WC_AUTO_LOOK_POLL_MS = 3000;

/**
 * The message the wallet sends the active tab's content script for the codes on its page, and
 * how many pictures one answer may carry. `extension-src/content.js` keeps its own copy of both
 * (`WC_SCAN`, `SCAN_MAX_IMAGES`); `tests/unit/wcAutoLink.test.ts` keeps them equal.
 */
export const WC_SCAN_MESSAGE = 'cosmos.wc.scan';
export const WC_SCAN_MAX_IMAGES = 6;

/** A tab capture wider than this is scaled down before the QR search, to keep it quick. */
export const WC_SCREEN_MAX_WIDTH = 2048;
