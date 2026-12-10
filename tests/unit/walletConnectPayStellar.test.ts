/**
 * WalletConnect Pay from the Stellar account (`src/lib/walletConnectPay.ts`, intent `wc-pay` in
 * `src/lib/txGuard.ts`): the account offered, the action routed, the bound read from the way to pay
 * the person chose, and the envelope held to the guard. The envelope is built in the shape a real
 * mainnet payment recorded (2026-12-09): ONE `payment` of 0.01 USDC to the gateway's transit
 * account, fee 100, no memo, a window of under ten minutes. Each refusal is a way a gateway answer
 * could otherwise spend more, or elsewhere, than the screen said.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { WC_PAY_STELLAR_CHAINS, WC_PAY_STELLAR_METHOD } from '@/constants/walletConnectPay';
import type { NetConfig } from '@/lib/stellar';
import { payAccounts, payRoutes, payStellarBound, reviewStellarPay, type WcPayAction } from '@/lib/walletConnectPay';

const CFG: NetConfig = { id: 'mainnet', label: 'Mainnet', horizon: 'https://horizon.stellar.org', passphrase: Networks.PUBLIC };
const CHAIN = WC_PAY_STELLAR_CHAINS.mainnet;

const ME = Keypair.random().publicKey();
const ACCOUNT = `${CHAIN}:${ME}`;
const TRANSIT = Keypair.random().publicKey();
const ATTACKER = Keypair.random().publicKey();
const CIRCLE = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
const USDC = new Asset('USDC', CIRCLE);

/** The way to pay as the gateway lists it: 0.01 USDC on Stellar. */
const OPTION_AMOUNT = {
  unit: `caip19/${CHAIN}/asset:USDC-${CIRCLE}`,
  value: '100000',
  display: { assetSymbol: 'USDC', assetName: 'USD Coin', decimals: 7, networkName: 'Stellar' },
};
const BOUND = { amount: '0.01', asset: { code: 'USDC', issuer: CIRCLE } };

type Op = ReturnType<typeof Operation.payment>;
const pay = (o: { destination?: string; amount?: string; asset?: Asset; source?: string } = {}): Op =>
  Operation.payment({ destination: o.destination ?? TRANSIT, asset: o.asset ?? USDC, amount: o.amount ?? '0.01', ...(o.source ? { source: o.source } : {}) });

function envelope(ops: Op[], source = ME, timeout = 512, fee = '100'): string {
  const b = new TransactionBuilder(new Account(source, '264899649943371824'), { fee, networkPassphrase: CFG.passphrase });
  for (const op of ops) b.addOperation(op);
  return b.setTimeout(timeout).build().toXDR();
}

const action = (params: unknown, method: string = WC_PAY_STELLAR_METHOD, chainId: string = CHAIN): WcPayAction => ({
  walletRpc: { chainId, method, params: JSON.stringify(params) },
});

test('the Stellar account is offered on the mode’s own Stellar network, and only a real account', () => {
  assert.ok(payAccounts('mainnet', null, null, ME).includes(`stellar:pubnet:${ME}`));
  assert.deepEqual(payAccounts('testnet', null, null, ME), [`stellar:testnet:${ME}`]);
  assert.deepEqual(payAccounts('mainnet', null, null, 'GNOTANACCOUNT'), []);
  assert.deepEqual(payAccounts('mainnet', null, null, null), []);
});

test('a stellar_signXDR action is routed with its envelope, as the gateway sends it', () => {
  const xdr = envelope([pay()]);
  const offered = payAccounts('mainnet', null, null, ME);
  const [r] = payRoutes([action([{ account: ACCOUNT, chain: CHAIN, xdr }])], ACCOUNT, offered, 'mainnet');
  assert.deepEqual(r, { ok: true, family: 'stellar', method: WC_PAY_STELLAR_METHOD, xdr });
  // `{ xdr }` alone means the same.
  assert.equal(payRoutes([action({ xdr })], ACCOUNT, offered, 'mainnet')[0]?.ok, true);
});

test('a Stellar action for another account, another chain or another method is refused', () => {
  const xdr = envelope([pay()]);
  const offered = payAccounts('mainnet', null, null, ME);
  const key = (a: WcPayAction, env: 'mainnet' | 'testnet' = 'mainnet') => {
    const r = payRoutes([a], ACCOUNT, offered, env)[0];
    return r && !r.ok ? r.key : null;
  };
  assert.equal(key(action([{ account: `${CHAIN}:${ATTACKER}`, chain: CHAIN, xdr }])), 'wc.pay.err.account');
  assert.equal(key(action([{ account: ACCOUNT, chain: 'stellar:testnet', xdr }])), 'wc.pay.err.chain');
  assert.equal(key(action([{ xdr }], 'stellar_signAndSubmitXDR')), 'wc.pay.err.method');
  assert.equal(key(action([{ xdr }], WC_PAY_STELLAR_METHOD, 'stellar:testnet')), 'wc.pay.err.chain');
  assert.equal(key(action([{ account: ACCOUNT }])), 'wc.pay.err.actions');
  assert.equal(key(action([{ xdr: 1 }])), 'wc.pay.err.actions');
  // The option's account must be one the wallet offered.
  const other = payRoutes([action([{ xdr }])], `${CHAIN}:${ATTACKER}`, offered, 'mainnet')[0];
  assert.deepEqual(other, { ok: false, key: 'wc.pay.err.account' });
  // A testnet wallet never routes a mainnet Stellar action.
  assert.equal(payRoutes([action([{ xdr }])], ACCOUNT, [ACCOUNT], 'testnet')[0]?.ok, false);
});

