/**
 * Signing what a site asked of the Solana account over WalletConnect, once the person approved it
 * on its sheet (`src/features/walletconnect/WcSolanaRequest.tsx`) and the request was read again
 * against the wallet as it is then (`src/lib/solanaReview.ts`). The key comes from the store,
 * behind the signing gate, is checked here to spell the account the request was read for, and is
 * used for exactly what the review shows:
 *
 *   - a message: ed25519 over its bytes, as Solana's wallets sign one (the review refused a
 *     message that reads as a transaction, whose signature it would be);
 *   - a transaction: this wallet's signature in its own slot (`signSolanaTx`, `cosigned`); the
 *     other signers' slots stay as the site sent them;
 *   - in test mode, never a transaction whose blockhash Solana MAINNET accepts: the same key holds
 *     both networks, so that signature would be spendable there (the rule Fogo's sends follow);
 *   - sign and send: the node must answer the mode's genesis hash before anything is signed,
 *     every other signature must already be there, and preflight always runs (a site's
 *     `sendOptions` are not honoured: a doomed transaction is refused by the node, not paid for).
 *
 * The answers are WalletConnect's Solana RPC shapes: `{ signature }` base58, `{ signature,
 * transaction }` with the signed transaction base64, `{ transactions }` in the order received.
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { base58, base64 } from '@scure/base';
import { EVM_ERR } from '@/constants/evmDapp';
import { WC_SOLANA_GENESIS } from '@/constants/walletConnectSolana';
import { solanaBlockhashValid, svmGenesisAt, svmSendAt } from '@/lib/chainRpc';
import { chainRpcUrl } from '@/lib/endpoints';
import { SolanaDappRefused, type SolanaReview } from '@/lib/solanaReview';
import { parseSolanaTx, signSolanaTx } from '@/lib/solanaTx';

export type SolanaDappResult = { signature: string } | { signature: string; transaction: string } | { transactions: string[] };

/** Whether every signature slot of a signed transaction is filled. */
export function fullySigned(wire: Uint8Array): boolean {
  return parseSolanaTx(wire).signatures.every((sig) => sig.some((b) => b !== 0));
}

/** Sign (and, for `solana_signAndSendTransaction`, broadcast) what `review` read, with `secret`. */
export async function signSolanaDappRequest({ review, secret, owner }: { review: SolanaReview; secret: Uint8Array; owner: string }): Promise<SolanaDappResult> {
  if (owner !== review.account || base58.encode(ed25519.getPublicKey(secret)) !== owner) {
    throw new SolanaDappRefused('approve.evm.err.key', 'The key does not match the account.', EVM_ERR.unauthorized);
  }
  if (review.refusal) throw new SolanaDappRefused(review.refusal, review.refusalMessage || 'Refused.', review.refusalCode);

  if (review.method === 'solana_signMessage') {
    if (!review.message) throw new SolanaDappRefused('approve.evm.err.params', 'Nothing to sign.');
    return { signature: base58.encode(ed25519.sign(review.message.bytes, secret)) };
  }
  if (!review.txs.length) throw new SolanaDappRefused('approve.evm.err.params', 'Nothing to sign.');

  // A devnet approval must not yield a mainnet signature. A node that cannot answer refuses too.
  if (review.env === 'testnet') {
    for (const tx of review.txs) {
      if (await solanaBlockhashValid(tx.blockhash)) {
        throw new SolanaDappRefused('wc.sol.err.mainnetBlockhash', 'The transaction would also be valid on Solana mainnet.', EVM_ERR.unauthorized);
      }
    }
  }

  if (review.method === 'solana_signAndSendTransaction') {
    const url = chainRpcUrl('solana', review.env);
    if ((await svmGenesisAt(url)) !== WC_SOLANA_GENESIS[review.env]) {
      throw new SolanaDappRefused('approve.evm.err.nodeChain', 'The node serves another network.', EVM_ERR.internal);
    }
    const signed = signSolanaTx(review.txs[0].wire, secret, owner, { cosigned: true });
    if (!fullySigned(signed.signed)) {
      throw new SolanaDappRefused('wc.sol.err.unsigned', 'Another signer has not signed the transaction yet.', EVM_ERR.invalidParams);
    }
    await svmSendAt(url, signed.signed);
    return { signature: signed.id };
  }

  const signed = review.txs.map((tx) => signSolanaTx(tx.wire, secret, owner, { cosigned: true }));
  if (review.method === 'solana_signAllTransactions') return { transactions: signed.map((s) => base64.encode(s.signed)) };
  return { signature: signed[0].signature, transaction: base64.encode(signed[0].signed) };
}
