/**
 * Runtime contracts for every CosmosPay gateway response.
 *
 * One contract per endpoint, passed as a REQUIRED argument to the transport helpers
 * in `cosmospay.ts` — so an endpoint added later cannot silently go unvalidated the
 * way a `as T` cast always could.
 *
 * Each contract asserts only the fields the wallet acts on: ids it puts back into a
 * URL, amounts it shows or compares, and above all `xdr`, which it signs. Everything
 * else passes through untouched, because installed wallets run weeks behind the
 * server and a contract that rejected a newly-added field would brick a release for
 * no security gain. See the header of `lib/apiShape.ts` for that reasoning.
 *
 * These have NOT been exercised against the live gateway — they encode the shapes
 * declared in `cosmospay.ts`. If one fires in production, the fix is to loosen the
 * offending field here, not to remove the check.
 */
import {
  account,
  amount,
  arrayOf,
  bool,
  either,
  id,
  nullable,
  num,
  object,
  optional,
  str,
  unchecked,
  variant,
  xdr,
  type Check,
} from '@/lib/apiShape';
import { CHARGE_STATUSES } from '@/constants/qrCharge';
import { TRANSFER_ACCOUNT_STATUSES } from '@/constants/transferAccount';

/* ------------------------------- swaps --------------------------------- */

export const SwapQuoteShape = object({
  source: object({ amount }),
  fee: object({ amount, bps: num, asset: str }),
  destination: object({ estimated: amount, minimum: amount, asset: str, slippageBps: num }),
});

/** `xdr` is the field that gets signed — the strictest check in this file. */
export const SwapShape = object({
  id,
  xdr,
  source: account,
  sendAmount: amount,
  sendAsset: str,
  destEstimated: amount,
  destAsset: str,
});

export const SubmitResultShape = object({
  submitted: bool,
  txHash: nullable(str),
  reason: nullable(str),
  resultCodes: unchecked,
});

/* -------------------------- cross-chain swaps --------------------------- */

export const CrossChainAssetListShape = object({
  data: arrayOf(object({ chain: str, symbol: str, assetId: str, decimals: num, contract: nullable(str), priceUsd: optional(nullable(num)) })),
});

export const CrossChainQuoteShape = object({
  fee: object({ amount, bps: num, asset: str }),
  destination: object({ amount, minimum: amount, asset: str }),
  timeEstimateSeconds: num,
});

/**
 * A Solana / Monad swap. `transaction` is what gets signed, so it is asserted to be an
 * object with its `data`; that it is SAFE to sign is `lib/chainSwap.ts`'s call, which
 * simulates (Solana) or checks the call (Monad) before signing.
 */
export const ChainSwapShape = object({
  id,
  chain: str,
  source: str,
  sendAsset: str,
  sendAmount: amount,
  destAsset: str,
  destEstimated: amount,
  destMin: amount,
  transaction: object({ data: str }),
  approval: nullable(object({ to: str, data: str, chainId: num })),
});

export const ChainSwapSubmitResultShape = object({
  submitted: bool,
  status: str,
  txHash: str,
  swap: object({ id }),
});

/**
 * The swap this wallet funds by paying `depositAddress` from its account on the origin
 * chain (Stellar, Solana or Monad — so these are shape-checked as strings and the store
 * checks them per chain), so those are the fields it acts on — and `recipient` / `refundTo`, which the wallet
 * checks are its own before it pays anything.
 */
export const CrossChainSwapShape = object({
  id,
  status: str,
  originChain: str,
  destinationChain: str,
  amountIn: amount,
  amountOutEstimated: amount,
  depositAddress: str,
  depositMemo: nullable(str),
  recipient: str,
  refundTo: str,
  timeEstimateSeconds: num,
  publicToken: optional(str),
});

/** The account's cross-chain swaps, newest first: only the fields the Activity list reads. */
export const CrossChainSwapListShape = object({
  data: arrayOf(
    object({
      id,
      status: str,
      originChain: str,
      originAsset: str,
      destinationChain: str,
      destinationAsset: str,
      amountIn: amount,
      amountOutEstimated: amount,
      amountOut: nullable(str),
      depositTxHash: nullable(str),
      createdAt: str,
    }),
  ),
});

/**
 * A cross-chain swap read back for its status (`GET /v1/cross-chain-swaps/{id}`): the id it was
 * asked by and the status word are all the wallet acts on. An unknown status reads as still on
 * its way (`pendingSwapSettled`), so the word itself is not pinned to today's list.
 */
export const CrossChainSwapStatusShape = object({ id, status: str });

/* ------------------------------ USDT0 bridge ----------------------------- */

/** Where USDT0 can go from Stellar. `eid` is what the guard compares the envelope's route to. */
export const Usdt0RoutesShape = object({
  available: bool,
  routes: arrayOf(object({ chain: str, name: str, eid: num, receives: str })),
});

