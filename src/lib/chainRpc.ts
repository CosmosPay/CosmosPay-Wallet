/**
 * The Solana and Monad JSON-RPC calls the wallet makes — balances, simulation, fees,
 * nonces and broadcasts — against the node `lib/endpoints.ts` resolves for each network.
 * Every call defaults to mainnet, which is the only network a swap uses; the test
 * networks (`net: 'testnet'`) are for test balances and test sends.
 *
 * The node is only ever asked for state and to relay what the wallet already signed.
 * It is not trusted to decide anything about the user's money beyond that: a node that
 * lied in a simulation could make a bad swap look good, which is why the gateway and the
 * wallet each read a DIFFERENT node (the gateway its own, the wallet this one) and a
 * lying one alone does not get a transaction through both.
 */
import { base64 } from '@scure/base';
import { CHAIN_RPC_TIMEOUT_MS, type ChainNet } from '@/constants/chains';
import { chainRpcUrl, testnetRpcUrl } from '@/lib/endpoints';
import { balanceOfCalldata } from '@/lib/evmTx';
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, type AccountState } from '@/lib/solanaTx';
import { accountBatches, readAssociatedBalances } from '@/lib/solanaTokenBalances';

export class ChainRpcError extends Error {
  readonly code?: number;
  constructor(message: string, code?: number) {
    super(message);
    this.code = code;
    this.name = 'ChainRpcError';
  }
}

let nextId = 1;

async function rpc<T>(url: string, method: string, params: unknown[]): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), CHAIN_RPC_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new ChainRpcError(`${method}: HTTP ${res.status}`, res.status);
    const body = (await res.json()) as { result?: T; error?: { code?: number; message?: string } };
    if (body.error) throw new ChainRpcError(body.error.message || `${method} failed`, body.error.code);
    return body.result as T;
  } catch (e) {
    if (e instanceof ChainRpcError) throw e;
    throw new ChainRpcError((e as Error).name === 'AbortError' ? `${method}: timed out` : `${method}: ${(e as Error).message}`);
  } finally {
    clearTimeout(timer);
  }
}

/* -------------------------------- Solana -------------------------------- */

const sol = <T>(method: string, params: unknown[], net: ChainNet = 'mainnet') =>
  rpc<T>(chainRpcUrl('solana', net), method, params);

type RawAccount = { lamports: number; owner: string; data: [string, string] } | null;

/**
 * One account as the node answered it, or a `ChainRpcError`: an entry that is neither null
 * nor a readable account is not an account that does not exist.
 */
function toState(a: unknown): AccountState {
  if (a === null) return null;
  const r = (a ?? {}) as { lamports?: unknown; owner?: unknown; data?: unknown };
  const lamports = r.lamports;
  const data = Array.isArray(r.data) ? r.data[0] : undefined;
  if (typeof lamports !== 'number' || !Number.isInteger(lamports) || lamports < 0 || typeof r.owner !== 'string' || typeof data !== 'string') {
    throw new ChainRpcError('an account the node answered could not be read');
  }
  try {
    return { lamports: BigInt(lamports), owner: r.owner, data: base64.decode(data) };
  } catch {
    throw new ChainRpcError('an account the node answered could not be read');
  }
}

export async function solanaLamports(owner: string, net: ChainNet = 'mainnet'): Promise<bigint> {
  const r = await sol<{ value: number }>('getBalance', [owner, { commitment: 'confirmed' }], net);
  return BigInt(r.value);
}

/** The token program that owns `mint` (SPL Token or Token-2022). */
export async function solanaMintProgram(mint: string, net: ChainNet = 'mainnet'): Promise<string> {
  const r = await sol<{ value: RawAccount }>('getAccountInfo', [mint, { encoding: 'base64' }], net);
  const program = r.value?.owner;
  if (program !== TOKEN_PROGRAM_ID && program !== TOKEN_2022_PROGRAM_ID) throw new ChainRpcError(`${mint} is not a token mint`);
  return program;
}

/**
 * One `getMultipleAccounts` call, answered in the order asked. An answer of another length
 * is an error, never a list of accounts that do not exist. `head` keeps only an account's
 * first bytes (`dataSlice`), for reads that need no more than a token account's fixed part.
 */
async function multipleAccounts(addresses: readonly string[], net: ChainNet, head?: number): Promise<AccountState[]> {
  const options = { encoding: 'base64', commitment: 'confirmed', ...(head === undefined ? {} : { dataSlice: { offset: 0, length: head } }) };
  const r = await sol<{ value?: unknown } | null>('getMultipleAccounts', [addresses, options], net);
  if (!Array.isArray(r?.value) || r.value.length !== addresses.length) {
    throw new ChainRpcError('getMultipleAccounts: the answer does not match the addresses asked for');
  }
  return r.value.map(toState);
}

