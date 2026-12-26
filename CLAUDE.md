# CosmosPay Wallet — working agreement

## Commands

```bash
npm run dev               # web build, astro dev server
npm run check             # astro/TS type check
npm run test:unit         # node:test, pure modules — runs in CI before the build
npm run test:e2e          # Playwright (also :signin, :passkey — passkey needs a localhost E2E_URL)
npm run test:responsive   # column width 320px → 1920px, probes either side of --desk-min
npm run build:ext         # MV3 extension (build:ext:firefox for Firefox)
npm run desktop:dev       # Tauri desktop — never plain `tauri dev` (skips the dev icon overlay)
npm run android:dev       # also ios:dev; *:init regenerates src-tauri/gen/
npm run openapi:check     # is openapi/community-server.json stale vs the server's spec? (openapi:sync copies it)
```

## Styling: no inline styles, ever

**The `style` attribute is banned in every `.tsx` and `.astro` file.** All styling
lives in `.css` files under `src/styles/`. There are no exceptions — not for
state-driven values, not for per-item computed values, not for CSS custom
properties, not for a one-line tweak.

Components must not accept or forward a `style` prop either. Expose `className`
and let the caller compose a class.

```tsx
// NO
<div className="home-asset-row" style={{ animationDelay: `${i * 0.05}s` }} />
<button style={on ? { background: 'var(--surface)' } : undefined} />

// YES
<div className="home-asset-row" />
<button className={cx('network-dd-item', on && 'is-on')} />
```

Compose class names with `cx()` from `src/lib/cx.ts` — it drops falsy parts, so a
base class plus its conditional modifiers reads as one list instead of a ternary
repeating the base on both branches. It is also how a component folds an incoming
`className` in: `cx('btn-primary', className)`.

### Where a rule goes

Neither `.astro` page carries a `<style>` block; both import stylesheets in
cascade order. **`src/styles/` mirrors the source tree exactly** — a component at
`src/features/money/Send.tsx` has its sheet at `src/styles/features/money/send.css`:

- `src/styles/theme.css` — design tokens only (`--bg`, `--glass-bg`, `--danger`, `--frame-max`)
- `src/styles/base.css` — element resets: `html/body`, form controls, scrollbars
- `src/styles/animations.css` — every `@keyframes`, the press/hover rules, the
  `.stagger-*` ladder, and the reduced-motion block (which must stay last)
- `src/styles/app.css` — utility atoms (`.row`, `.col`, `.g8`, `.f1`, `.min0`,
  `.glass`, `.btn-primary`, `.input`, `.spinner`, `.err-line`, `.spacer`, `.desc`)
- `src/styles/ui/<name>.css` — one sheet per shared primitive
- `src/styles/app/<name>.css` — the shells and their chrome
- `src/styles/features/<feature>/<name>.css` — one sheet per feature file
- `src/styles/approve.css` — document chrome for the approval window only

Name a sheet after what it holds. There is no `shared.css`: four files by that name
meant four unrelated things, and none of them said which.

**A feature may import its own sheet and anything under `styles/ui/` — never another
feature's.** That rule is what moved the exchange-card stack out of the money feature:
liquidity was reaching into `styles/features/money/swap.css` for thirteen classes, so
those classes became `styles/ui/exchange-card.css` and both features import it. If two
features need the same rules, the rules belong in `ui/`, not borrowed across.

A sheet should open with a header comment naming the `.tsx` it dresses — about half
do today, and `tests/unit/paths.test.ts` guards the ones that do by checking the path
resolves. Prefer composing the existing atoms over redeclaring metrics: a full-width
pill button is `className="btn-primary"`, not a fresh 54px/999px rule.

### How to express what used to be inline

| Was inline | Now |
| --- | --- |
| `style={{ background: on ? X : 'transparent' }}` | `.is-on` modifier class |
| `style={{ transform: open ? 'rotate(180deg)' : 'none' }}` | `.is-open` modifier class |
| `style={{ flex: 1 }}` | the existing `.f1` atom |
| `style={{ marginBottom: err ? '8px' : '16px' }}` | `.has-err` modifier class |
| `align === 'right' ? { right: 0 } : { left: 0 }` | `.is-right` / `.is-left` |
| per-index `animationDelay` | `staggerClass(index)` — drop the prop (see below) |
| index-driven position | a modifier class the parent sets |
| content-sized `width: Nch` | a fixed width in the sheet |

Staggered list entrances use the fixed ladder in `animations.css`. Call
`staggerClass(index, dense)` from `src/lib/stagger.ts`; it clamps to
`STAGGER_STEPS`, so rows past the cap share the last delay instead of taking a
computed value. `:nth-child()` is deliberately NOT used anywhere — the rows have
non-row siblings (section headers), so positional selectors would miscount. There are
zero `nth-child` rules in `src/styles/`, and an earlier version of this table told you
to reach for one; it does not any more.

```tsx
<div className={`tap home-asset-row ${staggerClass(index)}`} />
```

Sizes and colours that arrive as props follow the same rule: enumerate the
supported values as classes and type the prop to that union, so an unsupported
value is a compile error rather than a silent missing style. `TokenAvatarSize`
and `SpinnerTone` are the worked examples.

