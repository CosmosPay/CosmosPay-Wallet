/**
 * The network half of a SEP-7 `web+stellar:tx` request: checking the origin domain's
 * signature against its stellar.toml, POSTing a signed envelope to the requester's
 * callback, and submitting it when there is no callback. The link itself is read by
 * `src/lib/sep7.ts`, which stays free of I/O so its rules can be tested on their own.
 */
import { TransactionBuilder, rpc } from '@stellar/stellar-sdk';
import { SOROBAN_POLL_MS, SOROBAN_POLL_TIMEOUT_MS, SOROBAN_RPC_URLS } from '@/constants/sep7';
import { fetchStellarToml, type StellarToml } from '@/lib/stellarToml';
import { submitXdr, type NetConfig } from '@/lib/stellar';
import { verifySep7Signature, type Sep7Tx, type SorobanState } from '@/lib/sep7';

/**
 * Who a request is shown as coming from.
 *
 * - `none`: the link names no `origin_domain`. Shown as unverified; it may still be signed.
 * - `verified`: the domain's `URI_REQUEST_SIGNING_KEY` signed this exact link.
 * - `failed`: a domain is named but its signature is missing or does not check out. SEP-7
 *   asks wallets not to show such a domain as the origin; this wallet refuses the request.
 */
export type Sep7Origin = { state: 'none' } | { state: 'verified'; domain: string } | { state: 'failed'; domain: string };

export type TomlReader = (origin: string) => Promise<StellarToml | null>;

/** Check a tx request's `origin_domain` per SEP-7. Never throws: a failure is `failed`. */
export async function verifySep7Origin(raw: string, req: Sep7Tx, readToml: TomlReader = fetchStellarToml): Promise<Sep7Origin> {
  if (!req.originDomain) return { state: 'none' };
  const domain = req.originDomain;
  if (!req.signature) return { state: 'failed', domain };
  try {
    const toml = await readToml(`https://${domain}`);
    const key = toml?.uriRequestSigningKey;
    if (key && verifySep7Signature(raw, req.signature, key)) return { state: 'verified', domain };
  } catch {
    /* unreachable domain: unverified */
  }
  return { state: 'failed', domain };
}

/**
 * SEP-7 `callback=url:…`: POST the signed envelope as the form field `xdr`. A form body is
 * a CORS "simple" request, so the requester's server needs no preflight to receive it.
 */
export async function postSep7Callback(url: string, signedXdr: string, fetchFn: typeof fetch = fetch): Promise<void> {
  const res = await fetchFn(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ xdr: signedXdr }).toString(),
    redirect: 'error',
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

/** The Soroban RPC a prepared transaction on this network is sent through, or null for Horizon. */
export function sorobanRpcFor(passphrase: string): string | null {
  return SOROBAN_RPC_URLS[passphrase] ?? null;
}

/**
 * Submit a signed envelope. A prepared Soroban transaction goes through Soroban RPC where
 * the network has a public one (testnet), and waits for its result; everything else,
 * mainnet Soroban included, goes to the network's Horizon, which accepts both.
 */
export async function submitSep7(cfg: NetConfig, signedXdr: string, soroban: SorobanState): Promise<{ hash: string }> {
  const rpcUrl = soroban === 'prepared' ? sorobanRpcFor(cfg.passphrase) : null;
  if (!rpcUrl) return submitXdr(cfg, signedXdr);
  const server = new rpc.Server(rpcUrl);
  const tx = TransactionBuilder.fromXDR(signedXdr.trim(), cfg.passphrase);
  const sent = await server.sendTransaction(tx);
  if (sent.status === 'ERROR' || sent.status === 'TRY_AGAIN_LATER') {
    throw new Error(`Soroban RPC: ${sent.status}`);
  }
  const deadline = Date.now() + SOROBAN_POLL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const got = await server.getTransaction(sent.hash);
    if (got.status === rpc.Api.GetTransactionStatus.SUCCESS) return { hash: sent.hash };
    if (got.status === rpc.Api.GetTransactionStatus.FAILED) throw new Error(`Soroban RPC: transaction ${sent.hash} failed`);
    await new Promise((r) => setTimeout(r, SOROBAN_POLL_MS));
  }
  // Accepted but not yet seen in a ledger: the hash is still the answer to look it up by.
  return { hash: sent.hash };
}
