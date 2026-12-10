/**
 * WalletConnect Pay's rules (`src/lib/walletConnectPay.ts`): which text is a payment link, which
 * accounts the wallet offers, and which of the gateway's actions are routed to a signature. Each
 * refusal here is a way a link or a gateway answer could otherwise reach a key.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WC_PAY_FORM_DONE, WC_PAY_FORM_ERROR, WC_PAY_MAX_ACTIONS, WC_PAY_POLL_MAX_MS, WC_PAY_POLL_MIN_MS } from '@/constants/walletConnectPay';
import { WC_SOLANA_CHAINS } from '@/constants/walletConnectSolana';
import { evmDappChains } from '@/lib/evmDappChains';
import {
  isOfferedAccount,
  parsePayLink,
  payAccounts,
  payAmountDecimal,
  payExpiryMs,
  payFormMessage,
  payFormUrl,
  payPollDelay,
  payRoutes,
  type WcPayAction,
} from '@/lib/walletConnectPay';

const EVM = '0x1111111111111111111111111111111111111111';
const SOL = 'So1anaAccount1111111111111111111111111111111';

test('a payment link is an https link on the payment host, a wc: URI carrying one, or a bare id', () => {
  assert.equal(parsePayLink('https://pay.walletconnect.com/pay_123'), 'https://pay.walletconnect.com/pay_123');
  assert.equal(parsePayLink('  https://pay.walletconnect.com/?pid=pay_123 '), 'https://pay.walletconnect.com/?pid=pay_123');
  assert.equal(parsePayLink('https://eu.pay.walletconnect.com/pay_9'), 'https://eu.pay.walletconnect.com/pay_9');
  assert.equal(parsePayLink('wc:abc@2?pay=https%3A%2F%2Fpay.walletconnect.com%2F%3Fpid%3Dpay_123'), 'https://pay.walletconnect.com/?pid=pay_123');
  assert.equal(parsePayLink('pay_123'), 'pay_123');
});

test('anything else is not a payment', () => {
  for (const text of [
    '',
    'http://pay.walletconnect.com/pay_123', // not https
    'https://pay.walletconnect.com.evil.io/pay_123', // the host as a prefix
    'https://evilpay.walletconnect.com/pay_123', // not a subdomain
    'https://user@pay.walletconnect.com/pay_123', // credentials
    'https://pay.walletconnect.com:8443/pay_123', // a port
    'https://walletconnect.com/pay_123',
    'wc:abc@2?relay-protocol=irn&symKey=00', // a pairing, no payment
    'wc:abc@2?pay=https%3A%2F%2Fevil.io%2Fpay_1', // a payment elsewhere
    'pay_', // no id
    'pay_12 3',
    `https://pay.walletconnect.com/${'a'.repeat(3000)}`,
  ]) {
    assert.equal(parsePayLink(text), null, text);
  }
});

test('the wallet offers its 0x account on the networks a site sees, and its Solana account', () => {
  const accounts = payAccounts('mainnet', EVM, SOL);
  const evm = evmDappChains('mainnet').map((c) => `eip155:${c.chainId}:${EVM}`);
  assert.deepEqual(accounts, [...evm, `${WC_SOLANA_CHAINS.mainnet[0]}:${SOL}`]);
  assert.ok(accounts.includes(`eip155:8453:${EVM}`));
  assert.deepEqual(payAccounts('mainnet', null, null), []);
  // Test mode offers the test networks: the gateway finds no way to pay there.
  assert.ok(!payAccounts('testnet', EVM, null).includes(`eip155:8453:${EVM}`));
});

test('an offered account matches in any case for EVM, exactly for Solana', () => {
  const offered = payAccounts('mainnet', EVM, SOL);
  assert.ok(isOfferedAccount(`eip155:8453:${EVM.toUpperCase().replace('0X', '0x')}`, offered));
  assert.ok(!isOfferedAccount(`eip155:8453:0x2222222222222222222222222222222222222222`, offered));
  assert.ok(!isOfferedAccount(`${WC_SOLANA_CHAINS.mainnet[0]}:${SOL.toLowerCase()}`, offered));
});

const evmAction = (method: string, params: unknown, chainId = 'eip155:8453'): WcPayAction => ({ walletRpc: { chainId, method, params: JSON.stringify(params) } });

test('actions on the option’s chain, with a method the wallet signs, are routed', () => {
  const offered = payAccounts('mainnet', EVM, SOL);
  const routes = payRoutes(
    [evmAction('eth_sendTransaction', [{ from: EVM, to: EVM, data: '0x' }]), evmAction('eth_signTypedData_v4', [EVM, '{}'])],
    `eip155:8453:${EVM}`,
    offered,
    'mainnet',
  );
  assert.deepEqual(
    routes.map((r) => (r.ok ? [r.family, r.ok && r.family === 'evm' ? r.chainId : null, r.method] : r.key)),
    [
      ['evm', 8453, 'eth_sendTransaction'],
      ['evm', 8453, 'eth_signTypedData_v4'],
    ],
  );
  const sol = payRoutes(
    [{ walletRpc: { chainId: WC_SOLANA_CHAINS.mainnet[0], method: 'solana_signTransaction', params: JSON.stringify({ transaction: 'AQID' }) } }],
    `${WC_SOLANA_CHAINS.mainnet[0]}:${SOL}`,
    offered,
    'mainnet',
  );
  assert.deepEqual(sol, [{ ok: true, family: 'solana', method: 'solana_signTransaction', params: { transaction: 'AQID' } }]);
  // A bare base64 string means the same transaction.
  const bare = payRoutes(
    [{ walletRpc: { chainId: WC_SOLANA_CHAINS.mainnet[0], method: 'solana_signTransaction', params: JSON.stringify('AQID') } }],
    `${WC_SOLANA_CHAINS.mainnet[0]}:${SOL}`,
    offered,
    'mainnet',
  );
  assert.deepEqual(bare[0], { ok: true, family: 'solana', method: 'solana_signTransaction', params: { transaction: 'AQID' } });
});

test('actions are refused: another chain, another account, a method the wallet does not sign, unparsable params, too many', () => {
  const offered = payAccounts('mainnet', EVM, SOL);
  const option = `eip155:8453:${EVM}`;
  const keyOf = (actions: WcPayAction[], account = option) => payRoutes(actions, account, offered, 'mainnet').find((r) => !r.ok);
  assert.deepEqual(keyOf([evmAction('personal_sign', ['0x00', EVM], 'eip155:1')]), { ok: false, key: 'wc.pay.err.chain' });
  assert.deepEqual(keyOf([evmAction('personal_sign', ['0x00', EVM])], 'eip155:8453:0x2222222222222222222222222222222222222222'), { ok: false, key: 'wc.pay.err.account' });
  assert.deepEqual(keyOf([evmAction('eth_sign', [EVM, '0x00'])]), { ok: false, key: 'wc.pay.err.method' });
  assert.deepEqual(keyOf([evmAction('wallet_sendCalls', [{}])]), { ok: false, key: 'wc.pay.err.method' });
  assert.deepEqual(keyOf([{ walletRpc: { chainId: 'eip155:8453', method: 'personal_sign', params: '{not json' } }]), { ok: false, key: 'wc.pay.err.actions' });
  assert.deepEqual(keyOf([]), { ok: false, key: 'wc.pay.err.actions' });
  assert.deepEqual(
    keyOf(Array.from({ length: WC_PAY_MAX_ACTIONS + 1 }, () => evmAction('personal_sign', ['0x00', EVM]))),
    { ok: false, key: 'wc.pay.err.actions' },
  );
  // A Solana option may not carry anything but a transaction to sign (never sign-and-send, never a message).
  const solOption = `${WC_SOLANA_CHAINS.mainnet[0]}:${SOL}`;
  for (const method of ['solana_signAndSendTransaction', 'solana_signMessage']) {
    assert.deepEqual(keyOf([{ walletRpc: { chainId: WC_SOLANA_CHAINS.mainnet[0], method, params: '{}' } }], solOption), { ok: false, key: 'wc.pay.err.method' });
  }
  // A test network's Solana chain is not mainnet's.
  assert.deepEqual(
    keyOf([{ walletRpc: { chainId: WC_SOLANA_CHAINS.testnet[0], method: 'solana_signTransaction', params: '{}' } }], solOption),
    { ok: false, key: 'wc.pay.err.chain' },
  );
});

test('amounts, expiry, polling and the form', () => {
  assert.equal(payAmountDecimal('1500000', 6), '1.5');
  assert.equal(payAmountDecimal('1000000', 6), '1');
  assert.equal(payAmountDecimal('5', 6), '0.000005');
  assert.equal(payAmountDecimal('42', 0), '42');
  assert.equal(payAmountDecimal('-1', 6), null);
  assert.equal(payAmountDecimal('1.5', 6), null);
  assert.equal(payAmountDecimal('1', 99), null);
  assert.equal(payExpiryMs(1_765_000_000), 1_765_000_000_000);
  assert.equal(payExpiryMs(undefined), null);
  assert.equal(payPollDelay(undefined), WC_PAY_POLL_MIN_MS);
  assert.equal(payPollDelay(10), WC_PAY_POLL_MIN_MS);
  assert.equal(payPollDelay(3_000), 3_000);
  assert.equal(payPollDelay(600_000), WC_PAY_POLL_MAX_MS);
  assert.equal(payFormUrl('https://pay.walletconnect.com/ic?x=1', 'dark'), 'https://pay.walletconnect.com/ic?x=1&theme=dark');
  assert.equal(payFormUrl('javascript:alert(1)', 'dark'), null);
  assert.equal(payFormUrl('http://pay.walletconnect.com/ic', 'light'), null);
  assert.equal(payFormMessage(JSON.stringify({ type: 'IC_COMPLETE', success: true }), WC_PAY_FORM_DONE, WC_PAY_FORM_ERROR), 'done');
  assert.equal(payFormMessage({ type: 'IC_ERROR', error: 'x' }, WC_PAY_FORM_DONE, WC_PAY_FORM_ERROR), 'error');
  assert.equal(payFormMessage('IC_COMPLETE', WC_PAY_FORM_DONE, WC_PAY_FORM_ERROR), null);
  assert.equal(payFormMessage({ type: 'other' }, WC_PAY_FORM_DONE, WC_PAY_FORM_ERROR), null);
});
