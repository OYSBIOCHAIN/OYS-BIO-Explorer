// The relay of private withdrawals pays the gas itself. The receiver may be a contract that burns gas on purpose, so one withdrawal
// has a ceiling, the same with and without the signer (maxGasPerTx of privacy-relayer).
//   node --test test/privacy-relay-gas.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { concat, bytesToHex, keccak256, parseTransaction, encodeEventTopics, encodeAbiParameters, decodeFunctionData, encodeFunctionResult } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { ENTRYPOINT_ABI, POOL_ABI, relayData } from '../web/src/lib/privacy-core.js';

const require = createRequire(import.meta.url);
const { createPrivacy } = require('../lib/privacy.js');
const ENTRY = '0x' + '11'.repeat(20), POOL = '0x' + '22'.repeat(20), RECEIVER = '0x' + '33'.repeat(20);
const CAP = 2_000_000n;
const httpError = (status, message) => Object.assign(new Error(message), { status });

function keystore(dir) { // a throwaway key
  const key = generatePrivateKey(), salt = crypto.randomBytes(32), iv = crypto.randomBytes(16);
  const dk = crypto.pbkdf2Sync(Buffer.from('pw'), salt, 1000, 32, 'sha256');
  const c = crypto.createCipheriv('aes-128-ctr', dk.subarray(0, 16), iv);
  const ct = Buffer.concat([c.update(Buffer.from(key.slice(2), 'hex')), c.final()]);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'UTC--test'), JSON.stringify({ version: 3, crypto: { cipher: 'aes-128-ctr', ciphertext: ct.toString('hex'), cipherparams: { iv: iv.toString('hex') }, kdf: 'pbkdf2', kdfparams: { c: 1000, dklen: 32, prf: 'hmac-sha256', salt: salt.toString('hex') }, mac: keccak256(concat([bytesToHex(dk.subarray(16, 32)), bytesToHex(ct)])).slice(2) } }));
  fs.writeFileSync(path.join(dir, 'password.txt'), 'pw');
  return privateKeyToAccount(key).address;
}

// a Testnet pool with one approved list and a relay that asks no fee; estimate = what the node says the withdrawal takes
function world() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oys-relay-gas-'));
  const relayer = keystore(path.join(dir, 'keys', 'privacy-relayer'));
  const w = { sent: [], estimate: 0n, n: 0 };
  const rpc = async (m, p = []) => {
    if (m === 'eth_blockNumber') return '0x64';
    if (m === 'eth_getLogs') return [{ address: ENTRY, blockNumber: '0x5', blockHash: '0x' + '05'.repeat(32), logIndex: '0x0', transactionHash: '0x' + '06'.repeat(32), topics: encodeEventTopics({ abi: ENTRYPOINT_ABI, eventName: 'RootUpdated' }), data: encodeAbiParameters([{ type: 'uint256' }, { type: 'string' }, { type: 'uint256' }], [9n, 'bafk', 1n]) }];
    if (m === 'eth_getBalance') return '0x' + (10n ** 20n).toString(16);
    if (m === 'eth_gasPrice') return '0x3b9aca00';
    if (m === 'eth_getTransactionCount') return '0x' + w.sent.length.toString(16);
    if (m === 'eth_estimateGas') return '0x' + w.estimate.toString(16);
    if (m === 'eth_sendRawTransaction') { w.sent.push(parseTransaction(p[0])); return '0x' + String(w.sent.length).padStart(64, 'a'); }
    if (m === 'eth_getTransactionReceipt') return { status: '0x1', blockNumber: '0x65', gasUsed: '0x5208' };
    if (m === 'eth_call') {
      const abi = p[0].to.toLowerCase() === ENTRY ? ENTRYPOINT_ABI : POOL_ABI;
      const { functionName } = decodeFunctionData({ abi, data: p[0].data });
      if (functionName === 'relay') { if (w.fail) throw w.fail; return '0x'; }
      const result = { SCOPE: 5n, dead: false, assetConfig: [POOL, 10n ** 18n, 500n, 0n] }[functionName];
      if (result !== undefined) return encodeFunctionResult({ abi, functionName, result });
    }
    throw new Error('stand-in: ' + m);
  };
  const p = createPrivacy({
    NETWORK: 'testnet', network: { name: 'testnet', symbol: 'OYS', chainId: 69798, testnet: true }, ROOT: dir, DATA_DIR: path.join(dir, 'data'), rpc,
    systemContracts: () => ({ privacy: { entrypoint: ENTRY, pool: POOL, deployBlock: 1 } }), envFor: (n) => ({ PRIVACY_KEY_DIR: path.join(dir, 'keys') })[n] || '', httpError,
    rateLimit: () => {}, readJson: async (r) => r.body, clientIp: () => '127.0.0.1', log: () => {},
  });
  assert.equal(p.relayer, relayer, 'a relayer with its own key, no signer');
  w.relay = (estimate) => {
    w.estimate = estimate;
    const signals = [1n, BigInt(++w.n), 5n * 10n ** 18n, 1n, 1n, 9n, 1n, 1n].map(String);
    return p.apiRelay({ body: { scope: '5', withdrawal: { processooor: ENTRY, data: relayData({ recipient: RECEIVER, feeRecipient: relayer, relayFeeBPS: 0 }) }, proof: { pA: ['1', '2'], pB: [['1', '2'], ['3', '4']], pC: ['1', '2'], pubSignals: signals } } });
  };
  w.metrics = p.metrics;
  w.done = () => fs.rmSync(dir, { recursive: true, force: true });
  return w;
}

test('a withdrawal to a receiver that burns gas is refused before anything is signed; a usual one goes', async () => {
  const w = world();
  try {
    await assert.rejects(w.relay(9_000_000n), (e) => e.status === 400 && /more gas than the relayer spends/.test(e.message));
    await assert.rejects(w.relay(1_538_463n), (e) => e.status === 400, 'just above, with the margin of 30%');
    assert.equal(w.sent.length, 0);
    assert.equal((await w.relay(900_000n)).ok, true);
    assert.equal((await w.relay(1_538_461n)).ok, true);
    assert.deepEqual(w.sent.map((t) => t.gas), [1_170_000n, 1_999_999n]);
    assert.ok(w.sent.every((t) => t.gas <= CAP));
  } finally { w.done(); }
});

test('a node that does not answer is not called a refusal of the pool', async () => {
  const w = world();
  try {
    w.fail = new Error('the node did not answer');
    await assert.rejects(w.relay(900_000n), (e) => e.status === 503 && /nothing was sent/.test(e.message));
    w.fail = Object.assign(new Error('execution reverted'), { code: 3, data: '0x' });
    await assert.rejects(w.relay(900_000n), (e) => e.status === 400 && /The pool refused/.test(e.message));
    assert.equal(w.sent.length, 0);
  } finally { w.done(); }
});

test('the ceiling is the number the signer has for the same key', (t) => {
  const file = new URL('../../signer/signer.example.json', import.meta.url);
  if (!fs.existsSync(file)) return t.skip('the signer is not in this copy');
  const find = (o) => (o && typeof o === 'object' ? o['privacy-relayer'] || Object.values(o).map(find).find(Boolean) : null);
  assert.equal(BigInt(find(JSON.parse(fs.readFileSync(file, 'utf8'))).maxGasPerTx), CAP);
  assert.match(fs.readFileSync(new URL('../lib/privacy.js', import.meta.url), 'utf8'), /RELAY_MAX_GAS = 2_000_000n;/);
});
