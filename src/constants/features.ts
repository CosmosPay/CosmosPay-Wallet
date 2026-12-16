/**
 * Sections of the wallet that can be switched off without touching their code.
 *
 * Investing — the Earn tab, its DeFindex vaults and the liquidity pools — is off for now
 * (2026-10-29). Off, nothing leads there: no tab in any bar (phone, desktop rail, extension
 * menu), no `/earn` link, and neither the browser's history nor a kept session lands on one
 * of its screens (`isScreenOn` in lib/screens.ts). Setting it back to `true` restores all of
 * it as it was.
 */
export const EARN_ENABLED = false;

const ENV = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};

/**
 * WalletConnect Pay (paying a shop's payment link, `src/state/useWalletConnectPay.ts`), on trial
 * (2026-12-09): on only in a build made with `PUBLIC_WALLETCONNECT_PAY=on`. Off, the scanner and
 * "Connect a site" do not read payment links and screen `wc-pay` cannot be reached.
 */
export const WC_PAY_ENABLED = ENV.PUBLIC_WALLETCONNECT_PAY === 'on';

/**
 * Home's "Protect your account" card (`features/wallet/ProtectAccountCard.tsx`), which asked
 * for the password to turn the backup's email door on. Off since 2026-12-09, the user's call:
 * a sign-in protects the account by itself and is never asked about again. Sign-ins and
 * restores file the door as they go, and the store files it for any backed-up wallet still
 * without one at the next unlock (`protectBackupsQuietly`). Settings keeps the manual control.
 */
export const PROTECT_CARD_ENABLED = false;

/**
 * Turning SEP-30 account recovery ON (`features/settings/RecoverySection.tsx`): two signers on
 * the account, their reserve paid by the account or by Cosmos Pay. Off since 2026-12-16, the
 * user's call: recovering a wallet is the backup's email door, which puts nothing on the
 * ledger and charges nothing. A wallet without a cloud backup is offered that door in
 * Settings instead (`BackupRecoverySection`). An account that already has SEP-30 on still
 * sees it there, to turn it off.
 */
export const SEP30_OFFER_ENABLED = false;
