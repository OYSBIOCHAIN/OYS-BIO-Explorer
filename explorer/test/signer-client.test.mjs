// OYS-71 / OYS-100 / OYS-112: with SIGNER_SOCKET set, the faucet, the privacy relayer and postman and the mining
// relayer take their address from oysbio-keysigner and never open a key file; without it nothing changes. A fake
// signer on a unix socket stands in for the real one (signer/test has the real one end to end).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { keccak256, concat, bytesToHex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

const require = createRequire(import.meta.url);
const { remoteAccount } = require('../lib/signer-client.js');
const { createFaucet } = require('../lib/faucet.js');
const { createPrivacy } = require('../lib/privacy.js');
const { createMining } = require('../lib/mining.js');
const { DatabaseSync } = require('node:sqlite');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sgc-'));
function keystore(dir) {
  const key = generatePrivateKey();
  const salt = crypto.randomBytes(32);
  const iv = crypto.randomBytes(16);
  const dk = crypto.pbkdf2Sync(Buffer.from('pw'), salt, 1000, 32, 'sha256');
  const c = crypto.createCipheriv('aes-128-ctr', dk.subarray(0, 16), iv);
  const ct = Buffer.concat([c.update(Buffer.from(key.slice(2), 'hex')), c.final()]);
  const mac = keccak256(concat([bytesToHex(dk.subarray(16, 32)), bytesToHex(ct)])).slice(2);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'UTC--test'), JSON.stringify({ version: 3, crypto: {
    cipher: 'aes-128-ctr', ciphertext: ct.toString('hex'), cipherparams: { iv: iv.toString('hex') },
    kdf: 'pbkdf2', kdfparams: { c: 1000, dklen: 32, prf: 'hmac-sha256', salt: salt.toString('hex') }, mac,
  } }));
  fs.writeFileSync(path.join(dir, 'password.txt'), 'pw');
  return privateKeyToAccount(key).address;
}

// the old key folders, filled with keys that must stay unopened
const ROOT = tmp();
for (const r of ['faucet', 'privacy-relayer', 'privacy-postman', 'mining-relayer']) keystore(path.join(ROOT, 'keys', 'testnet', r));

const run = tmp();
const SOCK = path.join(run, 'signer.sock');
const ADDR = {
  faucet: privateKeyToAccount(generatePrivateKey()).address,
  'privacy-relayer': privateKeyToAccount(generatePrivateKey()).address,
  'privacy-postman': privateKeyToAccount(generatePrivateKey()).address,
  'mining-relayer': privateKeyToAccount(generatePrivateKey()).address,
};
fs.writeFileSync(path.join(run, 'addresses.json'), JSON.stringify({ roles: Object.fromEntries(Object.entries(ADDR).map(([k, a]) => [k, { address: a, chainId: 69798 }])) }));
const seen = [];
const fake = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
  seen.push({ url: req.url, body });
  res.writeHead(body && body.to === '0x000000000000000000000000000000000000dead' ? 502 : 200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body && body.to === '0x000000000000000000000000000000000000dead' ? { error: 'execution reverted', code: 'rpc', data: '0x12345678' } : { hash: '0x' + 'ab'.repeat(32), nonce: 0 }));
});
await new Promise((ok) => fake.listen(SOCK, ok));
after(() => new Promise((ok) => fake.close(() => ok())));

const network = { name: 'testnet', testnet: true, chainId: 69798, symbol: 'tOYS', blockPeriodSeconds: 3 };
const httpError = (status, message) => Object.assign(new Error(message), { status });
const common = (env, logs = []) => ({
  NETWORK: 'testnet', network, ROOT, DATA_DIR: tmp(), db: new DatabaseSync(':memory:'), rpc: async (m) => { throw new Error(`no node (${m})`); },
  systemContracts: () => null, envFor: (k) => env[k] || '', httpError, rateLimit: () => {}, readJson: async (r) => r.body, clientIp: () => '127.0.0.1', log: (m) => logs.push(m),
});

// records every path the fs calls touch while fn runs
function watchFs(fn) {
  const opened = [];
  const names = ['readFileSync', 'readdirSync', 'openSync', 'statSync', 'existsSync'];
  const real = Object.fromEntries(names.map((k) => [k, fs[k]]));
  for (const k of names) fs[k] = function (p, ...a) { opened.push(String(p)); return real[k].call(this, p, ...a); };
  try { return { out: fn(), opened }; } finally { Object.assign(fs, real); }
}
const keysTouched = (opened) => opened.filter((p) => p.startsWith(path.join(ROOT, 'keys')));

