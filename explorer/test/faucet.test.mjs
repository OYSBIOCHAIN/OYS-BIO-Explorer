// The testnet faucet hands out the chain's test coin plus every test token in the registry (tUSD and the
// stand-ins tUSDC, tUSDT, tETH, tBNB, tSOL, tBTC), each at its own amount and decimals, with pictures in the
// info answer. Runs against a fake RPC; no chain needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite');
const { keccak256, concat, bytesToHex, decodeFunctionData, parseAbi, parseTransaction } = require('viem');
const { createFaucet, checkPow, powMessage, zeroBits } = require('../lib/faucet.js');

const KEY = '0x' + '11'.repeat(32);
function keystore(dir, password) {
  const salt = crypto.randomBytes(32);
  const iv = crypto.randomBytes(16);
  const dk = crypto.pbkdf2Sync(Buffer.from(password), salt, 1000, 32, 'sha256');
  const c = crypto.createCipheriv('aes-128-ctr', dk.subarray(0, 16), iv);
  const ct = Buffer.concat([c.update(Buffer.from(KEY.slice(2), 'hex')), c.final()]);
  const mac = keccak256(concat([bytesToHex(dk.subarray(16, 32)), bytesToHex(ct)])).slice(2);
  fs.writeFileSync(path.join(dir, 'UTC--test'), JSON.stringify({ version: 3, crypto: {
    cipher: 'aes-128-ctr', ciphertext: ct.toString('hex'), cipherparams: { iv: iv.toString('hex') },
    kdf: 'pbkdf2', kdfparams: { c: 1000, dklen: 32, prf: 'hmac-sha256', salt: salt.toString('hex') }, mac,
  } }));
  fs.writeFileSync(path.join(dir, 'password.txt'), password);
}

const REG = { testTokens: {
  TUSD: { address: '0x1a1c6343038afcc526ff5a187e2b31d1e967e313', symbol: 'tUSD', name: 'OysBio Test USD', decimals: 6 },
  TETH: { address: '0x2caf0915c0807c780fe3faacc7564248229bf1f1', symbol: 'tETH', name: 'OysBio Test ETH', decimals: 18, faucet: '1' },
  TBTC: { address: '0x560a8aefbc2b45baad50fb4d6f921b3bd7f98a68', symbol: 'tBTC', name: 'OysBio Test BTC', decimals: 8, faucet: '0.05' },
  BAD: { address: '0x00000000000000000000000000000000000000aa', symbol: 'x', decimals: 18, faucet: 'lots' },
} };
const LOGO = 'data:image/webp;base64,UklGRg==';

// a test that does not use db itself would let it be collected, and the statements of the faucet with it
const open = [];
function setup(env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'faucet-'));
  keystore(dir, 'pw');
  const db = new DatabaseSync(':memory:');
  open.push(db);
  const sent = [];
  let nonce = 0;
  const rpc = async (method, params) => {
    if (method === 'eth_getBalance') return params[0].toLowerCase() === '0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a' ? '0x' + (10n ** 21n).toString(16) : '0x0';
    if (method === 'eth_getTransactionCount') return '0x' + nonce.toString(16);
    if (method === 'eth_gasPrice') return '0x7';
    if (method === 'eth_estimateGas') return '0xc350';
    if (method === 'eth_sendRawTransaction') { nonce++; sent.push(parseTransaction(params[0])); return '0x' + String(nonce).padStart(64, '0'); }
    throw new Error('unexpected ' + method);
  };
  const httpError = (status, message) => Object.assign(new Error(message), { status });
  const faucet = createFaucet({
    NETWORK: 'testnet', network: { name: 'testnet', testnet: true, chainId: 69798, symbol: 'tOYS' }, ROOT: dir, DATA_DIR: dir,
    db, rpc, systemContracts: () => REG, httpError,
    envFor: (k) => ({ FAUCET_KEY_DIR: dir, ...env })[k], rateLimit: () => {}, readJson: async (req) => req.body, clientIp: (req) => req.ip,
    log: () => {}, logos: { get: async (a) => (a === REG.testTokens.TETH.address ? LOGO : null) },
  });
  return { faucet, sent, db };
}

