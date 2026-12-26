/**
 * Turn the built dist/web/ into an MV3 browser extension in dist/extension/.
 *
 *   npm run build:ext   (= astro build && node ... build-extension.ts)
 *
 * Then load dist/extension/ as an "unpacked extension" in Chrome/Edge
 * (chrome://extensions -> Developer mode -> Load unpacked) or Firefox
 * (about:debugging -> Load Temporary Add-on -> pick manifest.json).
 *
 * Why a post-build step? Astro inlines two tiny <script> blocks (its island
 * bootstrap). MV3's `script-src 'self'` forbids inline scripts, so we extract
 * them into external files and point <script src> at them — keeping the popup
 * CSP-compliant while behaving identically.
 *
 * Note: bundled assets live in `assets/` (not the default `_astro/`) because MV3
 * reserves any name starting with `_`. That rename is configured in astro.config.ts.
 */
import { cp, mkdir, readFile, rm, writeFile, access } from 'node:fs/promises';
import { join } from 'node:path';
import { loadEnv } from 'vite';
import {
  DEFAULT_GATEWAY_URL,
  DEFAULT_MONAD_RPC_URL,
  DEFAULT_MONAD_TESTNET_RPC_URL,
  DEFAULT_RECOVERY_A_URL,
  DEFAULT_RECOVERY_B_URL,
  DEFAULT_SOLANA_RPC_URL,
  DEFAULT_SOLANA_TESTNET_RPC_URL,
} from '../src/constants/backends.ts';
import { NETWORKS, type BalanceSource } from '../src/constants/networks.ts';
import { TESTNETS } from '../src/constants/testnets.ts';
import { CARDANO_ENDPOINTS } from '../src/constants/cardanoSend.ts';
import { HYPERCORE_API } from '../src/constants/hypercoreSend.ts';
import { ZCASH_INSIGHT_API, ZCASH_NODE_RPC, ZCASH_ZECBLOCK_API } from '../src/constants/zcashSend.ts';
import { LANG_CODES } from '../src/constants/i18n.ts';
import { WC_RELAY_ORIGINS } from '../src/constants/walletConnect.ts';
import { cosmosHostPermissions, hostPattern } from './hostPermissions.ts';

const DIST = 'dist/web';

/**
 * The same `.env` the bundle was built against.
 *
 * Read with Vite's own loader rather than from `process.env`, so this script sees exactly
 * what `astro build` saw: the `.env` file AND any variable the CI job exported. The empty
 * prefix makes it read non-PUBLIC_ vars too — harmless here, and it keeps the call
 * identical to the one in astro.config.ts.
 */
const env = loadEnv(process.env.NODE_ENV || 'production', process.cwd(), '');

// Single source of truth for the version: package.json. The release workflow bumps
// package.json (conventional commits) before this runs, so the manifest tracks it
// automatically instead of drifting from a hardcoded literal.
//
// Chrome's manifest `version` must be 1–4 dot-separated integers with NO suffix, so
// a semver prerelease like `1.2.0-dev.7` (used for dev builds) is coerced to a valid
// 4-part numeric `1.2.0.7`. A plain `1.2.0` passes through unchanged.
const pkg = JSON.parse(await readFile('package.json', 'utf8')) as { version: string };
function toManifestVersion(v: string): string {
  const [core, pre = ''] = v.split('-');
  const nums = core.split('.').map((n) => parseInt(n, 10) || 0);
  const preNum = pre.match(/\d+/)?.[0];
  if (preNum) nums.push(parseInt(preNum, 10));
  return nums.slice(0, 4).join('.');
}
const VERSION = toManifestVersion(pkg.version);

// Target: `chrome` (default) -> dist/extension/ ; `firefox` -> dist/extension-firefox/.
// Everything lives under dist/ so builds never clutter the source root. Chrome and
// Firefox need different manifests (background service_worker vs event-page scripts;
// protocol_handlers is Firefox-only), so we emit one folder per target to avoid the
// "unrecognised key" warnings Chrome shows on Firefox-only keys.
const TARGET = process.argv[2] === 'firefox' ? 'firefox' : 'chrome';
const OUT = TARGET === 'firefox' ? 'dist/extension-firefox' : 'dist/extension';

async function exists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

if (!(await exists(DIST))) {
  console.error(`${DIST}/ not found — run \`npm run build\` first.`);
  process.exit(1);
}

