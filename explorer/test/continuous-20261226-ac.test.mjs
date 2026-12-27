// What the continuous audit of 26 December 2026 (lane AC, the public surface) found, as tests.
//   node --test explorer/test/continuous-20261226-ac.test.mjs
// AC-1: the faucet counted a client as an IPv6 /64. One /48 (65,536 /64s, free from a tunnel broker) could take the whole
//       daily limit of 1000 drips with 1000 requests: the faucet was closed for everyone for 24 hours and 2000 tOYS gone.
//       Now at most FAUCET_PER_NET (10) drips per /48 per 24 hours; IPv4 is counted as before.
// AC-2: /api/live (server-sent events) allowed 2000 connections in all and 20 per /64, so one /48 could hold all 2000 and
//       every new visitor got 429 (a browser's EventSource does not retry after that). Now at most LIVE_PER_NET (100) per
//       /48, and when all are held a newcomer takes the oldest connection of the network that holds the most.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite');
const { keccak256, concat, bytesToHex } = require('viem');
const { createFaucet, ipKey, netKey } = require('../lib/faucet.js');
const { createLiveSlots } = require('../lib/live-slots.js');
const ROOT = path.resolve(import.meta.dirname, '..');

const KEY = '0x' + '22'.repeat(32);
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

function setup(env = {}, db = new DatabaseSync(':memory:')) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'faucet-ac-'));
  keystore(dir, 'pw');
  let nonce = 0;
  let me = null;
  const rpc = async (method, params) => {
    if (method === 'eth_getBalance') return me && params[0].toLowerCase() === me ? '0x' + (10n ** 24n).toString(16) : '0x0';
    if (method === 'eth_getTransactionCount') return '0x' + nonce.toString(16);
    if (method === 'eth_gasPrice') return '0x7';
    if (method === 'eth_estimateGas') return '0xc350';
    if (method === 'eth_sendRawTransaction') { nonce++; return '0x' + String(nonce).padStart(64, '0'); }
    throw new Error('unexpected ' + method);
  };
  const faucet = createFaucet({
    NETWORK: 'testnet', network: { name: 'testnet', testnet: true, chainId: 69798, symbol: 'tOYS' }, ROOT: dir, DATA_DIR: dir,
    db, rpc, systemContracts: () => ({ testTokens: {} }), httpError: (status, message) => Object.assign(new Error(message), { status }),
    envFor: (k) => ({ FAUCET_KEY_DIR: dir, ...env })[k], rateLimit: () => {}, readJson: async (req) => req.body, clientIp: (req) => req.ip,
    log: () => {},
  });
  me = faucet.address.toLowerCase();
  return { faucet, db };
}
const wallet = (i) => '0x' + (0xabc00000 + i).toString(16).padStart(40, '0');
const drip = (faucet, i, ip) => faucet.apiDrip({ ip, body: { address: wallet(i) } });

test('AC-1: netKey is the /48 of an IPv6 address and the address itself for IPv4', () => {
  assert.equal(netKey('2001:db8:1:2::5'), '2001:db8:1::/48');
  assert.equal(netKey('2001:0db8:0001:ffff:1:2:3:4'), '2001:db8:1::/48');
  assert.equal(netKey('2001:db8::1'), '2001:db8:0::/48');
  assert.equal(netKey('::ffff:203.0.113.9'), '203.0.113.9');
  assert.equal(netKey('203.0.113.9'), '203.0.113.9');
  assert.equal(ipKey('2001:db8:1:2::5'), '2001:db8:1:2::/64', 'the client key is unchanged');
});

test('AC-1: one /48 gets at most 10 drips a day however many /64s it uses; another /48 is not affected', async () => {
  const { faucet } = setup();
  for (let i = 0; i < 10; i++) assert.equal((await drip(faucet, i, `2001:db8:77:${(i + 1).toString(16)}::1`)).ok, true);
  await assert.rejects(drip(faucet, 10, '2001:db8:77:ff::1'), (e) => e.status === 429 && /network/.test(e.message), 'the 11th /64 of the same /48 is refused');
  assert.equal((await drip(faucet, 11, '2001:db8:78:1::1')).ok, true, 'another /48 still gets coins');
  const info = await faucet.apiInfo();
  assert.equal(info.limits.perNetworkPerDay, 10);
  assert.equal(info.limits.perIpPerDay, 1);
});

test('AC-1: IPv4 is counted per address as before', async () => {
  const { faucet } = setup();
  for (let i = 0; i < 12; i++) assert.equal((await drip(faucet, i, `198.51.100.${i + 1}`)).ok, true);
  await assert.rejects(drip(faucet, 20, '198.51.100.1'), (e) => e.status === 429 && /IP address/.test(e.message));
});