test('info lists every test token with its amount, decimals and picture', async () => {
  const { faucet } = setup();
  assert.equal(faucet.address.toLowerCase(), '0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a');
  const info = await faucet.apiInfo();
  assert.equal(info.available, true);
  assert.deepEqual(info.tokens.map((t) => [t.symbol, t.amount, t.decimals]), [['tUSD', '1000', 6], ['tETH', '1', 18], ['tBTC', '0.05', 8]], 'a token without a valid faucet amount is left out');
  assert.equal(info.tokens.find((t) => t.symbol === 'tETH').logo, LOGO);
  assert.equal(info.token.symbol, 'tUSD', 'older clients still get tUSD');
});

test('one request sends the test coin and mints each token in its own decimals; a second request is refused', async () => {
  const { faucet, sent, db } = setup();
  const to = '0x00000000000000000000000000000000000b0b0b';
  const r = await faucet.apiDrip({ body: { address: to }, ip: '203.0.113.9' });
  assert.equal(r.tokens.length, 3);
  assert.equal(sent.length, 4, 'one coin transfer and three mints');
  assert.equal(sent[0].to.toLowerCase(), to);
  assert.equal(sent[0].value, 10n ** 17n);
  const MINT = parseAbi(['function mint(address to, uint256 amount)']);
  const minted = sent.slice(1).map((tx) => [tx.to.toLowerCase(), decodeFunctionData({ abi: MINT, data: tx.data }).args]);
  assert.deepEqual(minted.map(([a, [who, n]]) => [a, who.toLowerCase(), n]), [
    [REG.testTokens.TUSD.address, to, 1000n * 10n ** 6n],
    [REG.testTokens.TETH.address, to, 10n ** 18n],
    [REG.testTokens.TBTC.address, to, 5n * 10n ** 6n],
  ]);
  assert.deepEqual(sent.map((t) => t.nonce), [0, 1, 2, 3]);
  await assert.rejects(faucet.apiDrip({ body: { address: to }, ip: '198.51.100.7' }), /already received/);
  assert.equal(db.prepare('SELECT token_tx FROM faucet_drips').get().token_tx.split(',').length, 3);
});

// the optional proof of work (FAUCET_POW_BITS); off by default
function solve(chainId, address, ts, bits) {
  for (let n = 0; ; n++) {
    const h = crypto.createHash('sha256').update(powMessage(chainId, address, ts, n)).digest('hex');
    if (zeroBits(h) >= bits) return String(n);
  }
}

test('OYS-311: zeroBits counts leading zero bits of a hex hash', () => {
  assert.equal(zeroBits('ff'), 0);
  assert.equal(zeroBits('7f'), 1);
  assert.equal(zeroBits('0f'), 4);
  assert.equal(zeroBits('001f'), 11);
  assert.equal(zeroBits('0000'), 16);
});

test('OYS-311: without FAUCET_POW_BITS nothing changes (no pow in info, no pow needed)', async () => {
  const { faucet } = setup();
  assert.equal((await faucet.apiInfo()).pow, undefined);
  const r = await faucet.apiDrip({ body: { address: '0x00000000000000000000000000000000000c0c0c' }, ip: '203.0.113.20' });
  assert.equal(r.ok, true);
});

test('OYS-311: with FAUCET_POW_BITS a drip needs a fresh proof of work bound to the address', async () => {
  const { faucet, sent } = setup({ FAUCET_POW_BITS: '10' });
  const info = await faucet.apiInfo();
  assert.equal(info.pow.bits, 10);
  assert.equal(info.pow.chainId, 69798);
  assert.equal(info.pow.windowSeconds, 600);
  const to = '0x00000000000000000000000000000000000D0d0D';
  const now = Math.floor(Date.now() / 1000);
  await assert.rejects(faucet.apiDrip({ body: { address: to }, ip: '203.0.113.30' }), /proof of work/);
  await assert.rejects(faucet.apiDrip({ body: { address: to, pow: { ts: now, nonce: 'abc' } }, ip: '203.0.113.30' }), /not valid/);
  const old = now - 700;
  await assert.rejects(faucet.apiDrip({ body: { address: to, pow: { ts: old, nonce: solve(69798, to, old, 10) } }, ip: '203.0.113.30' }), /too old/);
  // a solution for another address or another chain does not count
  const other = '0x00000000000000000000000000000000000e0e0e';
  for (const n of [solve(69798, other, now, 10), solve(1, to, now, 10)]) {
    if (zeroBits(crypto.createHash('sha256').update(powMessage(69798, to, now, n)).digest('hex')) >= 10) continue; // 1 in 1024: also valid here
    await assert.rejects(faucet.apiDrip({ body: { address: to, pow: { ts: now, nonce: n } }, ip: '203.0.113.30' }), /not valid/);
  }
  assert.equal(sent.length, 0, 'nothing was sent for a refused request');
  const r = await faucet.apiDrip({ body: { address: to, pow: { ts: now, nonce: solve(69798, to, now, 10) } }, ip: '203.0.113.30' });
  assert.equal(r.ok, true);
  assert.equal(r.address, to.toLowerCase());
  assert.equal(checkPow({ bits: 0, chainId: 1, address: to, pow: null, now }), null, 'bits 0 = off');
});

