/**
 * EIP-5792 (Wallet Call API) over WalletConnect: a site sends several calls in one request
 * (`wallet_sendCalls`), asks what the wallet can do with them (`wallet_getCapabilities`) and how
 * they went (`wallet_getCallsStatus`). The rules are `src/lib/walletConnectCalls.ts`.
 *
 * The wallet's 0x account is an EOA: it cannot run several calls in one transaction, so it reports
 * the `atomic` capability as `unsupported` on every chain, answers 5760 to a batch that requires
 * atomicity, and sends any other batch as one transaction per call, in order, after ONE approval.
 */

/** The methods, in the order a site uses them. `wallet_showCallsStatus` is not offered. */
export const WC_CALLS_METHODS = ['wallet_getCapabilities', 'wallet_sendCalls', 'wallet_getCallsStatus'] as const;
export type WcCallsMethod = (typeof WC_CALLS_METHODS)[number];

/** The version of the API this wallet answers in (`wallet_getCallsStatus`'s `version`). */
export const WC_CALLS_VERSION = '2.0.0';

/**
 * What the wallet reports for the `atomic` capability on every chain it holds: an EOA without a
 * delegation (EIP-7702) gives no atomicity or contiguity guarantee and proposes no upgrade.
 */
export const WC_CALLS_ATOMIC_STATUS = 'unsupported';

/** EIP-5792's error codes (its "Error Codes" table). */
export const WC_CALLS_ERR = {
  unsupportedCapability: 5700,
  unsupportedChain: 5710,
  duplicateId: 5720,
  unknownId: 5730,
  tooLarge: 5740,
  atomicUnsupported: 5760,
} as const;

/** `wallet_getCallsStatus`'s summary codes. */
export const WC_CALLS_STATUS = {
  pending: 100,
  confirmed: 200,
  offchainFailure: 400,
  reverted: 500,
  partial: 600,
} as const;

/** The most calls one batch may carry; past it the request is refused with 5740. */
export const WC_CALLS_MAX = 10;

/** A batch id is at most 4096 bytes, written as `0x` and hex (8194 characters). */
export const WC_CALLS_ID_MAX_CHARS = 8194;

/**
 * Where the wallet keeps the batches it sent for sites (`lib/storage.ts`), so `wallet_getCallsStatus`
 * answers after a reload too, and for how long: the 24 hours the EIP asks.
 */
export const WC_CALLS_KEY = 'cosmos.wc.calls';
export const WC_CALLS_KEEP_MS = 24 * 60 * 60 * 1000;

/** The most batches kept at once; the oldest go first. */
export const WC_CALLS_KEEP_MAX = 200;
