// Multisig: a new Safe is made only with the Safe contracts of the registry, and a node that does
// not answer for a moment does not make a Safe disappear from the list of its owner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { FUNDS, safeMismatch } from '../web/src/lib/pins.js';
import { SAFE_ABI } from '../web/src/lib/multisig-core.js';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite');
const { decodeFunctionData, encodeFunctionResult } = require('viem');
const { createMultisig } = require('../lib/multisig.js');
const lc = (s) => String(s).toLowerCase();
const reg = (net) => JSON.parse(fs.readFileSync(new URL(`../../chain/${net}/contracts.json`, import.meta.url), 'utf8'));

test('the pinned Safe contracts equal the registry of each network, and any other is refused', () => {
  for (const net of ['mainnet', 'testnet']) {
    const r = reg(net), id = Number(r.chainId), c = r.contracts;
    assert.equal(FUNDS[id].safeFactory, lc(c.SafeProxyFactory.address), `${net} factory`);
    assert.equal(FUNDS[id].safeSingleton, lc(c.SafeL2.address), `${net} Safe`);
    assert.equal(FUNDS[id].safeHandler, lc(c.CompatibilityFallbackHandler.address), `${net} handler`);
    assert.equal(safeMismatch(id, c), null);
    for (const k of ['SafeProxyFactory', 'SafeL2', 'CompatibilityFallbackHandler']) {
      assert.match(safeMismatch(id, { ...c, [k]: { address: '0x' + '12'.repeat(20) } }), /than this page knows\. Nothing was sent/, k);
      assert.match(safeMismatch(id, { ...c, [k]: undefined }), /Nothing was sent/, k);
    }
    assert.match(safeMismatch(1, c), /does not know/);
    assert.match(safeMismatch(id, null), /Nothing was sent/);
  }
});

