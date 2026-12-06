/**
 * Swaps on their way to another network: the cross-chain route's (`/v1/cross-chain-swaps`) and the
 * USDT0 bridge's (`/v1/usdt0`). Both settle AFTER the wallet's own transaction is final: the
 * success screen says the money is on its way, and until it lands nothing on the destination
 * network shows it — a destination token at zero is not even listed. So the wallet keeps each
 * swap it funded (`state/usePendingSwaps.ts`) and Home shows the expected amount as pending on
 * the destination asset, until the gateway says the swap succeeded, was refunded or failed.
 *
 * The pending amount is never part of the total: the total is what the networks say is held.
 * Pure, so it is unit-tested (tests/unit/pendingSwaps.test.ts).
 */
import { CHAIN_TOKENS, OTHER_CHAINS, type OtherChain } from '@/constants/chains';
import { NETWORKS, NETWORK_IDS, type NetworkId, type NetworkToken } from '@/constants/networks';
import {
  PENDING_SWAPS_MAX,
  PENDING_SWAPS_STORAGE_PREFIX,
  PENDING_SWAP_MAX_AGE_MS,
  USDT0_SETTLED_STATUSES,
  XSWAP_SETTLED_STATUSES,
} from '@/constants/pendingSwaps';
import { networkOfRow } from '@/lib/assetList';
import type { CrossChainAsset } from '@/lib/cosmospay';
import type { AssetRow } from '@/lib/portfolio';
import type { PriceInfo } from '@/lib/stellar';

/** Which gateway route carries the swap, and so which endpoint reports its status. */
export type PendingSwapRoute = 'xswap' | 'usdt0';

export interface PendingSwap {
  /** The gateway's id of the cross-chain swap or the USDT0 transfer. */
  id: string;
  route: PendingSwapRoute;
  /** Where the output arrives. */
  network: NetworkId;
  /** `native`, or the token on `network`: its contract or mint, or its issuer on Stellar. */
  asset: string;
  /** The token's symbol as the wallet lists it there. */
  symbol: string;
  /** What is expected to arrive, a plain decimal string. */
  amount: string;
  /** Made with the shared public key: its status is read only with that key and `publicToken`. */
  shared: boolean;
  publicToken: string | null;
  /** When it was funded, ms since the epoch. */
  createdAt: number;
}

const DECIMAL = /^\d+(\.\d+)?$/;
const STABLE = new Set(['USDC', 'USDT', 'USDT0']);

/** Where the swaps on their way are kept: one list per wallet. */
export function pendingSwapsStorageKey(walletId: string): string {
  return `${PENDING_SWAPS_STORAGE_PREFIX}.${walletId}`;
}

const isOtherChain = (n: NetworkId): n is OtherChain => (OTHER_CHAINS as readonly string[]).includes(n);

