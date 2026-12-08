/**
 * The cache key space.
 *
 * Every read this wallet performs is scoped to `network × account` — balances,
 * history, pool positions, KYC receivers, and even which CosmosPay API key applies.
 * Nothing in the code ever said so, which is why switching network could leave the
 * previous network's balance on screen: there was no name for "this value belongs to
 * that pair", so there was nothing to invalidate.
 *
 * Keys are `domain|network|account|…`, so a prefix identifies a whole scope:
 *   invalidate('account|')            -> every account read, any network
 *   invalidate(scopeKey(net, pub))    -> everything for one wallet on one network
 */

/** Everything belonging to one (network, account) pair. */
export const scopeKey = (networkId: string, publicKey: string) => `|${networkId}|${publicKey}`;

export const accountKey = (networkId: string, publicKey: string) => `account${scopeKey(networkId, publicKey)}`;
export const historyKey = (networkId: string, publicKey: string) => `history${scopeKey(networkId, publicKey)}`;
/** The account's cross-chain swaps for the Activity list: under `HISTORY_PREFIX`, so an operation expires it with the history. */
export const crossChainActivityKey = (networkId: string, publicKey: string) => `history|xswaps${scopeKey(networkId, publicKey)}`;

/**
 * Whether SEP-30 recovery is on for this account, read from the ledger (`lib/recovery.ts`).
 * Scoped like every other read: an account's signers are a fact about one account on one
 * network, and the same person's other wallet may well have a different answer.
 */
export const recoveryKey = (networkId: string, publicKey: string) => `recovery${scopeKey(networkId, publicKey)}`;

/**
 * The phrase's Solana and Monad balances, on the network that goes with this Stellar one.
 * Scoped by the Stellar network and account like everything else: the addresses come from
 * that wallet's phrase, and the Stellar network decides mainnet or the test networks.
 */
export const chainsKey = (networkId: string, publicKey: string) => `chains${scopeKey(networkId, publicKey)}`;

/**
 * The balances on every other network the wallet holds an address on (`constants/networks.ts`),
 * read from public APIs, with the tokens the person added. Scoped like `chainsKey`.
 */
export const networksKey = (networkId: string, publicKey: string) => `networks${scopeKey(networkId, publicKey)}`;

/** What NEAR Intents lists (every network's tokens, with a USD price) — global, like prices. */
export const INTENTS_ASSETS_KEY = 'intents-assets';

/** Prices are global — the same USD quote regardless of which wallet is open. */
export const PRICES_KEY = 'prices';

/**
 * Gateway operation history — swaps, fiat payins/payouts, liquidity operations.
 *
 * Scoped like everything else, and by the account rather than only the network: the
 * rows come back scoped to the API key's organization, and a second wallet on this
 * device has its own key and its own organization. Keying on the network alone would
 * show one wallet's payouts under another's.
 */
export const opsKey = (networkId: string, publicKey: string, domain: OpsDomain) =>
  `ops:${domain}${scopeKey(networkId, publicKey)}`;

export type OpsDomain = 'swaps' | 'payins' | 'payouts' | 'liquidity';

/** Prefixes, for invalidating a whole domain after a write. */
export const ACCOUNT_PREFIX = 'account|';
export const RECOVERY_PREFIX = 'recovery|';
export const HISTORY_PREFIX = 'history|';
export const OPS_PREFIX = 'ops:';
export const CHAINS_PREFIX = 'chains|';

/**
 * How long each read stays fresh. Balances are short: a payment must show up
 * promptly. Prices are long: CoinGecko rate-limits, and every shell (popup, side
 * panel, web tab) polls independently.
 */
export const TTL = {
  account: 15_000,
  /**
   * The account's signers. Long, because they change only when the user changes them —
   * and every path that does invalidates this key itself.
   */
  recovery: 5 * 60_000,
  history: 30_000,
  /** Solana / Monad balances: two JSON-RPC nodes per read, so no more often than history. */
  chains: 30_000,
  prices: 60_000,
  /**
   * Gateway operations. Longer than a balance because these rows change on the
   * gateway's clock, not the ledger's: a payin waits on a bank transfer and a payout on
   * a compliance review, both measured in hours. Short enough that a swap confirming in
   * the next block is not stale for long.
   */
  ops: 20_000,
} as const;

/** Where the bridge takes Stellar's USDT0 (`GET /v1/usdt0/routes`) — global, mainnet only. */
export const USDT0_ROUTES_KEY = 'usdt0-routes';
