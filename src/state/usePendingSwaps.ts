import { useCallback, useEffect, useRef, useState } from 'react';
import { PENDING_SWAP_POLL_MS } from '@/constants/pendingSwaps';
import { ApiRequestError } from '@/lib/apiError';
import { getCrossChainSwapStatus, getUsdt0TransferStatus } from '@/lib/cosmospay';
import {
  livePendingSwaps,
  parseStoredPendingSwaps,
  pendingSwapSettled,
  pendingSwapsStorageKey,
  withPendingSwap,
  type PendingSwap,
} from '@/lib/pendingSwaps';
import { storageGet, storageRemove, storageSet } from '@/lib/storage';

export interface PendingSwapsDeps {
  /** The active wallet; its swaps on their way are kept per wallet. */
  walletId: string | null;
  /** A session is open on the main networks: the only time the swaps are shown and asked about. */
  active: boolean;
  /** This account's key on the main networks, or null without an account. */
  accountKey: string | null;
  /** The shared public key on the main networks (awaited on a first run), or null. */
  sharedKey: () => Promise<string | null>;
  /** Read the balances again; awaited before a settled swap stops showing, so the two do not flicker. */
  reloadBalances: () => Promise<void>;
}

/** What the slice keeps outside React: the scope it answers for and what it last stored there. */
interface Live {
  key: string | null;
  list: PendingSwap[];
}

const sameSwap = (a: PendingSwap, b: PendingSwap) => a.id === b.id && a.route === b.route;

/** What a locked wallet, or one on the test networks, shows: one array, so the reference holds still. */
const NONE: PendingSwap[] = [];

/**
 * The swaps on their way to another network (`lib/pendingSwaps.ts`): each one the wallet funded
 * through the cross-chain route or the USDT0 bridge, kept in storage per wallet so a reload or a
 * closed popup still shows it, and asked about every `PENDING_SWAP_POLL_MS` while a session is open
 * on the main networks. A swap that succeeded, went back or failed is dropped once the balances
 * have been read again; one the gateway does not know (404) is dropped at once; one that never
 * settles stops showing after `PENDING_SWAP_MAX_AGE_MS`.
 *
 * Key choice like the QR charge's: a swap made with the shared public key is read only with that
 * key and the `publicToken` the create answered, kept with it; any other with the account's key.
 */
export function usePendingSwaps({ walletId, active, accountKey, sharedKey, reloadBalances }: PendingSwapsDeps) {
  const storageKey = walletId ? pendingSwapsStorageKey(walletId) : null;
  const [list, setList] = useState<PendingSwap[]>([]);
  const live = useRef<Live>({ key: null, list: [] });
  const polling = useRef(false);

  /** Keep `next` for `key`, only if that is still the scope. */
  const save = useCallback((key: string | null, next: PendingSwap[]) => {
    const cur = live.current;
    if (cur.key !== key) return;
    cur.list = next;
    setList(next);
    if (key) void (next.length ? storageSet(key, JSON.stringify(next)) : storageRemove(key)).catch(() => {});
  }, []);

  useEffect(() => {
    live.current = { key: storageKey, list: [] };
    setList([]);
    if (!storageKey) return;
    let alive = true;
    storageGet(storageKey)
      .then((raw) => {
        if (!alive || !raw || live.current.key !== storageKey) return;
        let parsed: PendingSwap[] = [];
        try {
          parsed = parseStoredPendingSwaps(JSON.parse(raw));
        } catch {
          parsed = [];
        }
        // A swap recorded while this read was in flight is kept with what was stored.
        // (Oldest first, so each lands on top of the one before and the newest leads.)
        const merged = [...live.current.list].reverse().reduce((acc, p) => withPendingSwap(acc, p), parsed);
        save(storageKey, livePendingSwaps(merged, Date.now()));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [storageKey, save]);

  /** Keep a swap the wallet just funded: Home shows its amount on its way from now on. */
  const addPendingSwap = useCallback(
    (swap: PendingSwap | null) => {
      if (!swap) return;
      const { key, list: cur } = live.current;
      save(key, withPendingSwap(cur, swap));
    },
    [save],
  );

  /** Ask the gateway about every swap still on its way; drop what settled. */
  const pollPendingSwaps = useCallback(async (): Promise<void> => {
    if (polling.current) return;
    const { key, list: before } = live.current;
    if (!key || before.length === 0) return;
    polling.current = true;
    try {
      const now = Date.now();
      const kept = livePendingSwaps(before, now);
      const settled: PendingSwap[] = [];
      const unknown: PendingSwap[] = [];
      const shared = kept.some((p) => p.shared) ? await sharedKey().catch(() => null) : null;
      await Promise.all(
        kept.map(async (p) => {
          const apiKey = p.shared ? shared : accountKey;
          if (!apiKey) return;
          try {
            const read = p.route === 'usdt0' ? getUsdt0TransferStatus : getCrossChainSwapStatus;
            const res = await read(apiKey, p.id, p.shared ? p.publicToken : null);
            if (pendingSwapSettled(p.route, res.status)) settled.push(p);
          } catch (e) {
            // Not this key's swap, or no longer anyone's: no answer will ever come.
            if (e instanceof ApiRequestError && e.status === 404) unknown.push(p);
            /* anything else: the next poll asks again */
          }
        }),
      );
      // The balances first, so the arrived amount replaces the pending one instead of blinking out.
      if (settled.length) await reloadBalances().catch(() => {});
      const gone = [...settled, ...unknown];
      const cur = live.current;
      if (cur.key !== key) return;
      // Built from the list as it is now: a swap added during the poll stays.
      const next = livePendingSwaps(cur.list, Date.now()).filter((p) => !gone.some((g) => sameSwap(g, p)));
      if (next.length !== cur.list.length) save(key, next);
    } finally {
      polling.current = false;
    }
  }, [accountKey, sharedKey, reloadBalances, save]);

  const hasPending = list.length > 0;
  useEffect(() => {
    if (!active || !hasPending) return;
    void pollPendingSwaps();
    const timer = setInterval(() => void pollPendingSwaps(), PENDING_SWAP_POLL_MS);
    return () => clearInterval(timer);
  }, [active, hasPending, pollPendingSwaps]);

  return { pendingSwaps: active ? list : NONE, addPendingSwap };
}