/** The quote's figures are the guard's bounds, so each one it reads is asserted to be an amount. */
export const Usdt0QuoteShape = object({
  to: str,
  eid: num,
  receives: str,
  amount,
  feeBps: num,
  feeAmount: amount,
  amountSent: amount,
  amountReceived: amount,
  nativeFee: amount,
  nativeFeeLimit: amount,
});

/**
 * A USDT0 transfer. `xdr` is what gets signed; that it is SAFE to sign is the guard's call (the
 * `usdt0` template in `lib/txGuard.ts`), bounded by the quote, never by these figures.
 * `publicToken` comes only to a caller on the shared public key: its submit must carry it.
 */
export const Usdt0TransferShape = object({
  id,
  status: str,
  to: str,
  recipient: str,
  amountSent: amount,
  amountReceived: amount,
  xdr,
  txHash: optional(nullable(str)),
  publicToken: optional(str),
});

/** A USDT0 transfer read back for its status (`GET /v1/usdt0/transfers/{id}`), as above. */
export const Usdt0TransferStatusShape = object({ id, status: str });

/** The submit's answer: the outcome on top, the transfer under `transfer`. */
export const Usdt0SubmitResultShape = object({
  submitted: bool,
  status: str,
  txHash: optional(str),
  reason: optional(str),
  transfer: object({ id, amountSent: amount, amountReceived: amount }),
});

/* ------------------------------ USDC bridge ------------------------------ */

/**
 * A USDC transfer's quote. The figures the guard reads (`amount`, `feeAmount`, `maxFee`) are
 * asserted to be amounts; the guard's bounds still come from the screen that rendered this.
 */
export const CctpQuoteShape = object({
  to: str,
  domain: num,
  amount,
  feeBps: num,
  feeAmount: amount,
  amountBurned: amount,
  maxFee: amount,
  amountReceived: amount,
  minFinalityThreshold: num,
  recipientSetup: bool,
  timeEstimateSeconds: num,
});

/** A built transfer: the quote's fields, the unsigned `xdr`, and what it names. */
export const CctpTransferShape = object({
  to: str,
  domain: num,
  amountBurned: amount,
  maxFee: amount,
  amountReceived: amount,
  recipientSetup: bool,
  xdr,
  txHash: str,
  submitToken: str,
});

/** The submit's answer: where the transaction stands on the ledger. */
export const CctpSubmitResultShape = object({
  hash: str,
  status: str,
  ledger: nullable(num),
  error: nullable(str),
});

/** Where a transfer stands after the burn: the attestation, then the mint on the destination. */
export const CctpTransferStatusShape = object({
  hash: str,
  status: str,
  forwardTxHash: nullable(str),
  destinationTxHash: nullable(str),
  amountReceived: nullable(amount),
});

/* ------------------------- backup recovery shares ------------------------ */

/** A filed half: only the receipt comes back. */
export const RecoveryShareFiledShape = object({ address: str });

/**
 * One page of the halves filed under the proven inbox. Each `share` is decoded and
 * length-checked in `lib/backupRecovery.ts`.
 */
export const RecoveryShareListShape = object({ shares: arrayOf(object({ address: str, share: str })) });

/* ----------------------------- liquidity -------------------------------- */

const Reserve = object({ asset: str, issuer: nullable(str), amount });

export const LiquidityPoolShape = object({
  id,
  feeBp: num,
  totalShares: str,
  reserves: arrayOf(Reserve),
});

export const LiquidityPoolListShape = object({
  data: arrayOf(LiquidityPoolShape),
  cursor: nullable(str),
});

export const LiquidityPositionShape = object({
  poolId: id,
  shares: str,
  shareOfPoolBps: num,
  reserves: arrayOf(Reserve),
  redeemable: arrayOf(Reserve),
});

export const LiquidityPositionListShape = object({ data: arrayOf(LiquidityPositionShape) });

/** Signed locally — `xdr` and the amounts are what the user is committing to. */
export const LiquidityOperationShape = object({
  id,
  xdr,
  source: account,
  amountA: amount,
  amountB: amount,
  shares: nullable(str),
});

export const LiquiditySubmitResultShape = object({
  submitted: bool,
  txHash: optional(str),
  reason: optional(str),
});

/* ------------------------------ pay links ------------------------------- */

export const PayIntentShape = object({
  id,
  uri: str,
  qr: str,
  asset: str,
  amount: nullable(str),
});

/* --------------------------------- KYC ---------------------------------- */

export const ReceiverShape = object({ id, email: str, country: str });

