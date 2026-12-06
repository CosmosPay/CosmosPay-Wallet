/**
 * Cosmos Explorer (src/constants/explorer.ts) is where the wallet links addresses and transactions
 * on every network it covers, main and test: the network registry, the test networks, Solana and
 * Monad's own paths and Stellar's. The registries write its URL as a literal (they load without the
 * `@/` alias), so this keeps those copies equal to the constant and every link on a network id the
 * explorer has.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COSMOS_EXPLORER_NETWORKS, COSMOS_EXPLORER_URL } from '@/constants/explorer';
import { NETWORKS, type NetworkId } from '@/constants/networks';
import { TESTNETS } from '@/constants/testnets';
import {
  CHAIN_EXPLORER_ADDRESS,
  CHAIN_EXPLORER_TX,
  CHAIN_TESTNET_EXPLORER_ADDRESS,
  CHAIN_TESTNET_EXPLORER_TX,
} from '@/constants/chains';
import { BUILTIN_NETWORKS, explorerAccountUrl, explorerTxUrl, type NetConfig } from '@/lib/stellar';

const ADDRESS = '0x1111111111111111111111111111111111111111';
const HASH = '0xabc';

/** The wallet's networks and their id on Cosmos Explorer, on the main and the test network. */
const COVERED: Partial<Record<NetworkId, [main: string, test: string | null]>> = {
  stellar: ['stellar', null],
  solana: ['solana', null],
  monad: ['monad', null],
  eth: ['ethereum', 'ethereum-sepolia'],
  base: ['base', 'base-sepolia'],
  arb: ['arbitrum', 'arbitrum-sepolia'],
  op: ['optimism', 'optimism-sepolia'],
  bsc: ['bnb', 'bnb-testnet'],
  pol: ['polygon', 'polygon-amoy'],
  avax: ['avalanche', 'avalanche-fuji'],
  gnosis: ['gnosis', 'gnosis-chiado'],
  bera: ['berachain', 'berachain-bepolia'],
  scroll: ['scroll', null],
  xlayer: ['xlayer', 'xlayer-testnet'],
  abs: ['abstract', 'abstract-testnet'],
  plasma: ['plasma', 'plasma-testnet'],
  hood: ['robinhood', 'robinhood-testnet'],
};

const linksOf = (net: string) => ({
  explorerAddress: `${COSMOS_EXPLORER_URL}/${net}/account/{address}`,
  explorerTx: `${COSMOS_EXPLORER_URL}/${net}/tx/{tx}`,
});

test('every id the wallet links to is one Cosmos Explorer has', () => {
  for (const [main, testnet] of Object.values(COVERED)) {
    assert.ok((COSMOS_EXPLORER_NETWORKS as readonly string[]).includes(main!), main);
    if (testnet) assert.ok((COSMOS_EXPLORER_NETWORKS as readonly string[]).includes(testnet), testnet);
  }
});

test('the main networks Cosmos Explorer covers link there, and only those', () => {
  for (const [id, def] of Object.entries(NETWORKS) as [NetworkId, (typeof NETWORKS)[NetworkId]][]) {
    const covered = COVERED[id];
    if (covered) {
      assert.deepEqual({ explorerAddress: def.explorerAddress, explorerTx: def.explorerTx }, linksOf(covered[0]), id);
    } else {
      assert.ok(!def.explorerAddress?.startsWith(COSMOS_EXPLORER_URL), id);
      assert.ok(!def.explorerTx?.startsWith(COSMOS_EXPLORER_URL), id);
    }
  }
});

test('the EVM test networks link to their own network on Cosmos Explorer', () => {
  for (const [id, def] of Object.entries(TESTNETS) as [NetworkId, NonNullable<(typeof TESTNETS)[NetworkId]>][]) {
    const testnet = COVERED[id]?.[1];
    if (testnet) {
      assert.deepEqual({ explorerAddress: def.explorerAddress, explorerTx: def.explorerTx }, linksOf(testnet), id);
    } else {
      assert.ok(!def.explorerAddress?.startsWith(COSMOS_EXPLORER_URL), id);
    }
  }
});

test('Solana and Monad link to Cosmos Explorer on mainnet, devnet and testnet', () => {
  assert.equal(CHAIN_EXPLORER_ADDRESS.solana('So1'), `${COSMOS_EXPLORER_URL}/solana/account/So1`);
  assert.equal(CHAIN_EXPLORER_TX.solana('sig'), `${COSMOS_EXPLORER_URL}/solana/tx/sig`);
  assert.equal(CHAIN_TESTNET_EXPLORER_ADDRESS.solana('So1'), `${COSMOS_EXPLORER_URL}/solana-devnet/account/So1`);
  assert.equal(CHAIN_TESTNET_EXPLORER_TX.solana('sig'), `${COSMOS_EXPLORER_URL}/solana-devnet/tx/sig`);
  assert.equal(CHAIN_EXPLORER_ADDRESS.monad(ADDRESS), `${COSMOS_EXPLORER_URL}/monad/account/${ADDRESS}`);
  assert.equal(CHAIN_EXPLORER_TX.monad(HASH), `${COSMOS_EXPLORER_URL}/monad/tx/${HASH}`);
  assert.equal(CHAIN_TESTNET_EXPLORER_ADDRESS.monad(ADDRESS), `${COSMOS_EXPLORER_URL}/monad-testnet/account/${ADDRESS}`);
  assert.equal(CHAIN_TESTNET_EXPLORER_TX.monad(HASH), `${COSMOS_EXPLORER_URL}/monad-testnet/tx/${HASH}`);
});

test("Stellar's built-in networks link to Cosmos Explorer, a custom one nowhere", () => {
  const [testnet, mainnet] = ['testnet', 'public'].map((id) => BUILTIN_NETWORKS.find((n) => n.id === id)!);
  const G = 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7';
  assert.equal(explorerAccountUrl(mainnet, G), `${COSMOS_EXPLORER_URL}/stellar/account/${G}`);
  assert.equal(explorerTxUrl(mainnet, 'ab12'), `${COSMOS_EXPLORER_URL}/stellar/tx/ab12`);
  assert.equal(explorerAccountUrl(testnet, G), `${COSMOS_EXPLORER_URL}/stellar-testnet/account/${G}`);
  assert.equal(explorerTxUrl(testnet, 'ab12'), `${COSMOS_EXPLORER_URL}/stellar-testnet/tx/ab12`);
  const custom: NetConfig = { id: 'mine', label: 'Mine', horizon: 'https://horizon.example', passphrase: 'x', custom: true };
  assert.equal(explorerAccountUrl(custom, G), '');
  assert.equal(explorerTxUrl(custom, 'ab12'), '');
});
