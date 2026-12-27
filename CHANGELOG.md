# Changelog

All notable changes to Cosmos Pay are documented here.
Generated from [Conventional Commits](https://www.conventionalcommits.org) by [git-cliff](https://git-cliff.org).
## [1.30.1] - 2026-12-27

### Bug Fixes
- Native libraries with known advisories (6b91c9b)

### Miscellaneous
- Bump the minor-and-patch group across 1 directory with 2 updates (f4c12dc)

### Dependencies
- Keep one copy of noble, and hold TypeScript at 6 (da1fff9)
- Move to Astro 7.5 (9f27861)

## [1.30.0] - 2026-12-26

### Features
- Read balance and coins from ZecBlock when the others refuse (6772164)

### Bug Fixes
- Add NU8 so ZEC sends work again (f7f9a19)
- Clear the advisories that blocked the release (e389512)
- Close sheets only with their X or Escape (ee60651)
- Ask ZecBlock for the Zcash network only (f9c39b1)
- Stop reading ZecBlock's coin list after 20 pages (9153b59)

### Miscellaneous
- Bump the minor-and-patch group with 11 updates (bc45420)

### Documentation
- Circle grant implementation plan (Arc + USDC) (6ea2960)

### CI/CD
- Build native binaries only on production releases (8044b9e)

## [1.29.2] - 2026-12-16

### Bug Fixes
- Offer the email door, never SEP-30's sponsored signers (cbfd297)

### Miscellaneous
- Sync the community server spec (v1.23.0 app logo fields) (29940ab)

## [1.29.1] - 2026-12-16

### Bug Fixes
- Pin css-what to 8.1.0 and sync the server spec (6429b0a)

### Miscellaneous
- Bump the minor-and-patch group with 2 updates (857bf47)

## [1.29.0] - 2026-12-10

### Features
- Diagnostics on by default for new wallets; register every chain address (c9e6ea4)
- Address registration follows the diagnostics switch (21fa7b5)
- The diagnostics switch says it also shares the wallet's addresses (1116fbc)
- Solana namespace and EIP-5792 calls (21d3318)
- Links, 1-Click Auth, Link Mode and connection states (152e748)
- Pay a shop's WalletConnect Pay link (off until PUBLIC_WALLETCONNECT_PAY=on) (947a54b)
- Views survive a closed popup, the email door files itself, and the extension finds WalletConnect links (ef26408)

### Bug Fixes
- Every icon is the new C, and the installed app is called Cosmos Pay Wallet (07596ef)
- Keep the constants import-free for the extension build (f050407)

## [1.28.0] - 2026-12-08

### Features
- Slide the tab panel sideways on a tab change (9794a26)
- Ease the tab slide instead of pushing pages edge to edge (22f59e9)
- One kind of row on every network, Stellar's trustlines as switches (73a5a03)
- Included assets at the bottom, their switch locked on (98e85dd)

### Bug Fixes
- Search and network selector on one row on a phone, as in the swap (f2c7cc8)
- Make the web wallet installable on a phone (bc15152)

## [1.27.1] - 2026-12-08

### Miscellaneous
- Bump astro (024cac6)

## [1.27.0] - 2026-12-08

### Features
- Route out of Stellar through USDT0 when the cross-chain route refuses it (f5d531b)
- Route USDC out of Stellar through the USDC bridge when it is cheaper (7c5296e)
- Send the USDC bridge submit token and sync the gateway contract (c2724dc)
- Show every operation in Activity, not only Stellar's history (6f65992)
- Cosmos Hyperbridge, one commission for chained bridges (5669b5a)
- Name chained bridges Cosmos Starlane (9c8a302)
- Type the amount to receive (6607e90)
- Network filter beside the token picker's search (39abb3a)
- Tighter panels, the new balance, spendable first, and motion on the quote (601e85f)

### Bug Fixes
- Show a cross-chain swap's output as pending until it arrives (e312b2b)
- Hold back today's network fee, not the whole cap, from a coin's max (a840a2f)
- Drop the relay note and say the minimum when the amount is too low (125e971)
- The swap button just says "Swap" (044f53e)
- Drop the hidden status that repeated the button (6367956)
- No ring around the amount inside its panel (776b5b0)
- Reduced motion drops the movement, not the easing (77331a7)
- The flip arrows turn even with reduced motion (ead847a)
- A bottom sheet still slides up with reduced motion (daf9e24)
- Close at once when closed before it ever opened (3b38fec)
- Reduced-motion rules style only the sheet's own panel (c049da6)
- Name the commission as Cosmos Pay Wallet's (03366db)
- The commission is Cosmos Payment Gateway's (e988088)
- The slippage choice is a bottom sheet on a phone (161c8e4)
- Compact asset pill: smaller name, network right under it (4ca957d)
- Name the picker's network filter on a phone (c9cddc7)
- A sheet's state styles only its own panel (6bdf73b)
- The pay list shows the total as a bare figure, no label (9cfd791)
- Every held row on the pay side shows its total, equal or not (238360e)
- No gap under the folded swap details (14bd67c)

### Miscellaneous
- Bump the minor-and-patch group across 1 directory with 10 updates (d6d6125)
- Sync the community server contract from dev (953cb62)
- Sync the community server's spec from dev (6396f16)

### Documentation
- Record the user's call in CLAUDE.md (c500c4f)
- Cite the network selector sheet by its full path (6074ad0)
- Record the user's call in CLAUDE.md (178a6c8)

### Styling
- Quieter lines, and every close is a bare X (31959e5)
- No divider lines around the rate and its details (c776f79)

### Dependencies
- Keep Tauri on 2.12 and astro on 7.4.13 in this update (5f8c197)

## [1.26.0] - 2026-12-06

### Features
- Link addresses and transactions to Cosmos Explorer (efe6227)

### Bug Fixes
- Lower the app password rule to 6 characters (50339c5)

### Miscellaneous
- Bump the minor-and-patch group with 5 updates (072b118)
- Sync the community server contract with its main (v1.18.0) (29020a1)

### Testing
- Find the password field by its 6-character placeholder (129288e)

## [1.25.0] - 2026-11-25

### Features
- Offer email recovery on Home instead of recovery signers (f079868)

## [1.24.0] - 2026-11-25

### Features
- Charge with QR in local money (32af6c2)
- Take QR charges paid by bank transfer (b1ea4cf)
- Read a processing charge as in progress (cd8c86b)

### Bug Fixes
- Match the bank transfer account form to the server's contract (2aaf11a)
- Only the API marks a QR charge paid (dc808a3)
- Pin a charge's QR page to the configured payments site (cf81070)
- Describe how a charge is paid without promising a bank transfer (b8feff4)
- An unexplained transfer account error hides the card (3c43701)
- The toolbar icons wear the new Cosmos mark (b3d155a)
- Put the name inside greetings that end in a mark (d7bd6ca)
- The connect card names the Cosmos Pay account, not a Stellar key (5aea080)
- A restored wallet keeps its addresses on every network (89d5e3a)
- Stellar, Solana and Monad no longer lead the network lists (5e1d820)

### Miscellaneous
- Sync the community server contract from its dev (e501b49)
- Add the bank transfer fields and routes by hand (7b3868b)
- Sync the community server contract from the bank transfer PR (b80e825)
- Sync with the community server's dev spec (bank transfers) (c80184e)

### Refactor
- Charge figures in the app's number format (e01330d)

### Documentation
- Drop the network list from the store description (8dcdf73)
- The store description in all five languages (aaec871)

### Dependencies
- In-range updates (tauri 2.12.5/2.12.6, @astrojs/react 7.1.9, playwright 1.65.1) (2d0bd01)

## [1.23.1] - 2026-11-24

### Bug Fixes
- Astro 7.4.12 on compiler 0.5.2, which the web server's CPU can run (fb33e24)

## [1.23.0] - 2026-11-24

### Features
- Ready the Cosmos Pay Wallet store update (388183c)

### Bug Fixes
- Astro 7.4.13 for GHSA-r3h5-4585-7x3w (99198fc)

### Miscellaneous
- Sync the community server spec (b787095)

## [1.22.0] - 2026-11-13

### Features
- Sign a service's SEP-10 login from the sign screen (e0d64ae)

### Bug Fixes
- Never sign a recovery server's login from the sign screen (4ec4df5)

### Miscellaneous
- Sync the community server spec (d052365)

## [1.21.0] - 2026-11-12

### Features
- Buy and sell with local money without a Cosmos Pay account (304fed8)
- Buy and sell with local money from More and from Receive (b245388)

### Bug Fixes
- Point the terms and privacy links at pages that answer (816ad15)

### CI/CD
- Checksums and provenance on every release, no debug APK, no dev prereleases (de59050)

## [1.20.0] - 2026-11-11

### Features
- Buy and sell with local money through the Cosmos Pay API (577ba53)
- Read and check what a site asks of the 0x account (a0f6218)
- An EIP-1193 provider for the EVM account (0a23e58)
- Approve EVM connects, transactions and signatures (822eb78)
- Pairing URIs, session namespaces, Verify and request routing (5ded6e3)
- Sessions and requests as a store slice, signed behind the gate (5463333)
- Pair by QR or link, approve sessions and requests in the app (d04376d)
- Compile Cosmos's project id in as the default (21cda9e)

### Bug Fixes
- Write the extension's mirror under one lock, from a fresh read (3d093bc)
- Acknowledge every allowance, unknown token and typed signature (7c07d8c)
- Walk a typed-data type graph once per type (a495240)
- Open a ramp window only on the marketplace origin, for us (ba17ccf)
- Separate grants, typed data shown as signed, no hidden text (4f2a6c3)
- Keep the warnings and the answer in view on the request sheet (2566b6d)

### Miscellaneous
- Keep sw.js a text file (0093400)
- Sync the community server contract (ac9371f)

### Performance
- Keep the secp256k1 curve out of the boot chunk (7462d5e)

### Refactor
- Move the swap widget's look into styles/ui (f0cbcdb)
- Read a site's EVM request in one shared module (8c4d88e)

### Documentation
- The fiat ramp goes through the Cosmos Pay API (7203e7a)
- Every build reaches the EVM account by WalletConnect too (8e5a530)

### Testing
- Drive the EVM provider end to end; document its rules (935a121)
- A real round trip over the public relay (0a48652)

### Build System
- Admit the relay in the extension and Tauri CSPs (cfd3579)

## [1.19.1] - 2026-11-09

### Bug Fixes
- Read the USDT0 submit's real answer, refresh balances after every operation (3491eaa)

## [1.19.0] - 2026-11-09

### Features
- Enhance navigation by adding history tab and updating button actions (9e909f5)
- Add account shortcuts and enhance navigation functionality (b305e00)
- Add new translations for profile, swap, and notifications sections to enhance multilingual support (98e5490)
- Implement NotificationRow component and update HomeNotifications for improved notification handling and UI presentation (e7b48bb)
- Add ink effect handlers for button hover interactions to enhance user experience (253e624)
- Send Stellar USDT0 through the USDT0 bridge (3bee512)

### Bug Fixes
- Update ThemeIcon description and adjust SVG structure for improved clarity (5709a9e)
- Reorder theme options to ensure 'system' is listed last (decc87c)
- Let PrimaryButton submit its form (5c02d6f)
- A swap from the commission wallet itself is not overcharged (ca86692)

### Miscellaneous
- Sync the community server contract (3a941e5)

### Refactor
- Remove unused inkHandlers import and clean up button click handler (43ddc4a)
- Streamline shortcuts and update navigation actions (77d9c2f)
- Enhance navigation structure by adding shortcuts and improving accessibility (02e5844)
- Remove unused inkHandlers import and simplify button click handler (a7cb6e2)
- Remove unused inkHandlers imports from buttons and enhance button type handling (53b7825)
- Standardize border colors across components and update hover effects for consistency (92d47ef)
- Enhance accessibility and structure by updating semantic elements and improving ARIA attributes across various components (c878bf4)
- Unify border styles and enhance hover effects across wallet components for improved consistency and accessibility (a4b58ed)
- Update connected sites, recovery, and settings styles for improved consistency and accessibility, including border adjustments and hover effects (4460f15)
- Standardize border colors across onboarding components for improved consistency and accessibility (1811236)
- Unify border styles and hover effects across money components for improved consistency and accessibility (b16912e)
- Enhance layout and styling consistency across asset management components, including button sizes, border adjustments, and responsive design improvements (d56f486)
- Update button styles, border colors, and hover effects across various components for improved consistency and accessibility (1c7493c)
- Enhance Cosmos Pay integration styles with improved layout, button dimensions, and responsive design adjustments for better user experience (0228714)
- Streamline button and input styles, unify border colors, and enhance hover effects for improved consistency and accessibility (0a20cc8)
- Unify border colors in fiat components for improved consistency and accessibility (cc4cb0b)
- Standardize border colors in liquidity components for improved consistency and accessibility (1642669)
- Simplify component logic and enhance UI presentation by removing unused elements and improving conditional rendering for better clarity (bd1c886)
- Remove unused ink handling logic to streamline codebase and improve maintainability (52099a8)
- Update transition properties and color handling for action elements to enhance visual feedback and consistency (a9141d1)
- Enhance hover and active states for home add button with transition effects for improved user interaction (a6fd43c)

## [1.18.1] - 2026-11-08

### Miscellaneous
- Bump astro from 7.4.3 to 7.4.5 in the minor-and-patch group (f4aa205)
- Sync the community server's spec (Monad swap txHash) (ae3925e)

## [1.18.0] - 2026-11-06

### Features
- Buy stablecoins with local money through the P2P widget (28623a1)

### Miscellaneous
- Sync the community server's spec (P2P ramps) (b53e27f)

### Documentation
- Bring the READMEs up to date with the wallet as it is (cab6470)

## [1.17.1] - 2026-11-05

### Bug Fixes
- Say why a pasted XDR cannot be signed (bcd98ba)

### Miscellaneous
- Sync the community server contract (fcc9b0e)

## [1.17.0] - 2026-11-02

### Features
- A 1200x630 share card for the web wallet (b4d96b4)

## [1.16.0] - 2026-11-02

### Features
- Open in English by default and take the language from the link (3755b4c)

### Miscellaneous
- Sync the community server contract (8feacb1)

### Documentation
- Say the wallet opens in English, not in the device's language (0102f22)

### Testing
- Open the wallet with ?lang=es instead of relying on the locale (66de9a2)

## [1.15.0] - 2026-11-01

### Features
- Flat matte design system and redesigned onboarding (WIP) (8193db7)
- Step navigation, easy recovery, wallet import and email restore (ebce36f)
- Figma navigation, Home, Wallet tab, More and a one-step add wallet (6bda132)
- Send and receive per network, asset details, and the old look retired (3ca2d04)
- Every screen on the new pieces, and the copy in tú (b064e6e)
- Create the Cosmos Wallet account with the wallet (e0b6817)
- Every network NEAR Intents settles, not Stellar with extras (a16446f)
- PC layout, kept session, every network in Home, Send, Receive and Swap (75d8ca0)
- Send on every network the wallet holds an address on (1512868)
- Switch investing off for now (76acc18)

### Bug Fixes
- Recovery one tap from the Wallet tab, Earn cards drawn as cards (efae70d)
- Drop the dead devnet airdrop, and the passkey e2e reads v4 backups (a6fd969)
- No gateway key never blocks onboarding; bound sends to their chain (c964629)
- Ask Solana about a Fogo blockhash only after it could know it (70164fc)
- Sign a pasted transaction for the network it was made for (159aff4)

### Dependencies
- Bump astro to 7.4.3 and @astrojs/react to 7.1.2; declare esbuild (3250f73)

## [1.14.0] - 2026-10-28

### Features
- Sign by hand for an account this key signs for (a sub-account) (5d16e60)

### Bug Fixes
- Store the deploy scripts with LF line endings (90fbf73)
- Another account's envelope must be this key's alone and authorize only that account (c14c2e6)
- Clear the production dependency audit (c32dd02)

### Miscellaneous
- Pull the latest release from the server instead of pushing from CI (5e3fb3b)
- Sync the community server contract from dev (e70b027)

### CI/CD
- Deploy the web build to cosmospay.lat/wallet on every push to main (7e7e3f4)

### Dependencies
- Bump the minor-and-patch group (12 updates) (2251ab5)

## [1.13.1] - 2026-10-07

### Miscellaneous
- Point the default recovery servers at reserv001 / reserv002 (a9c2986)

## [1.13.0] - 2026-10-07

### Features
- Enhance backup recovery process with new key handling and server integration (fc3c300)
- Integrate Solana and Monad support into portfolio management (dbbc9bc)

### Bug Fixes
- Update syn to version 2.0.119 and yoke-derive to version 0.8.4 (2466494)
- Patch runtime advisories and sync the community server contract (01900e8)

## [1.12.0] - 2026-10-04

### Features
- Add optional app password for wallet backup and recovery (e07298e)
- Implement Argon2id for cloud backup encryption and enhance password criteria (31cd4cd)
- Add cross-chain swap functionality with NEAR Intents support (fa26717)
- Add cross-chain swap functionality with NEAR Intents support (923d278)
- Implement chain swap functionality for Solana and Monad (26d1f0e)
- Implement email recovery for wallet backups (99d7346)
- Implement retry mechanism for network errors in API calls (53c9a89)
- Add support for testnet chain sending and recovery (d681156)

### Bug Fixes
- Align the tauri-plugin-opener crate with its npm package, sync server spec (fb312a5)

### Refactor
- Update public key fetching to use gateway API (53a0fa7)

### Testing
- Follow the 12-character minimum on the password placeholder (5451665)
- Assert the v4 Argon2id backup box on sign-in (8ad612c)

### Dependencies
- Bump stellar-sdk and tauri plugin-opener, patch audit findings (4d584cd)

## [1.11.1] - 2026-09-27

### Miscellaneous
- Sync the community server contract (59be7b9)

## [1.11.0] - 2026-09-27

### Features
- Add yield protocol directory (ce4d470)
- Integrate DeFindex vaults in wallet (e3e1a4a)
- Surface BlindPay ramps on home (de6570e)
- Implement dev icon handling for local builds across platforms (cb972dc)
- Eliminar componente y estilos de inicio de sesión social (b0bfe48)
- Implement sign-in methods UI and functionality (db9314a)
- Mejorar manejo de errores en el proxy de desarrollo y optimizar dependencias (fe7e293)
- Enhance SEP-10 and recovery features (3006f4e)
- Switch the sign-in backend with a flag, not a rewrite (fc61913)
- Implement recovery process with identity tokens and email codes (4151b8b)
- Add OpenAPI sync script and gateway contract tests (e177362)
- Agregar manejo de token de sesión en el proceso de inicio de sesión y recuperación (16aeff7)
- Implement passkey unlock functionality (075c23b)
- Implement passkey creation, retrieval, and status commands (0dc2fcd)
- Agregar soporte para la configuración de MFA en el proceso de inicio de sesión (8c3d1f8)

### Bug Fixes
- Accept human-readable DeFindex amounts (4c06df1)
- Add direct earn route (d57d36b)
- Add explicit ramps action (2991139)
- Use bank funding language for ramps (c6e3bff)
- Adapt to @stellar/stellar-sdk 17 (4ec9ae0)
- Read contract calls with the stellar-sdk 17 XDR shape (399bc71)
- Compile the cosmos plugin against API 36 for tauri 2.12 (5b21bc0)

### Miscellaneous
- Bump @astrojs/react from 6.0.6 to 7.0.0 (fc3c7a8)
- Bump the minor-and-patch group with 2 updates (281320b)
- Bump @stellar/stellar-sdk from 16.3.0 to 17.1.0 (35db486)
- Sync package-lock with dev (47c78b8)
- Sync package-lock with dev (78af29e)
- Sync package-lock with dev (1e99c06)
- Bump @astrojs/react from 6.0.6 to 7.0.0 (a282ce2)

### Refactor
- Remove legacy Pollar tests and add new legacy wallet purge tests (231b8ea)

### Dependencies
- Update npm and Rust dependencies to latest (d356400)

## [1.10.0] - 2026-09-21

### Miscellaneous
- Bump the minor-and-patch group with 3 updates (6fbef9c)

## [1.9.0] - 2026-09-19

### Features
- La wallet pasa a la identidad nueva de Cosmos (5b1958a)
- El nombre en la bienvenida va como lockup SVG, no tipeado (1c2f33e)

## [1.8.0] - 2026-09-16

### Features
- Implement commission handling for swaps, including validation and error messages (2957822)
- Implement social login flow with email verification and access code handling (c9f4933)
- Update Android setup to include necessary packages for successful builds (ede25aa)

## [1.7.0] - 2026-09-10

### Features
- Enhance web signer functionality and improve connected sites management (87bf40a)
- Implement asset registry and public key management (cc54de2)
- Refactor asset issuer management by removing KNOWN_ISSUERS and integrating asset registry for accurate portfolio calculations (e68b394)
- Implement ownership attestation and trace ID for telemetry (9c7f443)

## [1.6.1] - 2026-09-07

### Miscellaneous
- Bump the minor-and-patch group across 1 directory with 5 updates (8997b5f)

## [1.6.0] - 2026-09-07

### Features
- Add styles for GatewayOps and SocialLogin components (3e9fbbd)
- Implement brokered social login flow (39c3a5a)
- Update external link handling and social login flow (85963ce)
- Add diagnostics preference and telemetry reporting (d5cbab1)
- Update README with social login details and enhance package dependencies (d72b460)

### Refactor
- Update device authentication to use vault key instead of app password (add2518)

## [1.5.1] - 2026-08-30

### Miscellaneous
- Bump actions/setup-java from 5 to 6 (#64) (d3f1672)
- Bump android-actions/setup-android from 3 to 4 (#63) (c9ed297)
- Bump the minor-and-patch group with 4 updates (#65) (ab300e6)

## [1.5.0] - 2026-08-25

### Features
- Implement keyboard handling for better UI interaction and footer positioning (679fc21)
- Mejorar la gestión del teclado para una mejor experiencia de usuario y animaciones de interfaz (df55a20)
- Internationalization updates and error handling improvements (3c51fb5)
- Agregar archivos de configuración y bloqueos para la gestión de Gradle en Android (b784f2e)
- Actualizar configuraciones de CI y mejorar la gestión de ventanas en el diseño de escritorio (74c9cdf)

### Bug Fixes
- Unblock the pipeline — missing script, locale-bound tests, target/ in the typecheck (7a35ed0)
- Write android:allowBackup="false" when the manifest has none (a7f4643)
- Build iOS in the release configuration, and drop the MSI on a prerelease (4cca39c)
- Derive the version from the tags, and build every platform on every run (527cbb7)
- Stop xcodebuild's env dump from truncating the iOS error out of the log (bd43575)
- Compile both iOS halves instead of building an .ipa that cannot be built (d17f6d2)
- Restore package-lock.json, corrupted by the Capacitor/Tauri merge (b2f5a20)

### Refactor
- Enhance responsive and device authentication tests (1a658b7)

## [1.4.1] - 2026-08-24

### Miscellaneous
- Bump the minor-and-patch group with 2 updates (#56) (8122517)

## [1.4.0] - 2026-08-20

### Features
- Implement native build workflows for Android and iOS, including version stamping (0c195fa)

### Bug Fixes
- Update references from Podfile to Package.swift in CI workflows (a561c5c)

## [1.3.0] - 2026-08-19

### Features
- Enhance camera functionality and permissions handling (d85b329)
- Add safe area insets and gutter variables for responsive design (1fa5fa0)
- Implement device authentication feature with biometric and passcode support (cf732b0)
- Enhance device authentication and signing gate functionality (1fa445d)
- Enhance password handling and device authentication (6a7c248)

## [1.2.4] - 2026-08-17

### Features
- Implement request response handling with timeout and recovery for service worker communication (9acf979)
- Add Node globals shim for browser compatibility (4ad49d7)
- Implement auto-lock feature and improve network validation (c8c3c14)

### Bug Fixes
- Resolve cited paths case-sensitively so CI and Windows agree (cd1bbef)

### Miscellaneous
- Bump actions/setup-java from 5.6.0 to 5.7.0 (4c759af)
- Bump astro from 7.1.6 to 7.2.1 in the minor-and-patch group (bbb7f62)

### Refactor
- Restructure by feature, extract styles, and harden the signing path (4dc8e66)

## [1.2.3] - 2026-08-12

### Miscellaneous
- Bump android-actions/setup-android from 3 to 4 (93d2883)
- Bump actions/setup-node from 6 to 7 (c8932c8)
- Bump the minor-and-patch group across 1 directory with 12 updates (a65e78e)
- Bump actions/setup-java from 5 to 5.6.0 (d3e66e4)
- Update package.json to add uuid dependency and maintain elliptic override (734a32c)

## [1.2.2] - 2026-07-11

### Bug Fixes
- Revert TypeScript to ^6.0.3 to unbreak `astro check` (9aef408)

### Miscellaneous
- Update GitHub Actions workflows and improve asset handling for Pages deployment (1e5c156)
- Update TypeScript to version 7.0.2 in package.json and package-lock.json (0c75b51)

### CI/CD
- Auto-generate changelogs from Conventional Commits with git-cliff (453020d)

## [1.2.1] - 2026-07-11

### Miscellaneous
- Bump actions/deploy-pages from 4 to 5 (3be084d)
- Bump softprops/action-gh-release from 2 to 3 (af4a42e)
- Bump actions/checkout from 4 to 7 (f555f43)
- Bump actions/setup-java from 4 to 5 (57da55b)
- Bump actions/configure-pages from 5 to 6 (d6586c0)
- Bump the minor-and-patch group across 1 directory with 3 updates (6f451e7)

## [1.2.0] - 2026-07-11

### Features
- Update extension files and localizations for improved user experience (39cf598)
- Update workflows and localization for improved clarity and functionality (4901dc3)
- Add Dependabot configuration for automatic dependency updates and enhance release workflow with security audits (686ed73)

### Bug Fixes
- Downgrade vite-plugin-node-polyfills to version 0.2.0 for compatibility (7ca1f3a)
- Restore vite-plugin-node-polyfills to ^0.28.0 + guard elliptic out of the bundle (2f0eeab)

### Refactor
- Update workflow files for improved clarity and consistency (1a0dc67)
- Update build output paths to use dist/web/ for clarity and consistency (6301452)