// fresh copy of the build
await rm(OUT, { recursive: true, force: true });
await cp(DIST, OUT, { recursive: true });

// The per-language entry pages (`/wallet/en/` …, src/pages/[lang]/index.astro) are web links:
// nothing in the extension opens them, and their inline island scripts are never externalised.
for (const code of LANG_CODES) await rm(join(OUT, code), { recursive: true, force: true });
// WalletConnect's universal link page (src/pages/wc.astro) is the web wallet's: an extension
// is never opened by a link.
await rm(join(OUT, 'wc'), { recursive: true, force: true });

// What installs the WEB wallet on a phone (src/lib/installable.ts): the extension has its own
// service worker and is installed from the store, so the manifest and the page's worker go.
await rm(join(OUT, 'manifest.webmanifest'), { force: true });
await rm(join(OUT, 'app-sw.js'), { force: true });

await mkdir(join(OUT, 'assets'), { recursive: true });

// externalise inline <script> blocks (MV3 CSP forbids inline scripts). Applied to
// every extension HTML page: the popup (index.html) and the dapp-approval window.
// The alternation eats HTML comments first and hands them back untouched, so a
// comment that merely *mentions* a script tag can't open a bogus match and swallow
// the real tag that follows it (which silently dropped a module script before).
let n = 0;
async function externaliseInlineScripts(pagePath: string): Promise<string> {
  let src = await readFile(pagePath, 'utf8');
  const jobs: Promise<void>[] = [];
  src = src.replace(/<!--[\s\S]*?-->|<script>([\s\S]*?)<\/script>/g, (m: string, code?: string) => {
    if (code === undefined) return m; // HTML comment — leave as-is
    const file = `inline-${n++}.js`;
    jobs.push(writeFile(join(OUT, 'assets', file), code, 'utf8'));
    return `<script src="/assets/${file}"></script>`;
  });
  await Promise.all(jobs);
  return src;
}

const htmlPath = join(OUT, 'index.html');
// ...and so does the page's link to that manifest, which would only 404 in the popup.
const baseHtml = (await externaliseInlineScripts(htmlPath)).replace(/<link rel="manifest"[^>]*>/, '');

// Full visual effects stay ON in the extension (glass, blobs, glow, hover, popIn).
// The old "lite" downgrade is gone: the popup crash was traced (step-by-step bisect)
// to navigator.registerProtocolHandler running in the store boot — not the GPU —
// and that call is now web-only (see store.ts registerStellarHandler).
//
// popup sizing: a fixed, comfortable frame for the browser action popup.
// --shell-h pins the app's full-height layout to a determinate 600px instead of
// 100vh — an auto-sizing MV3 popup + a viewport-relative height makes Chrome kill
// the renderer for a bad IPC message (reason 219 → "se ha bloqueado"). That one is
// a real MV3 popup bug (unrelated to effects), so the fixed frame stays.
const popupStyle =
  '<style>html,body{width:400px;height:600px;overflow:hidden}:root{--shell-h:600px}</style>';
await writeFile(htmlPath, baseHtml.replace('</head>', `${popupStyle}</head>`), 'utf8');

// Side panel (Chrome) / sidebar (Firefox): same app, but the panel is a real,
// user-resizable viewport — full width/height instead of the popup's fixed frame.
// 100vh is safe here (only the auto-sizing action popup has the IPC issue above).
// --frame-max:100% makes the app column FILL the panel (no black gutters): the
// default caps it at 440px and centres it, which reads as wasted space in a
// sidebar. !important outranks the ≥680px media queries in the bundled CSS.
const sidepanelStyle =
  '<style>html,body{width:100%;height:100vh;overflow:hidden}:root{--shell-h:100vh;--frame-max:100% !important}</style>';
await writeFile(join(OUT, 'sidepanel.html'), baseHtml.replace('</head>', `${sidepanelStyle}</head>`), 'utf8');

// Dapp-approval window (approve/index.html): same CSP externalisation, but none of
// the popup-only lite/sizing tweaks — it's a normal window with its own light styles.
const approvePath = join(OUT, 'approve', 'index.html');
if (await exists(approvePath)) {
  await writeFile(approvePath, await externaliseInlineScripts(approvePath), 'utf8');
}