test('SIGNER_SOCKET set: faucet, privacy relayer + postman and mining relayer use the signer addresses and open no key file', () => {
  const env = { SIGNER_SOCKET: SOCK };
  const { out, opened } = watchFs(() => ({
    faucet: createFaucet(common(env)),
    privacy: createPrivacy(common(env)),
    mining: createMining(common(env)),
  }));
  assert.equal(out.faucet.address, ADDR.faucet);
  assert.equal(out.privacy.relayer, ADDR['privacy-relayer']);
  assert.equal(out.privacy.postman, ADDR['privacy-postman']);
  assert.equal(out.mining.relayer, ADDR['mining-relayer']);
  assert.deepEqual(keysTouched(opened), []);
});

test('SIGNER_SOCKET not set: the modules open their keystores as before (behaviour unchanged)', () => {
  const { out, opened } = watchFs(() => ({ faucet: createFaucet(common({})), privacy: createPrivacy(common({})), mining: createMining(common({})) }));
  assert.match(out.faucet.address, /^0x[0-9a-fA-F]{40}$/);
  assert.notEqual(out.faucet.address, ADDR.faucet);
  assert.ok(out.privacy.relayer && out.privacy.postman && out.mining.relayer);
  assert.ok(keysTouched(opened).length > 0);
});

test('SIGNER_SOCKET set but the role is missing or on another chain: that feature is off, and still no key is opened', () => {
  const run2 = tmp();
  fs.writeFileSync(path.join(run2, 'addresses.json'), JSON.stringify({ roles: { faucet: { address: ADDR.faucet, chainId: 69797 } } }));
  const logs = [];
  const env = { SIGNER_SOCKET: path.join(run2, 'signer.sock') };
  const { out, opened } = watchFs(() => ({ faucet: createFaucet(common(env, logs)), privacy: createPrivacy(common(env, logs)), mining: createMining(common(env, logs)) }));
  assert.equal(out.faucet.address, undefined);
  assert.equal(out.faucet.apiInfo().available, false);
  assert.equal(out.privacy.relayer, null);
  assert.equal(out.mining.relayer, null);
  assert.deepEqual(keysTouched(opened), []);
  assert.ok(logs.some((l) => /signs for chain 69797/.test(l)));
  // no addresses file at all
  const env3 = { SIGNER_SOCKET: path.join(tmp(), 'signer.sock') };
  const r3 = watchFs(() => createMining(common(env3)));
  assert.equal(r3.out.relayer, null);
  assert.deepEqual(keysTouched(r3.opened), []);
});

test('the client: sends role, from, chain id, to, value (wei string) and data; a node error keeps its revert data', async () => {
  const acc = remoteAccount({ envFor: (k) => ({ SIGNER_SOCKET: SOCK })[k], NETWORK: 'testnet', role: 'faucet', chainId: 69798 });
  assert.equal(acc.remote, true);
  const hash = await acc.send({ to: '0x00000000000000000000000000000000000beef1', value: 10n ** 17n });
  assert.equal(hash, '0x' + 'ab'.repeat(32));
  const last = seen.at(-1);
  assert.equal(last.url, '/v1/role/faucet/send');
  assert.deepEqual(last.body, { from: ADDR.faucet, chainId: 69798, to: '0x00000000000000000000000000000000000beef1', value: '100000000000000000', data: '0x' });
  await assert.rejects(acc.send({ to: '0x000000000000000000000000000000000000dead', data: '0x40c10f19' }), (e) => e.signer === 'rpc' && e.data === '0x12345678' && e.signerStatus === 502);
  assert.equal(remoteAccount({ envFor: () => '', NETWORK: 'testnet', role: 'faucet', chainId: 69798 }), undefined);
});

test('mainnet: the faucet and privacy stay off even with SIGNER_SOCKET (and mining stays closed without MINING=on)', () => {
  const env = { SIGNER_SOCKET: SOCK };
  const main = { ...network, name: 'mainnet', testnet: false, chainId: 69797 };
  const c = (e) => ({ ...common(e), NETWORK: 'mainnet', network: main });
  const { out, opened } = watchFs(() => ({ faucet: createFaucet(c(env)), privacy: createPrivacy(c(env)), mining: createMining(c(env)) }));
  assert.equal(out.faucet.address, undefined);
  assert.equal(out.privacy.relayer, null);
  assert.equal(out.mining.relayer, null);
  assert.deepEqual(keysTouched(opened), []);
});