/**
 * A list page, or a bare array from an older gateway.
 *
 * Every `/v1` list now answers `{ data, total, take, skip }` and clamps the page at
 * 100. `total` is asserted as a number because the wallet ACTS on it — it is what
 * tells a screen the page it is showing is not the whole set, and a string there
 * would compare wrong rather than throw. It stays `optional` so a gateway that
 * predates pagination still parses; `getPage` falls back to `data.length` and the
 * caller sees a total that is at least not a lie about the rows it has.
 *
 * The bare-array branch is kept for the same reason the contracts are lenient about
 * unknown keys: installed wallets run weeks behind the server, and here they can also
 * run *ahead* of it — an app-store build reaches a gateway that has not been deployed
 * yet, and refusing the older shape would brick the KYC screens for that window.
 */
function pageOf<T>(row: Check<T>): Check<T[] | { data?: T[]; total?: number }> {
  return either(arrayOf(row), object({ data: optional(arrayOf(row)), total: optional(num) }));
}

export const ReceiverListShape = pageOf(ReceiverShape);

export const RegisteredWalletShape = object({ id, network: str });
export const RegisteredWalletListShape = pageOf(RegisteredWalletShape);

export const SignMessageShape = object({ message: str });
export const TosShape = object({ url: optional(str) });

export const BankAccountShape = object({ id });
export const BankAccountListShape = pageOf(BankAccountShape);

/* -------------------------- onramp / offramp ---------------------------- */

/** Minor units — `toMinor`/`fmtMinor` do integer arithmetic on these. */
export const PayinQuoteShape = object({
  id,
  sender_amount: optional(num),
  receiver_amount: optional(num),
});

export const PayinShape = object({ id });

export const PayoutQuoteShape = object({
  id,
  sender_amount: optional(num),
  receiver_local_amount: optional(num),
  receiver_amount: optional(num),
});

/**
 * Forwarded verbatim from BlindPay with no fixed field name, so the only thing that
 * can be asserted here is "an object". `extractUnsignedXdr` then digs the envelope
 * out of it and `lib/txGuard.ts` decides whether it is safe to sign — that guard,
 * not this contract, is what protects the payout path.
 */
export const AuthorizePayoutShape: Check<unknown> = object({});

export const PayoutShape = object({ id });

/* --------------------------- operation history --------------------------- */

/**
 * The gateway's record of what the wallet asked it to do.
 *
 * These are READ contracts, and they are looser than the write ones on purpose. The
 * wallet acts on a swap's `xdr` when it creates one, so `SwapShape` above asserts it
 * strictly; a row in a history list is something the wallet renders, and the worst a
 * wrong field can do here is show a wrong label. Asserting `xdr` on a settled swap
 * would mean a row the gateway has since pruned the envelope from takes the whole
 * screen down with an ApiShapeError.
 *
 * What IS asserted is `id` — because the screen puts it back in a URL to open the
 * detail — and `status`, because the screen branches on it.
 */
export const SwapRowShape = object({
  id,
  status: str,
  sendAsset: str,
  sendAmount: amount,
  destAsset: str,
  destEstimated: amount,
  txHash: optional(nullable(str)),
  createdAt: unchecked,
});
export const SwapListShape = pageOf(SwapRowShape);

/** A fiat deposit. Amounts are MINOR units here, as BlindPay reports them. */
export const PayinRowShape = object({
  id,
  status: optional(nullable(str)),
  token: optional(nullable(str)),
  paymentMethod: optional(nullable(str)),
  senderAmount: optional(nullable(num)),
  receiverAmount: optional(nullable(num)),
  createdAt: unchecked,
});
export const PayinListShape = pageOf(PayinRowShape);

/** A fiat withdrawal. Same minor-unit caveat as a payin. */
export const PayoutRowShape = object({
  id,
  status: optional(nullable(str)),
  token: optional(nullable(str)),
  rail: optional(nullable(str)),
  senderAmount: optional(nullable(str)),
  receiverAmount: optional(nullable(num)),
  createdAt: unchecked,
});
export const PayoutListShape = pageOf(PayoutRowShape);

/** A liquidity deposit or withdrawal. `kind` is what the row is labelled by. */
export const LiquidityOpRowShape = object({
  id,
  kind: str,
  status: str,
  poolId: id,
  assetA: str,
  assetB: str,
  amountA: amount,
  amountB: amount,
  txHash: optional(nullable(str)),
  createdAt: unchecked,
});
export const LiquidityOpListShape = pageOf(LiquidityOpRowShape);

/* ------------------------- deposits: trustline + VA ----------------------- */

/**
 * `POST /v1/onramp/trustline` — an unsigned envelope the wallet signs.
 *
 * Back to the strict `xdr` check, and for the reason the loose ones above are loose:
 * this one gets signed. `txGuard` still decides whether it is safe; this only stops
 * the obvious garbage reaching it.
 */
export const TrustlineTxShape = object({ xdr });

/** A permanent bank account for recurring deposits. Fields vary by rail. */
export const VirtualAccountShape = object({ id });
export const VirtualAccountListShape = pageOf(VirtualAccountShape);

