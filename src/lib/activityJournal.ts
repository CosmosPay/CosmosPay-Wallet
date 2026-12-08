/**
 * What the wallet did outside what Stellar's history shows: sends and swaps on the other networks,
 * swaps that leave Stellar for another network (the cross-chain route, the USDT0 and USDC bridges).
 *
 * Horizon lists only Stellar's operations, so a swap paid from Ethereum, a send on Solana or a
 * bridge out of Stellar never reached the Activity tab. Each flow that signs one records it here
 * (`state/useActivityJournal.ts` keeps the list per wallet), and the account's cross-chain swaps
 * the gateway knows are folded in with their status. `mergeActivity` puts both beside Horizon's
 * rows, and drops Horizon's own row of a Stellar transaction recorded here (the payment to a
 * deposit address reads better as the swap it funded). Pure, so it is unit-tested.
 */
import { ACTIVITY_MAX } from '@/constants/activity';
import { NETWORKS, NETWORK_IDS, type NetworkId } from '@/constants/networks';
import type { HistoryOp } from '@/lib/stellar';

export type ActivityStatus = 'pending' | 'done' | 'refunded' | 'failed';

export interface ActivityEntry {
  /** `network:hash` (`activityId`). */
  id: string;
  kind: 'sent' | 'swap';
  /** ISO time the wallet recorded it, or the gateway created the swap. */
  createdAt: string;
  /** Where the transaction the wallet signed is. */
  network: NetworkId;
  hash: string;
  /** The transaction on its network's explorer. */
  explorer: string | null;
  /** A send: what left. A swap: what arrives. */
  code: string;
  amount: string;
  /** A swap's output is the quote's estimate until the gateway reports what arrived. */
  estimated?: boolean;
  /** A swap: what was paid. */
  fromCode?: string;
  fromAmount?: string;
  fromNetwork?: NetworkId;
  toNetwork?: NetworkId;
  /** A send: the recipient. */
  counterparty: string | null;
  /** The gateway's id of a cross-chain swap. */
  swapId?: string;
  status?: ActivityStatus;
}

/** A cross-chain swap as the gateway lists it (`GET /v1/cross-chain-swaps`), the fields read here. */
export interface CrossChainSwapRecord {
  id: string;
  status: string;
  originChain: string;
  originAsset: string;
  destinationChain: string;
  destinationAsset: string;
  amountIn: string;
  amountOutEstimated: string;
  amountOut: string | null;
  depositTxHash: string | null;
  createdAt: string;
}

const isNetwork = (v: unknown): v is NetworkId => typeof v === 'string' && (NETWORK_IDS as readonly string[]).includes(v);
const isText = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

/** One id per transaction: an EVM hash in any case is the same transaction. */
export function activityId(network: NetworkId, hash: string): string {
  return `${network}:${NETWORKS[network]?.address === 'evm' ? hash.toLowerCase() : hash}`;
}

