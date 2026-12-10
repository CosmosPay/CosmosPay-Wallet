/**
 * Sending a transaction a website asked for (`eth_sendTransaction`), once the person approved it
 * in `src/app/ApprovePopup.tsx`. The site proposes `to`, `value`, `data` and at most a gas floor;
 * the wallet picks the nonce and the fees, and bounds them:
 *
 *   - the node must serve the chain the site selected, asked BEFORE anything is signed — the
 *     chain id is a signed field, and a node serving another chain would relay it nowhere, or
 *     somewhere else;
 *   - the key must spell the account the site was granted (`from`);
 *   - the worst case (`maxFeePerGas × gasLimit`) must fit the network's `SEND_FEE_RESERVE`,
 *     whatever the node or the site says about gas.
 */
import { CHAIN_CONFIRM_POLL_MS, CHAIN_CONFIRM_TIMEOUT_MS, EVM_BASE_FEE_MULTIPLIER, EVM_GAS_HEADROOM_PCT, type ChainNet } from '@/constants/chains';
import { EVM_ERR } from '@/constants/evmDapp';
import { evmChainIdAt, evmEstimateGasAt, evmFeesAt, evmNonceAt, evmReceiptAt, evmSendAt } from '@/lib/chainRpc';
import { EvmDappRefused, feeWithinCap, type DappTx, type EvmDappChain } from '@/lib/evmDapp';
import { evmAddressOf, signEip1559 } from '@/lib/evmTx';
import { sendFeeReserveOn } from '@/lib/testnets';

export interface DappSend {
  chain: EvmDappChain;
  env: ChainNet;
  secret: Uint8Array;
  tx: DappTx;
  /** The nonce to sign with; the node's pending count when absent (`sendDappBatch` names it). */
  nonce?: bigint;
}

/** Sign and broadcast `tx` on `chain`; answers the transaction hash once the node accepted it. */
export async function sendDappTransaction({ chain, env, secret, tx, nonce: fixedNonce }: DappSend): Promise<string> {
  if (evmAddressOf(secret).toLowerCase() !== tx.from.toLowerCase()) {
    throw new EvmDappRefused('approve.evm.err.key', 'The key does not match the account.', EVM_ERR.unauthorized);
  }
  const url = chain.rpc;
  if ((await evmChainIdAt(url)) !== chain.chainId) {
    throw new EvmDappRefused('approve.evm.err.nodeChain', 'The node serves another chain.', EVM_ERR.internal);
  }
  const call = { from: tx.from, to: tx.to, data: tx.data, value: tx.value };
  const [nonce, fees, estimate] = await Promise.all([
    fixedNonce ?? evmNonceAt(url, tx.from),
    evmFeesAt(url),
    evmEstimateGasAt(url, call),
  ]);
  const headroom = (estimate * EVM_GAS_HEADROOM_PCT) / 100n;
  const gasLimit = tx.gas !== null && tx.gas > headroom ? tx.gas : headroom;
  const maxFeePerGas = fees.baseFee * EVM_BASE_FEE_MULTIPLIER + fees.tip;
  if (!feeWithinCap(maxFeePerGas, gasLimit, sendFeeReserveOn(chain.network, env))) {
    throw new EvmDappRefused('approve.evm.err.fee', 'The network fee is above the wallet cap.', EVM_ERR.internal);
  }
  const signed = signEip1559(
    { chainId: chain.chainId, nonce, maxPriorityFeePerGas: fees.tip, maxFeePerGas, gasLimit, to: tx.to, value: tx.value, data: tx.data },
    secret,
  );
  await evmSendAt(url, signed.raw);
  return signed.hash;
}

/** What a batch sent: the hashes of the calls the node accepted, in order, and what stopped it, if anything did. */
export interface DappBatchResult {
  hashes: string[];
  /** Why the calls after `hashes` were not sent; null when every call was. */
  error: unknown;
}

/** Wait until `hash` is mined and succeeded; throws on a revert or past the confirmation timeout. */
async function minedOk(url: string, hash: string): Promise<void> {
  const deadline = Date.now() + CHAIN_CONFIRM_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const receipt = await evmReceiptAt(url, hash);
    if (receipt) {
      if (BigInt(receipt.status) !== 1n) throw new Error('A previous call of the batch reverted.');
      return;
    }
    await new Promise((r) => setTimeout(r, CHAIN_CONFIRM_POLL_MS));
  }
  throw new Error('A previous call of the batch was not mined in time.');
}

/**
 * Send an EIP-5792 batch (`wallet_sendCalls`) from an EOA: one transaction per call, in order,
 * each checked as `sendDappTransaction` checks one (the node's chain, the key, the fee cap), with
 * consecutive nonces from the node's pending count. No atomicity: a call that fails on chain does
 * not undo the ones before it, which is why the wallet reports `atomic` as unsupported.
 *
 * A call whose gas cannot be estimated may depend on the one before it (an allowance, then the
 * swap that spends it): the wallet waits for that one to be mined and tries once more, the way the
 * Monad swap waits for its approval. A call that still fails stops the batch there; what was sent
 * stays sent and the caller reports it. Nothing is sent when the first call fails: that throws.
 */
export async function sendDappBatch({ chain, env, secret, txs }: Omit<DappSend, 'tx' | 'nonce'> & { txs: DappTx[] }): Promise<DappBatchResult> {
  if (!txs.length) throw new EvmDappRefused('approve.evm.err.params', 'The batch has no calls.');
  const url = chain.rpc;
  const first = await evmNonceAt(url, txs[0].from);
  const hashes: string[] = [];
  for (let i = 0; i < txs.length; i += 1) {
    const send = () => sendDappTransaction({ chain, env, secret, tx: txs[i], nonce: first + BigInt(i) });
    try {
      hashes.push(await send());
    } catch (e) {
      if (i === 0) throw e;
      // A refusal (the key, the node's chain, the fee cap) does not change by waiting.
      if (e instanceof EvmDappRefused) return { hashes, error: e };
      try {
        await minedOk(url, hashes[i - 1]);
        hashes.push(await send());
      } catch (again) {
        return { hashes, error: again };
      }
    }
  }
  return { hashes, error: null };
}
