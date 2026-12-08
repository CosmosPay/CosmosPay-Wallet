/** Swap timing constants. The quote endpoint runs a Horizon path search, so we
 *  don't poll every second — drop QUOTE_REFRESH_MS with care. */

/** Debounce after the user edits amount/assets before requesting a fresh quote. */
export const QUOTE_DEBOUNCE_MS = 500;
/** Interval between automatic quote refreshes while the swap screen is open. */
export const QUOTE_REFRESH_MS = 10000;

/**
 * Slippage for a cross-chain swap (1%). Wider than a Stellar path payment's: the
 * price is fixed at the quote but the swap fills after the deposit confirms, and
 * below the minimum NEAR Intents refunds rather than fills.
 */
export const CROSS_CHAIN_SLIPPAGE_BPS = 100;

/**
 * Typing what to receive (lib/swapReceive.ts). Every route quotes what a given amount pays, so
 * the amount to pay is searched for: at most RECEIVE_MAX_QUOTES quotes per typed figure, and a
 * quote is taken once it delivers the figure and at most RECEIVE_SLACK_BPS more (0.1%).
 */
export const RECEIVE_MAX_QUOTES = 3;
export const RECEIVE_SLACK_BPS = 10;
/** The USDT0 and USDC bridges carry six places: an amount searched for out of Stellar stops there, so the seventh is not left behind as dust. */
export const BRIDGE_DECIMALS = 6;
