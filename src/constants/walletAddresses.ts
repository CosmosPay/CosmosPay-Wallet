/** Registering the wallet's chain addresses with the community server. Data only — the
 *  behaviour is in `src/lib/walletAddresses.ts`. */

/**
 * The chains the server counts on-chain activity on, spelled as it spells them. One phrase
 * is an address on each: Stellar and Solana their own, Monad and Arc the one EVM account.
 */
export const ADDRESS_CHAINS = ['stellar', 'solana', 'monad', 'arc'] as const;
export type AddressChain = (typeof ADDRESS_CHAINS)[number];

/**
 * Where the device remembers what the server last accepted: per registration (server and
 * account), the hash of the address list. A list whose hash is already here is not sent
 * again, so a wallet registers once per change rather than once per unlock.
 */
export const ADDRESSES_REGISTERED_KEY = 'cosmos.walletAddresses';

/**
 * What a server without the route answers: 404 from the router, 501 from a deployment that
 * stubs it. Read as "not available yet" — nothing is said, nothing is recorded, and a later
 * unlock asks again, so the wallet starts registering the day its server learns the route.
 */
export const ADDRESSES_UNAVAILABLE_STATUSES: readonly number[] = [404, 501];
