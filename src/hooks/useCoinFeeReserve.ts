import { useEffect, useState } from 'react';
import type { ChainNet } from '@/constants/chains';
import type { NetworkId } from '@/constants/networks';
import { evmCoinFeeReserve } from '@/lib/feeReserve';
import { networkDefOn, sendFeeReserveOn } from '@/lib/testnets';

/** How often the fees behind the max are read again while a screen shows it. */
const REFRESH_MS = 30_000;

/**
 * What the coin's max holds back for the fee on an EVM network, from the fees its node reports
 * now (`evmCoinFeeReserve`). `null` while reading, on a network that is not EVM, or when the node
 * did not answer: the caller then holds back the network's fixed fee reserve, as before.
 */
export function useCoinFeeReserve(chain: NetworkId | null, net: ChainNet): bigint | null {
  const [reserve, setReserve] = useState<bigint | null>(null);
  useEffect(() => {
    setReserve(null);
    const def = chain ? networkDefOn(chain, net) : undefined;
    if (!chain || !def || !def.send || def.balance?.kind !== 'evm' || def.evmChainId === undefined) return;
    const rpc = def.balance.rpc;
    const cap = sendFeeReserveOn(chain, net);
    let live = true;
    const read = async () => {
      try {
        const { evmFeesAt } = await import('@/lib/chainRpc');
        const fees = await evmFeesAt(rpc);
        if (live) setReserve(evmCoinFeeReserve(fees, cap));
      } catch {
        /* Unknown: the fixed reserve answers until the next read. */
      }
    };
    void read();
    const timer = setInterval(() => void read(), REFRESH_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [chain, net]);
  return reserve;
}
