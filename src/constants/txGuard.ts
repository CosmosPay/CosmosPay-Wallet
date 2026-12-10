/**
 * The signing guard's data: which flows exist, which operations each may contain, and
 * every ceiling it enforces.
 *
 * Collected here rather than scattered through `src/lib/txGuard.ts` so the numbers can
 * be read as a set. That is not tidiness — `BOUND_TOLERANCE_BPS` sat at `100n`, a
 * standing 1% skim licence on every swap and off-ramp, under a comment claiming it
 * absorbed 7-decimal rounding, and nobody put those two facts side by side in 800 lines
 * of guard. Changing anything in this file widens what the wallet will sign, so a diff
 * that touches it is a security diff.
 */

/**
 * Which wallet flow is asking for a signature. `dapp` is reviewed, not allowlisted.
 *
 * `send` used to be here with its own `ALLOWED_OPS` row and no call site: the wallet
 * builds it locally (`sendPayment`) and never routes it through the guard. A dead row
 * in a security allowlist reads as coverage that does not exist, so it is gone until a
 * flow needs it.
 *
 * `trustline` was gone for the same reason and is back, because a flow now needs it:
 * `POST /v1/onramp/trustline` returns a GATEWAY-BUILT envelope naming the exact issuer
 * its onramp will pay out in, and the wallet signs it. `stellarAddTrustline` still
 * builds the by-hand case locally and still does not come through here.
 */
export type SignIntent = 'swap' | 'lp-deposit' | 'lp-withdraw' | 'offramp' | 'trustline' | 'recovery' | 'usdt0' | 'cctp' | 'wc-pay' | 'dapp';

/**
 * Operations that can hand over the account itself, or move value in a way this
 * wallet cannot decode. None of the wallet's own flows ever needs one, so they are
 * refused outright; the dapp path renders them behind a red warning instead of
 * refusing, because legitimate dapps do use them.
 */
export const CRITICAL_OPS: readonly string[] = [
  'setOptions', // can add a signer or zero the master weight -> account takeover
  'accountMerge', // sends the whole balance and deletes the account
  'allowTrust',
  'setTrustLineFlags',
  'clawback',
  'clawbackClaimableBalance',
  'beginSponsoringFutureReserves',
  'endSponsoringFutureReserves',
  'revokeSponsorship',
  // Soroban. The wallet decodes the contract id and the function name and nothing
  // else, so it cannot tell "read a price" from "transfer my whole USDC balance"
  // through the asset's SAC. Unknown intent over a value-bearing interface is the
  // same risk class as handing over a signer.
  'invokeHostFunction',
  // Moves the balance out to someone else's claim, and the approval window used to
  // render it as a friendly label with no rows at all — a total drain shown as an
  // empty line.
  'createClaimableBalance',
  // Cannot take funds, but a bump to INT64_MAX makes the account permanently
  // unusable: no later transaction can ever reach a higher sequence number.
  'bumpSequence',
];

/**
 * Operations each internal flow may legitimately contain.
 *
 * `manageSellOffer` / `manageBuyOffer` / `createPassiveSellOffer` were removed from
 * `swap`: the gateway builds swaps as path payments, the wallet has no order-book
 * UI, and an offer's cost is a price ratio rather than a settled amount — so no
 * bound the user confirmed could be enforced against one. If a flow ever needs an
 * offer it gets its own entry with its own bound, not a hole in this one.
 */
