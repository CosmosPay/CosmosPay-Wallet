/**
 * Cosmos Explorer (explorer.cosmospay.lat): where the wallet links an address or a transaction on
 * every network that explorer covers. That is Stellar, Solana, Monad and the EVM chains, each on
 * its main network and its test network. The product owner's call (2026-12-06): Cosmos' own
 * explorer instead of stellar.expert and the per-chain scanners. A network it does not cover keeps
 * that chain's own explorer (`constants/networks.ts`, `constants/testnets.ts`), and a custom
 * Stellar network has none (`lib/stellar.ts`).
 *
 * Its pages are `{COSMOS_EXPLORER_URL}/{network}/account/{address}` and
 * `{COSMOS_EXPLORER_URL}/{network}/tx/{hash}`, `network` being one of the ids below. A Stellar
 * contract (`C…`) opened as an account is redirected there to its contract page, so a caller
 * never branches on the address kind.
 */
export const COSMOS_EXPLORER_URL = 'https://explorer.cosmospay.lat';

/** The explorer's own network ids (its `NETWORK_IDS`), the ones the wallet links to. */
export const COSMOS_EXPLORER_NETWORKS = [
  'stellar', 'stellar-testnet',
  'solana', 'solana-devnet',
  'monad', 'monad-testnet',
  'ethereum', 'ethereum-sepolia',
  'base', 'base-sepolia',
  'arbitrum', 'arbitrum-sepolia',
  'polygon', 'polygon-amoy',
  'bnb', 'bnb-testnet',
  'optimism', 'optimism-sepolia',
  'avalanche', 'avalanche-fuji',
  'plasma', 'plasma-testnet',
  'gnosis', 'gnosis-chiado',
  'scroll', 'scroll-sepolia',
  'berachain', 'berachain-bepolia',
  'abstract', 'abstract-testnet',
  'xlayer', 'xlayer-testnet',
  'robinhood', 'robinhood-testnet',
] as const;
export type CosmosExplorerNetwork = (typeof COSMOS_EXPLORER_NETWORKS)[number];
