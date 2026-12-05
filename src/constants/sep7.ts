/**
 * SEP-7 `web+stellar:tx` data: the limits the spec sets, the bytes a signed link is
 * verified over, and where a prepared Soroban transaction is submitted.
 * Reference: https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0007.md
 */
/** SEP-7 caps `msg` at 300 characters; a longer one is not a request this wallet reads. */
export const SEP7_MSG_MAX = 300;

/** The `xdr` field is base64 of one envelope; anything past this is not a transaction. */
export const SEP7_XDR_MAX = 64 * 1024;

/** What a signed link's signature covers, after the 36-byte prefix and before the URI. */
export const SEP7_SIGNATURE_PREFIX = 'stellar.sep.7 - URI Scheme';

/**
 * The approval window's query parameter that carries a `web+stellar:tx` link. The wallet's
 * own boot (`store.ts`) hands an incoming tx link to `approve/?sep7=<link>`, where the same
 * decode, warnings and proof as a dapp's `signTransaction` apply.
 */
export const SEP7_APPROVE_PARAM = 'sep7';

/**
 * Soroban RPC per network passphrase, used to submit a PREPARED Soroban transaction.
 * Only networks with a public endpoint operated by the Stellar Development Foundation are
 * listed. Elsewhere (mainnet included) the signed envelope goes to Horizon, which accepts
 * a prepared Soroban transaction as well. Each host here is also in the extension's
 * `host_permissions` (scripts/build-extension.ts).
 */
export const SOROBAN_RPC_URLS: Readonly<Record<string, string>> = {
  // Networks.TESTNET, spelled out: constants/ holds data and imports no runtime code.
  'Test SDF Network ; September 2015': 'https://soroban-testnet.stellar.org',
};

/** How often, and for how long, `getTransaction` is polled after `sendTransaction`. */
export const SOROBAN_POLL_MS = 1500;
export const SOROBAN_POLL_TIMEOUT_MS = 45_000;

/** At most this many bytes of an origin domain's stellar.toml are read. */
export const SEP7_TOML_MAX_BYTES = 64 * 1024;