/** The stored list, keeping only well-formed entries; anything unreadable is an empty list. */
export function parseActivity(raw: string | null): ActivityEntry[] {
  if (!raw) return [];
  let list: unknown;
  try {
    list = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  return list.filter(
    (e): e is ActivityEntry =>
      !!e &&
      typeof e === 'object' &&
      isText(e.id) &&
      (e.kind === 'sent' || e.kind === 'swap') &&
      isText(e.createdAt) &&
      !Number.isNaN(Date.parse(e.createdAt)) &&
      isNetwork(e.network) &&
      isText(e.hash) &&
      isText(e.code) &&
      typeof e.amount === 'string',
  );
}

const newestFirst = (a: { createdAt: string }, b: { createdAt: string }) => Date.parse(b.createdAt) - Date.parse(a.createdAt);

/** `list` with `entry` in it (replacing the one with its id), newest first, at most `max`. */
export function withEntry(list: readonly ActivityEntry[], entry: ActivityEntry, max: number = ACTIVITY_MAX): ActivityEntry[] {
  return [entry, ...list.filter((e) => e.id !== entry.id)].sort(newestFirst).slice(0, max);
}

/** The gateway's status word, as a row shows it. */
function statusOf(status: string): ActivityStatus {
  switch (status) {
    case 'SUCCEEDED':
      return 'done';
    case 'REFUNDED':
      return 'refunded';
    case 'FAILED':
    case 'EXPIRED':
      return 'failed';
    default:
      return 'pending';
  }
}

/**
 * A cross-chain swap the gateway reports, as an entry: only one that was funded (a swap with no
 * deposit is a quote nobody paid), on networks the wallet knows.
 */
export function crossChainSwapEntry(swap: CrossChainSwapRecord, explorer: (network: NetworkId, hash: string) => string | null): ActivityEntry | null {
  const origin = swap.originChain;
  const dest = swap.destinationChain;
  const hash = swap.depositTxHash?.trim();
  if (!hash || !isNetwork(origin) || !isNetwork(dest)) return null;
  const status = statusOf(swap.status);
  const arrived = status === 'done' && !!swap.amountOut;
  return {
    id: activityId(origin, hash),
    kind: 'swap',
    createdAt: swap.createdAt,
    network: origin,
    hash,
    explorer: explorer(origin, hash),
    code: swap.destinationAsset,
    amount: arrived ? (swap.amountOut as string) : swap.amountOutEstimated,
    estimated: !arrived,
    fromCode: swap.originAsset,
    fromAmount: swap.amountIn,
    fromNetwork: origin,
    toNetwork: dest,
    counterparty: null,
    swapId: swap.id,
    status,
  };
}

/**
 * The wallet's own entries with the gateway's view of the same swaps: an entry it recorded takes
 * the gateway's status and, once arrived, the amount; a swap it never recorded (made on another
 * device, or before this record existed) is added.
 */
export function withGatewaySwaps(own: readonly ActivityEntry[], gateway: readonly ActivityEntry[]): ActivityEntry[] {
  const byId = new Map(gateway.map((g) => [g.id, g]));
  const bySwap = new Map(gateway.filter((g) => g.swapId).map((g) => [g.swapId as string, g]));
  const used = new Set<string>();
  const merged = own.map((e) => {
    const g = (e.swapId && bySwap.get(e.swapId)) || byId.get(e.id);
    if (!g) return e;
    used.add(g.id);
    return { ...e, status: g.status, amount: g.estimated ? e.amount : g.amount, estimated: g.estimated, swapId: g.swapId };
  });
  return [...merged, ...gateway.filter((g) => !used.has(g.id))].sort(newestFirst);
}

/** An entry as the Activity list draws it. */
export function entryToHistory(e: ActivityEntry): HistoryOp {
  return {
    id: `own:${e.id}`,
    kind: e.kind,
    createdAt: e.createdAt,
    code: e.code,
    amount: e.amount,
    fromCode: e.fromCode,
    fromAmount: e.fromAmount,
    counterparty: e.counterparty,
    hash: e.hash,
    failed: e.status === 'failed',
    network: e.network,
    explorer: e.explorer,
    fromNetwork: e.fromNetwork,
    toNetwork: e.toNetwork,
    estimated: e.estimated,
    status: e.status === 'pending' || e.status === 'refunded' ? e.status : undefined,
  };
}

/**
 * Horizon's rows and the wallet's own, newest first. A Stellar transaction recorded here stands
 * for Horizon's rows of it, except the commission, which stays its own row as everywhere else.
 */
export function mergeActivity(history: readonly HistoryOp[], entries: readonly ActivityEntry[]): HistoryOp[] {
  if (entries.length === 0) return [...history];
  const onStellar = new Set(entries.filter((e) => e.network === 'stellar').map((e) => e.hash));
  const kept = history.filter((op) => op.kind === 'fee' || !onStellar.has(op.hash));
  return [...kept, ...entries.map(entryToHistory)].sort(newestFirst);
}