// the wait between two drips is a setting (FAUCET_WAIT_HOURS); 24 hours is the default
test('with FAUCET_WAIT_HOURS=168 an address and a connection wait 7 days', async () => {
  const { faucet, db } = setup({ FAUCET_WAIT_HOURS: '168' });
  assert.equal((await faucet.apiInfo()).limits.perAddressHours, 168);
  const a = '0x00000000000000000000000000000000000b0b0b', b = '0x00000000000000000000000000000000000b0b0c';
  await faucet.apiDrip({ body: { address: a }, ip: '203.0.113.9' });
  const back = (days) => db.prepare('UPDATE faucet_drips SET at = ?').run(Math.floor(Date.now() / 1000) - days * 86400);
  back(2);
  await assert.rejects(faucet.apiDrip({ body: { address: a }, ip: '198.51.100.7' }), /This address already received tOYS in the last 7 days\. Try again in about 5 days\./);
  await assert.rejects(faucet.apiDrip({ body: { address: b }, ip: '203.0.113.9' }), /This connection \(IP address\) already received tOYS in the last 7 days/);
  back(8);
  assert.equal((await faucet.apiDrip({ body: { address: a }, ip: '203.0.113.9' })).ok, true);
});

test('without FAUCET_WAIT_HOURS the wait stays 24 hours', async () => {
  const { faucet, db } = setup();
  assert.equal((await faucet.apiInfo()).limits.perAddressHours, 24);
  const a = '0x00000000000000000000000000000000000b0b0b';
  await faucet.apiDrip({ body: { address: a }, ip: '203.0.113.9' });
  await assert.rejects(faucet.apiDrip({ body: { address: a }, ip: '198.51.100.7' }), /in the last 24 hours/);
  db.prepare('UPDATE faucet_drips SET at = at - 90000').run();
  assert.equal((await faucet.apiDrip({ body: { address: a }, ip: '203.0.113.9' })).ok, true);
});

// the memory-hard proof of work: a connection that asks again needs four times the work; no limit on the day
const { scryptSync } = crypto;
const solveScrypt = (info, address, { bits = info.pow.bits, ts = info.pow.serverTime } = {}) => {
  const { salt, N, r, p } = info.pow;
  for (let n = 0; ; n++) if (zeroBits(scryptSync(powMessage(69798, address, ts, String(n)), salt, 32, { N, r, p }).toString('hex')) >= bits) return { alg: 'scrypt', ts, nonce: String(n) };
};
const addr = (n) => '0x' + n.toString(16).padStart(40, '0');

test('scrypt: a request needs the work, bound to its address; the old proof is refused with a reason', async () => {
  const { faucet, sent } = setup({ FAUCET_POW_ALGORITHM: 'scrypt', FAUCET_POW_BITS: '3', FAUCET_PER_IP: '4', FAUCET_WAIT_HOURS: '168', FAUCET_DAILY: 'off' });
  const ip = '203.0.113.9';
  const info = await faucet.apiInfo({ ip });
  assert.deepEqual([info.pow.algorithm, info.pow.bits, info.pow.N, info.limits.dailyTotal], ['scrypt', 3, 8192, null]);
  const pow = solveScrypt(info, addr(0xb01));
  const ask = (address, p) => faucet.apiDrip({ body: { address, pow: p }, ip });
  await assert.rejects(ask(addr(0xb01)), (e) => e.status === 400 && /asks your browser/.test(e.message));
  await assert.rejects(ask(addr(0xb01), { ts: pow.ts, nonce: pow.nonce }), /newer proof of work .* update @oysbio\/sdk/);
  await assert.rejects(ask(addr(0xb01), { ...pow, ts: pow.ts - 4000 }), /too old/);
  await assert.rejects(ask(addr(0xb01), { ...pow, nonce: '1x' }), /not valid/);
  let other = 0xb02; // an address for which this nonce is not a solution
  while (zeroBits(scryptSync(powMessage(69798, addr(other), pow.ts, pow.nonce), 'oysbio-faucet-v2', 32, { N: 8192, r: 8, p: 1 }).toString('hex')) >= 3) other++;
  await assert.rejects(ask(addr(other), pow), /not valid/);
  assert.equal(sent.length, 0);
  assert.equal((await ask(addr(0xb01), pow)).ok, true);
});