Modifier classes are `.is-*` / `.has-*` and are always written alongside the base
class, never alone. When a modifier has to beat a utility (`.glass`'s animation,
`.glass-soft`'s border), use a compound selector — `.glass.confirm-sign-card` —
so it wins regardless of bundle order instead of reaching for `!important`.

### No JS-side style objects

`src/constants/ui.ts` used to export `C`, `CONTROL`, `CONTROL_H` and `inputStyle`
as `CSSProperties` objects to spread into `style`. **Those exports are gone** — the
file still exists and now holds only plain data (two timings). Colours and metrics
belong in CSS: `.glass` / `.glass-soft` / `.glass-bright` / `.input` /
`.btn-primary` are the class equivalents, and `src/styles/theme.css` is the single
source of truth for colour. Do not reintroduce a TS module of style values — a
constant holding a colour string can only ever be consumed inline.

## The look: flat, matte, ink

The redesign (branch `feat/design-migration`, Figma file "Cosmos Wallet") follows the Figma
screens, the brand manual and snap.cosmospay.lat. Four rules:

- **Flat and matte, drawn in lines.** No gradients, no translucent fills, no `backdrop-filter`,
  no drop shadows, no glow blobs, no idle "breathing" animation — and, the user's rule, no grey
  fills wherever a line will do: a card, a track, a divider, a selected row is `--line` on the
  canvas (`.outlined`), a text field is `--line-strong` (3:1 on `--bg`, WCAG 1.4.11), and a
  popup (sheet, dropdown, toast) is the canvas colour with a line. The old wallet is discarded
  (the user's call): `--glass-bg`/`--glass-soft-bg`/`--danger-soft`/`--nav-bg` are now the canvas
  and `--glass-*-border` the lines, so a class still named `.glass`/`.glass-soft` draws the new
  way; `BackBar` is gone (every screen uses `ScreenHeader`), `.label-up` is the sentence-case
  label, glyphs drawn as icons (✓ › ▼ ⇅ ✎ emoji) are `ui/Icons`, and a list is `ui/ListRow` rows
  between lines. Write new code with the new pieces, never the old names. `base.css` still pills
  every `<button>` with `!important` — draw a row's divider with a pseudo-element, not a
  `border-bottom`, and give a card that is a button its own radius with `!important`.
  Lines are quiet (the user's call, 2026-12-08): `--line` sits a hair above the surfaces, and a
  close is the bare X (`.sheet-close`: no outline, no fill, muted until hovered), the same in every
  sheet and the drawer — never a framed X. A sheet closes only with that X or Escape, never with a
  click on the scrim (the user's call, 2026-12-17).
- **The voice is tú** (the user's call): the Spanish copy never uses voseo ("Prueba", "Ingresa",
  "Puedes", never "Probá", "Ingresá", "Podés").
- **Ink is primary, blue is tertiary.** Primary buttons are solid ink (black in light, white in
  dark); secondary buttons are the 1.5px outline alone. `--brand` is the Figma palette's one
  blue, `#4d66ff`, identical in both themes — never a derived shade. It is for focus rings, the
  active indicator and the outlined button's hover fill, never a button's resting colour.
- **Buttons ink on hover**, like snap's: `.ink` + `inkHandlers` from `src/lib/ink.ts` grow a
  circle of `--ink` from where the pointer entered (`PrimaryButton`/`GhostButton` already do).
  Solid buttons fill with the canvas, outlined ones with the brand blue. Touch has no hover.
- **Every move eases** (the user's rule): transitions and animations use the motion tokens in
  `theme.css` (`--ease-out` in, `--ease-in` out, `--ease-in-out` between, `--dur-quick/base/slow`;
  a long move — a tab's page gliding in, the tabs' line — on `--ease-out-strong`, what it replaces
  leaving on `--ease-in-strong`, never two pages locked together on one symmetric curve)
  — never a bare jump, never `linear` except a spinner's endless turn. A state change on a
  control (colour, border, check) transitions too; a theme flip cross-fades through
  `document.startViewTransition`. Setting `transition` on a button replaces the global press
  transition, so keep `transform` in its list. Check motion from PAINTED frames (headed Chrome +
  CDP screencast), not computed styles: a slide can compute fine and never reach the screen.
  **Reduced motion takes the movement, never the easing** (the user's call, 2026-12-07: with
  Windows' "Animation effects" off, every screen snapped). Under `prefers-reduced-motion` the one
  block in `animations.css` lets only properties that move nothing transition (colour, border,
  opacity…), and re-declares each moving entrance's keyframes as a fade under the same name;
  dropdowns and the centred dialog fade in place and close on that fade (`transitions` in
  `src/lib/motion.ts`).
  A sheet may adjust its own geometry under the query, never switch transitions or animations
  off wholesale — `tests/unit/motion.test.ts` fails on that. Three moves stay on purpose (the
  user's calls, 2026-12-08), each named back in its own sheet: a sheet from the bottom still
  slides up and down (`src/styles/ui/sheet.css`), the swap's flip arrows rotate in place on
  the tap (`swap.css`), and a tab panel slides sideways to the new tab with the tabs' line
  (`src/ui/TabSlides.tsx`, `tab-slides.css`, `tabs.css`; its keyframes are left out of the
  block's fades).
- **Every text colour is AA on `--bg` and on `--glass-bg`.** `--dimmer` is 3:1 and only for
  large figures and marks. Check new tokens with a contrast calculator before adding them.

**Theme.** The preference is `system` (default: follows the device, live), `light` or `dark`
(`usePreferences`: `themePref` / `setThemePref`; `theme` is what is painted). Welcome and Unlock
carry the quick controls (`src/ui/QuickPrefs.tsx`: language sheet + one-tap theme flip);
Settings offers all three. `public/theme-boot.js` paints the first frame before any module
runs and holds its own copy of the storage key and colours — `tests/unit/themeBoot.test.ts`
keeps them equal to `src/state/usePreferences.ts`.

**Language selectors show the flag and the language's own name** (`ui/LangFlag`): Spanish →
Argentina, English → USA, Portuguese → Brazil, German → Germany, French → France — the
user's call, the same as snap.cosmospay.lat. The flag SVGs load lazily; keep them out of
the entry chunk.

**English is the primary language, and a link can carry another** (the user's call,
2026-11-02). The order is a language in the URL (`?lang=xx`, or the entry pages `/wallet/xx/`
that `src/pages/[lang]/index.astro` builds for every code), then the saved choice, then English
— **never the device's**: reading `navigator.languages` is what opened the wallet, and every link
its owner shared, in Spanish. `applyLangEarly` (`src/state/usePreferences.ts`) adopts a URL's
language before the first render, stores it as the choice and takes it off the address bar, so a
reload never undoes a pick made since; `<html lang>` follows the language on screen. Every entry
that boots the app renders `src/app/WalletDocument.astro`, whose share metadata is English on all
of them. `tests/unit/language.test.ts` pins the order. **Nothing on Home or Welcome says "coming
soon"**: a feature that is not ready is switched off and hidden (`EARN_ENABLED`), never labelled.

**A redesigned screen uses only the new pieces — never mix old and new on one screen.**

| New | Replaces |
| --- | --- |
| `ui/ScreenHeader` — `h1` title, muted `desc`; its back arrow goes on the shell's fixed bar (`ui/ScreenBar`), top left | the deleted `BackBar` (back on the right) + `Desc` / `.desc` paragraphs |
| `ui/Tabs` — a WAI-ARIA tablist on a line, the chosen tab on the brand blue (Home, Send, Receive, Markets); the blue stretch slides to a new tab, and `ui/TabSlides` slides the panel with it (Home) | pill strips of `<span onClick>` |
| `ui/ListRow` — ringed line icon, name and line, chevron; rows between lines | glyph rows in a grey card (`OpRow`, deleted) |
| `ui/ChoiceCard` — whole-card option with icon, title, line, chevron | ad-hoc option buttons |
| `ui/Segmented` — one question, two or three equal answers, one always chosen; a radio group with a sliding thumb | tabs or card pairs for a choice whose answer needs explaining before it is taken (`BackupChoice`) |
| `ui/Notice` (`info` / `danger`) — mark + text, may hold a checkbox or a button | `.glass-soft` note boxes, pink warning boxes |
| `.link-btn` — ink, bold, underlined, 44px target | coloured or grey `div onClick` links |
| `PrimaryButton` / `GhostButton` (ink) | `.glass-soft` buttons, per-provider colours |
| `CheckRow` (real checkbox in a label), `Field` (sentence-case muted label) | `div` checkboxes, `.label-up` uppercase labels |
| `ui/Icons` (line icons + `CosmosMark`, `GoogleLogo`, `GitHubLogo`) | emoji and text glyphs as icons (`‹`, `▼`, `✓`, `👋`) |

The onboarding (Welcome → `backup-choice` / `restore-choice` → words or account → lock),
Unlock, the device-unlock offer and Success are done. **The wallet follows the Figma's Home**
(node 1:2, plus its Activity variant 108:272): the bar is Home · Wallet · the QR scanner raised on
the brand blue · Earn · More (`app/navModel.tsx`; the rail marks the active place with the same
blue line). **There is one "More"** (the user's call, 2026-11-24): Home's fourth action, the bar's
last place, the extension menu's and the rail's account entry all open screen `profile`
(`features/wallet/Profile.tsx`, titled "More"): the person, the operations (the ramp first), the
wallets, account, security, app, and the lock. "Lock wallet" is also always in the extension menu
and the rail. Investing (Earn, DeFindex, liquidity) is switched off for now (`EARN_ENABLED` in
`src/constants/features.ts`): `isScreenOn` in `lib/screens.ts` drops its tab from every bar and
keeps `/earn`, history (`canEnter`), a kept session and `store.go` out of its screens. Home is greeting, total balance with its 24h move, four ringed actions, and the tabs
Activos (every network's holdings, a network filter, each token's network coin on its corner) ·
Actividad (in days, `ActivityList`; a send is red, mark and amount, money received is green, a swap
blue, and a commission keeps the ink with its own receipt mark, `FeeIcon` — never a send's arrow) · Análisis (the split by network and asset) · Favoritos.
**Activity is everything the wallet did, not only Stellar's history** (the user's call, 2026-12-07).
Horizon lists Stellar's operations alone, so every flow that signs off it — a send or swap on another
network, a swap that leaves or reaches Stellar, the USDT0 and USDC bridges — records it in the wallet's
own journal (`lib/activityJournal.ts`, kept per wallet and mode by `state/useActivityJournal.ts`), and
an account with its own key also reads its cross-chain swaps from the gateway (`GET
/v1/cross-chain-swaps`) for their status, what arrived and the swaps made elsewhere. `store.activity` is
both beside Horizon's rows (a Stellar transaction recorded there stands for Horizon's rows of it, the
commission aside); Home and History show it, the notifications keep `store.history`. A new flow that
signs records itself before its success screen (`recordSwap` / `recordSend`).
**The Wallet tab** (`features/wallet/Wallets.tsx`) is everything about the wallet itself, so using
several networks is one place: the active wallet's addresses — one row per address, not per network
(the sixteen EVM networks are one 0x account) — with copy and the QR on Receive, the Stellar ledger,
recovery (account recovery, transfer to another device, the phrase) and the wallets on this device. **Adding a wallet is one short flow**
(`features/onboarding/AddWallet.tsx`, the user's call): create (a phrase to keep) or import, a name,
done — sealed under the session's key with the person's own profile, no account, no profile and no
password screen (`prepareNewWallet` / `prepareImportedWallet` → `addWalletToDevice`). Send,
Receive and Swap choose the network with `features/money/NetworkPicker.tsx` — a searchable list
grouped by shared address, in a sheet on a phone and a dropdown on a desktop; thirty-odd networks
do not fit a row of tabs. **One question per step** (the user's
call: a screen with every field was too much at once): `profile-setup` walks
`PROFILE_STEPS` (`constants/onboarding.ts`) — the name, the email, its code, the age and gender,
the two optional consents — as `goStep` stops, under a line per step and "Paso n de 5"; Enter in a
step's field goes on. A new step goes in that list, not as another field on an existing one.
**Using the wallet creates its Cosmos Pay account** (the user's call): the email step sends a
code (`sendProfileEmailCode`, the sign-in's `email/start`), the code step proves the inbox
(`verifyProfileEmailCode`), and `finishOnboarding` ends with the same `finishSignIn` a sign-in
does — signed by the key just sealed, with no backup, since the twelve words are this wallet's
backup — and seals the account's keys with the wallet. Best-effort: the session token lives in
memory only, a failed `finish` never refuses the wallet, and Home's card offers the account again.
A server that does not answer the code (no route, offline) lets the person go on without the
account ("Seguir sin cuenta por ahora"); a refusal with a reason (a cooldown, a bad address) is
said on the step. A wallet added to a device that already has one (`addingWallet`) skips the code
and is created without an account; Home offers it.

**Welcome has no logo and no headline on a phone**: its hero is a provisional video
(`features/onboarding/WelcomeHero.tsx`, files in `public/brand/welcome/`, rendered by the
Remotion project `cosmos-wallet-welcome-motion` outside this repo). An intro plays once per
session, after the boot splash lifts (`lib/appReveal.ts`), and cuts to a seamless loop; one
set per theme, WebM then MP4, the loop's poster as the fallback. To replace it, keep the
file names and that contract. On a desktop window the hero is in the brand panel, so the
column greets instead (`.welcome-head`, shown only in the split by `.auth-only`): the Cosmos C
alone — never the full lockup, the user's call — over a greeting that varies per visit and
with the hour (`welcomeGreeting` in `lib/greeting.ts`, Unlock's pool minus the name and the
"welcome back"). No pause control and no reduced-motion stop, both the user's
call — WCAG 2.2.2 asks for one; revisit with the final hero.

**Before a session the desktop window splits in two** (`AUTH_SCREENS` in `lib/screens.ts`):
the flow on the left in a 480px column, the brand panel (`app/AuthAside.tsx`: the hero motion,
language and theme) on the right. Chrome like the rail: `Shell` renders the panel, CSS shows it
(`shell.css`), and it persists across the steps so the motion never restarts. A screen marks what
the panel replaces with `.auth-chrome` (hidden in the split) and asks to be centred with
`.auth-center`. Every step (`.screen`) is one block centred in that column: the phone's
`.spacer`, which puts the CTA at the bottom edge where a thumb is, becomes a fixed 32px gap
there, so a monitor-tall window does not open half a screen between content and button. A
step taller than the window starts at the top and scrolls (`safe center`). **Design every
step for both** — the phone column and that desktop block — and check both before calling
it done. Chrome that frames the flow (the way back, language, theme) sits in the corners of the
WINDOW on a desktop, not of the 480px column: the column is for reading, the window is the frame.
**And the window scrolls the column** (the user's call): `.screen` is the one scroller, so a
wheel beside it or over the brand panel used to find nothing to move. `Shell` forwards those
(`lib/scrollForward.ts`), and the scroll keys when no control has the focus; whatever scrolls by
itself, a dialog or dropdown, and ctrl+wheel are left alone.
**The split is measured for a desktop** (`src/styles/app/auth-split.css`): phone sizes read small
on a monitor (the user's call) and `zoom` is ruled out, so the split sets one factor `--k` by
window size (1.12 from 1024×720, 1.25 from 1440×860, 1.35 from 1800×900, 1.55 from 2400×1200) and
re-measures the flow's pieces there as phone size × `--k` — column, type, buttons, fields, cards,
icons, the corners. A new piece in a pre-session step gets its line in that sheet too. Popups follow the same rule by device: a `Dropdown` under its trigger on a
desktop window, a `Sheet` from the bottom on a phone — chosen at the tap with `isDesktopLayout()`
(`lib/layout.ts`), the one place JS reads the breakpoint.

**Every screen change inside a flow goes through `navigate`** (the store's `setScreen`), store
actions included: a raw `setScreen` leaves no entry on the back stack, and "back" then skips
the screen's parent.

## Writing CSS here

Ship both the prefixed and unprefixed form of a property when Safari still needs
the prefix (`backdrop-filter`, `user-select`); write them out yourself rather than
trusting the bundler to add them. The CSS minifier is pinned to esbuild in
`astro.config.ts` precisely because the default one deletes declarations — see the
comment there before changing `cssMinify` or `cssTarget`.

The app is a phone-shaped column that also runs as an MV3 popup, a side panel, a
Tauri WebView (desktop and mobile) and a web page, so viewport-relative heights go
through `--shell-h` and the outer margin through the `--gutter` / `--safe-*` tokens in
`src/styles/theme.css`. Never call `env(safe-area-inset-*)` from a component sheet:
the token carries the `0px` fallback calc() needs, and the shell already applies the
insets once — the HORIZONTAL pair on `.shell-root`, because env() measures from the
viewport and would otherwise pad a centered column a notch never reaches, and the
vertical pair on `.shell-content`, so the frame still paints under the status bar.
A screen adds `--gutter` inside that; it does not repeat the insets. `npm run
test:responsive` guards the column across 320px → 1920px.

### The desktop mode is chrome, not a second design

Past `--desk-min` the app takes the WHOLE window: edge to edge, no card and no cap, a
navigation rail down the left edge (`src/app/DesktopNav.tsx`) and the screen column
centred in what is left. A screen built for the narrow column does not know this happened,
and must not — stretching a payment form to 1900px is how a layout pass silently restyles
work nobody re-checked. The frame fills the screen; the reading column inside it stays
capped at `--desk-content-w`.

**Screen by screen, the inside becomes a PC layout too** (the user, 2026-10-29: inside, the
wallet looked like a phone). A screen redesigned for a PC window says so with `wide: true`
in the screen table (`src/lib/screens.ts`); the shell then gives it the whole width beside
the rail (`--desk-wide-w: 100%`, gutters `clamp(32px, 3.2vw, 64px)`) via
`.shell-content.is-wide`, and the screen's own sheet lays it out in columns under
`@media (min-width: 1024px) { .has-desktop-mode .is-wide … }` — use the width for columns, never
for one stretched row. Home is the first: who you are across the top, the balance, actions and
cards in a left column that stays in view, and on the right the tabs with the assets as a table
(asset, price, 24 h, balance, value; each cell placed by column number so a missing one leaves a
gap, figures on one line). Mark a screen `wide` only in the change that gives it that layout, and
check it at 1366 and 1920. The logo at the top of the rail (and of the extension's menu) is a
button to Home, inside the session. Home's header ends with the Stellar network pill — always,
mainnet too — that switches networks (`HomeNetworkButton`), the notifications bell from the Figma
(`HomeNotifications`, `lib/notifications.ts`: payments, swaps and the account's creation from the
loaded history, a count badge on the bell's corner for what came after the last open, kept per wallet and network), and
the settings; each opens a panel under it on a PC window and a sheet on a phone.

**Home's assets are what is held, and the tools are a search and a network selector** (the user:
the old chips showed Stellar, Solana and Monad whatever was held, squashed). `lib/assetList.ts`:
Stellar lists XLM and its trustlines; every other network — Solana and Monad included — only a
balance above zero. `AssetToolbar` is a search (name, symbol or network; every word, accents
aside; `ui/SearchField`, the app's one search box) and a network selector over every network
with an address in the mode: the held ones first with their value and asset count, then the
rest saying "no assets" or "balance unavailable" (a failed read is never shown as zero), A to Z by
name (`lib/networkOrder.ts`): never the registry's order, which would put Stellar, Solana and Monad
first whatever is held. A
network with nothing shows so, with "Receive on …". No chips: thirty-odd networks do not fit a
row. The search takes all the room the selector leaves; "all networks" wears the Cosmos Pay Wallet
mark (`ui/NetworkSelect`, shared with "add an asset").

**Send is one structure on every network** (the user: it was "desestructurada"). What (an asset
card opening every sendable asset of every network the wallet signs on, held first by value and
the rest by network name (`byHolding`, as the filter), with a search — choosing the asset chooses the network: `SendAssetPicker`), to whom (one field, paste and
scan inside; pasting a SEP-7 link fills the draft), how much (one field, the code and "Max"
inside; worth and available under it), Stellar's memo folded until asked for or set, then the
button — docked over the keyboard on a phone, right after the form on a PC window. The pieces are
`features/money/SendParts.tsx`; Stellar and `ChainSendForm` both use them. No network picker and
no percentage chips.

**Receive is laid out like Send**: the network card (`NetworkPicker variant="card"`, its line
"same address on N networks" or the coin; the panel grouped by shared address), then the QR on
the canvas with the network's mark over its centre — generated at error correction `H` for that
(`qrDataUrl(text, 'H')`; verified decoding with jsQR) — the whole address, copy and share, and a
plain note (not an error) that only this network's assets arrive. On a PC window the QR stands
beside the address.

**Swap works like the developer platform's swaps** (the user's call): one widget (`Swap.tsx`) —
"you pay" / "you receive" panels with a token button naming its network, the flip on their seam,
the quote following the inputs on its own (debounced, refreshed while it sits, quoted whatever
the balance; an answer for stale inputs dropped), an estimate from NEAR Intents' prices before it,
**either amount typed** (the user's call, 2026-12-07: "quiero poder escribir cuanto quiero recibir"):
every route is quoted by the amount PAID, so typing what to receive searches for what to pay with real
quotes (`lib/swapReceive.ts`: at most `RECEIVE_MAX_QUOTES`, taken within `RECEIVE_SLACK_BPS` over the
figure, else the screen says what the closest quote delivers) and the swap goes for the amount found,
with its quote; the flip carries the typed figure across with its token,
the rate (tap to invert; its arrows turn) with the details folded under it, no divider lines between
them (they unfold; both move
even with the system's reduced motion, the user's call, 2026-12-08), slippage in the header's gear
(Auto, 0.5, 1, 2%) threaded through every quote AND its swap, and one button that says what is
missing; quote errors show under it, never as toasts. The receive panel ends with the balance the
swap leaves (`balanceAfterSwap`; none when that balance was never read), and the pay side's list
leads each held token with what it can pay and its total under it, small, on every row. Routes are `lib/swapCatalog.ts` (the platform's
catalogue, unit-tested): Stellar DEX / Jupiter / Kuru Flow within Stellar, Solana, Monad; NEAR
Intents across networks or within any network without a market. The wallet PAYS only from networks
it signs on (off the three markets, only the coin or a registry token — `sendNetworkTransfer`'s
rule; EVM and Fogo origins fund the deposit through `submitCrossChainFromNetwork`) and RECEIVES only
on its own addresses. A test network swaps on Stellar's market only. **Stellar's USDT0 has a route of
its own, ahead of NEAR Intents** (`lib/usdt0.ts`, the platform's): the bridge's OFT moves it 1:1 to the
EVM networks `GET /v1/usdt0/routes` lists — USDT on Ethereum, USDT0 elsewhere — as one Soroban
transaction the gateway builds, the bridge's fee paid in XLM (the button asks for it before the
quote is taken). Its destinations are the network's NEAR-listed USDT / USDT0, or a token only the
bridge reaches (`USDT0_BRIDGE_TOKEN`, never `null`, which is a coin); a destination, never a source.
The copy says "USDT0 bridge", not the protocol's name. Not ported from the platform: a recipient
other than the wallet, a token pasted by address.
**When the cross-chain route will not take Stellar, the swap goes through the USDT0 relay**
(`lib/usdt0Relay.ts`; the user's call, 2026-12-07: only then, and automatic even if it costs more).
Every quote asks the direct route first, and only its own refusal (`provider_error`, or its outage)
hands the pair to the relay, so the swap goes back to the direct route by itself. Three legs:
Stellar's market to USDT0 (adding the trustline first when it is missing), the bridge to a relay in
`USDT0_RELAYS`, and the cross-chain route from there. The bridge pays the last leg's deposit address
directly, so nothing is signed on the EVM side. One confirmation signs the Stellar transactions; leg 2
bridges what leg 1 actually credited, re-quoted and held to the commission rate and XLM ceiling the
person saw; the last leg is checked like every cross-chain swap (our recipient, our refund on the
relay, its amount, an estimate not under the confirmed minimum). A relay row is the bridge's peer's
`token()` read on chain, never a server's list. A failure after leg 1 leaves USDT0 in the account,
and the screen says so.
**Stellar's USDC to USDC elsewhere always takes the cheaper of two routes** (the user's call,
2026-12-07: "siempre rutear de forma económica"). The USDC bridge (`lib/cctp.ts`, Circle's
cross-chain transfer protocol with its forwarding service; the copy says "USDC bridge", never the
protocol's or Circle's name) and the cross-chain route are quoted together, and the one that
delivers more wins (`cheapestRoute`; the bridge's figure is its worst case, the other's its
estimate). Paying with any other Stellar asset, the bridge's side is two legs under one
confirmation (`DexCctpQuote`): Stellar's market to USDC (adding the trustline first when it is
missing), then the bridge for what that actually credited, re-quoted and held to the commission rate
and floor the person saw; a failure after leg 1 leaves USDC in the account, and the screen says so.
The relay answers only when neither route quotes. The networks are `CCTP_ROUTES`, each one's
USDC read on chain through the minter's `get_local_token`. The gateway builds ONE Soroban
transaction (`/v1/cctp/*`): the router's `exec` of the plan's commission, an `approve` of exactly the
burn to the minter, and `deposit_for_burn_with_hook`, which `assertCctpTemplate` reads node by node.
Bounds come from the screen: burn + commission ≤ typed, the commission and fee ceiling ≤ the
quote's, burn − fee ceiling ≥ what the quote said arrives, the picked route's domain, the mint at
this wallet's own address (its USDC token account on Solana), no destination caller, and the hook
the wallet computed. Stellar holds USDC in 7 decimals and the protocol carries 6, so a burn is a
multiple of 10 stroops and the 7th decimal stays as dust. `tests/unit/cctpGuard.test.ts` builds the
envelopes as a real mainnet transfer recorded them; add a case there before touching the template.
**Chained bridges are Cosmos Starlane, and charge one commission** (the user's call,
2026-12-07). The relay with leg 1 or leg 3, and Stellar's market then the USDC bridge, show as
"Cosmos Starlane"; a lone bridge keeps its own name. The route's commission is its first leg's:
the legs after it are quoted with `routeLeg` and created with `routeAfter` naming that leg
(`routeAfter()` in `lib/cosmospay.ts`, which legs in `relayFreeLegs`, `lib/usdt0Relay.ts`), and the
guard holds them to `maxCommission: '0'`, so a commission the server built in anyway is refused,
never signed. The community server checks each such leg against the one that paid and refuses what
does not continue it (`route_leg_refused`); an older server refuses the fields, so it ships first.
The token list is a sheet from the bottom on a phone and a dialog in the middle of a PC window
(`Sheet placement="center"`), like the platform's modal — the user's call: never a bottom sheet on a PC.

**"Add an asset" covers every network, with one kind of row** (the user's call, 2026-12-08: Stellar's
were a button apart). Every row ends in a switch. The choices come first; a coin and what is always
read go at the bottom with the switch locked on (`<Switch locked>`, a lock in the knob), never the
word "included". On Stellar the switch is the trustline: on signs it (`addAssetTrustline`), off
removes it (`removeAssetTrustline`, a limit of 0, refused while any is held), both behind the usual
signature confirmation, and the screen stays put. XLM is locked on, the account's own trustlines are
always listed (to turn off), verified registry rows come first with their issuer, and the rest, the
warning and the manual form only under the Stellar filter.
Every other network lists its coin and registry tokens locked on, and each other token NEAR
Intents lists (`lib/assetCatalog.ts`, from `store.intentsAssets`) as a switch: on, the token is
tracked (`lib/trackedTokens.ts`, per wallet in storage, checked on the way in and out) and read
with the registry's by `readNetworkBalances(network, address, tokens)` — EVM, SVM, Tron, NEAR
(`ft_balance_of`), Sui, Aptos/Movement; not TON jettons or Starknet yet. A tracked token is listed
even at zero, is priced ONLY by NEAR Intents for that contract (never by symbol or parity), and is
never payable: `sendNetworkTransfer` still pays the coin and registry contracts only. In test
mode the catalog is each test network's coin and tracked tokens are neither read nor listed —
they are main-network contracts.

**The top and bottom safe zones.** Inside a session a PC window keeps 32px above the screen
(`.has-rail`), with the rail's logo on the header's line; a phone keeps 14px plus the status-bar
inset, and the bottom bar grows by the gesture inset. Once a screen has scrolled, a hairline marks
the top edge where content goes under that strip (`.is-scrolled`, set by `Shell.tsx`; drawn by
`.wallet-app-screen::before`), so text is never just cut in half there.

Everything the mode does lives in `src/styles/app/shell.css` and
`src/styles/app/desktop-nav.css`, under the `--desk-*` tokens in `theme.css`.

Three rules hold it together:

- **The switch is a media query, never JS.** Both navigations go into the DOM and CSS
  hides one. There is no resize listener in the app, so there is nothing that can
  disagree with itself, and `wallet.e2e.ts` asserts that exactly one is visible at
  each width — two would be two things claiming to say where the user is.
- **A media query cannot read a custom property**, so the `1024px` literal is repeated
  in both sheets and `--desk-min` is the token naming it. `npm run test:responsive`
  reads the token and probes one pixel either side of it; nothing else keeps the three
  copies in step.
- **The mode is gated on a CLASS as well as a width** (`.has-desktop-mode`, set by
  `Shell.tsx`). A Chrome side panel can be dragged past 1024px and must stay one
  column with its own drawer — width alone would have given it a rail it has no room
  for.

## `src-tauri/gen/` is a build output; the rest of `src-tauri/` is not

`tauri android init` and `tauri ios init` rewrite `gen/` from their own templates, so
**anything edited into it survives until the next init and then disappears** — silently,
since nothing fails. Native changes go in a committed source that a script copies or
patches back in: `resources/android/` + `scripts/android-res.ts` for the launcher
icons, and `scripts/native-permissions.ts` for the manifest and `Info.plist`. Both skip
quietly when the platform folder is absent, because a checkout with only one platform
generated — or neither — must still run them.

Everything else under `src-tauri/` **is** source and is committed: the Rust host, the
capability files, and `plugins/cosmos/`, the wallet's own native plugin.

A new native capability is three things, and the first one is the one that gets
forgotten: the **declaration** (a `<uses-permission>` row in `native-permissions.ts`,
or a purpose string for iOS — Android denies an undeclared runtime request with no
prompt at all, and iOS crashes on a missing purpose string), the **permission**
(a command in `plugins/cosmos/build.rs`, granted by `permissions/default.toml`, listed
in `src-tauri/capabilities/default.json` — miss any one and the IPC layer refuses the
call with a message that reads like a broken install), and a **fallback**, because the
same screen runs in an MV3 popup, a browser tab and a desktop window.

Keep the Rust plugin list short. `src-tauri/src/lib.rs` registers no filesystem, shell,
http or process plugin, and the reason is in that file: the frontend holds decrypted key
material, so every command registered there is one an XSS in the bundle could also call.

Do not assume a web API exists in a WebView. `navigator.share` and
`navigator.clipboard.read` are both absent on Android, which is why `lib/share.ts`
exists and why the scanner's paste button hides itself rather than failing; `lib/camera.ts`
classifies a `getUserMedia` rejection instead of reporting every one of them as a
permission problem, since three of the five causes no permission would fix.

Two more the desktop window adds, both of which look like nothing until they are
everything:

- **`crypto.subtle` needs a secure context.** `file://` is not one, so the vault would
  simply not decrypt. Tauri's own scheme is; do not "simplify" the build to load the
  bundle off disk.
- **`target="_blank"` has nowhere to open.** With no browser chrome some engines follow
  the link IN PLACE, replacing the document that holds the session. Outbound links go
  through `src/ui/ExternalLink.tsx`, which hands the URL to the OS instead — and only
  `https:`, checked in `src/lib/openExternal.ts` because two of its three callers build
  their URL from network configuration the user can edit.

## A local build wears the dev icon

Every build that did not come out of CI swaps the brand's dark tile for an amber one, glyph
in black — favicon, extension, desktop, Android, iOS — so `npm run dev` cannot pass for the
deployed app, an unpacked extension for the store one, or `tauri dev` for the installed
release. `scripts/devIcons.ts` holds the decision and the transform; its header lists where
each surface applies it.

- **`CI` decides, `COSMOS_ICONS` overrides.** `COSMOS_ICONS=release` is REQUIRED for a
  build meant for users that is made on a laptop — a store upload, a hand-built iOS app —
  or it ships amber. Any value other than `dev` / `release` throws instead of guessing.
- **Nothing dev is committed, and nothing committed is tinted.** The dev art is derived at
  build time, into `dist/` or the generated native projects; `public/`, `resources/` and
  `src-tauri/icons/` stay brand art. Regenerate them all with `npm run brand:icons` and the dev
  versions follow with no second step.
- **Every raster is drawn from `public/favicon.svg`, the C.** The circle with an orbit is the
  OLD mark. `npm run brand:icons` (`scripts/brandIcons.ts`) writes the web app icons, the
  WalletConnect icon (`logo-512.png`) and `logo-white.png` / `logo-black.png`, then runs
  `desktop:icons` and `android:icons`, which draw the native sets from `logo-white.png`. A
  new favicon means rerunning it. `tests/unit/brandIcons.test.ts` re-renders each file and
  fails on a stale one. Until 2026-12-08 everything but the favicon and the extension still
  showed the old mark.
- **The desktop icon is config, not a file swap.** `generate_context!` and tauri-build
  embed `bundle.icon` at compile time, so `desktop:dev` / `desktop:build` go through
  `scripts/tauri-desktop.ts`, which adds a `--config` overlay. Plain `tauri dev` skips it
  and gets the brand icon — use the npm scripts.

## The web wallet installs on a phone

Without these files, a phone could only bookmark the web wallet, and the bookmark opened in a
browser tab (the user's report, 2026-12-08). Keep all four parts:

- `public/manifest.webmanifest`, with relative URLs so one file serves `/` and `/wallet/`.
  `name` and `short_name` are both "Cosmos Pay Wallet": the home screen shows `short_name`.
- `public/icons/app-192.png`, `app-512.png`, `app-maskable-512.png` and `apple-touch-icon.png`.
  These are opaque tiles of the C, written by `npm run brand:icons`. iOS ignores an SVG
  home-screen icon.
- The links in `WalletDocument.astro`.
- `public/app-sw.js`, registered by `lib/installable.ts` on the web build only. Chrome offers
  "Install app" only to a page whose worker handles `fetch`.

The worker passes page loads through to the network and caches NOTHING. Never add a cache to it:
a cached bundle would keep old signing code alive after a deploy. `scripts/build-extension.ts`
drops the manifest, its link and the worker, because the extension has its own worker.
`tests/unit/installable.test.ts` pins the files. Ask Chrome itself with CDP
`Page.getInstallabilityErrors`.

## Never sign what you have not decoded

The wallet signs envelopes it did not build: the CosmosPay gateway returns one for
every swap, liquidity and off-ramp operation, and a dapp hands one to the approval
window. **Every one of those goes through `assertSafeToSign` in `src/lib/txGuard.ts`
before the key touches it** — it decodes the XDR, checks the source is us, allowlists
the operations that flow may contain, refuses account-takeover operations
(`setOptions`, `accountMerge`, sponsorship, clawback, `invokeHostFunction`), caps the
fee and the operation count, rejects fee-bump wrappers, requires a bounded validity
window, checks **where** the value lands, bounds what leaves by the quote the user
confirmed and what comes back by the quote's floor. Refuse, don't warn. If a new flow
signs something, it gets an entry in `ALLOWED_OPS`, not an exemption.

Two internal flows sign an operation in `CRITICAL_OPS`, and both are checked as a TEMPLATE, not
bounded: the SEP-30 setup (`recovery`, below) and **USDT0 through the bridge** (`usdt0`). The second
is one `invokeHostFunction`, and what makes it decodable is that its authority is spelled out — the
source authorizes a tree of calls, and the host refuses any `require_auth` of the account outside
it. So `assertUsdt0Template` reads every node: `OFT.send` (or the fee wrapper's `send`, whose only
extra node is the commission's `USDT0.transfer`), and under it exactly `USDT0.burn` of what is sent
and `XLM.transfer` of the bridge's fee to the collector the OFT is bound to — the contract ids are
`src/constants/usdt0.ts`, read from the ledger. The route's endpoint id, this wallet's own EVM
address, no options / compose message / ZRO fee, the refund to us, and the totals bounded by the
quote: burned + commission ≤ typed, floor ≥ what the quote said arrives, the XLM fee ≤ its ceiling,
the commission ≤ the quote's (`'0'` refuses the wrapper). `tests/unit/usdt0Guard.test.ts` builds the
envelopes as a mainnet simulation recorded them; add a case there before touching the template. A
redeployed fee wrapper is a new id in `USDT0_FEE_WRAPPERS`, and until then its transfers are refused.

Five rules the guard is built on — each one is a hole it shipped with:

- **`GuardOptions` is a discriminated union, not an object of optionals.** With
  `maxSend` optional, the guard was only as strict as its weakest caller: liquidity
  passed no bound at all, and the off-ramp chose `undefined` when the quote field was
  missing. A new intent declares the ceilings it requires, so a flow that signs
  without them does not compile.
- **Bounds come from what the USER saw.** The typed amount, the quote the screen
  rendered. Never from the response that carried the XDR — bounding a gateway's
  envelope with the gateway's own numbers checks nothing at all, and that is exactly
  what `swap.sendAmount` / `swap.destEstimated` were doing while a comment three lines
  above promised they were not.

- **It fails closed.** An operation that moves value and cannot be quantified, an
  asset that does not match what was confirmed, an amount that will not parse: all
  refusals. `sentAmountOf` used to return `null` on any of those and the caller read
  `null` as "no limit", so the cases the guard understood least were the ones it
  bounded least.
- **Checks read decoded SDK fields, never `OpReview.rows`.** `rows` is presentation —
  Spanish labels, formatted values. The amount cap once found its number by matching
  a row labelled `'Importe'`; translating that label would have disabled the cap with
  the whole suite green.
- **Every bound is a total, and every asset is `(code, issuer)`.** Stellar allows 100
  operations per transaction, so a per-operation cap was a 100× cap; and `startsWith`
  on a bare code let `USD` validate against `USDC`. `GuardOptions.destinations` has
  no default for the same reason — a new flow must say where its money may land.

A signature also has to stop being valid. The guard requires a bounded window: no
`maxTime` is a refusal, so is an expired one, one further out than fifteen minutes,
and a `minTime` in the future. The counterparty is the one who submits these
envelopes, so an unbounded window is a free option handed to it. `CLOCK_SKEW_S`
applies at both ends, because `Date.now()` on a phone is not NTP-disciplined and a
device running a few minutes fast would otherwise reject every envelope the gateway
ever sent — with a message blaming the server.

Two more that fall out of the same principle:

- **The network passphrase is never taken from the counterparty.** `fromXDR` does not
  verify it — it only decides which network's hash gets signed — so a dapp supplying
  its own is how a "Testnet" approval yields a valid mainnet signature. Parse with the
  wallet's own `NetConfig`; on a mismatch, refuse and say so.
- **`signMessage` signs a digest, never the caller's bytes** (`src/lib/signMessage.ts`).
  A 32-byte "message" that is really a transaction hash would otherwise come back as a
  valid transaction signature.

## A dapp reaches the wallet two ways; one approval screen answers both

A website asks for a signature over one of two transports, and they differ only in how
the request arrives:

- **extension** — `extension-src/content.js` stamps the origin (a page cannot forge it,
  having no way to open the port itself), `extension-src/sw.js` routes on an internal
  `rid` the page never sees, and the approval window is opened by the worker. **The worker
  that answers is often not the one that opened the window**: Chrome stops an idle worker
  after ~30 s and an open Port does not keep it alive, so every request is persisted under
  `cosmos.req.<rid>` and a fresh worker reads them back (`hydrate`) before it routes anything.
  A worker that skipped that told the page "expired" while the window stayed open, and the
  person then signed or paid for a dapp that had been told it failed.
  `npm run test:e2e:extension-evm` stops the worker under an open window to keep it so.
- **web** — `src/lib/webSigner.ts`. Hosted as a page the wallet has no background to
  route through, so the dapp opens `approve/?web=1&n=…&o=…` itself and posts the request
  to it. `public/cosmos-wallet.js` is the provider it loads from the wallet's origin to
  do that; it defines the same `window.cosmosWallet`, and stands down when the
  extension's provider is already there.

Both end in `src/app/ApprovePopup.tsx`, and that is the point: the decode, the warnings,
the acknowledgement, the password and the signature are one code path. A second approval
screen for the web would be a second place for a check to be missing.

Four rules hold the web half together:

- **The origin is `MessageEvent.origin`, never the `o=` parameter.** A page writes its
  own URLs, so `o=` is only ever a postMessage TARGET — aiming `ready` at an origin the
  opener does not have means the opener simply never receives it. What is displayed,
  granted and replied to is the browser's stamp. Both must agree, and the message must
  come from `window.opener`.
- **`'null'` is not an origin.** A sandboxed frame, a `data:` document and a `file://`
  page all carry it; it names no site, so a user cannot judge it and a grant recorded
  against it would be a grant to everything else that shares the same nothing.
- **A refusal is silence.** Every check in `readWebRequest` returns null rather than
  posting an error back: a sender that failed one is by definition not the peer this
  window is talking to. The real dapp times out; the provider also settles when the user
  closes the window.
- **The provider holds its own copy of the wire literals** — it is a plain file served to
  dapps, with no bundler and no imports, the same arrangement `sw.js` has with the mirror
  key. `tests/unit/webSigner.test.ts` compares the two files, because a rename that lands
  in one of them alone still builds and produces a window waiting for a request nobody
  sends.

Grants live in `src/lib/dappOrigins.ts`: the service worker's mirror on the extension
(the SW answers reads from it and can see nothing else), `lib/storage.ts` on the web.
Settings → Connected sites lists and revokes both. Signing once never grants an origin —
only the explicit Connect does.

**A contract call is rendered, not allowlisted.** `invokeHostFunction` is in
`CRITICAL_OPS`, so no internal flow can carry one, but the dapp path shows it behind a
red warning and an explicit acknowledgement instead of refusing: legitimate dapps are
contract calls. That makes the identity row the whole defence, and it was decorative for
a while — `contractAddress()` returns an `xdr.ScAddress` whose `toString()` is Object's,
so every external contract rendered as the literal text `[object Object]`. Read a
contract id through `Address`, and assert the row's VALUE when you test it: a test that
counted rows passed throughout.

## A dapp can also ask for the EVM account

The extension also injects an EIP-1193 provider for the wallet's 0x account
(`extension-src/inpage.js`), announced with EIP-6963 (rdns `lat.cosmospay.wallet`, the Cosmos
mark written in by `scripts/build-extension.ts`) and set as `window.ethereum` only when no other
wallet already is. It exists so a hosted widget that connects a wallet (the P2P sale) can be
signed by this one. Extension only: the web transport carries Stellar requests alone. Its calls
reach the worker as method `evm` (`src/constants/evmDapp.ts`); the window is the same
`ApprovePopup`, and the pure logic is `src/lib/evmDapp.ts`. Seven rules:

- **A site sees only the EVM networks the wallet signs on in its mode** (`evmDappChains`: a fee
  cap, a public node, a test network in test mode; Monad keeps its own path). The worker keeps a
  copy of that table, of the method lists and of the error codes; `tests/unit/evmDapp.test.ts`
  fails when they drift and prints the line to paste. A chain switch inside that list needs no
  window; anything else is 4902. The approval window re-checks the chain against the mode as it
  is NOW — the worker's view of the mode is only as fresh as the last window.
- **Each account has its own connect.** `eth_requestAccounts` grants the 0x account
  (`evmApprovedOrigins`), `getAddress` the Stellar address (`approvedOrigins`;
  `DAPP_GRANT_FIELDS`): connecting a site to one is not consent to show it the other. One Settings
  screen lists both and revokes both; a site's `wallet_revokePermissions` drops only the EVM one.
  `eth_accounts` answers `[]` to anyone not on the EVM list, and the three signing calls are 4100
  until then. One window per site at a time (-32002).
- **Typed data shows only what it signs.** `parseTypedData` refuses a domain or message key the
  types do not declare, a declared field left out and a fixed array of the wrong length, so the
  domain name, the chain and the message on screen are exactly what is hashed. A `personal_sign`
  text with a control or format character (bidi, zero-width, C1, U+2028) is shown as hex.
- **Reads go to the chain's public node from the worker**, never to a node the page names.
- **Decode before signing, and the acknowledgement for anything that outlives the click.** Only
  a plain coin payment, a registry token's `transfer` and a `personal_sign` text go without it
  (`callNeedsAck`, `typedDataNeedsAck`). An ERC-20 selector on a contract the registry does not
  list is a CONTRACT call — the decoded arguments are a hint, the contract decides what it does.
  Every allowance is acknowledged; one of 2^128 or more, or covering the balance the window reads,
  is "everything". Every typed signature is acknowledged (`KNOWN_SAFE_TYPED_DATA` is empty), and
  is red when a field anywhere in its types names a spender, operator, offerer, recipient or an
  amount (Seaport nests them), or its type is a permit.
- **The site proposes, the wallet bounds.** `to`, `value`, `data` and a gas floor come from the
  site; nonce and fees from the node; the node's chain id is checked before signing; the key must
  spell the granted account; the worst case must fit `SEND_FEE_RESERVE`. Contract creation is
  refused. A transaction or typed data naming another chain than the site's is refused.
- **Errors are EIP-1193 `{ code, message }`** (4001 rejected or window closed, 4100, 4200, 4902,
  -32602, -32603), with English messages; the window shows the i18n key of an `EvmDappRefused`.
- **The mirror has one lock.** The worker (`wallet_revokePermissions`), the approval window and
  Settings write `chrome.storage.local`'s mirror under the Web Lock `DAPP_MIRROR_LOCK`, re-reading
  it inside (`updateMirror`), so no writer puts back an older copy.

`npm run build:ext && npm run test:e2e:extension-evm` drives it in a real Chromium: EIP-6963
discovery, chains, the connect, signatures recovered to the account, the acknowledgements, and a
zero-value transaction to itself on Arbitrum Sepolia.

## Every build reaches the EVM account by WalletConnect too

The extension's provider only exists in a browser with the extension, so a site open anywhere
else (the P2P sale in the OS browser, beside the desktop or Android app) reaches the 0x account by
WalletConnect v2: the site shows a QR or a `wc:` link, the wallet scans it (the central scanner)
or takes it pasted (Settings → "Connect a site", screen `wc-pair`), approves a session, and
answers its requests in a sheet over any screen (`src/features/walletconnect/`). The rules are
`src/lib/walletConnect.ts`, the state `src/state/useWalletConnect.ts`, the SDK — loaded on demand —
`src/lib/walletConnectClient.ts`. Six rules:

- **Cosmos's project id is compiled in.** `WC_DEFAULT_PROJECT_ID` (`src/constants/walletConnect.ts`)
  is Cosmos's "Wallet" project on dashboard.walletconnect.com; `PUBLIC_WALLETCONNECT_PROJECT_ID`
  overrides it (a self-hosted build's own id) and `off` hides the feature — then nothing is shown
  and the SDK never loads. Never ship someone else's id. Even with one, the SDK loads only when a
  session exists or the person pairs, so a wallet that never used it opens no relay socket.
  `npm run test:e2e:walletconnect` (a dev server in `E2E_URL`) pairs a Node site with the wallet
  over the public relay and checks a recovered `personal_sign`, a typed signature and a rejection.
- **One reading of a request.** Every request goes through `reviewEvmRequest` /
  `evmReviewNotes` (`src/lib/evmReview.ts`), the reading `ApprovePopup` makes: the same parsing,
  refusals, warnings and acknowledgement. A check added for one transport lands in that file.
  The acknowledgement is enforced in `wcApproveRequest` too, not only by the disabled button.
- **A session is bound to the wallet, mode and account it was approved for** (`WcBinding`,
  `cosmos.wc.bindings` in `lib/storage.ts`). It offers only the EVM chains the wallet signs on in
  that mode, for that 0x account. After a wallet switch or a mode change it is kept but every
  request is refused (`wcRouteRequest`, `wcBindingCurrent`: 5100 / 5103) until the person is back
  there or disconnects it — a session never signs for whoever is active now. Each request is read
  again when it is approved, against the wallet as it is then.
- **Signing is the store's, behind the gate, always.** `signForSite` asks the password (`force`)
  whatever the confirmation setting — a site, not the person, started it — derives the key with
  `networkSigner`, checks it spells the account, checks the session epoch, and wipes the key. The
  sheet is a modal dialog, so it closes while the gate's prompt is up and comes back after.
- **The Verify API is read, never ignored.** A flagged scam (`isScam`) blocks; a mismatch and an
  unverified domain are said in red; a verified one is stated. Proposals that arrive while the
  wallet is locked are not kept (the SDK keeps no verdict for them); requests are, and shown on
  unlock.
- **The relay is a WebSocket**: the extension's and Tauri's `connect-src` name
  `WC_RELAY_ORIGINS` (`tests/unit/walletConnect.test.ts` checks both); the web build sends no CSP.
  WalletConnect sessions are their own grant: Settings lists and disconnects them apart from the
  extension's lists.

**A session may also hold the Solana account, and batched EVM calls** (WalletConnect Network's
wallet QA, 2026-12-08). Both live outside the EVM path, in their own modules, under the same rules
(the binding, the Verify verdict, a second reading on approval, the gate, the key wiped):

- **Solana** is the `solana` namespace (`src/constants/walletConnectSolana.ts`,
  `src/lib/walletConnectSolana.ts`): mainnet in Mainnet, devnet in Testnet, the wallet's own
  Solana address, `solana_signMessage`, `signTransaction`, `signAllTransactions`,
  `signAndSendTransaction`, `getAccounts` and `requestAccounts`. Every transaction is decoded
  before the key is touched (`src/lib/solanaReview.ts`, lookup tables read from the mode's node):
  refused when it does not need this account, hands it to a program (System `Assign`/`Allocate`),
  never expires (a durable nonce), costs more than `WC_SOLANA_FEE_CAP_LAMPORTS` when this account
  pays, or does not parse to its last byte; acknowledged for a program the wallet cannot read, an
  allowance, an authority, a burn, a close into another account, an unlisted token. A message that
  parses as a transaction is never signed as a message. `src/lib/solanaDappSign.ts` signs only this
  account's slot, refuses in test mode a blockhash Solana mainnet accepts, and broadcasts only
  after the node answers the mode's genesis hash, with preflight always on.
- **EIP-5792** (`wallet_getCapabilities`, `wallet_sendCalls`, `wallet_getCallsStatus`;
  `src/lib/walletConnectCalls.ts`): the account is an EOA, so `atomic` is reported `unsupported`,
  a batch with `atomicRequired: true` is refused with 5760, and any other is ONE sheet listing every
  call, each read by `reviewEvmRequest` as the `eth_sendTransaction` it will be, then sent one
  transaction per call with consecutive nonces (`sendDappBatch`). Its id (random, per site, kept a
  day under `cosmos.wc.calls`) answers the status with every receipt. No EIP-7702 delegation: it
  would hand the account to a contract's code, and that is the person's decision to make, not a
  default.

**A site on the same phone opens the wallet by link** (WalletConnect Gold, 2026-12-08). The rules are
`src/lib/walletConnectLinks.ts`, the platform side `src/lib/walletConnectNative.ts`, the bounded SDK
calls `src/lib/walletConnectNet.ts`, the 1-Click Auth `src/lib/walletConnectAuth.ts`. Six rules:

- **Two addresses, one page.** The phone apps register `cosmospaywallet://` and claim
  `https://cosmospay.lat/wallet/wc` (`WC_LINK_*`, `plugins.deep-link` in `src-tauri/tauri.conf.json`,
  App Link verified by `assetlinks.json`, universal link by the AASA's `applinks`, both from
  `npm run passkey:well-known`). Without the app that address is the web wallet's own page
  (`src/pages/wc.astro`). The explorer listing names `cosmospaywallet://` (mobile link),
  `https://cosmospay.lat/wallet` (universal link: AppKit appends `/wc?uri=`) and
  `https://cosmospay.lat/wallet/wc` (Link Mode). A link is untrusted input: `parseWcLink` reads only
  the wallet's own addresses, a `uri` that is itself a `wc:` URI, a hex topic and a base64url
  envelope; anything else is nothing. Only the phone apps announce `redirect` (`wcMetadataFor`).
- **A link is held until the wallet is unlocked, and a loader stands in for what it announced**
  (`wcWait`) until it arrives; past `WC_LINK_WAIT_MS` the sheet says it did not, and why. Every SDK
  call is bounded (`WC_SDK_TIMEOUT_MS`), and a failure while the device or the relay is offline says
  "no connection" (`wcNetFailure`, read from state, never from the SDK's text). Nothing spins forever.
- **Back to the site only after a link.** An item that came in by a link (never one from a QR: that
  site is on another device) goes back once answered (`wcReturnAction`), a request of any kind
  (EVM, Solana, an EIP-5792 batch: `wcLinkAwaits`, `wcItemKey`) whether answered on its sheet or
  without one: the site's own app by its `redirect.native` when `safeReturnUrl` allows it (a custom
  scheme; never http(s), intent, file, script or our own), else the wallet steps back on Android
  (`app_background`), else a note (iOS, the web wallet). The phone apps may open a custom scheme
  (`capabilities/mobile.json`); the desktop app still opens https only.
- **1-Click Auth is one sheet, one gate, one reading.** `session_authenticate` and a proposal that
  carries `requests.authentication` are read by `readAuthRequest`: the SIWE `domain` must be the
  site asking (the Verify origin, else its metadata), not expired, on the wallet's networks, every
  message readable as `personal_sign` text. It is read again on approval, each message goes through
  `reviewEvmRequest`, and `signMessages` (the store) signs them all behind ONE pass of the gate.
  Listening for `session_authenticate` is what makes the SDK drop such a site's fallback proposal.
  A sign-in carried by a proposal makes a session like any proposal's, the Solana account included
  when the site asked for it. A `session_authenticate` session never holds Solana: the SDK builds it
  from the CACAOs alone, verifies only EIP-191/EIP-1271 signatures, and its `authenticate()` refuses
  any namespace but `eip155` ("use .connect() for non-eip155 chains").
- **Link Mode** answers by link only on the phone apps: they give the SDK the one `Linking.openURL`
  it calls (https only), and an incoming `wc_ev` envelope is dispatched to the SDK as the relay would.
- **A session follows an account switch only when the person says so** (`wcMove`): after a switch in
  the same mode the sheet offers to move the sites bound to the previous account; "Move" updates the
  session (`wcMovedNamespaces`: the 0x account and, for a session that also holds it, the Solana one,
  both or neither) and emits `accountsChanged`, "Keep" leaves them bound and refusing, as before. A
  session that cannot follow (`wcMoveProblem`: no Solana address in the mode, a family the wallet
  does not move) is counted on the sheet with its reason and stays bound.

`npm run test:e2e:walletconnect` also runs a `session_authenticate` round trip, a proposal carrying a
sign-in (CACAOs checked by the SDK's own `validateSignedCacao`) and the web `wc` page pairing from its
address. What only a phone can show (the OS opening the app, the way back, Link Mode) needs a device.

**WalletConnect Pay is on trial** (2026-12-09), off unless the build sets `PUBLIC_WALLETCONNECT_PAY=on`
(`WC_PAY_ENABLED` in `src/constants/features.ts`); its Pay ID is the project id, set up for Pay on the
dashboard. A shop's payment link, scanned or pasted on "Connect a site", opens screen `wc-pay`
(`src/features/walletconnect/WcPay.tsx`, flow `src/state/useWalletConnectPay.ts`, rules
`src/lib/walletConnectPay.ts`): only `https://pay.walletconnect.com` links, a `wc:` URI carrying one in
`pay`, or a bare `pay_` id; the gateway's options for the wallet's 0x accounts (the chains a site sees),
its Solana account and its Stellar account on the mode's network; its hosted information form in a
frame, read only from its own origin; then every action routed to the option's own chain and account
(`payRoutes`) and read like a site's request (`reviewEvmRequest`, `readSolana`), with the same warnings
and acknowledgement, signed behind ONE pass of the gate (`signPayActions` in the store), confirmed and
asked again after `pollInMs` until final. A Stellar action is `stellar_signXDR`: the envelope goes
through `assertSafeToSign` with intent `wc-pay` (`reviewStellarPay`, and again before the key) — one
`payment`, to one third party, from this account, no more than the chosen way's amount in its asset
(`payStellarBound`) — and is handed back signed, never submitted: the gateway submits it.
Not done yet: a custom form when the gateway gives no hosted one, bounding each action's amount by the
option's, the extension's CSP (`wasm-unsafe-eval`, the gateway's host) and links that open the app.

**The extension finds a site's link by itself** (the user's call, 2026-12-09: no copy and paste).
While it is open and unlocked it looks when it opens, when it takes the focus back and every
`WC_AUTO_LOOK_POLL_MS` while in view. It checks the clipboard first. Then it asks the active tab's
page through the content script, which answers `WC_SCAN_MESSAGE` with the page's `wc:` links and
the square pictures in view and never with any other text (`extension-src/content.js`). Last it
captures the tab under `activeTab`, which only the popup can do: a side panel is never opened over
the tab, so it gets no grant. `src/lib/screenQr.ts` decodes the pictures on the device, and
`src/lib/wcAutoLink.ts` remembers which links were acted on, so each is offered once. Finding a link
connects nothing, because the proposal sheet still asks. A relay that refuses the extension's
origin never errors back: the pairing's own wait (`WC_LINK_WAIT_MS`) says so, and the link is offered
again. Keep the project's domain list on the WalletConnect dashboard EMPTY (2026-12-09): an extension's
origin is not a domain, and Firefox's differs per install.

## Unlocking with the phone, and answering the gate

`src/lib/deviceAuth.ts` seals the session's **vault key** under a random 32-byte key and
puts only that wrapping key in the OS secure store — through `src-tauri/plugins/cosmos/`,
the wallet's own native plugin. Eight rules, and most of them are holes it shipped with:

- **It is not the password, and it used to be.** What the envelope held for its first
  releases was the app password itself: a string its owner very likely types into other
  services, on disk for as long as the feature was on. It now holds the key that password
  derives — device-local, replaced by `changePassword`, worth nothing on another device.
  Envelopes of the old shape are refused rather than migrated (`v: 1` is rejected by
  `readEnvelope`), because turning a password into a key needs the salt it was derived
  with, and asking for the password to do so would defeat the exercise. It fails once,
  quietly, as "not enrolled", and the user turns it back on.

- **The wrapping key is stored bound, or not at all.** **One rung**, and otherwise a
  **refusal**. On Android the Keystore key carries `setUserAuthenticationRequired(true)`, a
  per-USE authentication policy and `setUnlockedDeviceRequired(true)`, and is opened through
  a `BiometricPrompt` `CryptoObject`; on iOS the Keychain item is `.biometryCurrentSet`
  under `kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly`, where `SecItemCopyMatching`
  raises the sheet itself. An unbound key keeps none of that, skips
  `setUnlockedDeviceRequired` on API 31-34, and on iOS defaults to an accessibility class
  that rides an encrypted backup onto another device. A phone that cannot bind the key does
  not get the feature; it keeps its password, which works everywhere. There is deliberately
  no identity-check call in the module: a check that is not the same operation as the read
  is a check the read can skip.
- **The native half is ours, and that is what makes the rung above true.**
  `src-tauri/plugins/cosmos/` — Rust, Kotlin and Swift, in this repo. The third-party plugin
  it replaced could WRITE the strongest binding but not read it back (its read path
  hardcoded `getOrCreateCredentialKey(server, 0)` and silently minted a fresh key when the
  alias was missing), so invalidation-on-enrolment-change had to stay off. Owning the read
  path is what turned that into a flag we can actually set. Before changing a Keystore or
  Keychain attribute, read the header on `DeviceAuth.kt` or `DeviceAuth.swift`: every flag
  there is load-bearing and none is a default restated for style.
- **One vocabulary, four languages, nothing checking them.** A `Failure` token leaves Kotlin
  or Swift as a rejection `code`, is parsed into a Rust enum, and is matched against a
  TypeScript union. Rename a variant and every build still compiles — what changes is that a
  dismissed prompt starts arriving as `failed`, so a user who tapped "cancel" meets a red
  error line. `tests/unit/nativeContract.test.ts` compares the four lists. Add a token to
  all four or to none.
- **A binding value is refused, never migrated.** `readEnvelope` allowlists exactly the one
  this build writes. Three others have shipped, including `'anyBiometry'` — genuinely bound,
  genuinely readable, by a native half that no longer exists — and every one of them turns
  into "not enrolled", which the user fixes in Settings with their password working
  throughout. A migration that guessed would be a button that can only ever fail.
- **A prompt is answered by id, never by position.** `requestSignature` mints an id,
  `confirmReq` carries it, and `resolveConfirm(ok, id)` discards an answer that does not
  match the head of the queue. An OS sheet can stay open for minutes without generating an
  input event, so the idle auto-lock fires underneath it and `cancelPending()` empties the
  queue — after which a late "yes" used to grant whatever request had arrived since.
- **Anything that changes how the wallet opens is `force`-gated.** That is
  `toggleDeviceAuth`, `acceptDeviceAuthOffer`, `changeAppPassword` and `signRawXdr` — the
  last because `reviewTx` checks only the source account, so the human confirmation is the
  only thing standing between a pasted envelope and `setOptions`. `signRawXdr` signs this
  account's transactions and, since 2026-10-27, those of an account this key ALONE controls
  (`controlsAccount` in `src/lib/signers.ts`, read from Horizon before anything is asked: the
  only signer with weight, meeting every threshold; being listed is not enough, anyone can add
  any key to their own account): a Cosmos Pay private sub-account is a Stellar account whose
  only signer is its owner's account, so all of its transactions have it as their source and
  need this key. Such an envelope must authorize that account and nothing else
  (`foreignEnvelopeProblem`: no operation of another source, ours above all, which would spend
  from this account under a prompt naming the sub-account; no fee bump). The confirmation names
  the account in full (`confirmSig.signForeignMsg`); anything else is refused
  (`sign.foreignSource`, `sign.foreignOps`). The one exception is a service's SEP-10 login (an anchor's
  SEP-24 deposit hands one over): `challengeClaimOf` (`src/lib/sep10.ts`) recognises the shape and
  `src/lib/webAuth.ts` checks it against the domain's own `stellar.toml` (a published `SIGNING_KEY`,
  the `WEB_AUTH_ENDPOINT` on the challenge's `web_auth_domain`, the network), runs
  `assertSafeChallenge` in full and verifies the service's signature (`assertServerSigned`); the
  prompt names the domain (`confirmSig.signChallengeMsg`) and the screen offers a copy, never a
  submit — sequence 0 can never reach the ledger. A pasted envelope names no network, and a signature
  commits to one passphrase, so the screen asks which network it is for ("Red de la transacción",
  the wallet's own by default) and `signRawXdr(xdr, networkId)` reviews, checks control and signs
  for that one without moving the wallet's mode: Cosmos Pay's private accounts are on Testnet, and
  a Mainnet wallet signing them by default was why the platform could not use its signatures
  (2026-10-29). The two enrolment paths
  also check the epoch **on both sides of `enableDeviceUnlock`, and undo the enrolment if it
  moved.** Checking only before is what the code did and it guarded nothing: the OS sheet
  lives *inside* that call and the envelope commits *after* it, so the idle auto-lock fires
  under the open sheet and a stranger's finger completes the enrolment — a permanent second
  door that survives every later lock. `changeAppPassword` needs no epoch (both passwords
  are typed, not closed over) but must call `lock()` on a `PasswordChangeCommitError`.
- **Every path that turns a typed string into the seed reserves an attempt first**
  (`src/lib/attempts.ts`). `beginAttempt` counts the guess and checks the ladder as ONE step,
  on one serialised chain, *before* the derivation. Checking first and counting afterwards
  put ~250ms of PBKDF2 between the two, so every attempt launched inside that window saw a
  clean record and the ladder counted rounds instead of guesses. The paths are `unlock`,
  `checkPassword`, `revealBackup` — which returns the mnemonic on a correct guess —
  `ApprovePopup`, which is the one a dapp can raise and was the one left out, and
  `completeSignIn`, which opens a cloud backup with the password typed on a new device.

`changePassword` opens and re-seals every wallet in memory before committing any, drops each
device-lock enrolment **before** the commit and re-creates it after, and the caller then
calls `lock()`. Do not re-order those: an enrolment re-wrapped *after* the vault moves holds
the old password if anything interrupts the pass, and the user meets "wrong password" coming
from their own fingerprint. Do not patch the session's `vaultKey` instead of locking: a
partially applied change would make the store assert a key true of some wallets and not
others.

## Signing in keeps the key here; the backup only its doors open

"Continue with Cosmos Pay / Google / GitHub / email" (`src/lib/signIn.ts`) proves WHO someone
is. It never touches a key: a new wallet's seed is generated on the device, and a returning
person gets back the box `src/lib/cloudBackup.ts` sealed on their last device — which only
its doors open (their password, a passkey, or both recovery servers together), and which the COMMUNITY SERVER (its wallet-auth module, a separate
repository) stores without being able to read. The key never leaves the device. The old Pollar
login (custodial) is gone; `purgeLegacyPollar` in `lib/vault.ts` removes its wallets from a
device once, at startup, and keeps the seed wallets they were paired with.

**Where it lives.** Only on the community server, at `{gateway}{entry}/v1/wallet`
(`walletApiBase()` in `lib/endpoints.ts`), because that is the piece that runs as replicas
behind APISIX and that a developer can self-host. The developer platform issues API keys and
shows metrics; it serves no part of signing in, and there is no switch to send it there — the
flag that used to exist is gone. Two independent layers stand in front of every call: APISIX
key-auth (the shared public key in `apikey`, awaited through `warmPublicKey` so a first run
never sends none) proves a wallet is calling through the gateway, and the sign-in itself
proves the person.

**Once the inbox is proven, the old password is not asked for** (the user's call). A restore
whose backup has the EMAIL door, on a sign-in carrying an ID token both recovery servers verify,
opens through that door on its own (`tryEmailRestore` → `recoverBackup`) and the person only sets
this device's lock — on a first run where passkeys work, one tap (`recoverBackupWithPasskey`: the
passkey becomes the device's lock and, with the email door, the backup's doors; nothing typed),
else a new password; "use my previous password" is a link. A passkey door this device can use
stays first (one tap). A sign-in without an ID token (the in-app email code) cannot show the
servers one, so each recovery server emails its own code and the screen asks for both
(`tryEmailRestore` → `codes`, `submitRecoveryCodes`) — still no password. Locally the email door needs the recovery servers
(`npm run dev:local -- all` on the community server; the wallet's `.env` points at :3002/:3003),
and only a backup sealed while they answered has the door — an older one is given it the next
time it is restored with its password. This lowers nothing: "forgot the password" already
restored with the inbox alone, through the same two servers; it only stops being the long way.

**The provider's tab closes itself when the sign-in ends.** The wallet keeps the handle of the
tab it opened (`reserveExternalTab` → `ExternalTab.close`) and closes it when the poll ends or the
person cancels; and the page the callback lands on closes its own tab too, for the case where the
provider's cross-origin isolation took the tab out of the wallet's reach — the web build's return
page (`src/pages/signed-in.astro`, sent as `returnTo` by `signInReturnUrl`), or, on the extension
and the apps, the community server's own page (one script, `window.close()`, allowed by hash in its
CSP). A tab the browser will not let a script close — one opened from a mail — stays on one line
("Listo", in the wallet's look); the wallet's own tab carries on alone. A server that does not
list the return page (`WALLET_AUTH_RETURN_URLS`) refuses it, and the wallet asks again without it
(`SIGN_IN_RETURN_REFUSED`) for the rest of the session.

**Cosmos Pay = Authentik.** The preferred door is the operator's OpenID Connect provider. When
the deployment lists Authentik's sources (`sources` on `/auth/providers`, from the server's
`WALLET_AUTH_OIDC_SOURCES`), the wallet shows one button per source — Google, GitHub… — that
starts the Authentik sign-in at that source (`source` on `/oauth/authorize`; the server opens
Authentik's `wallet-source-{slug}` flow with the authorization request as `next`), and no
generic button. Without them it shows one Authentik button, "Cosmos Pay" (`SIGN_IN_PROVIDERS[0]`).
`source` is only ever sent to a server that listed it: an older one refuses unknown fields.
The source `email` (`EMAIL_SOURCE_ID`) is Authentik's email sign-in — a link it emails — and when
listed it IS the email button (the in-app code is not offered beside it): its login proves the
inbox and carries the ID token the recovery servers accept, so one email restores a backup with
no password. Without it, the in-app code stays, and a restore asks each recovery server for its
own code instead (`tryEmailRestore` → `codes`).
**That one email counts only in the browser that opened the link** (the user's call: "bind it to
the device"). The link proves whose inbox it is, not that the wallet holding the handshake is the
one there — anyone can start a sign-in and send someone its URL. So the server's callback sends a
one-time **device binding** in the fragment of its redirect to the web build's return page; that
page (`app/SignInReturn.tsx`) wipes it off the address bar and leaves it in `localStorage` for the
tab polling that `state` (`lib/signInBinding.ts`); the poll says `bound`, the tab waits up to
`SIGN_IN_BINDING_WAIT_MS` for it and claims with it, and only then does an existing account skip
the server's code. A wallet in another browser never has it and gets the code — an iPhone PWA
whose mail opens Safari too, and the extension and the apps, which send no return page. Never
send `binding` unless the poll said `bound` (an older server refuses the field), and never let
the return page load anything that could read its URL first. `npm run test:e2e:signin-binding`
moves the value between two tabs of one real browser. The community server runs it as a confidential
client with its own PKCE and nonce and verifies the ID token against Authentik's published
keys; Google and GitHub sit behind Authentik as sources. The direct Google/GitHub doors remain
only for a deployment without Authentik, and `GET /v1/wallet/auth/providers` says which exist.

Eight rules:

- **An email that already has an account is only ever reached through its inbox.** A provider
  proves who consented, not who opened the sign-in, so for an existing account the server
  also emails a code — and an existing account is where the backup worth stealing is. A new
  email gets in on the provider's word; the most a phished link buys there is an empty
  account.
- **Authentik's ID token leaves the server only with an inbox proof.** `SignInReady.idToken` is
  what the recovery servers accept as the person's identity, so the server hands it over only
  from `email/verify` (never from a claim on the provider's word alone), and the wallet keeps
  it in memory with the rest of the draft. A claim with `purpose: 'recovery'` forces the code
  even for a new email.
- **The backup's cost is not a caller's choice.** `sealBackup` owns `BACKUP_ARGON2`
  (Argon2id, 64 MiB × 2 passes), because whoever reads the server's table gets unlimited
  offline guesses at every box in it, on GPUs; the server refuses a v4 password door under
  its own floor. `BACKUP_PBKDF2_ITERATIONS` survives only to OPEN `v: 2`/`v: 3` boxes, and
  `backupNeedsUpgrade` says when a restore should re-seal one. `openBackup` also checks the result against the address the box was filed
  under — a genuine box for the wrong wallet is refused, not restored.
- **The server is told before the wallet is written.** `finishSignIn` goes first, signed by
  the key just generated or decrypted; the local write follows. The other order could leave
  a wallet on the device that nothing backs up.
- **`replaceBackup` is only ever sent after the person saw what it gives up.** It is the
  "forgot the password" door, and the backup it replaces may be the only copy of a funded
  wallet. It is set by `startOverSignIn`, behind an explicit acknowledgement, and nowhere else.
- **The backup follows the app password.** `changeAppPassword` seals every backed-up wallet
  under the NEW password before the commit and stores them after it, best-effort and signed
  by each wallet's own key — so a failure leaves the device untouched, and a network one is
  reported rather than turned into a failed password change.
- **The two challenges are one contract across two repositories.** `finishMessage` and
  `backupMessage` are pinned to the same literals in `tests/unit/signIn.test.ts` and in the
  community server's own test; change one side and both tests must change, or no sign-in can
  finish. `recoverySetupMessage` is the third, for the sponsored setup, and
  `walletAddressesMessage` (`tests/unit/walletAddresses.test.ts`) the fourth, below.
- **A finished sign-in lives in memory, and sealed with the first run.** Its session token can
  create an account; the store keeps it in `signInDraft` for as long as the screen that uses it and
  exposes a summary to components, never the token or the box. A first-run one is also in the
  sealed first-run record (`src/lib/onboardingKeep.ts`) until the token expires, so a closed popup
  comes back to its password step (the user's call, 2026-12-09); nowhere else.

**The wallet registers its address on every chain the server counts** (the product owner's
call, 2026-12-08: the wallet's on-chain activity is counted server-side, since a
non-custodial wallet's payments never pass through the server). `src/lib/walletAddresses.ts`
sends `PUT {walletApiBase}/addresses` beside the backup PUT, built the same way: the shared
public key, no session, the signatures are the credential. The account's key and EACH
address's key sign the same challenge — Stellar and Solana ed25519 over the raw bytes, Monad
and Arc (the one EVM account, EIP-55) EIP-191 `personal_sign` — over the SHA-256 of the sorted
`{chain}:{address}` list. In the background after an unlock and never through the signing
gate (internal ownership proofs, like the backup), for a wallet the server has an account for
and that is not re-keyed, and only when the list changed since the server last accepted it
(`cosmos.walletAddresses` keeps the hash per server and account, so an unchanged list opens no
key). A failure records nothing and a later unlock tries again; an older server's 404/501 is
"not available yet" and says nothing. **It is part of diagnostics** (the product owner's call,
2026-12-08): it runs only while `telemetryEnabled()`, read when a registration would run and
again right before it sends, so it is on by default for a new wallet and stops when the person
turns diagnostics off. What the server already holds stays (there is no route to remove it);
turning diagnostics back on registers again. `STORE_LISTING.md` discloses it inside the
diagnostics line, and Firefox's `financialAndPaymentInfo` stays optional for that reason.

### Easy recovery: a wallet crosses devices with a QR and a code

`src/lib/easyRecovery.ts` (crypto, QR, code), `src/state/useEasyRecovery.ts` (the two halves),
`features/onboarding/EasyRecoveryReceive.tsx` (new device: "Ya tengo una wallet → Desde otra
Cosmos Pay Wallet") and `features/settings/EasyRecoverySend.tsx` (old device: Ajustes → Transferir a otro
dispositivo). The mailbox is the community server's `easy-recovery` module (its own repository):
a session that expires in five minutes, holds one sealed payload, and is burned after five
wrong codes.

```
NEW  X25519 key pair → opens a session → QR: session id + its PUBLIC key (no server URL)
OLD  scans → confirms ("this device is mine") → unlocks → seals mnemonic|secret to that key
     (ephemeral X25519 → HKDF-SHA256 → AES-256-GCM) → leaves it with a random 5-digit code
     → SHOWS the code
NEW  the person types the code → the server releases the payload only for it → opened here
     → the ordinary import (profile, then this device's password or passkey)
```

Five rules, each a way this turns into a wallet thief:

- **The code goes from the OLD device to the NEW one, never the reverse.** The abuse is a page
  that shows its OWN QR ("scan to claim…"): whoever made it holds its private key and opens the
  payload the moment they get it — and the server hands it over only for the code on the
  victim's screen. That is why the code screen says never to dictate it, and why the
  confirmation asks the person to state the other device is theirs and in front of them.
- **The QR names no server.** Each device uses its own `walletApiBase()`. A QR that could point
  the old device at a server of its choosing would also choose who checks the code.
- **The receiver's private key lives in a ref** (`useEasyRecovery`), never in state, storage or
  the URL, and is wiped when the session ends either way. One key, one session.
- **`EASY_RECOVERY_HKDF_INFO` and the wire format never change** within `v1`: two devices may
  run different releases. A new format is `v2` in the QR and in the payload's version byte.
- **A re-keyed (SEP-30 recovered) wallet is refused**: its account is not its key's own address,
  and the other device would import the wrong one.

`tests/unit/easyRecovery.test.ts` pins the crypto and the QR parser; `npm run
test:e2e:easy-recovery` moves a wallet between two real browsers against an in-memory mailbox and
checks the server never sees the phrase.

### Importing from another wallet

No Stellar wallet hands a page its secret — Freighter, LOBSTR and the rest keep it that way on
purpose — so "Desde otra wallet" (`features/onboarding/ImportWallet.tsx`) is a guide: the wallets
by their logo (`IMPORT_WALLETS` in `constants/importWallet.ts`, icons in `public/brand/wallets/`),
then that wallet's own steps to its phrase or secret key, and the paste goes through
`importFromText`, the same import as the twelve words. The LOBSTR and Trust Wallet steps follow
their official help centers; Freighter, xBull and Rabet publish none, so theirs name the menu
loosely — check a wallet's UI before rewording its steps. A new wallet is a row there, its icon,
and its two `importWallet.<id>.s1/.s2` keys.

### Passkeys: a password nobody types

On web, extension and desktop a device can open with a **passkey** instead of a typed password
(`src/lib/passkey.ts`, `src/lib/passkeyUnlock.ts`, the `usePasskey` slice) — and so can the
Android and iOS apps, through the wallet's native plugin, because their WebView has no WebAuthn.

**One relying party: `cosmospay.lat` (`PASSKEY_RP_ID`).** The web build names it whenever it is
served from that domain or a subdomain (`passkeyRpId`; anywhere else, localhost included, the
page's host is the RP, because a browser refuses any other). The apps always name it, which is
what lets ONE synced passkey open the wallet in a browser and in the app. Never change it: a
passkey is bound to its RP, and a new one strands every passkey-only backup.

**The app's transport is WebAuthn JSON** (`nativeCredentialsApi` in `lib/passkey.ts` →
`passkey_create` / `passkey_get` → `Passkey.kt` / `Passkey.swift`). Everything above the
transport — salts, the two secrets, `noPrf`, the classification — is the same code on every
build; the plugin only carries the ceremony. Android hands the JSON to Credential Manager as is
(`androidx.credentials`, which reaches Google Password Manager); iOS reads the few fields the
wallet sends and builds an `ASAuthorization` request, and PRF there needs **iOS 18** — older
phones answer `unsupported` and keep the password and Face ID. `Passkey.swift` has never been
compiled on this machine: treat a change to it as untested until it has run on an iPhone.

**The OS must be told the app may use the domain's passkeys**, or every ceremony fails:
`https://cosmospay.lat/.well-known/assetlinks.json` (package + every signing certificate's
SHA-256, including Play App Signing's) and `/.well-known/apple-app-site-association`
(`<TEAM>.lat.cosmospay.wallet` under `webcredentials`) — `npm run passkey:well-known` writes both
from the same identifiers the app builds with, and with them the WalletConnect link's App Link
(`handle_all_urls`) and universal link (`applinks`, `/wallet/wc` only) — plus the
`webcredentials:cosmospay.lat` and `applinks:cosmospay.lat` entitlements, which
`scripts/native-permissions.ts` re-applies after every `tauri ios init`.

**The design is one sentence: the app password becomes 32 random bytes the passkey holds.** The
vault is untouched — one app password, one `VaultKey`, `convergeSeals`, the attempt ladder,
`changePassword` — except that on a passkey device the password comes out of the passkey door
instead of the keyboard. That is why every password-shaped path (`unlock`, `checkPassword`,
`revealBackup`, `ApprovePopup`) gained a passkey button and no key-shaped twin. The rule in
"Unlocking with the phone" — never store the password — is about a HUMAN password that is reused
elsewhere; a generated one opens nothing but this device's vault, which is exactly what the
`VaultKey` the other door keeps would open. Keep it that way: never seal a typed password there.

Seven rules, each one a way this breaks:

- **One sheet, two secrets.** Every ceremony evaluates two PRF salts at once
  (`PASSKEY_PRF_BACKUP_LABEL`, `PASSKEY_PRF_UNLOCK_LABEL` in `constants/passkey.ts`): one opens
  the cloud backup, one opens this device. **Never change those labels** — a new label is a new
  secret, and every door written under the old one stops opening, with no way back.
- **The door is written BEFORE the vault moves.** A vault sealed under a generated password with
  no door beside it is a wallet nobody can open. `rekeyDevice` takes `beforeCommit`/`onAbort` for
  exactly this, onboarding enrols before `finishOnboarding`, and every path drops the door again
  when nothing landed. Leaving a passkey device is the mirror image: the door is dropped AFTER
  the commit (`afterCommit`), because until then the vault still needs the password it holds.
- **The lock screen keeps a "use password" link on a passkey device.** An interrupted switch can
  leave a device whose password is still a typed one; a screen with no field would strand it.
  Never auto-drop the door on a failed passkey unlock for the same reason — a half-committed
  change can leave some wallets on each password.
- **The backup has doors, and its doors follow the device.** `cloudBackup.ts` writes only `v: 4`
  — a random data key sealed once per door, the password door under Argon2id — and still OPENS
  `v: 2` (seed straight under a PBKDF2 password) and `v: 3` (slots with a PBKDF2 password door).
  Turning a passkey on keeps the typed password as a second door (it is how the person restores
  where passkeys do not work); turning it off seals a password-only box again. The community
  server's `isBackupBox` validates all three shapes and holds each password door to its own
  floor — change the format on one side and the other refuses it.
- **The recovery door is never alone, and never one server's.** `lib/backupRecovery.ts` seals
  the data key under a random 32-byte key split by XOR between the two recovery servers; each
  hands its half back only to an inbox proven to IT. It is how "forgot my password, no passkey
  here" gets the whole wallet back (`resetBackupPassword`), and either half alone is noise — a
  single server holding the whole key would be a custodian.
- **A passkey mismatch is never a guess.** `BackupPasskeyError` and `PasskeyUnlockStaleError`
  are not `WrongPasswordError` and must not walk anyone up the attempt ladder; a dismissed sheet
  (`PasskeyError` `cancelled`) says nothing at all.
- **Offers learn.** `passkeyPossible` drops for the session the first time a ceremony comes back
  `unsupported`/`noPrf` (or the browser says it has no PRF), and the create screen falls through
  to the password form. An offer the person just watched fail is not one to keep making.
- **The door is the device's, not a wallet's.** One per device (`cosmos.passkey`), because it
  holds the password every wallet here shares — and `lib/vault.ts` drops it with the last wallet,
  so the next onboarding does not inherit a button for a vault it never sealed.

**Recovering never needs signers on the account** (the user's call, 2026-11-25: "que no se
necesiten firmas para recuperar la cuenta"). Every backed-up wallet gets the backup's email door,
and the person is never asked for it (the user's call, 2026-12-09) — a passkey-only wallet has no
password to fall back on, and the door is what stands in for one. It brings back the same phrase
and every address, needs no funded account and locks no XLM. A sign-in files it as it creates or
restores the backup, and records a door the backup already had (every restore path, the other
backups included: an unrecorded door is one the wallet would ask for again); a wallet still
without one (`needsEmailDoor` in `lib/backupRecovery.ts`) gets it quietly after the next password
or passkey unlock (`protectBackupsQuietly`, re-sealed with what opened the device). Home's card
that asked for it (`features/wallet/ProtectAccountCard.tsx`) is off (`PROTECT_CARD_ENABLED`);
Settings keeps the manual control. **SEP-30 is never offered to turn on** (`SEP30_OFFER_ENABLED`, the
user's call, 2026-12-16: it asked for signers on the account and a reserve someone pays): Settings
shows it only on an account that already has it on, to manage or turn off. A wallet without a cloud
backup (made from its phrase) is offered the email door there instead: an emailed code proves the
inbox, since the server keeps a first backup only from a sign-in, and the password or the passkey
seals the box with the door (`submitLinkCode` with `backup: true`). The Wallet tab's recovery row
counts either door as on.

## Recovery is SEP-30, it is opt-in, and it replaces nothing

Not offered to turn on since 2026-12-16 (`SEP30_OFFER_ENABLED` in `src/constants/features.ts`): the
code below stays for accounts that already have it, and for the day the flag comes back on.

There are now two ways to hold a wallet here and they coexist deliberately: a **local
wallet**, whose seed exists on one device and in the encrypted cloud backup, and a wallet
whose **account** can also be recovered by two servers. Turning recovery on changes nothing
about how the wallet signs — the device key still signs alone — and a wallet that never
turns it on is exactly the wallet it was.

The three numbers are the whole design (`src/constants/recovery.ts`), and they are the
wallet's own, never a server's claim about itself:

```
device (10)          ≥ threshold (10)  → normal use needs nobody else
server a (5) + b (5) ≥ threshold (10)  → recovery needs BOTH servers
one server alone (5) <  threshold (10) → one server can do nothing
```

**Two deployments, and the wallet refuses a pair that is one.** Each recovery server is a
separate deployment of the COMMUNITY SERVER (`RECOVERY_ROLE=a` / `=b`, its `src/recovery/`
module) with its own keys, JWT secret, database and host (`PUBLIC_COSMOS_RECOVERY_A_URL` /
`_B_URL`), and as many replicas of each as APISIX load-balances — nothing there is
per-process state. The developer platform is not a recovery server and never was the right
place for one. `recoveryServers()` in `lib/endpoints.ts`
returns nothing when the two resolve to the same origin, and `loadRecoveryServers` refuses a
pair on different networks, or one whose `web_auth_domain` is not the host that answered —
because a signer is an entry on ONE ledger, and a mismatch discovered at recovery time is a
failure with nothing left to do about it. Both hosts are derived into the extension's
`host_permissions` alongside the other two; a host the bundle calls and the manifest does not
name is unreachable from the popup.

**One deployment, every ledger; one registration per ledger.** A recovery server serves
each ledger its operator lists (`RECOVERY_NETWORKS`), named inside the existing prefixes —
`stellar.toml?network=testnet`, `/v1/sep10/testnet/auth`, `/v1/sep30/testnet/…` — so the
gateway route and CORS cover them unchanged. `describeServer` asks for the wallet's own
ledger (`ledgerName`), and the passphrase check still refuses whatever answers for another.
A SEP-10 token is bound to the ledger it was issued on; an identity token (the inbox) is not.

**A re-key lands on one ledger, so a recovered wallet's address is per network**
(`addressOn` in `src/lib/accountAddress.ts`). `WalletEntry.rekey` records the ledger and the
new key's own address; on that ledger the wallet is the recovered account, on every other it
is the key's own address. The store's `meta` and `session` are already that view — anything
that speaks to the sign-in or backup servers reads `metaEntry` (the canonical account) and
sends `network` so the server reads signers from the right ledger. Never carry a recovered
account to the other network: every payment built there fails at submit.

**A SEP-10 challenge is decoded before it is signed** (`src/lib/sep10.ts`). A server hands
the wallet a transaction and asks for a signature: that is the shape of everything
`txGuard.ts` exists to refuse. What makes it safe is a property the wallet checks for
itself — **sequence number 0**, which the network can never accept — and `assertSafeChallenge`
refuses everything else that is not exactly SEP-10's shape: a challenge sourced by our own
account, an operation that is not `manageData`, a later operation sourced by US (a data entry
written on the account under cover of a login), a `web_auth_domain` naming the sibling server,
a nonce that is not 48 bytes, a missing window, a memo. A **muxed** (`M…`) transaction source
is refused outright rather than compared: it renders as a different string from the `G…`
account it wraps, and an operation with no source of its own inherits it — so one prefix
defeated both account checks at once and left sequence 0 carrying the file alone.

The `home_domain` the challenge is checked against is the server's own claim, so on its own it
catches only a server contradicting itself; what makes it a check is that `loadRecoveryServers`
requires **both** servers to report the same one, and whoever controls one cannot change what
the other says.

**The setup transaction is matched against a TEMPLATE, not bounded** (the `recovery` intent
in `lib/txGuard.ts`). It is the only internal flow whose operations are in `CRITICAL_OPS`,
because changing who may sign for the account is the feature — so it does not run the generic
per-operation loop at all. There is no ceiling that makes `setOptions` safe: a signer at the
wrong weight, an extra signer, a `masterWeight` of 0 are each a complete takeover and each
would pass any bound. The envelope must be, operation for operation:

```
[beginSponsoringFutureReserves]   only when the operator pays, sourced by IT
 setOptions  signer A, weight 5
 setOptions  signer B, weight 5
[endSponsoringFutureReserves]     only when sponsored, sourced by us
 setOptions  masterWeight 10, low/med/high 10
```

Each signer exactly once, both from the pair the servers reported, nothing else set on any
operation, and no signature on it but the payer's. On a **recovered** account the last
operation carries NO `masterWeight`: its master is the key on the lost device, retired at 0,
and raising it to 10 hands the account back to whoever holds that device. The intent's
`deviceKey` says which case it is, `deviceKeyFor` confirms it against the ledger first, and
turning recovery off (`buildRecoveryRemoval`) follows the same rule. Both funding variants exist and both end
here: the wallet builds the self-paid one and the main community server builds the sponsored one (`POST /v1/wallet/recovery/setup`, never on a recovery server — its sponsor key is the operator's money), and the
template checks the wallet's own build too — a builder that checked only the other side's
envelope would be trusting its own code more than the thing that has to be right. The
operator's builder follows the same master rule: on a recovered account it verifies the
challenge against the replacement key and leaves the retired master out
(`sponsorableDeviceKey` in the community server's `recovery-setup.ts`), and an envelope that
raises it anyway is refused here.

**Sponsorship is a product, not a fallback that always works.** Wallet-as-a-service offers it
from the community server and the dashboard; a deployment with no sponsor key answers that it
is unavailable. So the self-paid path stands on its own: it needs `RECOVERY_MIN_SPENDABLE_XLM`
free (the reserve plus a fee margin, so turning recovery on never leaves the account unable
to pay its next fee), measured as `recoveryShortfall` over what the account already locks —
never a fixed balance, which would under-ask an account with trustlines. `enableRecovery`
checks it on a fresh ledger read BEFORE registering with either server, and the screens show
the missing amount beside the sponsored offer, with a way to cover it (`topUpFromFriendbot`
on testnet, Receive elsewhere).

Three things that bit, each now a test in `tests/unit/recovery.test.ts`:

- **`homeDomain: ''` is a VALUE, not an absent field.** It clears the account's home domain,
  and `str('')` returns null — so the one option that can be set without being truthy was the
  one that walked through "and nothing else is set". `controlOf` tests presence with `typeof`,
  and `reviewOp` renders a cleared domain explicitly instead of letting an empty value drop
  out of the rows (which had made it invisible on the dapp path too).
- **`sponsored` is a BOOLEAN, never the payer's address.** It was an address, taken from the
  same response as the envelope, so `begin.source === opts.sponsor` compared the operator's
  claim to the operator's claim. What the caller actually knows is which path the person
  chose. The two checks that survive are the ones an envelope cannot answer for itself: the
  reserve being paid for must be OUR account, and the payer named in the operation must be the
  account that actually signed it.
- **All three thresholds, and the master weight.** `recoveryStateOf` checked only
  `med_threshold` — while adding a signer and changing thresholds are HIGH-threshold
  operations, so `high_threshold` was the one number that decides whether one server can
  re-key the account alone, and the one never read. Its `signers` list is a weight heuristic
  and is used for display only; `signersToRemove` asks each server which key it holds, so
  turning recovery off cannot zero an unrelated signer that happens to share the weight.

**The wallet is a SEP-30 client, not a client of our servers.** Every path hangs off what a
server says it is, never off a prefix the wallet builds: `RecoveryServer.sep30Base` is the
SEP-30 base (`${sep30Base}/accounts/...`) and `webAuthEndpoint` is the URL SEP-10 publishes,
both read from `/.well-known/stellar.toml` — the base from its `[[RECOVERY_SERVERS]] ENDPOINT`
(`src/lib/stellarToml.ts` reads that first entry and nothing else in any table). Hardcoding
`/api/recovery` and `/api/sep10/auth` was what once made the wallet unable to talk to any
recovery server but ours. `describeServer` reads the TOML and ONLY the TOML — the old
`/api/recovery/info` fallback is gone with the platform's recovery module — and it invents
nothing: `SIGNING_KEY`, `NETWORK_PASSPHRASE`, `HOME_DOMAIN`, the web-auth endpoint and the
SEP-30 endpoint are all required, and the two URLs must be on the configured host.

Three consequences worth keeping:

- **`SIGNING_KEY` is what makes SEP-10 a proof.** `assertSafeChallenge` refuses a challenge
  sourced by anything else. Everything else in that function establishes that a challenge is
  harmless to sign; this is the only check that establishes who is asking. It used to be
  optional for servers discovered without a TOML; there are none now, so a server that does
  not publish one is refused at discovery instead.
- **The inbox is proven to each server by that server.** Someone who lost their device holds
  no key, so the recovery credential is an identity token each server mints for itself after
  checking the inbox on its own: Authentik's ID token, verified against Authentik's published
  keys and accepted ONCE per server (`identityTokensFromIdToken`), or — with no ID token —
  that server's own emailed code (`startRecoveryCodes`, two codes on `RecoverAccount.tsx`).
  What this replaced was an identity minted in exchange for a sign-in session and checked
  with an HMAC secret that the sign-in server and BOTH recovery servers held: one leaked copy
  was a recovery identity for every account. Because an ID token is single-use per server,
  the store keeps the resulting identity tokens for the whole recovery
  (`recoveryProofRef`, `RECOVERY_PROOF_TTL_MS`) instead of exchanging it again.
- **The home domain comes from the server, never from its host.** The two servers are different
  hosts that name the same wallet, and `loadRecoveryServers` requires them to AGREE on it — that
  agreement is the entire value of the field, since whoever controls one cannot change what the
  other says. Deriving it from the host makes every pair disagree by construction and refuse
  every enrolment; `tests/unit/recovery.test.ts` pins that.

**A 409 on register is an ordinary state, not an error.** SEP-30 makes POST-on-existing a
conflict and points at PUT, and the state is reachable the moment an enrolment registers with
both servers and then fails before the transaction reaches the ledger — which is exactly what a
person retries from. `registerForRecovery` answers a 409 with the PUT the spec asks for, which
returns the signer the server has always held.

**Recovering keeps the ACCOUNT and replaces the KEY.** `buildKeyReplacement` puts a new
device key on at weight 10 and takes the old master to 0, leaving the recovery signers in
place so the next device can do it again. It also zeroes every other live signer
(`keysToRevoke`): on a second recovery the lost key is the FIRST replacement, not the master,
and zeroing only the master left it able to act alone. It is built HERE, by the device that will use it,
and only then handed to the servers for signatures — a transaction a server built and a
server signed is one nobody independent read. `collectSignatures` assembles both, and
`addSignature` is what catches a server that signed something else.

**An identity is write-only, so the wallet records what it sent.** SEP-30's
`GET /accounts/<address>` reports each identity's role and whether the caller is
authenticated as it — never the address it holds. So nothing can read back which inbox
recovers an account, and `WalletEntry.recoveryEmail` is the only record of it: written
after the setup transaction is submitted, cleared when recovery is turned off, and
deliberately NOT folded into `email`, which is an editable profile field that says
nothing about what was registered. `RecoverySection` renders the recorded one; rendering
`email` there names an inbox that may recover nothing. When the two disagree — the
profile address changed, or recovery was enabled on another device — the screen says so
and offers `updateRecoveryEmail`, which is SEP-30's `PUT /accounts/<address>` against
both servers and touches no ledger: signers, weights and thresholds stay exactly as they
were. It is still password-gated, because it needs the account's key for SEP-10 and
because changing who may recover an account is the same decision as granting it. One
server taking the update and the other refusing is a failure, not a partial success —
the account would be recoverable from either address, the old one included.

**The recoverable listing is paged, and the walk has to finish.** `GET /accounts` carries
SEP-30's `after` cursor and no page size. Reading one page shows someone SOME of their
wallets and tells them it is all of them, which from the outside is indistinguishable
from a wallet that was never protected. `recoverableAccounts` follows the cursor on both
servers and stops on three terms: an empty page, a page that adds nothing new (a server
ignoring `after` returns the same one forever), and `RECOVERY_LIST_MAX_PAGES`.

The wallet registers ONE auth method, `email`. The spec also allows `stellar_address`
and `phone_number`; each additional one is another way into the same account, and an
attacker needs only one of them — so adding one belongs behind the confirmation turning
recovery on already has, not in the identity builder.

Three consequences of re-keying, each handled in one place and each easy to reintroduce:

- **The address stops being derivable from the key.** `WalletEntry.publicKey` is the ACCOUNT;
  the key that signs is whatever the vault holds. Never `loadAccount(keypair.publicKey())`:
  the payment builders in `lib/stellar.ts` take a required `account`, and `signChallenge`
  accepts any key the ledger lists as a signer — each used to assume the master and failed
  on every recovered wallet. Ledger readers must not assume the device key IS the master
  either (`recoveryStateFromLedger`, `isDeviceKey`). `finishSignIn` and `replaceBackup` take an
  optional `account` for exactly this, and the community server accepts the signature because
  that key is one of the account's current signers (its account-signers module, on the one
  Horizon the operator configures — never one the request names).
- **The backup box records the account inside its ciphertext**, not beside it, so a later
  restore compares against the right address instead of failing as a mismatch. A box without
  the field is one whose key IS its address; the fallback loosens nothing.
- **The recovery phrase changes.** The new one restores a key, not the account, and
  `RecoverAccount.tsx` says so behind an explicit acknowledgement before anything is signed.

**Turning it off is the user's**, and `buildRecoveryRemoval` is built entirely from what the
ledger says is on the account — no counterparty envelope, so no guard intent. The thresholds
go last, as they went on.

`tests/unit/recovery.test.ts` is the file to extend: it holds the template refusals (each one
a way an envelope can look like a recovery setup and be a takeover) and the challenge
refusals. Add a case there before changing anything in `assertRecoveryTemplate`.

## The wallet is every network NEAR Intents settles, not a Stellar wallet with extras

The user's call. `src/constants/networks.ts` is the registry: the 35 networks the community
server's cross-chain swaps accept, under the server's own ids (`tests/unit/networks.test.ts` pins
the list), each with its address family, coin, EVM chain id, a public keyless CORS endpoint for its
balance, the canonical stablecoin contracts read there and its explorers. Five rules:

- **One phrase, one address per family.** `lib/chainAddresses.ts` derives every family from the
  recovery phrase at the paths the mainstream wallets use, so the same phrase shows the same
  addresses elsewhere; the entry keeps them as `networkAddresses` (`v` = `NETWORK_ADDRESSES_VERSION`:
  bump it when a family is added and every wallet derives again on its next unlock). A family the
  build cannot derive is ABSENT, never guessed — the screens only offer networks with an address
  (`store.addressOn`). The EVM networks share one 0x account, Solana and Fogo one SVM account, Aptos
  and Movement one Move account; screens say so rather than listing one address thirty times.
- **No wallet is Stellar-only.** A wallet imported from a bare Stellar secret gets its other networks
  from the phrase that secret derives (`networksPhraseFromSecret`: HKDF of the seed → 12 words), so
  the secret alone — backup, transfer, export — always brings them back; nothing new is stored or
  backed up. Export shows that phrase so another wallet can hold those addresses. Never change its
  derivation: every address it ever gave would stop being this wallet's.
- **The wallet sends on every network it holds an address on** (the user's call, 2026-10-29:
  "enviar en todas las redes"). Stellar, Solana and Monad keep their own paths; `lib/networkSend.ts`
  pays from the EVM networks and Fogo itself and hands every other family to its sender under
  `lib/send/` (UTXO chains, Zcash, XRP Ledger, Tron, TON, NEAR, Sui, Aptos/Movement, Hyperliquid,
  Cardano, Starknet), all on one contract, `lib/send/types.ts`: the node's identity (genesis, chain
  id, network id) is checked against a constant BEFORE signing and the signature bound to it where
  the format allows; one send never costs more than `SEND_FEE_RESERVE`; only the coin or a registry
  token is paid, whatever a caller passes; refusals are `ChainSwapRefused` codes the screen renders.
  The key is derived at the moment of signing by `networkSecret` (`lib/chainKeys.ts`) in the shape
  its sender takes, and refused unless it spells the address on screen (`addressOfKey`, the one
  encoder the shown addresses use too). XRP's destination tag and TON's comment ride as the
  transfer's memo (`MEMO_NETWORKS`); a swap deposit that names a memo on any other network is
  refused rather than paid without it. `ACCOUNT_KEEP` is what an account can never spend (XRP's
  reserve, a TON wallet's storage rent), held back by the form with the fee (`COIN_SEND_HOLDBACK`
  where a coin send needs far less than the cap: TRX). Where the signature does not commit an
  input's value (Dogecoin, Dash: legacy sighash) the sender takes each value from the previous
  transaction's own bytes, hash-checked, never from the API. Verified end to end with real
  test-network sends on XRPL (also through the Send screen), NEAR and Movement; every other family
  against published vectors and its nodes' simulate / decode / dry-run endpoints, never a mainnet
  broadcast. Aleo has no address here, so no send.
- **Balances are unknown before they are zero.** `lib/networkBalances.ts` reads each network from
  its public API; a read that fails is `null` (no rows), never 0, and only what is held is listed.
  **A mode shows its own networks, never the other's** (the user, 2026-10-29: "no tiene sentido si
  está en testnet que se muestren saldos de mainnet"). The Testnet/Mainnet pill moves EVERY network:
  Solana and Monad to devnet/testnet (`constants/chains.ts`), the rest to the test networks in
  `constants/testnets.ts` (29 in all, each endpoint probed: keyless, CORS, EVM chain ids checked).
  `lib/testnets.ts` gives a network as it is in a mode (`networkDefOn`: its own endpoint, name and
  chain id, coin only, never a main definition), its test name, and the same key's address there
  (`tb1…`/`tltc1…`/`addr_test1…` re-encoded; the same string elsewhere). `store.addressOn` answers
  in the mode, so a network with no test network here (Scroll, Dogecoin, Bitcoin Cash, Dash, Zcash)
  has no address, row or balance in test mode. `store.networkName` names every network in the mode.
  Sending in test mode (`sendsOn`): Stellar's, Solana devnet, Monad testnet, every EVM test network
  (bound by its own chain id), Fogo testnet (its own genesis, and a blockhash neither Solana nor Fogo
  mainnet knows — the same key holds both) and `TEST_SENDS` (each sender binds its signature to the
  test network) — each its coin only. Never TON's: a v4R2 transfer signed for the testnet replays on
  mainnet (same address, same subwallet id, seqno can coincide).
- **A swap's output is checked as the server spells it.** NEAR Intents can deliver to any network;
  the wallet still refuses a swap whose recipient or refund is not its own, comparing with
  `sameNetworkAddress` (hex and bech32 in one case, cashaddr with or without its prefix, base58
  exactly) — an exact compare would refuse every EVM swap, a case-folding one would weaken base58.
- **A swap on its way is pending on its destination** (the user's report, 2026-12-06: USDC on
  Stellar to USDT0 on Arbitrum said "on its way" and then showed nothing). Every flow that funds a
  cross-chain swap (from Stellar, Solana/Monad or any other network) or a USDT0 bridge transfer
  records it (`lib/pendingSwaps.ts`, kept per wallet by `state/usePendingSwaps.ts`), and Home shows
  the expected amount under the destination asset's balance — a row at zero for an asset not held
  yet — never in the amount or the total. It is asked about every 15 s while a session is open on
  the main networks (`GET /v1/cross-chain-swaps/{id}`, `GET /v1/usdt0/transfers/{id}`, with the
  record's `publicToken` when made on the shared key) and dropped once the gateway says it settled
  (after the balances are read again), when the gateway does not know it (404), or after a day.

The extension derives its `host_permissions` from the registry's endpoints
(`scripts/build-extension.ts`), so a new endpoint is reachable from the popup without a second list.

**Explorer links go to Cosmos Explorer** (explorer.cosmospay.lat, the user's call, 2026-12-06:
Cosmos' own explorer, not stellar.expert or a chain's scanner) on every network it covers, main
and test: Stellar (`lib/stellar.ts`), Solana and Monad (`constants/chains.ts`) and every EVM network
in the registry and in `constants/testnets.ts`. The URL and the explorer's network ids are
`src/constants/explorer.ts`; the two registries repeat the URL as a literal (they load without the
alias) and `tests/unit/explorer.test.ts` keeps them equal and pins which networks link there. A
network the explorer does not cover keeps its own explorer; a new network it covers links there.

**Every network and asset has its own logo** (the user's call). `src/lib/logos.ts` maps symbols and
network ids to the official artwork in `public/logos/` — copied as is from the developer platform,
where its fetch-token-logos script generates it (sources and licences in each folder's
`SOURCES.md`); refresh it there and copy it again, never draw or edit one by hand. `NETWORK_LOGOS` is
typed `Record<NetworkId, string>`, so a network without its mark does not compile. Draw a network
with `NetworkLogo` (Base is Base, not ETH) and an asset with `AssetLogo`; a row's asset wears its
network's mark on the corner everywhere but a coin on its home network (`isHomeCoin`: ETH on
Ethereum alone, ETH on Base with Base's). A code with no artwork shows its glyph ring;
`tests/unit/logos.test.ts` lists the ones still missing (AQUA, USDB, yXLM), so a new gap fails.

## An asset is a (code, issuer) pair, and the registry says whose

`src/lib/assetRegistry.ts` answers "which asset is this, and who issues it?" from three
sources, each covering the one before: **our API** (`GET /v1/assets` through the gateway, under the public key — a first-run
wallet has no credential and still has to name what it is about to trust), the
**bundled table** in `src/constants/assetRegistry.ts`, and the **user's own Horizon**
via `resolveAssetIssuer`.

The whole thing exists because a code is not an identifier. Mainnet carries twenty-odd
accounts issuing `USDC` and eight issuing `USDT0`; on testnet not one issuer publishes a
home domain, so an explorer shows nothing that separates thirteen `USDT0` candidates,
none of which is Tether. Four rules follow:

- **`verified` is a claim about IDENTITY, not quality.** It means the issuing account was
  checked against the organization named in `issuerName`. Unverified entries are shown,
  below a warning — hiding them pushes the user into the manual issuer field, where they
  have less information, not more.
- **Horizon's answer is never verified.** `resolveAssetIssuer` ranks by trustline count,
  which is a popularity contest; the most-held issuer of a code and the legitimate one
  are different claims, and conflating them is what the registry exists to prevent.
- **`issuerDomain` is the issuer's own on-chain `home_domain` or empty.** Never a third
  party's attribution: rendered beside a token it reads as the issuer's own claim, which
  is exactly the move an impostor makes. USDT0 is the worked example — stellar.expert
  attributes it to `usdt0.to`, the ledger says nothing, so the field is empty and its
  identity rests on the SAC id.
- **The fetched list REPLACES the bundled one, never merges.** A merge would resurrect an
  entry the server deliberately dropped — an issuer that turned out to be an impostor —
  still wearing the badge it had the day we vouched for it. A registry has to shrink.

Two `EURC` rows from different issuers (Circle and MyKobo) are both legitimate and both
kept, deliberately: they are what breaks any screen that keys on a bare code.

## Swapping does not require an account; it changes the price

`openAccessKey()` in the store returns this account's key when it has one and the
**shared public key** otherwise (`src/lib/publicKey.ts`). Swap, liquidity and pay links
go through it; KYC, the fiat rails and the onramp trustline keep `cosmosApiKey()`, which
is account-only — the gateway refuses the public key there, and substituting it would
turn a clear "connect an account" prompt into a 403 the user cannot act on.

The public key is not a secret and nothing pretends it is: it ships in an open-source
binary. What confines it is server-side — it carries `role: 'public'`, and the gateway
admits that role only on handlers marked `@AllowPublicKey()`, which return no
per-consumer rows. It signs nothing; the device still holds the key that signs.

Screens gate on `store.gatewayAccess` (a credential exists), not on `store.cosmosPay` (an
account exists). Gating on the account put a registration wall in front of the feature
when the account only ever changed the commission: 150 bps on the public key, the plan's
rate with one. `store.publicAccess` is what a screen reads to show that difference — the
percentage displayed in a quote is always the gateway's own number, never this flag.

## Buying and selling with local money goes through the Cosmos Pay API

Fiat → "Comprar con moneda local" / "Vender por moneda local" (`features/fiat/RampEntries.tsx`), the
same two rows heading the operations on More (`features/wallet/Profile.tsx`) and "Comprar" under
Receive's address (`features/money/Receive.tsx`) open screen `ramp` (`features/fiat/Ramp.tsx`): the developer platform's Fiat → On-ramp / Off-ramp, over the
same API (`/v1/onramp/p2p` buys, `/v1/offramp/p2p` sells; calls in `lib/cosmospay.ts`, rules in
`lib/p2pRamp.ts`), drawn like the Swap (`styles/ui/swap-widget.css` is the look both share). The user's
call (2026-11-11): "tiene que usar la api de cosmos" — the wallet never calls the P2P marketplace
directly. Neither side needs the BlindPay receiver, so both fiat entry screens offer it first. Six rules:

- **No account needed, except for the orders list.** `rampMarket`, `rampTokens`, `rampQuote` and
  `openRampSession` use the account's key or the shared public key (`rampReadKey`; the API admits it on
  those routes, CS #155, and its orders carry the referral id priced at the highest commission). A
  deployment that refuses the shared key there (401/403) asks to connect Cosmos Pay: on the market as a
  screen, on the quote by keeping the estimate, on opening as the error under the button. The orders list
  (`rampSessions`, `RampOrders`) is the account's key only: every wallet without one is the same API
  consumer, which may never list.
- **Only networks the wallet holds.** An order names a chain the market lists AND the wallet has in the
  mode with an address (`rampWalletNetwork` / `rampNetworks`): a purchase on a chain the wallet does not
  read would be money it cannot see. The address is always the wallet's own EVM account.
- **A session is checked before it opens** (`rampSessionProblem`): same side, currency, method, chain,
  token and amount as the order sent, this wallet's address, an https window, and for a purchase the
  window's `address` parameter (the recipient it fixes) equal to ours. Anything else is refused.
- **The firm quote follows the order** (debounced, an answer for a changed order dropped); a 503 means
  the deployment has no integrator ids, so the form keeps the market estimate and stops asking. Quote
  errors show under the button, never as toasts.
- **A sale is signed in the hosted window.** The window asks a connected wallet to send the token; the
  browser extension's EVM provider answers as Cosmos Pay Wallet. The screen says so (`ramp.sellConnect*`).
- **The marketplace is never named in the copy, and test mode is its sandbox** (test USDT on Arbitrum
  Sepolia only). Code and comments may name it.

**Charging with a QR in local money is that purchase, paid by someone else** (screen `charge`,
`features/fiat/Charge.tsx`, from Receive and Home → More; rules `lib/qrCharge.ts`, state
`state/useQrCharge.ts`). The seller asks for an amount of local money; the API
(`/v1/onramp/p2p/payment-requests`) answers a page `url` whose QR the wallet draws itself, and whoever
opens it pays one of the ways the request's `methods` lists: `transfer` (a bank transfer the API
converts and sends to this wallet's own EVM address; the request reads `processing` in between) or
`p2p` (a P2P purchase that delivers there directly). Five rules:

- **A request is checked before it is shown** (`chargeRequestProblem`): the currency, amount, network and
  token sent, this wallet's own address, and exactly `<payments site>/fiat/<id>` as its page. The site
  is `paymentsUrl()` (`PUBLIC_COSMOS_PAYMENTS_URL`, the server's `PAYMENT_LINK_CHECKOUT_URL`; default
  `https://payments.cosmospay.lat`), so no other host is ever drawn as the QR.
- **The ramp's key choice, and the record token kept.** The account's key, else the shared public key;
  a charge made with the shared key keeps its `publicToken` in storage with it (one charge per wallet and
  mode, so a reload comes back to the same QR) and sends it as `X-Record-Token` to read or cancel it.
- **Only the API says paid.** "Payment received" is the API's `paid` and nothing else. This wallet's own
  balance of the token cannot tell whose money arrived (a payer could send dust), so a rise by 95% of
  the estimate since the QR was shown, while the charge is open, reads only "money arriving, confirming"
  (`chargeArrivalByBalance`, `chargeView` → `arriving`), a distinct state that tells the seller to
  wait. No estimate, no reading: the balance is not even watched (`chargeBalanceWatched`). An expired or
  cancelled charge never moves from the balance; the API is asked only while the page is in view, and
  for half an hour after a charge expires or is cancelled (a payment already under way still lands).
- **`processing` is neither open nor paid** (`chargeStatus`, `chargeCancellable`): the money reached the
  API and the token is on its way, so the screen drops the QR and the cancel, never reads it as expired,
  and keeps watching until the API says paid. `methods` and `paidMethod` only change copy
  (`chargeMethodsKey`, `chargePaidMethodKey`), so they are read leniently (`chargeMethods`: absent is the
  older server's `["p2p"]`, an unknown way is dropped) and never asserted by the response contract.
- **The ramp's copy rules**: no provider is ever named; the rails are "bank transfer" and "other payment
  methods" (the purchase), and the copy never promises a way to pay the charge may not have: before
  there is a charge the payer "pays with a local payment method", and a charge on screen says the ways
  its own `methods` list.

Bank transfers land in **the seller's own receiving account** (`/v1/onramp/transfer/account`; rules
`lib/transferAccount.ts`, calls `state/useTransferAccount.ts`, card `features/fiat/TransferAccountCard.tsx`
under the charge form). Only an account key has one: the card activates it (holder details, CUIT/CUIL
check digit, a company gives its CUIT), opens the hosted verification in the system browser, and shows
the alias and CVU once approved. The shared public key only probes the route: `403 account_required`
shows "Sign in to accept bank transfers", anything else shows nothing — a deployment without the rail
must not advertise it. An account's read that fails without saying why (5xx, a timeout) shows nothing
either, unless that account was read in this session (`transferAccountReadError`'s `readBefore`):
only then does the card stay, with a retry.

## Validation lives in `src/lib/`, never in a component

**No `.tsx` file computes validity from a regex or a length literal.** Import a named
predicate. A bare `/re/.test()` or `.length >= N` in a component is a review blocker —
the amount rule was re-derived in five screens and the memo limit in four, and they
disagreed.

| Concern | Module | Notes |
| --- | --- | --- |
| decimals, minor units | `src/lib/amount.ts` | comma **and** dot; `toMinorUnits` does string maths, so `1,50` is 150 cents |
| memos | `src/lib/memo.ts` | 28 **bytes**, not characters; the memo *kind* travels with the value |
| asset identity | `src/lib/asset.ts` | an asset is `(code, issuer)` — a bare code is not an identifier |
| endpoints, email | `src/lib/validate.ts` | custom Horizon must be `https://` (loopback excepted) |
| API responses | `src/lib/apiShape.ts` + `src/lib/cosmospayShapes.ts` | see below |

A screen may still disable its own button, but the store re-checks the same predicate
before acting: a disabled button is a hint, not an enforcement point.

### API responses are contracts, not casts

`postJson`/`getJson` in `src/lib/cosmospay.ts` take a **required** `shape` argument, so
a new endpoint cannot opt out the way `return json as T` always did. Contracts assert
only the fields the wallet acts on — ids it puts back in a URL, amounts it displays or
compares, and `xdr`, which it signs. Unknown keys pass through on purpose: installed
wallets run weeks behind the server, and rejecting a newly-added field would brick a
release for no security gain. If a contract fires in production, loosen that field —
do not delete the check.

## Tests

`npm run test:unit` (`node:test`, no dependencies) covers the pure modules: the vault's
AES-GCM/PBKDF2 crypto, amounts, memos, asset identity, the signing guard, the response
contracts, the screen table, and that every i18n key exists in all five languages. It
runs in CI before the build. `@/…` resolves through `tests/alias-hook.mjs`. SEP-5
derivation is covered end-to-end, not here — see the Known gap below, and do not read
this list as wider than it is.

Keep logic that decides money **out** of the store hook so it stays reachable from
here — the Playwright suites only cover onboarding, unlock, layout, the sign-in and passkeys.

`npm run test:e2e:passkey` runs real WebAuthn ceremonies against Chrome's virtual
authenticator (with PRF) — creating, unlocking, restoring and upgrading. Point it at a
`localhost` URL (`E2E_URL=http://localhost:<port>`): WebAuthn refuses an IP address as a
relying party, and on `127.0.0.1` the wallet correctly falls back to a password, so the
suite would be testing the fallback.

**The Rust side has no tests, and the mobile halves have none that run anywhere.**
`cargo check` in CI proves the desktop build compiles; the Kotlin is compiled only by the
Android job and the Swift only by the iOS one, and neither is *executed*. What guards them
is `nativeContract.test.ts` below — which compares vocabularies, not behaviour — and a
device. Treat a change to `DeviceAuth.kt` or `DeviceAuth.swift` as untested until someone
has unlocked a real phone with it.

Two of the suites guard facts rather than functions, because the failures they catch
are silent ones:

- `tests/unit/paths.test.ts` asserts every path cited in a comment, a stylesheet
  header, CLAUDE.md or a README exists on disk — `src/`, `scripts/`, `tests/` and
  `src-tauri/` alike, in `.rs`, `.kt` and `.swift` as well as TypeScript. The refactor
  left 30 sheets pointing at deleted `src/components/…` paths and this document sending
  `staggerClass` to a module that was never created; extending it to the plugin caught
  two Rust and TypeScript comments citing a file that was never written.
- `tests/unit/nativeContract.test.ts` compares the wallet's native vocabulary across the
  four languages that spell it — the `Failure` and `Biometry` tokens, the command list,
  the mobile method names, the back-button event. Nothing in any toolchain checks those:
  Rust cannot see the Kotlin, TypeScript cannot see either, and the Swift half is
  compiled only on a Mac. Rename a variant and everything still builds, while a dismissed
  biometric prompt starts arriving as `failed` and paints a red error line over a user
  who tapped "cancel".
- `tests/unit/version.test.ts` guards that `APP_VERSION` stays **derived**. It is no longer
  a literal: `astro.config.ts` injects package.json's version as `__APP_VERSION__` (declared
  in `src/env.d.ts`, read once in `src/constants/app.ts`, supplied to `node:test` by
  `tests/setup.mjs`). Pinning two literals with a test could not work here — the release bot
  bumps package.json in a job that runs *after* the suite, so the assertion always saw the
  pre-bump tree, passed, and then failed for whoever pushed next, blocking every release
  until someone hand-edited a constant. It drifted twice before that was noticed. Derive a
  value rather than testing that two copies of it agree.

A path test cannot see a claim that is false about a path that *does* exist. When a
rule here can be checked by a test, prefer writing the test over writing the sentence.

**Known gap:** `src/lib/vault.ts` and `src/lib/wallet.ts` have no unit tests (SEP-5 is
covered end-to-end). `tests/unit/crypto.test.ts` was called `vault.test.ts` and never
imported `@/lib/vault`, which is why "the vault is covered" read as true.

## The debug navigator (dev builds only)

`npm run dev` shows a "Debug" tab on the window's right edge (`src/app/DebugNav.tsx`): every screen
one tap away, a test session without onboarding, email or passkey, and "reopen on reload" to come
back to the last screen after a full reload. A screen that needs a session opens one on the test
wallet (`src/constants/debug.ts`: SEP-5's public test phrase, password `debug-wallet-pass`), created
on a browser with no wallet; a browser that already holds a wallet under another password cannot be
opened this way (one key seals every wallet on a device) — use a private window. WalletApp mounts it
behind `import.meta.env.DEV` and the store exposes `devOpenSession` only there, so a production build
has neither (check: no `Debug navigator` in `dist/`). Its copy is English: a developer tool, not UI.

## Navigation is a table, not four switches

`src/lib/screens.ts` is the single source of truth: `SCREEN_IDS` derives the
`Screen` union and `SCREENS` is typed `Record<Screen, ScreenDef>`, so adding an id
without a row — or without a component in `WalletApp`'s `SCREEN_COMPONENTS` — is a
compile error. Neither map has a `default` any more; an unknown screen used to render
`<Home/>` silently.

- **One way back.** `store.goBack()` pops a real navigation stack and falls back to the
  screen's `back` entry. `onBack={store.goBack}` is the only correct handler — do not
  reintroduce `store.go(...)` or `setScreen(...)` in a back button. `goBack()` returns
  `false` when there is nowhere to go, which is how the Android hardware button knows
  to exit. The `store.back(fallback)` shim that kept the old call sites compiling is
  **gone**; there is one back function now.
- **A terminal screen clears the stack** (`terminal: true`), so back from `success`
  cannot walk into the flow that produced it.
- **`lock()` clears the stack too**, along with the `send` draft and any pending
  signature prompt. Dropping only the session left "back" walking straight from the
  unlock screen into a loaded payment form with a live send button.
- **The bottom nav is derived** (`nav: true`), not a second list to keep in sync.
- **The flow is browser history too** (the wallet is a PWA). Each stack entry is a PLACE — a
  screen, plus the step for a screen with steps of its own (`store.goStep` / `navStep`: the
  sign-in's email and code, the password's offer → form → consents). The store mirrors the path
  into `history` (`src/lib/navHistory.ts`): a new place pushes an entry, the app's own back
  rewinds one (so forward keeps the step left), a lock or a finished flow rewinds to the first.
  The browser's back/forward, the mouse's side buttons (the wallet makes the move itself when
  a WebView does not) and a phone's system back are answered by adopting the path the entry
  carries — only if `canEnter` (`lib/screens.ts`) says its screen still has what it shows;
  otherwise the traversal is undone and the person stays put. A step with steps of its own
  uses `goStep`, never local state, or the browser's back skips past it.
- **Going back never costs what was typed.** A step's answers survive leaving it and coming
  back (the user's call): the store's drafts (profile, consents, the import text) and, for
  what a screen holds itself, `useKeptState` (`hooks/useKeptState.ts` over `lib/keptInputs.ts`,
  keys in `constants/keptInputs.ts`) — the backup choice, the two backup boxes, the sign-in's
  email, the account to recover, the restore's passkey box, and the phrase check's gaps and
  placed words. Never a password, a recovery phrase, a secret key or a one-time code, nor an
  acknowledgement that gives something up (replacing a backup, a changed phrase): those are
  asked again. Held in memory and kept with the first run or the session when the popup closes
  (next rule); a terminal screen or a lock forgets it, and a new phrase clears "I saved it".
- **Every view comes back** (the user's call, 2026-12-09: the extension's popup closed behind
  people reading the code in their inbox, signing in on the provider's tab or looking for a pen,
  and reopening it at Welcome was where they gave up). Before any wallet is on the device the
  store keeps the whole first run in ONE record sealed like the kept session
  (`src/lib/onboardingKeep.ts`: AES-GCM under a non-extractable key, IndexedDB `cosmos-first-run`,
  a day since the last change): the path with its steps, the phrase THIS device generated and its
  check, the profile, the profile email's code claim and proof, a finished sign-in until its token
  expires, and the first run's kept inputs (`FIRST_RUN_INPUTS`). Boot opens it again instead of
  Welcome, with real history entries behind it; the path stops before the first step whose draft
  did not come back (`enterablePath`), so an import (whose pasted phrase or key is never kept)
  comes back to the import step, empty. Still never kept: a typed password, a one-time code, a
  pasted phrase or key, and an acknowledgement that gives something up (replacing a backup). A
  wallet on the device, a session or Welcome again drops the record. The sign-in's pending code
  is kept beside it (`saveSignInCode` in `src/lib/signIn.ts`: the claim and the inbox, never the
  code, for the server's 15 minutes); without it the code step lands on the step before
  (`landingPath`). Inside a session the kept session carries the step, the way back and the
  session's kept inputs too (`landingPlace`, `SESSION_INPUTS` in `src/lib/sessionKeep.ts`).
  `tests/unit/onboardingKeep.test.ts` and `tests/unit/sessionKeep.test.ts` pin all of it.
- **The phrase check takes a drag as well as a tap** (`features/onboarding/useWordDrag.ts`):
  pointer events, so finger, mouse and pen alike — phone wallets work this way and the person
  learns it here. The tap stays (WCAG 2.5.7). The dragged word is a ghost portalled into the
  shell, because the screen's entrance animates a transform and a fixed element inside one is
  placed against it.
- **An error never moves the person.** It is said on the step where it happened (a toast, or a
  `Notice` with the way on, like `SignInConflict`); only the person's own tap changes the view.
- **The way back stays put.** `ui/ScreenBar` draws it in the shell, above the screen: the
  screen's entrance and scroll never move it, and consecutive steps keep the same button. On a
  phone it is the column's top-left corner; on a desktop window it is the WINDOW's (fixed,
  mirroring language and theme in the top-right one), never the reading column's. Screens ask
  for it through `ScreenHeader`'s `onBack`.

Screens are lazy by default. Only `welcome`, `unlock` and the four tab screens are
statically imported — everything else is `lazy()`, because the MV3 popup parses its
whole bundle on every open. Anything heavy that is not on the path to a balance
(BIP-39 derivation, jsQR, the flag SVGs) is behind a dynamic import too.

## Reads go through the keyed cache

Every read is scoped to `network × account`. `src/lib/dataKeys.ts` names that scope
and `src/lib/query.ts` caches it, with in-flight deduplication, a TTL, and a
generation counter that discards a result whose scope was invalidated mid-flight.

- Components read with `useQueryValue(key)` — they re-render when *that key* changes,
  not when any of the store's 130 fields does.
- After a write, `invalidate(prefix)` — never a manual refetch at the call site.
- **`retry` is only for idempotent GETs.** Never on a swap, payout or anything that
  signs: a retried payout is a duplicate payment.
- Switching network or wallet needs no clearing: the key changes with the scope, so a
  request still in flight for the old one resolves into a key nobody reads.

## Two invariants the money flows depend on

Both live in `lib/`, not in the store hook — the hook is unreachable from
`node:test`, and these are the newest logic in the signing path.

- **One flow at a time** (`src/lib/exclusive.ts`). `busy` cannot enforce it: it is
  React state set *after* the signing gate resolves, so two taps in the same frame
  both read `false`, both queue a prompt, and both go through — the second closure
  still holding the draft the first one reset. `exclusive.run(key, fn)` owns the whole
  claim/release cycle; the hand-written pairs it replaced held the gate's `await`
  outside their `try`, five times over.
- **The session epoch.** The gate resolves *before* the network round trip, so
  cancelling pending prompts is not enough: a flow already past it keeps `session` in
  its closure across an await that easily outlasts the 5-minute auto-lock — waiting on
  a gateway generates no input events. Every flow captures `sessionEpochRef` before
  its first await and calls `guardSession(epoch)` immediately before the key is used.
  `lock()` increments it and clears the exclusive runner.

## The session is kept, and the auto-lock bounds it

The user's call (2026-10-29): a session survives a reload, a closed popup and a browser
restart, and comes back on the screen it was on — since 2026-12-09 on its step too, with the way
back and what its screens had chosen (`landingPlace`, `SESSION_INPUTS`, for the release that wrote
them). `src/lib/sessionKeep.ts` seals the vault key
under a NON-EXTRACTABLE AES-GCM key generated in the browser, bound to the wallet id, and keeps
both in IndexedDB with `lastActive`, the auto-lock and the place; the store keeps it when a
session opens or changes key, drops it (record and wrapping key) when one ends, and restores
it at boot only inside the auto-lock window, for the active wallet, and when the key still
opens that wallet's box. Screens that need a flow's passing data, the camera or secrets
(`confirm`, `success`, `export`, …) come back as their tab. Know what it is NOT: protection
from whoever uses this browser profile, or from malware copying the profile off the disk —
the idle auto-lock (Settings: 15 min, 1 h, 1 day by default, 7 days; `AUTO_LOCK_CHOICES_MS`)
is what bounds it, and "confirm signatures" still asks before every signature. The dapp
approval window does not use it: it unlocks on its own, as before. A test that needs the lock
screen after a reload must lock first (or delete the `cosmos-session` database).

## The session is not a field

`session` is deliberately **not** on the object screens receive. They get `hasSession` and
`publicKey`; anything needing the key goes through a gated action inside the store
(`signRawXdr`, `revealBackup`, `submitSend`, …). Do not re-expose it: 56 components hold
that object, and every new screen would inherit spending authority by default.

**And what a session holds is one key, not three secrets.** It used to carry the decrypted
Stellar secret, the mnemonic and the app password, all three as JS strings, all three for
the whole five-minute session — so anything that could read that memory at any point in it
got the seed and a password the user may well reuse elsewhere. A session now holds a
`VaultKey` (`src/lib/crypto.ts`): derived from the password at unlock, never the password,
and `lock()` zeroes its bytes on the way out — which a string never allowed. The seed is
fetched per signature by `secretOf()` and the mnemonic only by `revealBackup`, which
re-asks for the password anyway.

That is only affordable because the expensive half happens once. `unlockSession` derives
ONE key and `convergeSeals` brings every box on the device under it, so switching wallets
or reading a credential costs an AES-GCM decrypt instead of a full PBKDF2 run — which is
also what made raising the iteration count affordable in the first place. The two are the
same decision: a per-operation derivation is a standing argument for a cheap KDF.

A box carries the salt and cost it was sealed with, so a key is only valid for boxes that
match it. `openWithKey` refuses a mismatch with `VaultKeyMismatchError` — never
`WrongPasswordError`, because nobody typed anything and the failed-attempt ladder must not
count it.

## Diagnostics report what the device knows, and only what the user allowed

`src/lib/telemetry.ts` is the wallet's own trail: errors, screen views, gateway timings
and the operations it built. It exists because a console is not a trail here — an MV3
popup's console dies with the popup and a phone's WebView console needs a cable — and
because the failures worth having never reach the gateway at all (a crash on `send`, a
cancelled signature, a Horizon submit refused on the device).

Four rules, and none of them is style:

- **It is ON by default for a new wallet, and it can always be turned off** (the product
  owner's call, 2026-12-08: the wallet needs its metrics). `STORE_LISTING.md` discloses
  exactly that — on by default, can be turned off in Settings → Privacy, what is sent — and
  the two change together. The default is a CHECKED BOX on screen, never a silent switch:
  `OptionalConsents` starts checked on a new device (`telemetryConsentDefault` in
  `lib/telemetry.ts`), its label says it can be turned off in Settings, and the onboarding
  writes whatever the box says. **An install that never answered stays OFF** (no
  `cosmos.telemetry` value reads as off): it was set up when the published default was off,
  and switching it on without showing the box would make that statement false. A stored
  'off' is never turned on by anything but the person, and adding a wallet starts the box at
  the device's own answer, so an untouched box changes nothing. The same switch governs the
  registration of the wallet's chain addresses (below, under signing in): off stops it too.
  The onboarding writes the answer through `setDiagnostics`, so Settings shows it at once.
  **Both onboarding paths have
  to show the box**, and that is the part that was wrong once: the seed path asks on
  `profile-setup`, and the social path of the time — which skipped that screen, because the
  provider supplied the name and the email — asked nowhere, so its wallets were created with
  `metricsOptIn` absent and the user never given the choice. The sign-in path skips that
  screen for the same reason, so it asks where it collects the password: a second step on
  `PasswordSetup` for a new wallet, and on `SignInPassword` for a restore (shared
  `OptionalConsents`) — never on a separate screen, which would have to carry the typed
  password across a navigation. `finishOnboarding` and `completeSignIn` write the answer;
  Settings → Privacy flips it afterwards.
- **The transport is decided by whether the wallet has an account.** With a Cosmos Pay
  key it posts to the gateway with it and the events land in that account's own
  dashboard; without one it posts with the SHARED public key, which the gateway's
  ingest route admits and files under one consumer, and falls back to the platform's
  keyless route if that fails. A 401/403 from the keyed path (every key minted before
  `activity:write` existed) falls back rather than going silent.
  **A key is not the same as an account**, and `sharedKey` is what keeps the two apart:
  events sent under the public key are stripped exactly as the keyless ones are, because
  the consumer they authenticate as is every anonymous wallet at once. That flag is
  *derived* (`isPublicKey`), not passed — an explicit argument is one a caller can
  forget, and forgetting it publishes an address to a shared tenant.
- **Nothing account-identifying travels anonymously.** `ACCOUNT_PROPS` — address,
  destination, amount, txHash — are stripped on the anonymous route. A new prop that
  names an account or a transaction belongs in that list the day it is added.
- **Memo text is never reported, on either path.** A memo is a message to a third
  party, and often an exchange's deposit reference.

`report()` never throws and never awaits, because its callers are `catch` blocks, the
error boundary and a global handler. `tests/unit/telemetry.test.ts` pins the four rules
above; that suite is why the network-failure-reads-as-success bug in `flushTelemetry`
was caught before it shipped.

## The wallet signs its own transactions with a memo — never over one

`buildMemo` (`src/lib/stellar.ts`) falls back to `defaultMemo()` (`src/lib/memo.ts`),
which is `Cosmos Pay Wallet v<version>` derived from `APP_VERSION` — so a transaction says
on chain which client built it and which release.

**It only ever fills an EMPTY field.** A memo the user typed, and a memo a SEP-7 request
carried, are left exactly as they are: a memo is routinely an exchange's deposit
reference, and a client that overwrote one would credit somebody's deposit to nobody.
`normalizeMemo` first, default second, never the other way round.

The label lives in `constants/app.ts` as `MEMO_SIGNATURE`, and its length is
load-bearing: a text memo is 28 BYTES, and the label plus ` v` plus a semver leaves nine
bytes of headroom. The prerelease suffix the release bot produces (`1.5.0-dev.412`) is
dropped BEFORE the clamp — cutting mid-version would put `v1.5.0-de` on chain, which
reads like a version and is not one.

Swaps and liquidity operations are **not** covered by this: their envelope is built by
the gateway, whose `memo` field is a numeric MEMO_ID and whose own commission memo
already labels those transactions. Do not send a text memo there.

The cross-chain swap (NEAR Intents, `submitCrossChain` in the store) is the exception that
proves the rule: the wallet builds that payment itself, and the deposit address's memo is a
memo it was GIVEN — carried as MEMO_TEXT exactly like a SEP-7 one, never replaced by the
default.

## Consolidating components

Merge what is *the same*, not what looks similar. `Field` absorbed three components by
keeping both surfaces as enumerated variants (`tone="glass" | "soft"`), so the merge
changed no pixels. `.fiat-desc` folded into the `.desc` atom because it was
byte-identical; `.ob-desc` did **not**, because it is 14px and that is a real
difference. Averaging away a deliberate difference is how a consolidation pass
silently restyles screens nobody re-checked — and `npm run test:responsive` guards the
column width, not appearance.

`src/app/ApprovePopup.tsx` and `src/styles/app/approve-popup.css` are
**excluded** from all of this. That window loads neither `app.css` nor `theme.css`, so
its literal colours are deliberate; pulling it into shared primitives would blank the
one screen where a blank render means the user approves what they cannot see.

## No Spanish in code. UI copy goes through i18n.

**Every string literal in `src/` and `extension-src/` is English.** Not a preference —
Spanish literals in code shipped a wallet whose guard refused a French user's
transaction in Spanish, and a dapp window that decided retryable-vs-terminal by
comparing an error against `'Contraseña incorrecta.'`.

Three cases, and the difference matters:

- **Anything a user reads is a key**, resolved through `src/lib/i18n.ts` — all five
  languages, no exceptions, including error messages thrown from `lib/`. A screen with
  the store in reach uses `store.t`; anything without one (`ui/` primitives, the error
  boundary, `ApprovePopup`) uses `tNow`, or `makeT(savedLang())` once when it is about
  to resolve a dozen strings.
- **Anything a machine reads is plain English.** The strings `ApprovePopup` hands to
  `respond()` travel to the dapp: that is API surface, and translating it would be a
  breaking change nobody asked for. Same for `ApiShapeError`, whose audience is whoever
  is reading a stack trace.
- **Nothing branches on copy.** `WrongPasswordError` exists so a caller can write
  `e instanceof WrongPasswordError`; `TxGuardError` carries `key` and `params` so a
  test can assert *which* check fired. A comparison against a rendered string is a
  review blocker — it is one translation away from silently inverting.

`src/lib/txGuard.ts` is the worked example: ~80 `guard.*` keys, and
`tests/unit/txGuard.test.ts` asserts refusals by key, so rewording a refusal breaks
nothing and deleting a check breaks a test.

**Two names, one role each** (the user's call, 2026-11-24). **Cosmos Pay Wallet** is the app: the
store listings, window titles, About, the name dapps see (EIP-6963, the web provider,
WalletConnect's metadata, the passkey's RP name) and the memo the wallet signs with. **Cosmos Pay**
is the company and the ONE account a person has with it: the onboarding's email step, the
sign-in, the second factor, recovery and "Connect Cosmos Pay" are all that account (it used to be
"Cosmos Wallet account" in one place and "Cosmos Pay account" in the next). Neither "CosmosPay" nor
a bare "Cosmos" appears in copy: the first is a handle, the second reads as the Cosmos Network. The
phone's settings path says "Cosmos Pay" because that is still the installed app's label
(`productName`); renaming the desktop and Android app is a change of its own, tested as an update.
Some identifiers keep the old name ON PURPOSE and never change: `window.cosmosWallet`,
`isCosmosWallet`, the rdns `lat.cosmospay.wallet`, `SIGN_MESSAGE_DOMAIN` and `ATTESTATION_DOMAIN`
(a new domain is a different signature), and every storage key.
The swap's commission is **Cosmos Payment Gateway**'s (the user's call, 2026-12-08): the details
name it so ("Comisión de Cosmos Payment Gateway", `swap.fee`), never the wallet's, beside the bridge's fee.

**Copy never names a provider** (the product owner's rule, as on the developer platform): no
string a person reads names the services Cosmos Pay is built on (`src/constants/providerNames.ts`);
a route is "Solana DEX", "Monad DEX", "Cosmos Pay", "USDT0 bridge". Code, comments and identifiers
keep the real names. The server's asset registry still sends some (USDB's issuer), so
`withoutProviderNames` (`src/lib/providerNames.ts`) cleans the list where it enters the wallet;
`tests/unit/providerNames.test.ts` fails on any i18n value or bundled asset that names one.

**Numbers follow the app's language** (the user's call, 2026-11-24): every figure a person reads —
fiat values, token amounts, percentages, rates, fees, minimums — goes through ONE formatter,
`src/lib/numberFormat.ts`, built from the chosen language and never the device's locale:
`store.num` on a screen, a `num` prop for a component without the store, `numberFormat(savedLang())`
where there is none (`ApprovePopup`, `txGuard`'s rows and refusal messages). Spanish writes
"1.252,54", English "1,252.54". Each screen keeps its own decimals; "$" and "%" stay as they are.
`decimal(s)` localizes a decimal string digit for digit, for amounts that must not pass through a
float. Never `toLocaleString`, `Intl.NumberFormat` or `toFixed` for display. And never the other way
round: what a machine reads (an input's value, an API body, a transaction, a SEP-7 link, a memo,
what a copy button copies) stays the plain decimal `lib/amount.ts` reads (`plainDecimal` writes one).

**Not yet done, and known:** ~140 of the 600 i18n keys are still English in the `pt`,
`de` and `fr` columns. `tests/unit/i18n.test.ts` only checks a key is non-empty in
every language, so those pass. It is a real gap in the KYC flow especially, which
defaults to `country='BR'`.

## Where a file goes

**One taxonomy: by feature.** The tree used to run two at once — `atoms/ molecules/
organisms/` (by abstraction level) crossed with `main/ money/ fiat/` (by feature) — so
a fiat component's home was decided by "how big is it", a judgement nobody applies the
same way twice, and touching the fiat flow meant opening three directories.

```
src/
  app/          the shells and their chrome: WalletApp, ApprovePopup, Shell,
                BottomNav, DesktopNav, NavMenu, Toast, ConfirmSign, ErrorBoundary
  ui/           presentational primitives used by MORE THAN ONE feature —
                Field, KVRow, ListRow, Tabs, Spinner, Logo, TokenAvatar…
  features/     one folder per user-facing area; screens and the components only
                that area uses live side by side
    onboarding/ wallet/ money/ liquidity/ fiat/ cosmospay/ settings/ extras/
  state/        the store hook and its slices
  hooks/        React hooks shared across features
  lib/          behaviour with no React in it — crypto, Stellar, parsing, validation
  constants/    data only: no functions, no runtime imports from lib/
  styles/       mirrors all of the above

src-tauri/      the native host, outside src/ and outside the taxonomy above
  src/          the Tauri app: a plugin list and two entry points, nothing else
  capabilities/ what the frontend may ask the Rust side for
  plugins/      the wallet's own plugins — `cosmos/` is the biometric secure store
                and the mobile share sheet, in Rust + Kotlin + Swift
  gen/          GENERATED by `tauri android|ios init`; see its own section above
```

`constants/` may take a **type-only** import from `lib/` — `constants/fiat.ts` types
its rail table with `PayinMethod`, which belongs next to the API client that returns
it, and a `import type` is erased at build. Runtime imports from `lib/`, and *any*
import from `state/ features/ ui/ app/`, stay banned: `constants/assets.ts` used to
type its table with `TokenAvatarTone` from `ui/`, so the union now lives beside the
table and the component imports it the other way round.

The `constants/` rule is also why the screen table is at `src/lib/screens.ts` and not
in `constants/`: it exports `backTarget()` and its rows carry resolver functions, so
by this taxonomy it is behaviour, not data.

Deciding where something goes:

- Used by one feature → that feature's folder. **Start here.** Do not promote to
  `ui/` "because it might be reused"; move it when a second feature actually imports it.
  This is enforced retroactively: `SurfaceToggle` and `BackCircle` were in `ui/` with one
  importing feature each and now live in `features/wallet/`; `NumberPad`, `NetworkDropdown`,
  `StellarMark` and `BackBar` had none left and were deleted. `Spinner`, `Field`, `Tabs` and
  `ListRow` earned the place.
  The count that matters is *importing features*, not importers: `EyeIcon`, `Sheet` and
  `FlagIcon` stay in `ui/` with zero feature importers because their consumers are `Field`,
  `QuickPrefs` and `LangFlag` — shared primitives. Moving a primitive's own helper
  into a feature would make `ui/` import from `features/`, which the layering forbids.
- Used by several features and purely presentational → `ui/`.
- Holds React state but no markup → `hooks/`. No React at all → `lib/`.
- A screen is not a special kind of file: it sits in its feature folder next to the
  components it uses. `WalletApp`'s screen table decides what is a screen.

**Naming.** `PascalCase` when the file's main export is a component, `camelCase`
otherwise — *regardless of extension*. `app/navModel.tsx` is `.tsx` because it builds
JSX icons, but it exports a navigation model, not a component, so it stays camelCase.
Stylesheets are `kebab-case.css`.

No barrel files, and no `index.ts` either. The one under `hooks/` was not a barrel —
it held three unrelated hooks — but in a repo that bans barrels the filename is the
claim, and it is the only name that says nothing about what is inside. One file per
hook: `src/hooks/useCopied.ts`, `src/hooks/useBusy.ts`,
`src/hooks/useAnimatedNumber.ts`.

`useQuery` is in `hooks/`, not `lib/`: it calls `useSyncExternalStore`. The cache it
binds to (`lib/query.ts`) is the part that must stay framework-free, and that split is
already what makes it testable.

### Constants live in `constants/`

**A value that is data belongs in `src/constants/`, not next to the code that reads
it.** Limits, thresholds, tunables, lookup tables, storage keys, ladders — if it is a
literal a reviewer might want to find or change, it has a home under `constants/` named
after the area it serves, and the module imports it.

The point is not tidiness. A ceiling buried in the middle of an 800-line guard is a
ceiling nobody audits: `BOUND_TOLERANCE_BPS` sat at `100n` — a standing 1% skim licence
on every swap — under a comment claiming it absorbed 7-decimal rounding, and no reader
ever put those two facts side by side. Collected in one file, the numbers can be read
as a set.

Three carve-outs, because `constants/` is data and stays data:

- **Behaviour is not a constant.** `src/lib/screens.ts` keeps `SCREENS` because its rows
  carry resolver functions and it exports `backTarget()`. `WalletApp`'s
  `SCREEN_COMPONENTS` keeps its place because its values are `lazy()` calls — runtime
  imports of `features/`, which `constants/` may never do.
- **Copy is not a constant either — it is a key.** `constants/` cannot call the
  translator (no runtime import from `lib/`), so a table of user-facing labels holds
  i18n keys and the component resolves them. `APPROVE_TITLE_KEYS` and `OP_LABEL_KEYS`
  are the shape; they used to be Spanish literals in `constants/app.ts`, which put copy
  somewhere it could not be translated.
- **A private sentinel is not a constant.** `NO_ATTEMPTS`, `EMPTY_HISTORY`, the
  `TextEncoder` in `crypto.ts`: single-use implementation details with no reader outside
  their module. Moving those buys nothing and costs an import.

A **type-only** import from `lib/` is fine and often right (`constants/fiat.ts` types its
rail table with `PayinMethod`); `import type` is erased at build. Runtime imports from
`lib/`, and *any* import from `state/ features/ ui/ app/`, stay banned.


## Imports are always `@/`

**Relative imports (`./`, `../`) are banned in `src/`.** Always `@/…`, which resolves
to `src/` (`tsconfig.json` `paths`, `astro.config.ts` `resolve.alias`).

```ts
// NO
import { Spinner } from '../../ui/Spinner';
import { spendableXlm } from './shared';

// YES
import { Spinner } from '@/ui/Spinner';
import { spendableXlm } from '@/lib/balances';
```

Why, concretely: a `./shared` import told you nothing about what it was — two files by
that name held unrelated things, and moving either broke imports silently. `@/` paths
survive a file move untouched, grep to exactly one place, and read the same from every
depth.

## Layering

`lib/` and `constants/` must never import from `state/`, `features/`, `ui/` or `app/`.
That inversion had already happened: `lib/balances.ts` and the fiat formatter took the
whole `WalletStore` to read one field, which made them unreachable from a unit test
without constructing the entire 130-key store. Take the data (`AccountState`,
`TokenBalance[]`), not the container.

## The store is a facade over slices

`src/state/store.ts` composes slices; new state belongs in a slice, not in the hook.
Existing ones: `useToast`, `usePreferences` (theme / language / manual-confirm toggle)
and `useSigningGate` (the password prompt every signing action passes through).

A slice earns its file when its state is cohesive and its dependencies are few — not
when the store simply feels long. `useSigningGate` is the model: small, but it is a
state machine whose correctness matters, and pulling it out is what exposed that two
concurrent gated actions used to overwrite each other's resolver and hang forever.