test('the page checks them before it foretells an address and before it asks the wallet', () => {
  const s = fs.readFileSync(new URL('../web/src/pages/MultiSig.vue', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const make = s.slice(s.indexOf('async function createSafe()')).split('\n}\n')[0];
  assert.ok(make.indexOf('safeMismatch(') > 0 && make.indexOf('safeMismatch(') < make.indexOf('sendTransaction('));
  assert.match(s, /if \(!safeMismatch\(\(await network\(\)\)\.chainId, c\.value\)\) proxyCode\.value = await read\(/);
  for (const m of s.matchAll(/await sendTransaction\(.*/g)) assert.match(m[0], /expect: who\b/);
});

const OWNER = '0x' + '41'.repeat(20), SAFE = '0x' + '77'.repeat(20), SINGLETON = '0x' + '11'.repeat(20), FACTORY = '0x' + '22'.repeat(20);
function make(ch) {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE tokens (address TEXT PRIMARY KEY, name TEXT, symbol TEXT, decimals INTEGER, kind TEXT, first_block INTEGER);
           CREATE TABLE token_balances (token TEXT, holder TEXT, bal TEXT NOT NULL, rank_key TEXT, PRIMARY KEY (token, holder));`);
  const rpc = async (m, p) => {
    if (m === 'eth_blockNumber') return '0x3e8';
    if (m === 'eth_getLogs') return [];
    if (ch.down) throw new Error('node down');
    ch.reads++;
    if (m === 'eth_getStorageAt') return '0x' + '0'.repeat(24) + ch.singleton.slice(2);
    if (m === 'eth_getCode') return '0x60';
    if (m === 'eth_call') {
      const { functionName } = decodeFunctionData({ abi: SAFE_ABI, data: p[0].data });
      return encodeFunctionResult({ abi: SAFE_ABI, functionName, result: { getOwners: ch.owners, getThreshold: 1n }[functionName] });
    }
    throw new Error('stand-in: ' + m);
  };
  return createMultisig({
    db, rpc, network: { name: 'T', chainId: 1, symbol: 'OYS' }, httpError: (status, message) => Object.assign(new Error(message), { status }), rateLimit: () => {}, readJson: async (r) => r.body, log: () => {},
    systemContracts: () => ({ contracts: { SafeL2: { address: SINGLETON }, SafeProxyFactory: { address: FACTORY, block: 0 }, CompatibilityFallbackHandler: { address: '0x' + '33'.repeat(20) } }, genesisSafes: [{ address: SAFE }] }),
  });
}

test('a node that does not answer for a moment does not take a Safe out of the list for half a minute', async (t) => {
  const real = Date.now;
  let at = real();
  Date.now = () => at;
  t.after(() => { Date.now = real; });
  const ch = { down: false, singleton: SINGLETON, owners: [OWNER], reads: 0 };
  const M = make(ch);
  const list = async () => (await M.apiSafes(new URLSearchParams({ owner: OWNER }))).safes.map((s) => s.address);
  assert.deepEqual(await list(), [SAFE]);
  at += 31000;
  ch.down = true;
  assert.deepEqual(await list(), [SAFE], 'the last known owners stay');
  ch.down = false;
  ch.owners = ['0x' + '42'.repeat(20)];
  at += 6000;
  assert.deepEqual(await list(), [], 'and are read again a few seconds later');
  // a proxy of other code is remembered as "not a Safe" and not read again at once
  ch.singleton = '0x' + '99'.repeat(20);
  at += 31000;
  assert.deepEqual(await list(), []);
  const n = ch.reads;
  at += 6000;
  assert.deepEqual(await list(), []);
  assert.equal(ch.reads, n);
});

test('a withdrawal from the fee vault is named for the owners who sign it, and only for the real vault', async () => {
  const { actions, describeAction, scheduleTx, decodeTimelockTx, saltOf } = await import('../web/src/lib/governance-core.js');
  const to = '0x000000000000000000000000000000000000dEaD';
  for (const [net, id] of [['mainnet', 69797], ['testnet', 69798]]) {
    const vault = FUNDS[id].feeVault;
    assert.equal(vault, lc(reg(net).contracts.OysBioFeeVault.address), net);
    const a = actions.vaultWithdraw({ vault, to, amount: '10.5' });
    assert.equal(a.value, 0n);
    assert.equal(describeAction(a).text, `Withdraw 10.5 OYS from the fee vault to ${to}`);
    const timelock = '0x20577897632DE626241F02151f685e9ff420F5Ee';
    const q = scheduleTx({ timelock, action: a, salt: saltOf('fees') });
    assert.equal(describeAction(decodeTimelockTx(q, timelock).action).text, `Withdraw 10.5 OYS from the fee vault to ${to}`);
    assert.match(describeAction({ ...a, target: '0x' + '12'.repeat(20) }).text, /^Contract call to/);
  }
  assert.throws(() => actions.vaultWithdraw({ vault: FUNDS[69797].feeVault, to: '0x12', amount: '1' }), /address/);
});

test('modules, a guard and a foreign fallback handler of a Safe are named, also when they came with its creation', { skip: !fs.existsSync(new URL('../../contracts/vendor/safe-1.4.1/SafeProxy.json', import.meta.url)) }, async () => {
  const { keccak256, toHex } = require('viem');
  const pad = (a) => '0x' + '0'.repeat(24) + a.slice(2), A = (x) => '0x' + x.repeat(20), ONE = '0x' + '0'.repeat(39) + '1', NIL = '0x' + '0'.repeat(40);
  const slot = (m) => keccak256('0x' + m.slice(2).padStart(64, '0') + '1'.padStart(64, '0'));
  const GUARD = keccak256(toHex('guard_manager.guard.address')), HANDLER = keccak256(toHex('fallback_manager.handler.address'));
  const code = require('../../contracts/vendor/safe-1.4.1/SafeProxy.json').deployedBytecode, proxy = code.object || code;
  const state = async (storage) => {
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE tokens (address TEXT PRIMARY KEY, name TEXT, symbol TEXT, decimals INTEGER, kind TEXT, first_block INTEGER);
             CREATE TABLE token_balances (token TEXT, holder TEXT, bal TEXT NOT NULL, rank_key TEXT, PRIMARY KEY (token, holder));`);
    const rpc = async (m, [a, b] = []) => {
      if (m === 'eth_getCode') return proxy;
      if (m === 'eth_getBalance') return '0x0';
      if (m === 'eth_blockNumber') return '0x10';
      if (m === 'eth_getLogs') return [];
      if (m === 'eth_getStorageAt') return pad(b === '0x0' ? SINGLETON : storage[b] || NIL);
      const { functionName } = decodeFunctionData({ abi: SAFE_ABI, data: a.data });
      return encodeFunctionResult({ abi: SAFE_ABI, functionName, result: { getOwners: [OWNER], getThreshold: 1n, nonce: 0n, VERSION: '1.4.1' }[functionName] });
    };
    const M = createMultisig({ db, rpc, network: { name: 'T', chainId: 1, symbol: 'OYS' }, httpError: (status, message) => Object.assign(new Error(message), { status }), rateLimit: () => {}, readJson: async (r) => r.body, log: () => {},
      systemContracts: () => ({ contracts: { SafeL2: { address: SINGLETON }, SafeProxyFactory: { address: FACTORY, block: 0 }, CompatibilityFallbackHandler: { address: A('33') } }, genesisSafes: [] }) });
    return (await M.apiSafe(SAFE)).extras;
  };
  assert.deepEqual(await state({ [slot(ONE)]: ONE, [HANDLER]: A('33') }), [], 'a Safe made on our page');
  assert.deepEqual(await state({ [slot(ONE)]: A('aa'), [slot(A('aa'))]: A('bb'), [slot(A('bb'))]: ONE, [GUARD]: A('cc'), [HANDLER]: A('dd') }),
    [{ kind: 'module', address: A('aa') }, { kind: 'module', address: A('bb') }, { kind: 'guard', address: A('cc') }, { kind: 'handler', address: A('dd') }]);
  assert.equal((await state({ [slot(ONE)]: A('aa'), [slot(A('aa'))]: A('aa') })).length, 1, 'a ring does not run for ever');
});
