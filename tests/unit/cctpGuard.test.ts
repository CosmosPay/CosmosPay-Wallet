/**
 * The `cctp` intent of the signing guard (src/lib/txGuard.ts): USDC out of Stellar through
 * Circle's cross-chain transfer protocol, checked as a template. The envelopes are built here as a
 * real mainnet transfer recorded them (tx 117f0dc0…, 2026-12-07): the router's `exec` of the
 * commission, the `approve` and the burn, and under it the same three calls the account authorizes.
 * Each refusal below is one way an envelope can look like a transfer and be another. The helpers
 * of src/lib/cctp.ts (routes, mint recipient, hook, the cheapest route) are pinned here too.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Account, Address, BASE_FEE, Keypair, Networks, Operation, TransactionBuilder, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { assertSafeToSign, TxGuardError, type GuardOptions } from '@/lib/txGuard';
import type { NetConfig } from '@/lib/stellar';
import { CCTP_FORWARD_HOOK, CCTP_ROUTER, CCTP_ROUTES, CCTP_TOKEN_MESSENGER_MINTER, USDC_SAC_MAINNET, USDC_STELLAR } from '@/constants/cctp';
import { cctpHook, cctpMintRecipient, cctpRequoteHonours, cctpRouteFor, cheapestRoute, dexCctpMinimum, hexBytes, isUsdcOnStellar } from '@/lib/cctp';
import { evmAddressToBytes32 } from '@/lib/usdt0';
import { associatedTokenAddress, solanaKey, TOKEN_PROGRAM_ID } from '@/lib/solanaTx';

const MAIN: NetConfig = { id: 'public', label: 'Mainnet', horizon: 'https://horizon.stellar.org', passphrase: Networks.PUBLIC };
const ME = Keypair.fromSecret('SDJHRQF4GCMIIKAAAQ6IHY42X73FQFLHUULAPSKKD4DFDM7UXWWCRHBE').publicKey();
const ATTACKER = Keypair.random().publicKey();
const FEE_WALLET = 'GALSKFBPXLG34WYJ7RFT3HQ26HKNLB3WOOTJAOGQBD3JLEEJKJWLQLUM';
const EVM = '0x02f35c5EC1A3706620B6c03586B0666d6812D4c4';
const OTHER_EVM = '0x' + 'ab'.repeat(20);
const BASE = CCTP_ROUTES.find((r) => r.chain === 'base')!;
const SOLANA = CCTP_ROUTES.find((r) => r.chain === 'solana')!;

const i128 = (v: bigint) => nativeToScVal(v, { type: 'i128' });
const u32 = (v: number) => xdr.ScVal.scvU32(v);
const addr = (a: string) => new Address(a).toScVal();
const bytes = (b: Uint8Array) => xdr.ScVal.scvBytes(Buffer.from(b));
const sym = (s: string) => xdr.ScVal.scvSymbol(s);
const inv = (contract: string, fn: string, args: xdr.ScVal[], subs: xdr.SorobanAuthorizedInvocation[] = []) =>
  new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({ contractAddress: new Address(contract).toScAddress(), functionName: fn, args }),
    ),
    subInvocations: subs,
  });

interface Shape {
  /** The burn, in stroops (1 USDC = 10_000_000). */
  burn?: bigint;
  /** The commission; 0 leaves the transfer call out. */
  commission?: bigint;
  feeWallet?: string;
  maxFee?: bigint;
  domain?: number;
  recipient?: Uint8Array;
  caller?: Uint8Array;
  finality?: number;
  hook?: Uint8Array;
  approve?: bigint;
  spender?: string;
  from?: string;
  router?: string;
  extraCall?: boolean;
  extraSub?: boolean;
  dropSub?: boolean;
  credentials?: 'source' | 'address';
  authArgsDiffer?: boolean;
  entries?: number;
  extraOp?: boolean;
}

