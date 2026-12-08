/**
 * Swaps on their way to another network (`lib/pendingSwaps.ts`, `state/usePendingSwaps.ts`): what
 * the wallet keeps between the deposit and the arrival, and how often it asks.
 */

/** Storage key prefix of the swaps on their way, per wallet (`cosmos.pendingSwaps.<wallet>`). */
export const PENDING_SWAPS_STORAGE_PREFIX = 'cosmos.pendingSwaps';

/**
 * How often a swap on its way is asked about while a session is open on the main networks. The
 * USDT0 bridge's read refreshes a transfer at most once every 15 s, so asking sooner learns nothing.
 */
export const PENDING_SWAP_POLL_MS = 15_000;

/**
 * A swap whose status never settles (the gateway unreachable, the key gone) stops showing as on
 * its way after this long. The cross-chain route settles in minutes and the bridge in about half
 * an hour; a day is far past either, and short enough that a stale amount does not linger.
 */
export const PENDING_SWAP_MAX_AGE_MS = 24 * 60 * 60_000;

/** The most swaps kept on their way at once; the oldest give way to a new one. */
export const PENDING_SWAPS_MAX = 20;

/**
 * The statuses after which nothing more arrives: the output was paid, the deposit went back, or
 * the swap is dead. Anything else, including a status a newer server adds, is still on its way.
 */
export const XSWAP_SETTLED_STATUSES: readonly string[] = ['SUCCEEDED', 'REFUNDED', 'FAILED', 'EXPIRED'];

/** The same for a USDT0 bridge transfer (`GET /v1/usdt0/transfers/{id}`). */
export const USDT0_SETTLED_STATUSES: readonly string[] = ['DELIVERED', 'FAILED', 'EXPIRED'];