test('the bound is the chosen way’s amount in its asset, on its own chain; anything unread is no bound', () => {
  assert.deepEqual(payStellarBound(OPTION_AMOUNT, CHAIN), BOUND);
  assert.deepEqual(payStellarBound({ unit: `caip19/${CHAIN}/slip44:148`, value: '25000000', display: { decimals: 7 } }, CHAIN), {
    amount: '2.5',
    asset: { code: 'XLM', issuer: null },
  });
  assert.equal(payStellarBound(OPTION_AMOUNT, 'stellar:testnet'), null);
  assert.equal(payStellarBound({ ...OPTION_AMOUNT, unit: `caip19/${CHAIN}/asset:USDC` }, CHAIN), null);
  assert.equal(payStellarBound({ ...OPTION_AMOUNT, unit: `caip19/${CHAIN}/asset:USDC-GNOTANISSUER` }, CHAIN), null);
  assert.equal(payStellarBound({ ...OPTION_AMOUNT, value: '-1' }, CHAIN), null);
  assert.equal(payStellarBound({ ...OPTION_AMOUNT, display: { ...OPTION_AMOUNT.display, decimals: 'x' } }, CHAIN), null);
  assert.equal(payStellarBound(null, CHAIN), null);
});

test('the recorded shape passes the guard and shows what it pays', () => {
  const r = reviewStellarPay(CFG, envelope([pay()]), ME, BOUND);
  assert.equal(r.refusal, null);
  assert.equal(r.reason, null);
  assert.equal(r.tx?.operations.length, 1);
  assert.equal(r.tx?.operations[0]?.destination, TRANSIT);
  assert.equal(r.tx?.networkLabel, 'Mainnet');
});

test('more than the chosen amount, another asset or an impostor issuer is refused', () => {
  const refused = (xdr: string) => reviewStellarPay(CFG, xdr, ME, BOUND).refusal;
  assert.equal(refused(envelope([pay({ amount: '0.02' })])), 'wc.pay.err.stellar');
  assert.equal(refused(envelope([pay({ amount: '0.006' }), pay({ amount: '0.006' })])), 'wc.pay.err.stellar');
  assert.equal(refused(envelope([pay({ asset: Asset.native() })])), 'wc.pay.err.stellar');
  assert.equal(refused(envelope([pay({ asset: new Asset('USDC', ATTACKER) })])), 'wc.pay.err.stellar');
  const r = reviewStellarPay(CFG, envelope([pay({ amount: '5' })]), ME, BOUND);
  assert.ok(r.reason && r.reason.length > 0, 'the guard says why');
});

test('a second destination, another source or anything but a payment is refused', () => {
  const refused = (xdr: string) => reviewStellarPay(CFG, xdr, ME, BOUND).refusal;
  assert.equal(refused(envelope([pay({ amount: '0.005' }), pay({ amount: '0.005', destination: ATTACKER })])), 'wc.pay.err.stellar');
  assert.equal(refused(envelope([pay()], ATTACKER)), 'wc.pay.err.stellar');
  assert.equal(refused(envelope([pay({ source: ATTACKER })])), 'wc.pay.err.stellar');
  const path = Operation.pathPaymentStrictSend({ sendAsset: USDC, sendAmount: '0.01', destination: TRANSIT, destAsset: Asset.native(), destMin: '0.0000001' });
  assert.equal(refused(envelope([path as unknown as Op])), 'wc.pay.err.stellar');
  const takeover = Operation.setOptions({ signer: { ed25519PublicKey: ATTACKER, weight: 255 } });
  assert.equal(refused(envelope([pay(), takeover as unknown as Op])), 'wc.pay.err.stellar');
  assert.equal(refused(envelope([Operation.accountMerge({ destination: TRANSIT }) as unknown as Op])), 'wc.pay.err.stellar');
});

test('a window too long, a fee too high or an envelope that does not decode is refused', () => {
  const refused = (xdr: string) => reviewStellarPay(CFG, xdr, ME, BOUND).refusal;
  assert.equal(refused(envelope([pay()], ME, 0)), 'wc.pay.err.stellar');
  assert.equal(refused(envelope([pay()], ME, 24 * 3600)), 'wc.pay.err.stellar');
  assert.equal(refused(envelope([pay()], ME, 512, '100000000')), 'wc.pay.err.stellar');
  assert.equal(refused('not an envelope'), 'wc.pay.err.stellar');
});

test('no account or no bound is a refusal, never a signature without one', () => {
  const xdr = envelope([pay()]);
  assert.equal(reviewStellarPay(CFG, xdr, null, BOUND).refusal, 'wc.pay.err.account');
  assert.equal(reviewStellarPay(CFG, xdr, ME, null).refusal, 'wc.pay.err.amount');
});
