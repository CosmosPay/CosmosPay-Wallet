/**
 * WalletConnect's `solana` namespace: a site reaching the wallet's Solana account the way it
 * reaches the 0x one (`src/lib/walletConnectSolana.ts` routes it, `src/lib/solanaReview.ts` reads
 * it, `src/lib/solanaDappSign.ts` signs it). The wire shapes are WalletConnect's Solana RPC
 * reference (docs.walletconnect.com, "Solana"): a message arrives base58, a transaction base64; a
 * signature leaves base58, a signed transaction base64.
 */
import type { ChainNet } from '@/constants/chains';

export const WC_SOLANA_NAMESPACE = 'solana';

/**
 * The genesis hash of the Solana network each mode signs on (`getGenesisHash`): mainnet's is
 * `SVM_GENESIS_HASH.solana` (`constants/networks.ts`), test mode's is devnet's. A node the wallet
 * broadcasts through for a site must answer this one first. `tests/unit/walletConnectSolana.test.ts`
 * keeps mainnet's equal to the registry's.
 */
export const WC_SOLANA_GENESIS: Record<ChainNet, string> = {
  mainnet: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
  testnet: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
};

/**
 * The CAIP-2 chains a session holds in each mode: `solana:` and the first 32 characters of the
 * genesis hash (CAIP-30), then the reference older sites still send for the same network
 * (WalletConnect's "deprecated" ids). Both name ONE network; the modes never share one.
 */
export const WC_SOLANA_CHAINS: Record<ChainNet, readonly string[]> = {
  mainnet: ['solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', 'solana:4sGjMW1sUnHzSxGspuhpqLDx6wiyjNtZ'],
  testnet: ['solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1', 'solana:8E9rvCKLFQia2Y35HXjjpWzj8weVo44K'],
};

/** The methods a Solana session may carry; everything else a site asks is refused as unsupported. */
export const WC_SOLANA_METHODS = [
  'solana_signMessage',
  'solana_signTransaction',
  'solana_signAllTransactions',
  'solana_signAndSendTransaction',
  'solana_getAccounts',
  'solana_requestAccounts',
] as const;
export type WcSolanaMethod = (typeof WC_SOLANA_METHODS)[number];

/** The methods that sign: each opens the approval. The two account reads are answered without one. */
export const WC_SOLANA_SIGN_METHODS = ['solana_signMessage', 'solana_signTransaction', 'solana_signAllTransactions', 'solana_signAndSendTransaction'] as const;
export type WcSolanaSignMethod = (typeof WC_SOLANA_SIGN_METHODS)[number];

export const WC_SOLANA_EVENTS = ['accountsChanged', 'chainChanged'] as const;

/** i18n keys of the approval sheet's title, per method. */
export const WC_SOLANA_TITLE_KEYS: Record<WcSolanaSignMethod, string> = {
  solana_signMessage: 'approve.evm.title.personalSign',
  solana_signTransaction: 'approve.title.signTransaction',
  solana_signAllTransactions: 'wc.sol.title.signAll',
  solana_signAndSendTransaction: 'approve.evm.title.sendTransaction',
};

/** The most transactions one `solana_signAllTransactions` may carry. */
export const WC_SOLANA_MAX_TXS = 10;

/** A Solana transaction is one packet at most (`PACKET_DATA_SIZE`): anything longer is not one. */
export const SOLANA_MAX_TX_BYTES = 1232;

/** The longest message `solana_signMessage` signs, in bytes (a sign-in message is a few hundred). */
export const WC_SOLANA_MAX_MESSAGE_BYTES = 4096;

/**
 * The most one transaction a site asks for may cost this wallet in fees, when this wallet pays
 * them: 0.01 SOL, the allowance a swap's fees and rent get (`NATIVE_RESERVE.solana`). The worst
 * case is the signatures' fee plus the priority fee the compute budget asks; above it, refused.
 */
export const WC_SOLANA_FEE_CAP_LAMPORTS = 10_000_000n;

/** Solana's fee per signature, in lamports. */
export const SOLANA_LAMPORTS_PER_SIGNATURE = 5_000n;

/**
 * Compute units an instruction may use when the transaction sets no limit, and the most a
 * transaction may use: what bounds the priority fee a compute-unit price asks for.
 */
export const SOLANA_DEFAULT_IX_COMPUTE_UNITS = 200_000n;
export const SOLANA_MAX_COMPUTE_UNITS = 1_400_000n;