// Provider plumbing: page-injected provider (window.cosmosWallet) + content-script
// bridge + background service worker. Copied verbatim from extension-src/.
for (const f of ['content.js', 'sw.js']) {
  await cp(join('extension-src', f), join(OUT, f));
}
// The EVM provider announces itself with the Cosmos mark (EIP-6963 wants a data: URI); it is
// written in here from the favicon rather than kept as a second copy in the source.
const ICON_PLACEHOLDER = '__COSMOS_WALLET_ICON__';
const inpage = await readFile(join('extension-src', 'inpage.js'), 'utf8');
if (!inpage.includes(ICON_PLACEHOLDER)) throw new Error(`extension-src/inpage.js: ${ICON_PLACEHOLDER} not found`);
const favicon = (await readFile(join('public', 'favicon.svg'), 'utf8')).replace(/\s+/g, ' ').trim();
const iconUri = `data:image/svg+xml;base64,${Buffer.from(favicon, 'utf8').toString('base64')}`;
await writeFile(join(OUT, 'inpage.js'), inpage.replace(ICON_PLACEHOLDER, iconUri), 'utf8');

// Camera-permission helper page. Extension POPUPS often can't display the camera
// prompt (the popup closes on focus loss), so the scanner offers a button that opens
// this page in a full TAB — there the prompt renders fine, and the grant persists
// for the whole extension origin (the in-popup scanner works from then on).
const cameraJs =
  "const s=document.getElementById('st');" +
  'navigator.mediaDevices.getUserMedia({video:true}).then((str)=>{str.getTracks().forEach((t)=>t.stop());' +
  "s.textContent='\\u2705 Permiso concedido — esta pesta\\u00f1a se cerrar\\u00e1 sola. / Permission granted — this tab will close itself.';" +
  // Script-opened tab -> it may close itself. No black window left behind.
  'setTimeout(()=>window.close(),900);})' +
  ".catch((e)=>{s.textContent='\\u274c Permiso denegado ('+e.name+'). Act\\u00edvalo desde el icono de c\\u00e1mara en la barra de direcciones y cierra esta pesta\\u00f1a. / Permission denied — enable it from the address-bar camera icon, then close this tab.';});";
const cameraHtml =
  '<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Cosmos Pay · Cámara</title>' +
  '<style>body{background:#080808;color:#fff;font-family:system-ui,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:24px;text-align:center;margin:0}p{max-width:520px;line-height:1.6;font-size:15px;font-weight:600}</style>' +
  '</head><body><p id="st">Solicitando permiso de cámara… / Requesting camera permission…</p><script src="camera.js"></script></body></html>';
await writeFile(join(OUT, 'camera.html'), cameraHtml, 'utf8');
await writeFile(join(OUT, 'camera.js'), cameraJs, 'utf8');

// Store-localised strings (__MSG_*__ + _locales). Chrome/Edge/Firefox and the web
// stores pick the language from the browser UI locale automatically. Keys:
//   appName      — extension name (brand, identical in every locale)
//   appShortName — short_name, shown where space is tight (Chrome limit ≤12 chars)
//   appDesc      — store + chrome://extensions description (HARD Chrome limit ≤132)
//   actionTitle  — toolbar-icon tooltip (localised, more descriptive than the name)
// default_locale is `en`, so `en` MUST define every key referenced by the manifest.
// The wallet holds an address on every network of `src/constants/networks.ts` but one (Aleo), so
// the copy says "30+" rather than a count that goes stale, and names no network first: the
// product is every network the swaps reach, not a Stellar wallet with extras.
const APP_NAME = 'Cosmos Pay Wallet';
const APP_SHORT = 'Cosmos Pay';
type Locale = { desc: string; tooltip: string };
const LOCALES: Record<string, Locale> = {
  en: {
    desc: 'Non-custodial wallet for 30+ networks: send, receive and swap crypto and stablecoins. Your keys are encrypted on your device.',
    tooltip: 'Open Cosmos Pay Wallet',
  },
  es: {
    desc: 'Wallet no custodial para más de 30 redes: envía, recibe e intercambia cripto y stablecoins. Tus claves se cifran en tu dispositivo.',
    tooltip: 'Abre Cosmos Pay Wallet',
  },
  pt: {
    desc: 'Carteira não custodial para mais de 30 redes: envie, receba e troque cripto e stablecoins. Suas chaves são cifradas no dispositivo.',
    tooltip: 'Abra a Cosmos Pay Wallet',
  },
  de: {
    desc: 'Nicht-verwahrende Wallet für über 30 Netzwerke: Krypto und Stablecoins senden, empfangen, tauschen. Schlüssel bleiben verschlüsselt.',
    tooltip: 'Cosmos Pay Wallet öffnen',
  },
  fr: {
    desc: "Portefeuille non dépositaire pour 30+ réseaux : envoyez, recevez et échangez crypto et stablecoins. Clés chiffrées sur l'appareil.",
    tooltip: 'Ouvrir Cosmos Pay Wallet',
  },
};
const DESC_LIMIT = 132; // Chrome rejects a manifest `description` longer than this.
for (const [code, l] of Object.entries(LOCALES)) {
  if (l.desc.length > DESC_LIMIT) {
    throw new Error(`_locales/${code}: appDesc is ${l.desc.length} chars (Chrome limit ${DESC_LIMIT}). Shorten it.`);
  }
  await mkdir(join(OUT, '_locales', code), { recursive: true });
  await writeFile(
    join(OUT, '_locales', code, 'messages.json'),
    JSON.stringify(
      {
        appName: { message: APP_NAME },
        appShortName: { message: APP_SHORT },
        appDesc: { message: l.desc },
        actionTitle: { message: l.tooltip },
      },
      null,
      2,
    ),
    'utf8',
  );
}