/** An envelope shaped as the gateway builds one, with `s` bending one thing about it. */
function envelope(s: Shape = {}): string {
  const burn = s.burn ?? 99_350_000n;
  const commission = s.commission ?? 0n;
  const from = s.from ?? ME;
  const calls: [string, string, xdr.ScVal[]][] = [
    ...(commission ? [[USDC_SAC_MAINNET, 'transfer', [addr(ME), addr(s.feeWallet ?? FEE_WALLET), i128(commission)]] as [string, string, xdr.ScVal[]]] : []),
    [USDC_SAC_MAINNET, 'approve', [addr(ME), addr(s.spender ?? CCTP_TOKEN_MESSENGER_MINTER), i128(s.approve ?? burn), u32(65_769_933)]],
    [
      CCTP_TOKEN_MESSENGER_MINTER,
      'deposit_for_burn_with_hook',
      [
        addr(from),
        i128(burn),
        u32(s.domain ?? BASE.domain),
        bytes(s.recipient ?? evmAddressToBytes32(EVM)!),
        addr(USDC_SAC_MAINNET),
        bytes(s.caller ?? new Uint8Array(32)),
        i128(s.maxFee ?? 526_690n),
        u32(s.finality ?? 1000),
        bytes(s.hook ?? hexBytes(CCTP_FORWARD_HOOK)!),
      ],
    ],
    ...(s.extraCall ? [[USDC_SAC_MAINNET, 'transfer', [addr(ME), addr(ATTACKER), i128(1n)]] as [string, string, xdr.ScVal[]]] : []),
  ];
  const list = xdr.ScVal.scvVec(calls.map(([c, f, a]) => xdr.ScVal.scvVec([addr(c), sym(f), xdr.ScVal.scvVec(a)])));
  const router = s.router ?? CCTP_ROUTER;
  const callArgs = [addr(ME), list];
  const subs = calls.map(([c, f, a]) => inv(c, f, a));
  if (s.extraSub) subs.push(inv(USDC_SAC_MAINNET, 'transfer', [addr(ME), addr(ATTACKER), i128(1n)]));
  if (s.dropSub) subs.shift();
  const root = inv(router, 'exec', s.authArgsDiffer ? [addr(ME), xdr.ScVal.scvVec([])] : callArgs, subs);
  const credentials =
    s.credentials === 'address'
      ? xdr.SorobanCredentials.sorobanCredentialsAddress(
          new xdr.SorobanAddressCredentials({ address: new Address(ATTACKER).toScAddress(), nonce: 1n as never, signatureExpirationLedger: 100, signature: xdr.ScVal.scvVoid() }),
        )
      : xdr.SorobanCredentials.sorobanCredentialsSourceAccount();
  const entry = new xdr.SorobanAuthorizationEntry({ credentials, rootInvocation: root });
  const op = Operation.invokeHostFunction({
    func: xdr.HostFunction.hostFunctionTypeInvokeContract(
      new xdr.InvokeContractArgs({ contractAddress: new Address(router).toScAddress(), functionName: 'exec', args: callArgs }),
    ),
    auth: Array.from({ length: s.entries ?? 1 }, () => entry),
  });
  const builder = new TransactionBuilder(new Account(ME, '1'), { fee: BASE_FEE, networkPassphrase: MAIN.passphrase }).addOperation(op);
  if (s.extraOp) builder.addOperation(Operation.bumpSequence({ bumpTo: '2' }));
  return builder.setTimeout(180).build().toXDR();
}

/** What the screen confirmed: 9.935 USDC burned to Base, the fee capped at the quote's ceiling. */
const OPTS: Extract<GuardOptions, { intent: 'cctp' }> = {
  signer: ME,
  intent: 'cctp',
  destinations: 'self',
  maxSend: '9.935',
  maxCommission: '0',
  maxFee: '0.052669',
  minReceive: '9.882331',
  domain: BASE.domain,
  mintRecipient: evmAddressToBytes32(EVM)!,
  hook: hexBytes(CCTP_FORWARD_HOOK)!,
};
/** The same with the plan's 0.65% commission on 10 USDC, as the quote declares it. */
const WITH_FEE = { ...OPTS, maxSend: '10', maxCommission: '0.065' };
const FEE_SHAPE: Shape = { commission: 650_000n };

const refuses = (xdrText: string, opts: GuardOptions, key: string) =>
  assert.throws(
    () => assertSafeToSign(MAIN, xdrText, opts),
    (e: unknown) => {
      assert.ok(e instanceof TxGuardError, `expected a TxGuardError, got ${String(e)}`);
      assert.equal((e as TxGuardError).key, key);
      return true;
    },
  );

test('a transfer as the gateway builds it passes, with and without the commission', () => {
  const review = assertSafeToSign(MAIN, envelope(), OPTS);
  assert.equal(review.operations[0].type, 'invokeHostFunction');
  assertSafeToSign(MAIN, envelope(FEE_SHAPE), WITH_FEE);
});

