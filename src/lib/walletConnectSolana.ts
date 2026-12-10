/**
 * WalletConnect's `solana` namespace on the wallet side, the parts with no SDK and no network in
 * them: which chains a session is offered in each mode and for which account, whether a proposal's
 * Solana namespace can be honoured (`wcSolanaNamespace`, the `WcExtraNamespace` that
 * `src/lib/walletConnect.ts` judges proposals with), and whether a request may reach the approval.
 * What a request asks is read by `src/lib/solanaReview.ts`.
 *
 * The rules are the EVM ones: a mode offers its own network only (mainnet in Mainnet, devnet in
 * Testnet; the modes never share a chain), the account is the wallet's Solana address in that
 * mode, and a request is refused unless the session holds THAT account on a chain of the mode the
 * wallet is in now.
 */
import type { ChainNet } from '@/constants/chains';
import {
  WC_SOLANA_CHAINS,
  WC_SOLANA_EVENTS,
  WC_SOLANA_METHODS,
  WC_SOLANA_NAMESPACE,
  WC_SOLANA_SIGN_METHODS,
  type WcSolanaMethod,
} from '@/constants/walletConnectSolana';
import {
  WC_ERR,
  chainsOf,
  type WcError,
  type WcExtraNamespace,
  type WcNamespaceRequest,
  type WcSessionScope,
  type WcSupported,
} from '@/lib/walletConnect';

/** Whether a CAIP-2 chain (or a namespace key) is Solana's. */
export const isWcSolanaChain = (caip: string): boolean => {
  const v = String(caip ?? '');
  return v === WC_SOLANA_NAMESPACE || v.startsWith(`${WC_SOLANA_NAMESPACE}:`);
};

/** The CAIP-2 Solana chains a session is offered in `env`. */
export function wcSolanaChains(env: ChainNet): string[] {
  return [...WC_SOLANA_CHAINS[env]];
}

/** The mode a CAIP-2 Solana chain belongs to, or null when it is none of the wallet's. */
export function wcSolanaNet(caip: string): ChainNet | null {
  for (const env of ['mainnet', 'testnet'] as const) if (WC_SOLANA_CHAINS[env].includes(caip)) return env;
  return null;
}

/** What the wallet offers a session's `solana` namespace in `env` for `address` (the SDK's `supportedNamespaces` shape). */
export function wcSolanaSupported(env: ChainNet, address: string): WcSupported {
  const chains = wcSolanaChains(env);
  return { chains, methods: [...WC_SOLANA_METHODS], events: [...WC_SOLANA_EVENTS], accounts: chains.map((c) => `${c}:${address}`) };
}

/** The Solana chains of `env` a proposal names, required or optional. */
function offeredSolana(env: ChainNet, groups: (Record<string, WcNamespaceRequest> | undefined)[]): string[] {
  const ours = new Set(wcSolanaChains(env));
  const named = new Set<string>();
  for (const group of groups) {
    for (const [key, ns] of Object.entries(group ?? {})) {
      if (!isWcSolanaChain(key)) continue;
      for (const c of chainsOf(key, ns)) if (ours.has(c)) named.add(c);
    }
  }
  return [...named];
}

/**
 * The `solana` namespace as a proposal is judged in `env`: a required one needs the wallet's
 * Solana address, chains of this mode only, and methods and events the wallet answers. Without an
 * address the wallet offers no Solana chain at all.
 */
export function wcSolanaNamespace(env: ChainNet, address: string | null): WcExtraNamespace {
  return {
    owns: isWcSolanaChain,
    problem(key, ns) {
      // Every wallet derives its Solana address from its phrase; one without it has no such network.
      if (!address) return 'chains';
      const ours = new Set(wcSolanaChains(env));
      const chains = chainsOf(key, ns);
      if (!chains.length || chains.some((c) => !ours.has(c))) return 'chains';
      if ((ns.methods ?? []).some((m) => !(WC_SOLANA_METHODS as readonly string[]).includes(m))) return 'methods';
      if ((ns.events ?? []).some((e) => !(WC_SOLANA_EVENTS as readonly string[]).includes(e))) return 'events';
      return null;
    },
    offered: (required, optional) => (address ? offeredSolana(env, [required, optional]) : []),
  };
}

export type WcSolanaRoute =
  | { ok: true; method: WcSolanaMethod; net: ChainNet; sign: boolean }
  | { ok: false; error: WcError; key: string };

const refuse = (error: WcError, key: string): WcSolanaRoute => ({ ok: false, error, key });

/**
 * Whether a Solana request may reach the approval: a chain of the mode the wallet is in now, one
 * the session holds for THIS address (compared exactly: base58 is case-sensitive), and a method
 * the session and the wallet both carry.
 */
export function wcSolanaRoute(session: WcSessionScope, chain: string, method: string, env: ChainNet, address: string | null): WcSolanaRoute {
  const net = wcSolanaNet(chain);
  if (net !== env) return refuse(WC_ERR.unsupportedChains, 'wc.err.chain');
  const ns = session.namespaces?.[WC_SOLANA_NAMESPACE];
  if (!address || !ns || !(ns.accounts ?? []).includes(`${chain}:${address}`)) return refuse(WC_ERR.unsupportedAccounts, 'wc.err.account');
  if (!(WC_SOLANA_METHODS as readonly string[]).includes(method) || !(ns.methods ?? []).includes(method)) {
    return refuse(WC_ERR.unsupportedMethods, 'wc.err.method');
  }
  const m = method as WcSolanaMethod;
  return { ok: true, method: m, net, sign: (WC_SOLANA_SIGN_METHODS as readonly string[]).includes(m) };
}

/** `solana_getAccounts` / `solana_requestAccounts`: the session's one account. */
export const wcSolanaAccounts = (address: string): { pubkey: string }[] => [{ pubkey: address }];