/** The accounts at `addresses`, null where none exists, read in calls of at most `SOLANA_MULTIPLE_ACCOUNTS_MAX`. */
export async function solanaAccounts(
  addresses: readonly string[],
  opts: { net?: ChainNet; head?: number } = {},
): Promise<Map<string, AccountState>> {
  const batches = accountBatches([...new Set(addresses)]);
  const answers = await Promise.all(batches.map((batch) => multipleAccounts(batch, opts.net ?? 'mainnet', opts.head)));
  const out = new Map<string, AccountState>();
  batches.forEach((batch, i) => batch.forEach((address, j) => out.set(address, answers[i][j])));
  return out;
}

/**
 * Base-unit balance of each of `mints` held by `owner`, at its associated token accounts
 * (`lib/solanaTokenBalances.ts`): no indexed query, which the public node refuses.
 */
export function solanaTokenBalances(owner: string, mints: readonly string[], net: ChainNet = 'mainnet'): Promise<Record<string, bigint>> {
  return readAssociatedBalances(owner, mints, (addresses) => multipleAccounts(addresses, net));
}

/**
 * Run an unsigned transaction and read `addresses` as it would leave them. The
 * blockhash is replaced (an unsigned transaction may sit a few seconds on screen) and
 * signatures are not checked — neither changes what the transaction does.
 */
export async function solanaSimulate(
  wire: Uint8Array,
  addresses: string[],
): Promise<{ err: unknown; accounts: Map<string, AccountState> }> {
  const r = await sol<{ value: { err: unknown; accounts: RawAccount[] | null } }>('simulateTransaction', [
    base64.encode(wire),
    {
      encoding: 'base64',
      sigVerify: false,
      replaceRecentBlockhash: true,
      commitment: 'confirmed',
      accounts: { encoding: 'base64', addresses },
    },
  ]);
  const accounts = r.value.accounts ?? [];
  // A run that failed reports no accounts, and the caller refuses it on `err`. One that ran
  // must answer for every address: a missing entry is not an account the run deleted.
  if (!r.value.err && accounts.length !== addresses.length) {
    throw new ChainRpcError('simulateTransaction: the answer does not match the addresses asked for');
  }
  return { err: r.value.err, accounts: new Map(addresses.map((a, i) => [a, toState(accounts[i] ?? null)])) };
}

/** Whether Solana mainnet would accept `blockhash` as recent — i.e. a signature over it is spendable there. */
export async function solanaBlockhashValid(blockhash: string): Promise<boolean> {
  const r = await sol<{ value: boolean }>('isBlockhashValid', [blockhash, { commitment: 'processed' }]);
  return r.value === true;
}

export async function solanaBlockhash(net: ChainNet = 'mainnet'): Promise<string> {
  const r = await sol<{ value: { blockhash: string } }>('getLatestBlockhash', [{ commitment: 'confirmed' }], net);
  return r.value.blockhash;
}

/** Broadcast a signed transaction; answers its id. Preflight runs, so a doomed one is refused here. */
export async function solanaSend(signed: Uint8Array, net: ChainNet = 'mainnet'): Promise<string> {
  return sol<string>('sendTransaction', [base64.encode(signed), { encoding: 'base64', preflightCommitment: 'confirmed' }], net);
}

/* -------------------------------- Monad --------------------------------- */

const mon = <T>(method: string, params: unknown[], net: ChainNet = 'mainnet') =>
  rpc<T>(chainRpcUrl('monad', net), method, params);
const hexQty = (n: bigint) => `0x${n.toString(16)}`;

export async function monadChainId(net: ChainNet = 'mainnet'): Promise<number> {
  return Number(BigInt(await mon<string>('eth_chainId', [], net)));
}

export async function monadBalance(owner: string, net: ChainNet = 'mainnet'): Promise<bigint> {
  return BigInt(await mon<string>('eth_getBalance', [owner, 'latest'], net));
}

export async function monadTokenBalance(token: string, owner: string, net: ChainNet = 'mainnet'): Promise<bigint> {
  const out = await mon<string>('eth_call', [{ to: token, data: balanceOfCalldata(owner) }, 'latest'], net);
  return out && out !== '0x' ? BigInt(out) : 0n;
}

export async function monadNonce(owner: string, net: ChainNet = 'mainnet'): Promise<bigint> {
  return BigInt(await mon<string>('eth_getTransactionCount', [owner, 'pending'], net));
}

/** `maxPriorityFeePerGas` and the latest block's base fee. */
export async function monadFees(net: ChainNet = 'mainnet'): Promise<{ tip: bigint; baseFee: bigint }> {
  const [tip, block] = await Promise.all([
    mon<string>('eth_maxPriorityFeePerGas', [], net),
    mon<{ baseFeePerGas?: string }>('eth_getBlockByNumber', ['latest', false], net),
  ]);
  return { tip: BigInt(tip), baseFee: BigInt(block.baseFeePerGas ?? '0x0') };
}

export async function monadEstimateGas(
  call: { from: string; to: string; data: string; value: bigint },
  net: ChainNet = 'mainnet',
): Promise<bigint> {
  return BigInt(await mon<string>('eth_estimateGas', [{ ...call, value: hexQty(call.value) }], net));
}

export async function monadSend(raw: string, net: ChainNet = 'mainnet'): Promise<string> {
  return mon<string>('eth_sendRawTransaction', [raw], net);
}