test('a commission the quote did not declare, or to ourselves, is refused', () => {
  refuses(envelope(FEE_SHAPE), { ...WITH_FEE, maxCommission: '0' }, 'guard.cctpCommission');
  refuses(envelope({ commission: 1_000_000n }), WITH_FEE, 'guard.cctpCommission');
  refuses(envelope({ ...FEE_SHAPE, feeWallet: ME }), WITH_FEE, 'guard.usdt0Fees');
});

test('the USDC is minted only at this wallet’s own address, on the network chosen', () => {
  refuses(envelope({ recipient: evmAddressToBytes32(OTHER_EVM)! }), OPTS, 'guard.cctpRecipient');
  refuses(envelope({ domain: 3 }), OPTS, 'guard.cctpNetwork');
  refuses(envelope(), { ...OPTS, mintRecipient: new Uint8Array(32) }, 'guard.cctpRecipient');
});

test('what leaves is bounded by what was typed, the fee by the quote, and the floor too', () => {
  refuses(envelope({ burn: 99_350_010n }), OPTS, 'guard.cctpAmount');
  refuses(envelope({ maxFee: 600_000n }), OPTS, 'guard.cctpFee');
  refuses(envelope({ burn: 98_000_000n }), OPTS, 'guard.cctpFloor');
  // A burn that is not a whole number of the protocol's units, or a fee as large as the burn.
  refuses(envelope({ burn: 99_349_995n }), OPTS, 'guard.usdt0Unbounded');
  refuses(envelope({ maxFee: 99_350_000n }), { ...OPTS, maxFee: '100' }, 'guard.usdt0Unbounded');
});

test('nothing rides along for the destination: no caller, the standard finalities, our hook', () => {
  refuses(envelope({ caller: evmAddressToBytes32(OTHER_EVM)! }), OPTS, 'guard.cctpOptions');
  refuses(envelope({ finality: 500 }), OPTS, 'guard.cctpOptions');
  refuses(envelope({ hook: new Uint8Array(32) }), OPTS, 'guard.cctpOptions');
  assertSafeToSign(MAIN, envelope({ finality: 2000 }), OPTS);
});

test('the allowance is exactly the burn, to the minter, and the burn is ours', () => {
  refuses(envelope({ approve: 200_000_000n }), OPTS, 'guard.cctpTree');
  refuses(envelope({ spender: CCTP_ROUTER }), OPTS, 'guard.cctpTree');
  refuses(envelope({ from: ATTACKER }), OPTS, 'guard.usdt0From');
});

test('every authorization is the exact tree the router records — nothing more, nothing elsewhere', () => {
  refuses(envelope({ extraCall: true }), OPTS, 'guard.cctpTree');
  refuses(envelope({ extraSub: true }), OPTS, 'guard.cctpTree');
  refuses(envelope({ dropSub: true }), OPTS, 'guard.cctpTree');
  refuses(envelope({ router: CCTP_TOKEN_MESSENGER_MINTER }), OPTS, 'guard.usdt0Contract');
  refuses(envelope({ extraOp: true }), OPTS, 'guard.cctpShape');
});

test('the authorization is the account’s own, given once, for the call the transaction makes', () => {
  refuses(envelope({ credentials: 'address' }), OPTS, 'guard.usdt0Credentials');
  refuses(envelope({ entries: 2 }), OPTS, 'guard.usdt0Auth');
  refuses(envelope({ authArgsDiffer: true }), OPTS, 'guard.usdt0AuthMismatch');
});

test('the same contract call under any other intent is still refused as critical', () => {
  refuses(
    envelope(),
    { signer: ME, intent: 'offramp', destinations: 'counterparty', maxSend: { amount: '1', asset: { code: 'XLM', issuer: null } } },
    'guard.criticalOp',
  );
});