test('scrypt: each further request of a connection needs 2 bits more, many requests of everybody 1 more, at most 6; other connections are not slowed', async () => {
  const { faucet, db } = setup({ FAUCET_POW_ALGORITHM: 'scrypt', FAUCET_POW_BITS: '3', FAUCET_POW_STEP: '2', FAUCET_PER_IP: '4', FAUCET_WAIT_HOURS: '168', FAUCET_DAILY: 'off' });
  const bits = async (ip) => (await faucet.apiInfo({ ip })).pow.bits;
  await faucet.apiDrip({ body: { address: addr(0xc01), pow: solveScrypt(await faucet.apiInfo({ ip: '203.0.113.9' }), addr(0xc01)) }, ip: '203.0.113.9' });
  assert.equal(await bits('203.0.113.9'), 5);
  assert.equal(await bits('198.51.100.7'), 3);
  const put = db.prepare('INSERT INTO faucet_drips (address, ip, net, at) VALUES (?, ?, ?, ?)');
  const t = Math.floor(Date.now() / 1000);
  for (let i = 0; i < 3; i++) put.run(addr(0xd00 + i), 'x' + i, 'y' + i, t);
  assert.equal(await bits('198.51.100.7'), 5, '4 requests in the hour, one bit for every 2');
  for (let i = 0; i < 3000; i++) put.run(addr(0xe000 + i), 'x' + i, 'z' + i, t);
  assert.equal(await bits('198.51.100.7'), 9, 'never more than 6 above the base');
  assert.equal(faucet.metrics().dailyLimit, null);
});

test('the browser worker of the faucet gives what scrypt of Node.js gives, and faucet.oys.bio serves the same file', async () => {
  const vm = await import('node:vm');
  const file = new URL('../web/src/lib/faucet-pow-worker.js', import.meta.url);
  const posted = [];
  const self = { postMessage: (m) => posted.push(m) };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { self, Uint8Array, Uint32Array, Int32Array, DataView, Math, String });
  const { scrypt, ascii } = self.oysFaucetPow;
  for (const text of ['', 'x'.repeat(64), powMessage(69798, addr(0xb0b), 1798403924, '12345')]) {
    assert.equal(Buffer.from(scrypt(ascii(text), ascii('oysbio-faucet-v2'), 8192, 8, 1)).toString('hex'), scryptSync(text, 'oysbio-faucet-v2', 32, { N: 8192, r: 8, p: 1 }).toString('hex'));
  }
  self.onmessage({ data: { head: 'a:', salt: 's', N: 16, r: 1, p: 1, bits: 6, start: 1, step: 3 } });
  const { nonce } = posted.at(-1);
  assert.equal(Number(nonce) % 3, 1);
  assert.ok(scryptSync('a:' + nonce, 's', 32, { N: 16, r: 1, p: 1 })[0] < 4);
  const copy = new URL('../../website/devsite/assets/faucet-pow-worker.js', import.meta.url);
  if (fs.existsSync(copy)) assert.equal(fs.readFileSync(copy, 'utf8').replaceAll('\r\n', '\n'), fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n'));
});

test('which connection a drip came from is cleared once the wait is over; the address and the transaction stay', async () => {
  const { faucet, db } = setup({ FAUCET_WAIT_HOURS: '168' });
  const at = Math.floor(Date.now() / 1000);
  const add = db.prepare('INSERT INTO faucet_drips (address, ip, net, at, tx) VALUES (?, ?, ?, ?, ?)');
  add.run('0x01', 'aa', 'bb', at - 170 * 3600, '0x1');
  add.run('0x02', 'aa', 'bb', at - 167 * 3600, '0x2');
  const real = Date.now;
  Date.now = () => real() + 3601_000;
  try { faucet.metrics(); } finally { Date.now = real; }
  assert.deepEqual(db.prepare('SELECT address, ip, net, tx FROM faucet_drips ORDER BY id').all().map((r) => ({ ...r })), [
    { address: '0x01', ip: '', net: null, tx: '0x1' }, { address: '0x02', ip: 'aa', net: 'bb', tx: '0x2' }]);
});