export const ALLOWED_OPS: Record<Exclude<SignIntent, 'dapp'>, readonly string[]> = {
  // `payment` is here for ONE thing: the gateway carves its commission out of the
  // send as a separate op to the quote's `fee.wallet`, rather than folding it into
  // the path payment. Verified against a real envelope before it was added —
  // op[0] `payment` 0.15 XLM to the commission wallet, op[1] the path payment of
  // 9.85 back to self — which is what the note on `destinations: 'self'` at the
  // swap call site asked for before widening this.
  //
  // Allowing it is only safe because the swap intent now also carries a
  // `commission` bound: `maxSend` caps the TOTAL leaving, and the commission bound
  // caps the slice of it that may leave for the fee wallet. Without the second one,
  // this line would let a gateway route the user's whole `maxSend` to itself and
  // still pass every other check.
  swap: ['payment', 'pathPaymentStrictSend', 'pathPaymentStrictReceive', 'changeTrust'],
  'lp-deposit': ['liquidityPoolDeposit', 'changeTrust'],
  'lp-withdraw': ['liquidityPoolWithdraw', 'changeTrust'],
  offramp: ['payment', 'pathPaymentStrictSend', 'pathPaymentStrictReceive'],
  // Exactly one operation type, and nothing that moves value. The envelope comes from
  // the gateway, so the interesting refusals are the ones this makes automatic: a
  // `payment` smuggled alongside the trustline, or a `setOptions` (already refused as
  // critical) — neither can appear in a transaction whose only allowed op is changeTrust.
  trustline: ['changeTrust'],
  /**
   * SEP-30 recovery setup: putting the two recovery servers' signers on the account
   * (`lib/recovery.ts`). The ONLY internal flow whose operations are in `CRITICAL_OPS`,
   * and the reason is exactly what makes them critical — it changes who may sign for the
   * account. That is the feature.
   *
   * Listing them here does not admit them: `assertSafeToSign` refuses a critical op before
   * it ever reads this row. What this intent gets instead is a TEMPLATE — an exact
   * operation-by-operation match against the shape the user confirmed, in `txGuard.ts`.
   * A bound would be the wrong instrument: there is no amount to cap, and "a setOptions
   * with sensible limits" is still an account takeover if the limits are wrong. The list
   * below is the template's first filter and nothing more.
   */
  recovery: ['setOptions', 'beginSponsoringFutureReserves', 'endSponsoringFutureReserves'],
  /**
   * USDT0 out of Stellar through the bridge's OFT (`lib/usdt0.ts`): ONE contract call, which is
   * the second internal flow whose operation is in `CRITICAL_OPS`. The reason it is critical is
   * the reason it needs more than this row: the wallet would otherwise decode a contract id and
   * a function name and nothing else. So, like `recovery`, it is checked as a TEMPLATE in
   * `txGuard.ts` — the call, its arguments and every authorization the account gives, against
   * the exact tree a `send` records (a mainnet simulation on 2026-11-09), bounded by the quote
   * the user saw. This row is that template's first filter and nothing more.
   */
  usdt0: ['invokeHostFunction'],
  /**
   * USDC out of Stellar through Circle's cross-chain transfer protocol (`lib/cctp.ts`): ONE
   * contract call — the router's `exec` of the commission, the `approve` and the burn — checked
   * as a TEMPLATE in `txGuard.ts` like `usdt0`, every authorization the account gives against the
   * tree a real mainnet transfer recorded. This row is that template's first filter and nothing more.
   */
  cctp: ['invokeHostFunction'],
  /**
   * A shop's WalletConnect Pay payment from the Stellar account (`lib/walletConnectPay.ts`): the
   * gateway builds a classic envelope of ONE `payment` to its transit account (a mainnet payment
   * recorded on 2026-12-09: 0.01 USDC, no memo, a ten-minute window) and submits it once signed.
   * Payments only — no path payment, whose cost is a rate rather than a settled amount — bounded
   * by the amount of the way to pay the person chose on screen, to exactly one third party.
   */
  'wc-pay': ['payment'],
};

/**
 * Fee ceiling for the internal flows, in stroops (1 XLM). Base fee is 100 stroops
 * per operation, so this is ~5 orders of magnitude of headroom — it exists only to
 * stop a fee-drain envelope, not to second-guess congestion pricing.
 */
export const MAX_FEE_STROOPS = 10_000_000;

/**
 * Operation ceiling for the internal flows. Stellar allows 100 per transaction; the
 * fattest thing any of these flows builds is a trustline plus a settlement, so this
 * is already generous. Without it the per-asset total below would still hold, but a
 * hundred-operation envelope is by itself evidence the gateway is not doing what the
 * screen said.
 */
export const MAX_OPS = 8;

/**
 * How long a server-built envelope may stay signable, in seconds.
 *
 * An envelope with no `maxTime` never expires: the counterparty submits these, so it
 * can hold a valid signature and send it when the market has moved. Stellar's replay
 * protection is the sequence number, which only helps once the account has moved on.
 * These flows broadcast within seconds, so fifteen minutes is already generous — the
 * first version allowed 24 hours, which is 24 hours of free optionality handed to
 * the counterparty on a quote that expired in seconds.
 */
export const MAX_VALIDITY_S = 15 * 60;

/**
 * Clock skew tolerated at BOTH ends of the window, in seconds.
 *
 * `Date.now()` on a phone is not NTP-disciplined. Applying the allowance only to the
 * expiry test meant a device running three minutes fast rejected every envelope the
 * gateway ever sent, with a message blaming the server. It is added to the expiry
 * check and to the validity budget alike.
 */
export const CLOCK_SKEW_S = 5 * 60;

/**
 * Rounding tolerance on the confirmed bounds, in basis points.
 *
 * Do the arithmetic before widening this. Stellar carries 7 decimals, so rounding a
 * quote to the nearest stroop moves it by at most 1e-7 of a whole unit — 0.00001 bps
 * on a 1-unit trade. 10 bps is already four orders of magnitude of headroom, enough
 * to still cover amounts down to ~0.001 units.
 *
 * It was 100n (1%) with this same comment, which the arithmetic never supported: a
 * gateway that quotes honestly and settles 0.99% short passes every check here, on
 * every swap and every off-ramp, forever. A tolerance is for rounding; anything wide
 * enough to hide a fee is a fee the user never confirmed.
 */
export const BOUND_TOLERANCE_BPS = 10n; // 0.1%

