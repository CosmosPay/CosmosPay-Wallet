import { useCallback, useEffect, useRef, useState } from 'react';
import { ACTIVITY_STORAGE_PREFIX } from '@/constants/activity';
import type { ChainNet } from '@/constants/chains';
import { parseActivity, withEntry, type ActivityEntry } from '@/lib/activityJournal';
import { storageGet, storageSet } from '@/lib/storage';

/**
 * The wallet's own record of what it did off Stellar's history (`lib/activityJournal.ts`), kept per
 * wallet and mode in storage: not a secret (hashes, amounts, public addresses), so plaintext like
 * the favourites. `record` adds an entry and writes the list at once, so a reload right after an
 * operation keeps it.
 */
export function useActivityJournal(walletId: string | null, net: ChainNet) {
  const key = walletId ? `${ACTIVITY_STORAGE_PREFIX}.${walletId}.${net}` : null;
  const [entries, setEntries] = useState<ActivityEntry[]>([]);
  const keyRef = useRef(key);
  keyRef.current = key;
  // Until the stored list is read, a write would replace it with only what was just recorded.
  const loaded = useRef(false);

  useEffect(() => {
    setEntries([]);
    loaded.current = false;
    if (!key) return;
    let live = true;
    void storageGet(key)
      .then((raw) => {
        if (!live) return;
        loaded.current = true;
        // Anything recorded before the read landed is kept on top of what was stored, and written.
        setEntries((recorded) => {
          const next = recorded.reduce((list, e) => withEntry(list, e), parseActivity(raw));
          if (recorded.length) void storageSet(key, JSON.stringify(next)).catch(() => {});
          return next;
        });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [key]);

  const record = useCallback((entry: ActivityEntry) => {
    const at = keyRef.current;
    if (!at) return;
    setEntries((list) => {
      const next = withEntry(list, entry);
      // Fire-and-forget: losing one row of activity is not worth an error path.
      if (loaded.current) void storageSet(at, JSON.stringify(next)).catch(() => {});
      return next;
    });
  }, []);

  return { entries, record };
}