test('AC-1: FAUCET_PER_NET sets the limit (never below the per-IP limit)', async () => {
  const { faucet } = setup({ FAUCET_PER_NET: '2' });
  await drip(faucet, 0, '2001:db8:9:1::1');
  await drip(faucet, 1, '2001:db8:9:2::1');
  await assert.rejects(drip(faucet, 2, '2001:db8:9:3::1'), (e) => e.status === 429);
  const low = setup({ FAUCET_PER_IP: '3', FAUCET_PER_NET: '1' });
  assert.equal((await low.faucet.apiInfo()).limits.perNetworkPerDay, 3);
});

test('AC-1: a database from before gets the network column; its rows stay', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE faucet_drips (id INTEGER PRIMARY KEY, address TEXT NOT NULL, ip TEXT NOT NULL, at INTEGER NOT NULL, tx TEXT, token_tx TEXT)');
  db.prepare('INSERT INTO faucet_drips (address, ip, at, tx) VALUES (?, ?, ?, ?)').run(wallet(99), 'old', Math.floor(Date.now() / 1000), '0x1');
  const { faucet } = setup({}, db);
  assert.ok(db.prepare('PRAGMA table_info(faucet_drips)').all().some((c) => c.name === 'net'));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM faucet_drips').get().n, 1);
  await assert.rejects(drip(faucet, 99, '2001:db8:5:1::1'), (e) => e.status === 429 && /address/.test(e.message), 'the old row still counts for its address');
  assert.equal((await drip(faucet, 1, '2001:db8:5:1::1')).ok, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM faucet_drips WHERE net IS NOT NULL').get().n, 1);
  setup({}, db); // a second start changes nothing
});

test('AC-2: one /48 holds at most perNet live connections, however many /64s it uses', () => {
  const slots = createLiveSlots({ max: 2000, perIp: 20, perNet: 100 });
  let ok = 0;
  for (let i = 0; i < 2000; i++) {
    const ip = `2001:db8:66:${(i % 200).toString(16)}::${i}`;
    if (slots.admit(ipKey(ip), netKey(ip))) ok++;
  }
  assert.equal(ok, 100);
  assert.ok(slots.admit(ipKey('2001:db8:67::1'), netKey('2001:db8:67::1')), 'a visitor from another /48 gets in');
  assert.ok(slots.admit('203.0.113.7', '203.0.113.7'), 'and from IPv4');
});

test('AC-2: when every slot is held, a newcomer takes the oldest connection of the biggest network', () => {
  const slots = createLiveSlots({ max: 10, perIp: 20, perNet: 100 });
  const closed = [];
  const rel = [];
  for (let i = 0; i < 10; i++) rel.push(slots.admit(`a${i}`, 'A', () => closed.push(i)));
  assert.equal(slots.total, 10);
  const r = slots.admit('b', 'B', () => closed.push('b'));
  assert.ok(r, 'the newcomer gets in');
  assert.deepEqual(closed, [0], 'the oldest connection of A is closed');
  assert.equal(slots.total, 10);
  assert.equal(slots.countNet('A'), 9);
  rel[0](); // the closed connection's own close event later: nothing is counted twice
  assert.equal(slots.total, 10);
  assert.equal(slots.admit('a-again', 'A'), null, 'A reconnecting does not push B out (A still holds the most)');
  r();
  r();
  assert.equal(slots.total, 9, 'release twice counts once');
});

test('AC-2: no network is pushed below the newcomer, and the per-client limit stays', () => {
  const slots = createLiveSlots({ max: 2, perIp: 20, perNet: 100 });
  slots.admit('a', 'A');
  slots.admit('b', 'B');
  assert.equal(slots.admit('c', 'C'), null, 'A and B hold one each: full, nobody is closed');
  const one = createLiveSlots({ max: 100, perIp: 2, perNet: 100 });
  one.admit('x', 'X');
  one.admit('x', 'X');
  assert.equal(one.admit('x', 'X'), null);
});

test('AC-2: server.js admits live connections through the slots, by client and network', () => {
  const src = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.match(src, /liveSlots\.admit\(ipKey\(who\), netKey\(who\), \(\) => \{\s*liveClients\.delete\(res\);\s*res\.end\(\);/);
  assert.match(src, /perNet: Number\(process\.env\.LIVE_PER_NET\) \|\| 100/);
  assert.match(src, /req\.on\('close', \(\) => \{\s*liveClients\.delete\(res\);\s*release\(\);/);
  assert.doesNotMatch(src, /liveByIp|liveTotal/);
});