/**
 * What Firefox tells the user this extension collects (`data_collection_permissions`).
 *
 * MANDATORY since 3 November 2025 — AMO refuses to validate a submission without it, with
 * the message "The `data_collection_permissions` property is missing". Firefox-only: the
 * key lives under `browser_specific_settings.gecko`, so Chrome never sees it.
 *
 * REQUIRED is the email, and only because onboarding asks for it. Creating the first wallet
 * creates its Cosmos Pay account (`src/features/onboarding/ProfileSetup.tsx`): the email step
 * sends the address a code (`sendProfileEmailCode`) and `finishOnboarding` links that email to
 * the wallet's address (`finishSignIn`). The step can be passed only when the server does not
 * answer, so the extension does not work without it, and AMO's rule is that what the extension
 * needs to work is declared required (the user's call, 2026-11-24, over making the step
 * skippable). Signing in to restore a wallet sends the email the same way.
 *
 * Beyond that, a wallet talks to each network's public node (Horizon and the other chains'
 * RPCs), where its addresses and the transactions it submits are public by construction, and
 * to price and catalogue reads (CoinGecko, Cosmos Pay's asset registry and quotes), which are
 * handed no user data. Keys leave the device only sealed, in the backup that only the person's
 * own doors open (`src/lib/cloudBackup.ts`).
 *
 * Everything listed as OPTIONAL is behind a deliberate user action, and none of it happens
 * to a wallet that never taps it:
 *
 * - `personallyIdentifyingInfo` (required, above) also covers what is optional on top of the
 *   email: linking a Cosmos Pay account posts name + email (`registerCosmosAccount` /
 *   `linkCosmosAccount`), and the fiat on/off-ramp's KYC posts legal name, date of birth, tax
 *   id, address and photographs of an identity document and the holder's face
 *   (`createReceiver`, `uploadKycDoc` in `src/lib/cosmospay.ts`).
 * - `financialAndPaymentInfo` — the same flow registers a bank account, and swaps,
 *   liquidity and payouts go through the gateway with amounts attached. While diagnostics are
 *   on, a wallet with a Cosmos Pay account also registers its public Stellar, Solana, Monad
 *   and Arc addresses (`src/lib/walletAddresses.ts`) — optional, behind the same switch.
 * - `technicalAndInteraction` — the diagnostics in `src/lib/telemetry.ts`: errors, screen
 *   views, request timings and the operations the wallet built, sent to Cosmos Pay while the
 *   person leaves it on (onboarding's box starts checked for a new wallet; Settings → Privacy
 *   turns it off; an install that never answered stays off). It is the one
 *   value Firefox will not accept as required, which matches what it is. This line said
 *   "there is no analytics of any kind" after the diagnostics shipped, so the consent screen
 *   under-claimed — the failure this block exists to prevent.
 *
 * A declaration that over-claims is not "safe" either: it is a consent prompt asking the user
 * to agree to something that never happens. List a value when the code sends it.
 *
 * KEEP THIS HONEST IN BOTH DIRECTIONS. A new endpoint that posts user data adds a value
 * here; an over-broad list trains users to click through the one screen that exists to
 * make them read it.
 *
 * `addons-linter` WARNS that this key needs Firefox 140 (142 on Android) while
 * `strict_min_version` below says 121, and that warning is expected and is not the thing
 * to fix. The key is metadata for a consent screen: Firefox 121-139 ignores it and the
 * extension installs and runs exactly as before, so the floor buys real users on older
 * builds at the cost of one warning. Raising it to 140 would silence the warning by
 * dropping them; DELETING the key to silence it brings back the hard AMO error this
 * whole block exists to fix — "The `data_collection_permissions` property is missing".
 */
