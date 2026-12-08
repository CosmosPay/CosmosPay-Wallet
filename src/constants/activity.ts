/** Where a wallet's own record of what it did keeps its entries: one list per wallet and mode. */
export const ACTIVITY_STORAGE_PREFIX = 'cosmos.activity';

/** The most entries kept per wallet and mode; the oldest go first. */
export const ACTIVITY_MAX = 200;

/** How many of the account's cross-chain swaps the gateway is asked for at once. */
export const CROSS_CHAIN_ACTIVITY_TAKE = 50;
