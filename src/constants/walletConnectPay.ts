/**
 * WalletConnect Pay: a shop's payment link paid from this wallet (`src/lib/walletConnectPay.ts`
 * reads it, `src/state/useWalletConnectPay.ts` runs it, `src/features/walletconnect/WcPay.tsx`
 * shows it). The shapes are WalletConnect's wallet docs ("WalletConnect Pay", wallet integration):
 * a link names a payment, the gateway lists the ways this wallet's accounts can pay it, the chosen
 * one comes back as wallet RPC actions, and their results confirm it.
 *
 * Behind `WC_PAY_ENABLED` (`src/constants/features.ts`): off unless the build sets
 * `PUBLIC_WALLETCONNECT_PAY=on`, while it is being tried.
 */

/** The only host a payment link may name; its subdomains too (`*.pay.walletconnect.com`). */
export const WC_PAY_HOST = 'pay.walletconnect.com';

/** A payment id on its own (`pay_…`), which the gateway also takes as a link. */
export const WC_PAY_ID_RE = /^pay_[A-Za-z0-9_-]{1,128}$/;

/** The longest text read as a payment link: anything longer is not one. */
export const WC_PAY_LINK_MAX = 2048;

/** The EVM wallet RPC methods a payment's actions may ask for; anything else is refused. */
export const WC_PAY_EVM_METHODS = ['eth_signTypedData_v4', 'eth_sendTransaction', 'personal_sign'] as const;

/** The Solana method a payment's actions may ask for: a signed transaction the gateway broadcasts. */
export const WC_PAY_SOLANA_METHOD = 'solana_signTransaction';

/**
 * The Stellar method a payment's actions may ask for: the envelope signed and handed back, never
 * submitted by the wallet (the gateway submits it; WalletConnect's reference wallet does the same).
 */
export const WC_PAY_STELLAR_METHOD = 'stellar_signXDR';

/** The Stellar chain (CAIP-2) the wallet pays on in each mode: its own network, never the other. */
export const WC_PAY_STELLAR_CHAINS = { mainnet: 'stellar:pubnet', testnet: 'stellar:testnet' } as const;

/** At most this many actions per payment (an allowance, then the transfer's signature, is two). */
export const WC_PAY_MAX_ACTIONS = 4;

/** Every call to the gateway is bounded: past this it is an error, never a spinner. */
export const WC_PAY_SDK_TIMEOUT_MS = 30_000;

/** The gateway's `pollInMs`, held between these bounds. */
export const WC_PAY_POLL_MIN_MS = 1_000;
export const WC_PAY_POLL_MAX_MS = 10_000;

/** How long a confirmed payment is followed before the screen says it is still processing. */
export const WC_PAY_FOLLOW_MS = 180_000;

/** The messages the hosted information form posts to its parent when it is done. */
export const WC_PAY_FORM_DONE = 'IC_COMPLETE';
export const WC_PAY_FORM_ERROR = 'IC_ERROR';