const DATA_COLLECTION = {
  required: ['personallyIdentifyingInfo'],
  optional: ['financialAndPaymentInfo', 'technicalAndInteraction'],
};

/**
 * The Cosmos Pay hosts this build actually talks to, as MV3 match patterns.
 *
 * DERIVED from the same two variables the bundle was compiled with, never a second list —
 * the rule and the reason live in `scripts/hostPermissions.ts`, which is where the test
 * can reach them.
 */
const COSMOS_HOST_PERMISSIONS = cosmosHostPermissions([
  env.PUBLIC_COSMOS_GATEWAY_URL || DEFAULT_GATEWAY_URL,
  // The two recovery servers are separate deployments and usually separate hosts, so
  // neither is covered by the two above once a build points them off cosmospay.lat.
  env.PUBLIC_COSMOS_RECOVERY_A_URL || DEFAULT_RECOVERY_A_URL,
  env.PUBLIC_COSMOS_RECOVERY_B_URL || DEFAULT_RECOVERY_B_URL,
]);

function sourceHosts(b: BalanceSource): string[] {
  if (b.kind === 'blockcypher') return ['https://api.blockcypher.com'];
  if (b.kind === 'blockchair') return ['https://api.blockchair.com'];
  return [b.kind === 'sui' ? b.graphql : 'rpc' in b ? b.rpc : b.api];
}

// The Solana and Monad nodes a swap paid from those chains reads and broadcasts through,
// and their test networks, where Home reads test balances and asks devnet for an airdrop.
// Not CORS-exempt otherwise, exactly like the backends above.
const CHAIN_RPC_HOST_PERMISSIONS = [
  ...new Set(
    [
      env.PUBLIC_SOLANA_RPC_URL || DEFAULT_SOLANA_RPC_URL,
      env.PUBLIC_MONAD_RPC_URL || DEFAULT_MONAD_RPC_URL,
      env.PUBLIC_SOLANA_TESTNET_RPC_URL || DEFAULT_SOLANA_TESTNET_RPC_URL,
      env.PUBLIC_MONAD_TESTNET_RPC_URL || DEFAULT_MONAD_TESTNET_RPC_URL,
      // Every other network's balance source and node (`src/constants/networks.ts`) and its test
      // network's (`src/constants/testnets.ts`), and the two balance APIs named by coin rather
      // than by URL there.
      ...[...Object.values(NETWORKS), ...Object.values(TESTNETS)].flatMap((n) => (n?.balance ? sourceHosts(n.balance) : [])),
      // What a sender (`src/lib/send/`) reaches beyond a balance source: Zcash's node and its
      // other coin lists, Cardano's Ogmios pass-through, Hyperliquid's exchange host.
      ZCASH_NODE_RPC,
      ZCASH_INSIGHT_API,
      ZCASH_ZECBLOCK_API,
      CARDANO_ENDPOINTS.mainnet.ogmios,
      CARDANO_ENDPOINTS.testnet.ogmios,
      HYPERCORE_API.mainnet,
      HYPERCORE_API.testnet,
    ]
      .map(hostPattern)
      .filter((p): p is string => p !== null),
  ),
];