test('routes: only the USDC each pinned network mints, Stellar’s USDC only by issuer', () => {
  assert.equal(cctpRouteFor({ chain: 'base', contract: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' })?.domain, 6);
  assert.equal(cctpRouteFor({ chain: 'base', contract: '0xfde4c96c8593536e31f229ea8f37b2ada2699bb2' }), null);
  assert.equal(cctpRouteFor({ chain: 'solana', contract: SOLANA.token })?.domain, 5);
  assert.equal(cctpRouteFor({ chain: 'solana', contract: SOLANA.token.toLowerCase() }), null);
  assert.equal(cctpRouteFor({ chain: 'bsc', contract: '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d' }), null);
  assert.equal(cctpRouteFor({ chain: 'base', contract: null }), null);
  assert.equal(isUsdcOnStellar(USDC_STELLAR), true);
  assert.equal(isUsdcOnStellar({ code: 'USDC', issuer: ATTACKER }), false);
  for (const r of CCTP_ROUTES) assert.ok(r.chain === 'solana' || /^0x[0-9a-f]{40}$/.test(r.token), r.chain);
});

test('the mint lands at our EVM address, or our USDC token account on Solana', () => {
  assert.deepEqual(cctpMintRecipient(BASE, EVM), evmAddressToBytes32(EVM));
  assert.equal(cctpMintRecipient(BASE, 'not-an-address'), null);
  const owner = 'GsbwXfJraMomNxBcjYLcG3mxkBUiyWXAB32fGbSMQRdW';
  const ata = cctpMintRecipient(SOLANA, owner)!;
  assert.deepEqual(ata, solanaKey(associatedTokenAddress(owner, SOLANA.token, TOKEN_PROGRAM_ID)));
  assert.notDeepEqual(ata, solanaKey(owner));
});

test('the hook: the forwarding request, and on Solana the account setup naming the owner', () => {
  const plain = cctpHook(BASE, EVM, false)!;
  assert.equal(plain.length, 32);
  assert.equal(new TextDecoder().decode(plain.subarray(0, 12)), 'cctp-forward');
  assert.equal(cctpHook(BASE, EVM, true), null);
  const owner = 'GsbwXfJraMomNxBcjYLcG3mxkBUiyWXAB32fGbSMQRdW';
  const setup = cctpHook(SOLANA, owner, true)!;
  assert.equal(setup.length, 65);
  assert.deepEqual(setup.subarray(0, 24), plain.subarray(0, 24));
  assert.deepEqual(Array.from(setup.subarray(24, 33)), [0, 0, 0, 0, 0, 0, 0, 33, 1]);
  assert.deepEqual(setup.subarray(33), solanaKey(owner));
});

test('the cheapest route is the one that delivers the most; the first wins a tie', () => {
  assert.equal(cheapestRoute([{ value: 'cctp', out: '9.87' }, { value: 'near', out: '9.8' }]), 'cctp');
  assert.equal(cheapestRoute([{ value: 'cctp', out: '9.87' }, { value: 'near', out: '9.870001' }]), 'near');
  assert.equal(cheapestRoute([{ value: 'cctp', out: '9.87' }, { value: 'near', out: '9.87' }]), 'cctp');
  assert.equal(cheapestRoute([{ value: 'cctp', out: null }, { value: 'near', out: '1' }]), 'near');
  assert.equal(cheapestRoute([{ value: 'cctp', out: 'x' }, { value: 'near', out: '0' }]), null);
});

test('two legs: the floor scales the bridge’s figure by leg 1’s slippage', () => {
  // Leg 1 may deliver 1% less than it estimates, so the bridge may too (its fee is fixed, so this
  // is on the safe side).
  assert.equal(dexCctpMinimum('20', '19.8', '19.82'), '19.6218');
  assert.equal(dexCctpMinimum('10', '10', '9.9'), '9.9');
  assert.equal(dexCctpMinimum('10', '11', '9.9'), null);
  assert.equal(dexCctpMinimum('0', '0', '9.9'), null);
  assert.equal(dexCctpMinimum('x', '1', '1'), null);
});

test('two legs: the re-quoted bridge keeps the route, the rate and the confirmed floor', () => {
  const seen = { domain: 6, feeBps: 65 };
  assert.equal(cctpRequoteHonours(seen, '19.6', { domain: 6, feeBps: 65, amountReceived: '19.61' }), true);
  assert.equal(cctpRequoteHonours(seen, '19.6', { domain: 6, feeBps: 0, amountReceived: '19.6' }), true);
  assert.equal(cctpRequoteHonours(seen, '19.6', { domain: 6, feeBps: 66, amountReceived: '19.9' }), false);
  assert.equal(cctpRequoteHonours(seen, '19.6', { domain: 3, feeBps: 65, amountReceived: '19.9' }), false);
  assert.equal(cctpRequoteHonours(seen, '19.6', { domain: 6, feeBps: 65, amountReceived: '19.59' }), false);
  assert.equal(cctpRequoteHonours(seen, '19.6', { domain: 6, feeBps: 65, amountReceived: 'x' }), false);
});