/** true / false once mined (status 1 / 0), null while pending. */
export async function monadReceipt(hash: string, net: ChainNet = 'mainnet'): Promise<boolean | null> {
  const r = await mon<{ status?: string } | null>('eth_getTransactionReceipt', [hash], net);
  return r ? r.status === '0x1' : null;
}

/* ------------------------- any EVM or SVM network ------------------------- */
// The same calls against a node the caller names — the registry's (`constants/networks.ts`) for
// the networks beyond Solana and Monad. The node is trusted for state and relaying only, as above,
// and `lib/networkSend.ts` checks it serves the chain id a transaction is signed for.

export async function evmChainIdAt(url: string): Promise<number> {
  return Number(BigInt(await rpc<string>(url, 'eth_chainId', [])));
}

export async function evmNonceAt(url: string, owner: string): Promise<bigint> {
  return BigInt(await rpc<string>(url, 'eth_getTransactionCount', [owner, 'pending']));
}

/** `maxPriorityFeePerGas` and the latest block's base fee. */
export async function evmFeesAt(url: string): Promise<{ tip: bigint; baseFee: bigint }> {
  const [tip, block] = await Promise.all([
    rpc<string>(url, 'eth_maxPriorityFeePerGas', []),
    rpc<{ baseFeePerGas?: string }>(url, 'eth_getBlockByNumber', ['latest', false]),
  ]);
  return { tip: BigInt(tip), baseFee: BigInt(block.baseFeePerGas ?? '0x0') };
}

export async function evmEstimateGasAt(url: string, call: { from: string; to: string; data: string; value: bigint }): Promise<bigint> {
  return BigInt(await rpc<string>(url, 'eth_estimateGas', [{ ...call, value: hexQty(call.value) }]));
}

/** An ERC-20 balance (`balanceOf`) read from the node at `url`. */
export async function evmTokenBalanceAt(url: string, token: string, owner: string): Promise<bigint> {
  const out = await rpc<string>(url, 'eth_call', [{ to: token, data: balanceOfCalldata(owner) }, 'latest']);
  return out && out !== '0x' ? BigInt(out) : 0n;
}

export async function evmSendAt(url: string, raw: string): Promise<string> {
  return rpc<string>(url, 'eth_sendRawTransaction', [raw]);
}

/** The fields of a transaction receipt EIP-5792's `wallet_getCallsStatus` reports (hex quantities, as the node writes them). */
export interface EvmReceipt {
  status: string;
  blockHash: string;
  blockNumber: string;
  gasUsed: string;
  transactionHash: string;
  logs: { address: string; data: string; topics: string[] }[];
}

const HEX = /^0x[0-9a-fA-F]*$/;

/**
 * A transaction's receipt from the node at `url`, null while it is not mined. A receipt missing
 * a field the wallet reports is an error, never one reported half.
 */
export async function evmReceiptAt(url: string, hash: string): Promise<EvmReceipt | null> {
  const r = await rpc<Record<string, unknown> | null>(url, 'eth_getTransactionReceipt', [hash]);
  if (r === null) return null;
  const hex = (v: unknown): string => {
    if (typeof v !== 'string' || !HEX.test(v)) throw new ChainRpcError('eth_getTransactionReceipt: a field could not be read');
    return v;
  };
  if (!Array.isArray(r.logs)) throw new ChainRpcError('eth_getTransactionReceipt: no logs');
  return {
    status: hex(r.status),
    blockHash: hex(r.blockHash),
    blockNumber: hex(r.blockNumber),
    gasUsed: hex(r.gasUsed),
    transactionHash: hex(r.transactionHash),
    logs: (r.logs as Record<string, unknown>[]).map((l) => ({
      address: hex(l?.address),
      data: hex(l?.data),
      topics: Array.isArray(l?.topics) ? l.topics.map(hex) : [],
    })),
  };
}

export async function svmLamportsAt(url: string, owner: string): Promise<bigint> {
  const r = await rpc<{ value: number }>(url, 'getBalance', [owner, { commitment: 'confirmed' }]);
  return BigInt(r.value);
}

export async function svmGenesisAt(url: string): Promise<string> {
  return rpc<string>(url, 'getGenesisHash', []);
}

/** Whether the SVM node at `url` would accept `blockhash` as recent. */
export async function svmBlockhashValidAt(url: string, blockhash: string): Promise<boolean> {
  const r = await rpc<{ value: boolean }>(url, 'isBlockhashValid', [blockhash, { commitment: 'processed' }]);
  return r.value === true;
}

export async function svmBlockhashAt(url: string): Promise<string> {
  const r = await rpc<{ value: { blockhash: string } }>(url, 'getLatestBlockhash', [{ commitment: 'confirmed' }]);
  return r.value.blockhash;
}

/** Broadcast a signed transaction; answers its id. Preflight runs, so a doomed one is refused here. */
export async function svmSendAt(url: string, signed: Uint8Array): Promise<string> {
  return rpc<string>(url, 'sendTransaction', [base64.encode(signed), { encoding: 'base64', preflightCommitment: 'confirmed' }]);
}