// MV3 manifest
const manifest = {
  manifest_version: 3,
  name: '__MSG_appName__',
  short_name: '__MSG_appShortName__',
  version: VERSION,
  description: '__MSG_appDesc__',
  default_locale: 'en',
  action: {
    default_popup: 'index.html',
    default_title: '__MSG_actionTitle__',
    default_icon: { '16': 'icons/icon-16.png', '48': 'icons/icon-48.png', '128': 'icons/icon-128.png' },
  },
  icons: { '16': 'icons/icon-16.png', '48': 'icons/icon-48.png', '128': 'icons/icon-128.png' },
  // Chrome uses `service_worker`; Firefox (MV3) uses an event-page `scripts` list.
  background: TARGET === 'firefox' ? { scripts: ['sw.js'] } : { service_worker: 'sw.js' },
  // storage: SW <-> approval-window public "mirror" (address + network + approved origins).
  // clipboardRead: paste a QR image straight from the clipboard in the scanner.
  //   It also lets the wallet find a site's WalletConnect link the person copied (lib/wcAutoLink.ts).
  // activeTab: read the WalletConnect QR on the tab the wallet's icon was clicked over
  //   (lib/screenQr.ts); no install warning, and no tab the person did not point it at.
  // sidePanel (Chrome-only permission): the wallet as a persistent side panel.
  permissions: ['storage', 'clipboardRead', 'activeTab', ...(TARGET === 'chrome' ? ['sidePanel'] : [])],
  // Address bar: `pay <web+stellar:…>` hands a SEP-7 link straight to the wallet.
  omnibox: { keyword: 'pay' },
  // Sidebar mode — same app at full viewport (sidepanel.html). Chrome exposes it in
  // the side-panel picker / action context menu; Firefox under View → Sidebar.
  ...(TARGET === 'chrome' ? { side_panel: { default_path: 'sidepanel.html' } } : {}),
  ...(TARGET === 'firefox'
    ? {
        sidebar_action: {
          default_panel: 'sidepanel.html',
          default_title: '__MSG_appName__',
          default_icon: 'icons/icon-48.png',
          open_at_install: false,
        },
      }
    : {}),
  host_permissions: [
    'https://horizon.stellar.org/*',
    'https://horizon-testnet.stellar.org/*',
    'https://friendbot.stellar.org/*',
    'https://api.coingecko.com/*',
    ...COSMOS_HOST_PERMISSIONS,
    ...CHAIN_RPC_HOST_PERMISSIONS,
  ],
  // Inject the provider bridge into every web page so dapps can find window.cosmosWallet.
  content_scripts: [
    { matches: ['http://*/*', 'https://*/*'], js: ['content.js'], run_at: 'document_start', all_frames: false },
  ],
  // inpage.js is fetched by the content script and injected into the page's MAIN world.
  web_accessible_resources: [{ resources: ['inpage.js'], matches: ['http://*/*', 'https://*/*'] }],
  content_security_policy: {
    extension_pages: [
      "script-src 'self'",
      "object-src 'self'",
      "img-src 'self' data:",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com",
      // `https:` = any TLS host, and that is deliberate: the wallet lets the user
      // point at their own Horizon (validated as https by lib/validate.ts) and at
      // developer-mode endpoint overrides, so the set of hosts is not knowable at
      // build time. The named hosts that used to follow it were decorative — the
      // wildcard already admits them — and reading them as an allowlist is exactly
      // the false guarantee worth removing. Scripts stay locked to 'self'. The WalletConnect
      // relay is a WebSocket, which `https:` does not admit: its origins are named.
      `connect-src 'self' https: ${WC_RELAY_ORIGINS.join(' ')}`,
    ].join('; '),
  },
  // Firefox-only keys. On Chrome these trigger "unrecognised key" warnings and
  // protocol_handlers needs a non-stable channel — so we add them ONLY to the
  // Firefox build. Registers the web+stellar: (SEP-7) handler -> index.html?uri=…,
  // which the app already reads (readIncomingSep7).
  ...(TARGET === 'firefox'
    ? {
        protocol_handlers: [{ protocol: 'web+stellar', name: 'Cosmos Pay', uriTemplate: 'index.html?uri=%s' }],
        browser_specific_settings: {
          gecko: {
            id: 'cosmos-wallet@cosmospay.app',
            strict_min_version: '121.0',
            data_collection_permissions: DATA_COLLECTION,
          },
        },
      }
    : {}),
};
await writeFile(join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');

console.log(`✓ ${OUT}/ ready [${TARGET}] (${n} inline scripts externalised, provider + approval window wired). Load it as an unpacked extension.`);
// Printed because it is the one manifest field a build can get wrong SILENTLY: the popup
// then reaches nothing and reports it as the backend being down. Read it on every build.
console.log(`  backends: ${COSMOS_HOST_PERMISSIONS.join(' ')}`);