/**
 * `GET /v1/kyc/rails` and `/v1/kyc/bank-details`.
 *
 * Both are BlindPay passthroughs whose content shape BlindPay does not publish, so
 * `unchecked` is the honest contract rather than a guessed one — see `normalizeRails`
 * in `lib/fiatRails.ts`, which is where the guessing is done explicitly, in one place,
 * with the local table as the fallback when it does not recognise what came back.
 */
export const RailsShape: Check<unknown> = unchecked;

/* ------------------- P2P: buying and selling with local money ------------------- */

/**
 * `GET /v1/{onramp,offramp}/p2p/market`. The fields the form acts on: each currency's id,
 * price and minimum (it computes the estimate and the floor from them) and its methods' ids
 * (the order names one); each network's chain id; the default token's chain and address.
 */
const RampTokenRefShape = object({ chainId: num, address: str, symbol: str, decimals: num });
export const RampMarketShape = object({
  currencies: arrayOf(
    object({
      id: str,
      name: str,
      price: amount,
      minAmount: amount,
      paymentMethods: arrayOf(object({ id: str, name: str })),
    }),
  ),
  networks: arrayOf(object({ chainId: num, name: str, tokenCount: num })),
  defaultToken: RampTokenRefShape,
});

/** `GET .../p2p/tokens?chainId=`: a page of one chain's tokens. The order names the address. */
export const RampTokenPageShape = object({
  data: arrayOf(object({ chainId: num, address: str, symbol: str, decimals: num, priceUsd: optional(nullable(str)) })),
  total: num,
});

/** `POST .../p2p/quotes`: the firm price shown before the window opens. */
export const RampQuoteShape = object({
  quoteId: str,
  amountIn: amount,
  amountOut: amount,
  minAmountOut: amount,
  fee: object({ amountInToken: amount, amountInFiat: amount }),
  expiresAt: str,
});

/**
 * One order the wallet opened. Every field the wallet compares with the order it sent
 * (`rampSessionProblem` in `lib/p2pRamp.ts`) is checked here, and `widgetUrl`, which it opens.
 */
export const RampSessionShape = object({
  id,
  side: str,
  currency: str,
  paymentMethod: str,
  amount,
  token: str,
  tokenAddress: str,
  chainId: num,
  address: str,
  estimatedAmountOut: nullable(amount),
  reference: str,
  widgetUrl: str,
  createdAt: str,
});
export const RampSessionListShape = pageOf(RampSessionShape);

/**
 * A QR charge in local money (`/v1/onramp/p2p/payment-requests`: create, read, cancel). The screen
 * branches on `status`, so one it does not know is refused rather than read as open; it compares
 * the order fields and `address` with what it sent (`chargeRequestProblem` in `lib/qrCharge.ts`),
 * draws the QR of `url`, watches its own balance of `tokenAddress` in `tokenDecimals` against
 * `estimatedAmountOut`, and says what arrived from `paidAmount`. `publicToken` comes only to the
 * shared public key: reading or cancelling the request again needs it. `qr` is not read: the
 * wallet draws the code of the `url` it checked. `methods` (how the payer can pay) and
 * `paidMethod` (how it was paid) are not asserted: they only change a line of copy, and
 * `chargeMethods` / `chargePaidMethod` read them leniently — a server that predates them, or a
 * way to pay this release does not know, must not hide a charge someone may be paying.
 */
const PaymentRequestFields = object({
  id,
  currency: str,
  amount,
  chainId: num,
  token: str,
  tokenAddress: str,
  tokenDecimals: num,
  address: str,
  description: nullable(str),
  estimatedAmountOut: nullable(amount),
  url: str,
  expiresAt: str,
  createdAt: str,
  paidAt: nullable(str),
  paidAmount: nullable(amount),
  publicToken: optional(str),
});
export const PaymentRequestShape: Check<unknown> = variant(
  'status',
  Object.fromEntries(CHARGE_STATUSES.map((status) => [status, PaymentRequestFields])),
);

/**
 * The seller's bank transfer account (`/v1/onramp/transfer/account`: read, activate). The card
 * branches on `status`, so one it does not know is refused rather than read as `none` (which
 * would offer to activate an account that exists); it opens `verificationUrl` (checked again by
 * `transferVerificationUrlOk`) and shows `alias` and `cvu`. The rest is read leniently by
 * `readTransferAccount` in `lib/transferAccount.ts`.
 */
const TransferAccountFields = object({
  verificationUrl: nullable(str),
  alias: nullable(str),
  cvu: nullable(str),
});
export const TransferAccountShape: Check<unknown> = variant(
  'status',
  Object.fromEntries(TRANSFER_ACCOUNT_STATUSES.map((status) => [status, TransferAccountFields])),
);
