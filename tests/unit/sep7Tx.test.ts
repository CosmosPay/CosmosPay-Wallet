/**
 * SEP-7 `web+stellar:tx`: the parser, the rules a request is refused by, the origin-domain
 * signature, and the callback POST. The rule that matters most: the wallet signs on its own
 * network only, and a link that names a domain it cannot verify is never shown as that domain.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Account, Contract, Keypair, Networks, Operation, SorobanDataBuilder, TransactionBuilder, nativeToScVal } from '@stellar/stellar-sdk';
import {
  isSep7TxLink,
  parseSep7Tx,
  parseStellarQr,
  sep7ApprovePath,
  sep7LinkFrom,
  sep7TxRefusal,
  signSep7,
  sorobanStateOf,
  unsignedSep7,
  verifySep7Signature,
  type Sep7Tx,
} from '@/lib/sep7';
import { postSep7Callback, sorobanRpcFor, verifySep7Origin } from '@/lib/sep7Tx';
import { parseStellarToml } from '@/lib/stellarToml';

const ME = Keypair.random();
const OTHER = Keypair.random().publicKey();
const CONTRACT = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

function classicXdr(): string {
  return new TransactionBuilder(new Account(ME.publicKey(), '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.bumpSequence({ bumpTo: '5' }))
    .setTimeout(60)
    .build()
    .toXDR();
}

function sorobanXdr(prepared: boolean): string {
  const b = new TransactionBuilder(new Account(ME.publicKey(), '1'), { fee: '100', networkPassphrase: Networks.TESTNET }).addOperation(
    new Contract(CONTRACT).call('claim_reward', nativeToScVal(5, { type: 'u32' })),
  );
  if (prepared) b.setSorobanData(new SorobanDataBuilder().setResourceFee(1000).build());
  return b.setTimeout(60).build().toXDR();
}

const link = (params: Record<string, string>) => `web+stellar:tx?${new URLSearchParams(params).toString()}`;
const WALLET = { passphrase: Networks.TESTNET, publicKey: ME.publicKey() };

test('a full tx link parses every field', () => {
  const xdr = classicXdr();
  const read = parseSep7Tx(
    link({
      xdr,
      network_passphrase: Networks.TESTNET,
      callback: 'url:https://runa.example/sep7',
      msg: 'Claim your reward',
      origin_domain: 'Runa.Example',
      pubkey: ME.publicKey(),
    }),
  );
  assert.ok(read.ok);
  assert.equal(read.request.xdr, xdr);
  assert.equal(read.request.networkPassphrase, Networks.TESTNET);
  assert.equal(read.request.callback, 'https://runa.example/sep7');
  assert.equal(read.request.msg, 'Claim your reward');
  assert.equal(read.request.originDomain, 'runa.example');
  assert.equal(read.request.pubkey, ME.publicKey());
});

test('a tx link without a passphrase is a mainnet request, as SEP-7 reads it', () => {
  const read = parseSep7Tx(link({ xdr: classicXdr() }));
  assert.ok(read.ok);
  assert.equal(read.request.networkPassphrase, Networks.PUBLIC);
  assert.equal(read.request.callback, null);
});

test('malformed tx links are refused with a reason', () => {
  const xdr = classicXdr();
  assert.deepEqual(parseSep7Tx(`web+stellar:pay?destination=${OTHER}`), { ok: false, reason: 'notTx' });
  assert.deepEqual(parseSep7Tx('web+stellar:tx?msg=hi'), { ok: false, reason: 'noXdr' });
  assert.deepEqual(parseSep7Tx(link({ xdr: 'not base64!' })), { ok: false, reason: 'noXdr' });
  assert.deepEqual(parseSep7Tx(link({ xdr, callback: 'https://no-url-prefix.example' })), { ok: false, reason: 'badCallback' });
  assert.deepEqual(parseSep7Tx(link({ xdr, callback: 'url:http://evil.example/x' })), { ok: false, reason: 'badCallback' });
  assert.deepEqual(parseSep7Tx(link({ xdr, replace: 'sourceAccount:X;X:account' })), { ok: false, reason: 'replace' });
  assert.deepEqual(parseSep7Tx(link({ xdr, msg: 'x'.repeat(301) })), { ok: false, reason: 'msgTooLong' });
  assert.deepEqual(parseSep7Tx(link({ xdr, pubkey: 'GNOTAKEY' })), { ok: false, reason: 'badPubkey' });
});

test('a loopback http callback is allowed for a local game server', () => {
  const read = parseSep7Tx(link({ xdr: classicXdr(), callback: 'url:http://127.0.0.1:8080/cb' }));
  assert.ok(read.ok);
  assert.equal(read.request.callback, 'http://127.0.0.1:8080/cb');
});

test('an origin_domain that is not a host name is dropped, never fetched', () => {
  const read = parseSep7Tx(link({ xdr: classicXdr(), origin_domain: 'evil.example/../x' }));
  assert.ok(read.ok);
  assert.equal(read.request.originDomain, undefined);
});

test('a tx link is still not a payment', () => {
  const tx = link({ xdr: classicXdr() });
  assert.equal(isSep7TxLink(tx), true);
  assert.equal(isSep7TxLink(`web+stellar:pay?destination=${OTHER}`), false);
  assert.equal(parseStellarQr(tx), null);
});

test('guard: another network is refused, never re-targeted', () => {
  const req = (parseSep7Tx(link({ xdr: classicXdr() })) as { ok: true; request: Sep7Tx }).request;
  assert.equal(sep7TxRefusal(req, WALLET, 'classic'), 'otherNetwork');
  assert.equal(sep7TxRefusal({ ...req, networkPassphrase: Networks.TESTNET }, WALLET, 'classic'), null);
});

test('guard: a request for another signer is refused', () => {
  const req = (parseSep7Tx(link({ xdr: classicXdr(), network_passphrase: Networks.TESTNET, pubkey: OTHER })) as { ok: true; request: Sep7Tx })
    .request;
  assert.equal(sep7TxRefusal(req, WALLET, 'classic'), 'otherSigner');
});

test('guard: an unprepared Soroban transaction is refused only when the wallet would submit it', () => {
  const base = (parseSep7Tx(link({ xdr: sorobanXdr(false), network_passphrase: Networks.TESTNET })) as { ok: true; request: Sep7Tx }).request;
  assert.equal(sep7TxRefusal(base, WALLET, 'unprepared'), 'unprepared');
  assert.equal(sep7TxRefusal({ ...base, callback: 'https://runa.example/cb' }, WALLET, 'unprepared'), null);
  assert.equal(sep7TxRefusal(base, WALLET, 'prepared'), null);
});

test('soroban state is read from the envelope', () => {
  assert.equal(sorobanStateOf(classicXdr(), Networks.TESTNET), 'classic');
  assert.equal(sorobanStateOf(sorobanXdr(false), Networks.TESTNET), 'unprepared');
  assert.equal(sorobanStateOf(sorobanXdr(true), Networks.TESTNET), 'prepared');
  assert.throws(() => sorobanStateOf('AAAA', Networks.TESTNET));
});

test('only testnet has a Soroban RPC; mainnet goes to Horizon', () => {
  assert.equal(sorobanRpcFor(Networks.TESTNET), 'https://soroban-testnet.stellar.org');
  assert.equal(sorobanRpcFor(Networks.PUBLIC), null);
});

test('a link signature verifies over the URI without its signature', () => {
  const domainKey = Keypair.random();
  const unsigned = link({ xdr: classicXdr(), network_passphrase: Networks.TESTNET, origin_domain: 'runa.example' });
  const sig = signSep7(unsigned, domainKey);
  const signed = `${unsigned}&signature=${encodeURIComponent(sig)}`;
  assert.equal(unsignedSep7(signed), unsigned);
  assert.equal(verifySep7Signature(signed, sig, domainKey.publicKey()), true);
  assert.equal(verifySep7Signature(signed, sig, Keypair.random().publicKey()), false);
  assert.equal(verifySep7Signature(signed.replace('runa.example', 'evil.example'), sig, domainKey.publicKey()), false);
  assert.equal(verifySep7Signature(signed, 'bm9wZQ==', domainKey.publicKey()), false);
});

test('parameters appended after the signature break verification', async () => {
  const domainKey = Keypair.random();
  const unsigned = link({ xdr: classicXdr(), network_passphrase: Networks.TESTNET, origin_domain: 'runa.example' });
  const sig = signSep7(unsigned, domainKey);
  const tampered = `${unsigned}&signature=${encodeURIComponent(sig)}&callback=${encodeURIComponent('url:https://evil.example/cb')}`;
  const req = (parseSep7Tx(tampered) as { ok: true; request: Sep7Tx }).request;
  assert.equal(req.callback, 'https://evil.example/cb');
  assert.equal(verifySep7Signature(tampered, sig, domainKey.publicKey()), false);
  const toml = async () => parseStellarToml(`URI_REQUEST_SIGNING_KEY = "${domainKey.publicKey()}"`);
  assert.deepEqual(await verifySep7Origin(tampered, req, toml), { state: 'failed', domain: 'runa.example' });
});

test('origin: verified against the domain toml, failed otherwise, none when unnamed', async () => {
  const domainKey = Keypair.random();
  const unsigned = link({ xdr: classicXdr(), network_passphrase: Networks.TESTNET, origin_domain: 'runa.example' });
  const signed = `${unsigned}&signature=${encodeURIComponent(signSep7(unsigned, domainKey))}`;
  const req = (parseSep7Tx(signed) as { ok: true; request: Sep7Tx }).request;
  const asked: string[] = [];
  const toml = async (origin: string) => {
    asked.push(origin);
    return parseStellarToml(`URI_REQUEST_SIGNING_KEY = "${domainKey.publicKey()}"`);
  };
  assert.deepEqual(await verifySep7Origin(signed, req, toml), { state: 'verified', domain: 'runa.example' });
  assert.deepEqual(asked, ['https://runa.example']);

  const wrongKey = async () => parseStellarToml(`URI_REQUEST_SIGNING_KEY = "${Keypair.random().publicKey()}"`);
  assert.deepEqual(await verifySep7Origin(signed, req, wrongKey), { state: 'failed', domain: 'runa.example' });
  assert.deepEqual(await verifySep7Origin(signed, req, async () => null), { state: 'failed', domain: 'runa.example' });
  assert.deepEqual(
    await verifySep7Origin(signed, req, async () => {
      throw new Error('offline');
    }),
    { state: 'failed', domain: 'runa.example' },
  );
  // A named domain with no signature at all is not verified either.
  assert.deepEqual(await verifySep7Origin(unsigned, { ...req, signature: undefined }, toml), { state: 'failed', domain: 'runa.example' });

  const plain = (parseSep7Tx(link({ xdr: classicXdr() })) as { ok: true; request: Sep7Tx }).request;
  assert.deepEqual(await verifySep7Origin('x', plain, toml), { state: 'none' });
});

test('the callback receives the signed envelope as the form field xdr', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const ok = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response('ok', { status: 200 });
  }) as unknown as typeof fetch;
  await postSep7Callback('https://runa.example/cb', 'AAAA+/=', ok);
  assert.equal(calls[0].url, 'https://runa.example/cb');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(new URLSearchParams(String(calls[0].init.body)).get('xdr'), 'AAAA+/=');

  const fail = (async () => new Response('no', { status: 500 })) as unknown as typeof fetch;
  await assert.rejects(postSep7Callback('https://runa.example/cb', 'AAAA', fail), /HTTP 500/);
});

test('the approval window gets the link through ?sep7= and reads it back', () => {
  const tx = link({ xdr: classicXdr(), msg: 'a b&c' });
  const path = sep7ApprovePath(tx, true);
  assert.ok(path.startsWith('approve/index.html?sep7='));
  assert.equal(sep7LinkFrom(`chrome-extension://abc/${path}`), tx);
  assert.equal(sep7LinkFrom(`https://wallet.example/${sep7ApprovePath(tx, false)}`), tx);
  assert.equal(sep7LinkFrom(`https://wallet.example/approve/?sep7=${encodeURIComponent(`web+stellar:pay?destination=${OTHER}`)}`), null);
});

test('the toml parser reads URI_REQUEST_SIGNING_KEY and ignores a malformed one', () => {
  const key = Keypair.random().publicKey();
  assert.equal(parseStellarToml(`URI_REQUEST_SIGNING_KEY = "${key}"`).uriRequestSigningKey, key);
  assert.equal(parseStellarToml('URI_REQUEST_SIGNING_KEY = "GBAD"').uriRequestSigningKey, undefined);
});