/** One token on `network` spelled two ways: hex in any case on an EVM network, exactly elsewhere. */
function sameAsset(network: NetworkId, a: string, b: string): boolean {
  return NETWORKS[network].address === 'evm' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** The token the wallet itself reads on `network` (Solana and Monad's table, or the registry's). */
function knownToken(network: NetworkId, asset: string): NetworkToken | null {
  if (network === 'stellar') return null;
  const table: readonly NetworkToken[] = isOtherChain(network) ? CHAIN_TOKENS[network] : NETWORKS[network].tokens;
  return table.find((t) => t.asset !== 'native' && sameAsset(network, t.asset, asset)) ?? null;
}

/** A positive plain decimal, or null. */
function positive(amount: string): string | null {
  const s = amount.trim();
  return DECIMAL.test(s) && Number(s) > 0 ? s : null;
}

/**
 * A cross-chain swap the wallet just funded, as kept until it settles: its output on `dest`, the
 * token named as the wallet lists it there. Null when the gateway's estimate is not an amount.
 */
export function pendingCrossChainSwap(
  swap: { id: string; amountOutEstimated: string; publicToken?: string | null },
  dest: Pick<CrossChainAsset, 'chain' | 'symbol' | 'contract'>,
  now: number,
): PendingSwap | null {
  const amount = positive(swap.amountOutEstimated);
  if (!amount || !swap.id) return null;
  const network = dest.chain;
  const asset = dest.contract === null ? 'native' : dest.contract;
  const known = asset === 'native' ? null : knownToken(network, asset);
  const symbol = asset === 'native' && network !== 'stellar' ? NETWORKS[network].coin : known?.symbol ?? dest.symbol;
  return {
    id: swap.id,
    route: 'xswap',
    network,
    asset: known?.asset ?? asset,
    symbol,
    amount,
    shared: !!swap.publicToken,
    publicToken: swap.publicToken || null,
    createdAt: now,
  };
}

/**
 * The token the USDT0 bridge pays on `network`: the one named `receives` (USDT on Ethereum, USDT0
 * elsewhere), else the network's other Tether token — Polygon's USDT contract is the one that
 * became USDT0, and the registry still lists it under its old name.
 */
export function usdt0Destination(network: NetworkId, receives: string): NetworkToken | null {
  if (network === 'stellar') return null;
  const table: readonly NetworkToken[] = isOtherChain(network) ? CHAIN_TOKENS[network] : NETWORKS[network].tokens;
  return table.find((t) => t.symbol === receives) ?? table.find((t) => t.symbol === 'USDT' || t.symbol === 'USDT0') ?? null;
}

/** A USDT0 bridge transfer the wallet just submitted, as kept until it is delivered. */
export function pendingUsdt0Transfer(
  transfer: { id: string; amountReceived: string; publicToken?: string | null },
  network: NetworkId,
  receives: string,
  now: number,
): PendingSwap | null {
  const amount = positive(transfer.amountReceived);
  if (!amount || !transfer.id) return null;
  const token = usdt0Destination(network, receives);
  return {
    id: transfer.id,
    route: 'usdt0',
    network,
    // A network whose Tether token the wallet does not read still shows the amount on its way.
    asset: token?.asset ?? receives,
    symbol: token?.symbol ?? receives,
    amount,
    shared: !!transfer.publicToken,
    publicToken: transfer.publicToken || null,
    createdAt: now,
  };
}

/** Nothing more will arrive: the swap succeeded, went back, or died. Unknown statuses wait. */
export function pendingSwapSettled(route: PendingSwapRoute, status: string): boolean {
  return (route === 'usdt0' ? USDT0_SETTLED_STATUSES : XSWAP_SETTLED_STATUSES).includes(status.trim().toUpperCase());
}

/** The list with `next` in it: once per id, newest first, at most `PENDING_SWAPS_MAX`. */
export function withPendingSwap(list: readonly PendingSwap[], next: PendingSwap): PendingSwap[] {
  return [next, ...list.filter((p) => !(p.id === next.id && p.route === next.route))].slice(0, PENDING_SWAPS_MAX);
}

/** The ones still worth showing: a swap that never settled stops after `PENDING_SWAP_MAX_AGE_MS`. */
export function livePendingSwaps(list: readonly PendingSwap[], now: number): PendingSwap[] {
  return list.filter((p) => now - p.createdAt < PENDING_SWAP_MAX_AGE_MS);
}

/** The list read back from storage, checked entry by entry: whatever does not read is dropped. */
export function parseStoredPendingSwaps(raw: unknown): PendingSwap[] {
  if (!Array.isArray(raw)) return [];
  const out: PendingSwap[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const p = item as Record<string, unknown>;
    if (typeof p.id !== 'string' || !p.id) continue;
    if (p.route !== 'xswap' && p.route !== 'usdt0') continue;
    if (typeof p.network !== 'string' || !(NETWORK_IDS as readonly string[]).includes(p.network)) continue;
    if (typeof p.asset !== 'string' || !p.asset || typeof p.symbol !== 'string' || !p.symbol) continue;
    if (typeof p.amount !== 'string' || !positive(p.amount)) continue;
    if (typeof p.createdAt !== 'number' || !Number.isFinite(p.createdAt)) continue;
    const shared = p.shared === true;
    out.push({
      id: p.id,
      route: p.route,
      network: p.network as NetworkId,
      asset: p.asset,
      symbol: p.symbol,
      amount: p.amount,
      shared,
      publicToken: shared && typeof p.publicToken === 'string' && p.publicToken ? p.publicToken : null,
      createdAt: p.createdAt,
    });
  }
  return out.slice(0, PENDING_SWAPS_MAX);
}

/** Is `row` the asset `p` arrives as? */
function isDestination(row: AssetRow, p: PendingSwap): boolean {
  if (networkOfRow(row) !== p.network) return false;
  if (p.network === 'stellar') return p.asset === 'native' ? row.isNative : !row.isNative && row.code === p.symbol && row.issuer === p.asset;
  if (p.asset === 'native') return row.asset === 'native';
  return !!row.asset && sameAsset(p.network, row.asset, p.asset);
}

/** The row a swap's destination will have once it is held, at zero for now. */
function destinationRow(p: PendingSwap, prices: Record<string, PriceInfo>): AssetRow {
  if (p.network === 'stellar') {
    const native = p.asset === 'native';
    const price = prices[p.symbol]?.usd ?? null;
    return { code: p.symbol, issuer: native ? null : p.asset, amount: 0, price, value: price === null ? null : 0, isNative: native };
  }
  // Priced as the held row would be: a feed's price, or $1 for a stablecoin the wallet itself reads.
  const known = p.asset === 'native' || !!knownToken(p.network, p.asset);
  const price = prices[p.symbol]?.usd ?? (known && STABLE.has(p.symbol) ? 1 : null);
  const where = isOtherChain(p.network) && known ? { chain: p.network } : { network: p.network };
  return { code: p.symbol, issuer: null, amount: 0, price, value: price === null ? null : 0, isNative: false, ...where, asset: p.asset };
}

/**
 * Home's rows with what is on its way: each swap's amount as `pending` on the row of the asset it
 * arrives as, and a row at zero for an asset not held yet (it shows only while something is on its
 * way). Amounts, values and the total are untouched — pending money is not held yet.
 */
export function withPendingRows(rows: readonly AssetRow[], pending: readonly PendingSwap[], prices: Record<string, PriceInfo>): AssetRow[] {
  const out = rows.map((r) => ({ ...r }));
  for (const p of pending) {
    const amount = Number(p.amount);
    if (!(amount > 0)) continue;
    let row = out.find((r) => isDestination(r, p));
    if (!row) {
      row = destinationRow(p, prices);
      out.push(row);
    }
    row.pending = (row.pending ?? 0) + amount;
  }
  return out;
}
