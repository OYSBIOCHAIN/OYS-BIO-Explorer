// The free name relay after the separate internal security review of 23 Dec 2026 (audit/agents-20261224/security-review-20261223.md),
// against a stand-in node (no chain): the connection key per IPv6 /56 and the reservation proof of work equal to the client
// library (SR-01), per-network defaults with a warning (SR-09), the share of reservations, the repeat of one reservation
// (SR-10), unused reservations, reverted transactions (SR-12), the gas price cap and the daily OYS cap (SR-03), time limits
// and the queue size (SR-05), the history from the database index (SR-02), SR-07 and SR-04. The relay against a real node is
// in contracts/test/names-relay.test.mjs.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import * as N from '../web/src/lib/names.js';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite');
const { decodeFunctionData, encodeFunctionResult, encodeEventTopics, parseAbi, keccak256, toHex } = require('viem');
const { privateKeyToAccount, generatePrivateKey } = require('viem/accounts');
const { createNames, prefixKey, commitPowOk } = require('../lib/names-relay.js');
const HERE = path.dirname(fileURLToPath(import.meta.url));

const NAMES = '0x' + '5a'.repeat(20);
const ABI = parseAbi([
  'function difficulty() view returns (uint8)', 'function period() view returns (uint64)', 'function grace() view returns (uint64)',
  'function fee() view returns (uint256)', 'function feeVault() view returns (address)', 'function VERSION() view returns (string)',
  'function expiryOf(string name) view returns (uint64)', 'function commits(bytes32 commitment) view returns (uint64 block, uint64 time)',
  'event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)',
]);
const GWEI = 1_000_000_000n;
// the relay's time limits use unref'd timers (they never hold the server open); a stalled stand-in call leaves nothing else
// in the event loop, so this test keeps it alive itself
const keepAlive = setInterval(() => {}, 1000);
after(() => clearInterval(keepAlive));
const httpError = (status, message) => Object.assign(new Error(message), { status });
async function refused(p, status, re) {
  try { await p; } catch (e) { assert.equal(e.status, status, e.message); if (re) assert.match(e.message, re); return e; }
  assert.fail('expected a refusal');
}

// a stand-in node: answers what the relay asks; `stall` lists methods that never answer
function node(over = {}) {
  const st = { price: 1n * GWEI, gas: 46_000n, sent: [], receipts: {}, stall: new Set(), commits: {}, expiry: 0n, logs: [], blockTime: 0, latest: 1000, ...over };
  st.rpc = async (method, params = []) => {
    if (st.stall.has(method)) return new Promise(() => {});
    if (method === 'eth_call') {
      const { functionName, args } = decodeFunctionData({ abi: ABI, data: params[0].data });
      const v = { difficulty: 8, period: 86400n * 365n, grace: 86400n * 30n, fee: 10n ** 21n, feeVault: '0x' + '11'.repeat(20), VERSION: '1.5.0', expiryOf: st.expiry,
        commits: st.commits[args && args[0]] || [0n, 0n] }[functionName];
      return encodeFunctionResult({ abi: ABI, functionName, result: v });
    }
    if (method === 'eth_estimateGas') return toHex(st.gas);
    if (method === 'eth_getTransactionCount') return toHex(st.sent.length);
    if (method === 'eth_gasPrice') return toHex(st.price);
    if (method === 'eth_getBalance') return toHex(10n ** 18n);
    if (method === 'eth_sendRawTransaction') { const h = keccak256(params[0]); st.sent.push(h); return h; }
    if (method === 'eth_getTransactionReceipt') return st.receipts[params[0]] || null;
    if (method === 'eth_blockNumber') return toHex(st.latest);
    if (method === 'eth_getBlockByNumber') return { number: params[0], timestamp: toHex(st.blockTime) };
    if (method === 'eth_getLogs') { st.getLogs = (st.getLogs || 0) + 1; return st.logs.filter((l) => Number(l.blockNumber) >= Number(params[0].fromBlock) && Number(l.blockNumber) <= Number(params[0].toBlock)); }
    throw new Error(`stand-in: ${method}`);
  };
  return st;
}
function relay({ testnet = false, env = {}, st = node(), db = new DatabaseSync(':memory:'), logs = [], key = generatePrivateKey() } = {}) {
  const network = { name: testnet ? 'testnet' : 'mainnet', testnet, chainId: testnet ? 69798 : 69797, symbol: 'OYS' };
  const n = createNames({
    NETWORK: network.name, network, ROOT: os.tmpdir(), DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'names-sr-')), db, rpc: st.rpc,
    systemContracts: () => ({ contracts: { OysBioNames: { address: NAMES, block: 1 } } }), envFor: (k) => env[k], httpError,
    rateLimit: () => {}, readJson: async (r) => r.body, clientIp: (r) => r.ip, log: (m) => logs.push(m), relayAccount: privateKeyToAccount(key),
  });
  return { n, st, db, logs, chainId: network.chainId };
}
// a reservation request: signed by a fresh wallet, with the relay's proof of work when bits > 0
async function commitReq(r, ip, { bits = 0, sign = true, commitment = N.newSecret() } = {}) {
  const a = privateKeyToAccount(generatePrivateKey());
  const body = { owner: a.address, commitment };
  if (sign) {
    body.deadline = Math.floor(Date.now() / 1000) + 600;
    body.sig = await a.signTypedData(N.namesTypedData('commit', { chainId: r.chainId, contract: NAMES, owner: a.address, commitment, deadline: body.deadline }));
  }
  if (bits) Object.assign(body, await N.mineCommitPow({ commitment, owner: a.address, chainId: r.chainId, contract: NAMES, bits }));
  return { body, ip };
}

test('SR-01: IPv6 connections count per /56 (48 to 64); IPv4 and mapped addresses as they are', () => {
  assert.equal(prefixKey('2001:db8:1234:5678::1', 56), '2001:db8:1234:5600::/56');
  assert.equal(prefixKey('2001:db8:1234:56ff:ffff::9', 56), '2001:db8:1234:5600::/56', 'one /56, many /64s: one key');
  assert.equal(prefixKey('2001:db8:1234:5678::1', 48), '2001:db8:1234:0::/48');
  assert.equal(prefixKey('2001:db8:1234:5678::1', 64), '2001:db8:1234:5678::/64');
  assert.equal(prefixKey('203.0.113.9', 56), '203.0.113.9');
  assert.equal(prefixKey('::ffff:203.0.113.9', 56), '203.0.113.9');
});

test('SR-01: the server\'s reservation proof of work equals the client library (contracts/lib/names.mjs)', async () => {
  const c = '0x' + 'ab'.repeat(32), o = '0x' + '12'.repeat(20);
  for (let n = 0n; n < 400n; n++) {
    const h = N.commitPowHash(c, o, 69797, NAMES, 20811, n);
    assert.equal(commitPowOk(c, o, 69797, NAMES, 20811, n, 6), BigInt(h) >> 250n === 0n);
  }
  const w = await N.mineCommitPow({ commitment: c, owner: o, chainId: 69797, contract: NAMES, bits: 12, day: 20811 });
  assert.equal(w.workDay, 20811);
  assert.equal(commitPowOk(c, o, 69797, NAMES, 20811, BigInt(w.workNonce), 12), true);
  assert.equal(commitPowOk(c, o, 69798, NAMES, 20811, BigInt(w.workNonce), 12) && commitPowOk(c, o, 69797, NAMES, 20812, BigInt(w.workNonce), 12), false, 'bound to the chain and the day');
  assert.equal(commitPowOk(c, o, 69797, NAMES, 20811, 1n, 0), true, '0 bits: no work');
  // the three copies of the library stay the same file
  // (only in the full repository: the public explorer repository has no contracts/ and no wallet/)
  const at = (p) => path.join(HERE, '..', '..', p);
  if (fs.existsSync(at('contracts/lib/names.mjs')) && fs.existsSync(at('wallet/src/core/names.js'))) {
    const lib = (p) => fs.readFileSync(at(p));
    assert.ok(lib('contracts/lib/names.mjs').equals(lib('explorer/web/src/lib/names.js')));
    assert.ok(lib('contracts/lib/names.mjs').equals(lib('wallet/src/core/names.js')));
  }
});

test('SR-09/SR-13/SR-03: per-network defaults, a warning names them; Testnet stays open for the wallet 0.10.12', async () => {
  const m = relay();
  const mi = (await m.n.get('', new URLSearchParams())).relay;
  assert.deepEqual([mi.dailyTotal, mi.commitsPerDay, mi.unsignedCommitsPerDay, mi.commitWork.bits, mi.maxGwei, mi.dailyOys, mi.perIpPerDay, mi.perWalletPerDay], [300, 150, 0, 18, 3, '0.25', 10, 6]);
  assert.ok(m.logs.some((l) => /WARNING, defaults in use for mainnet: .*NAMES_RELAY_DAILY=300.*NAMES_RELAY_UNSIGNED_DAILY=0/.test(l)), m.logs.join('\n'));
  const t = relay({ testnet: true });
  const ti = (await t.n.get('', new URLSearchParams())).relay;
  assert.deepEqual([ti.dailyTotal, ti.commitsPerDay, ti.unsignedCommitsPerDay, ti.commitWork.bits, ti.maxGwei, ti.dailyOys], [2000, 1000, 300, 0, 10, '5']);
  // explicit values: no warning for them, 0 is a value
  const e = relay({ env: { NAMES_RELAY_DAILY: '40', NAMES_RELAY_COMMIT_DAILY: '0', NAMES_RELAY_COMMIT_BITS: '0' } });
  const ei = (await e.n.get('', new URLSearchParams())).relay;
  assert.deepEqual([ei.dailyTotal, ei.commitsPerDay, ei.commitWork.bits], [40, 0, 0]);
  assert.ok(!e.logs.some((l) => /NAMES_RELAY_DAILY=/.test(l)));
  // the wallet 0.10.12 on Testnet: an unsigned reservation {owner, commitment}, no proof of work, goes through
  const r = await t.n.apiCommit(await commitReq(t, '198.51.100.1', { sign: false }));
  assert.equal(r.signed, false);
  assert.equal(t.st.sent.length, 1);
});

test('SR-01: Mainnet reservations need the proof of work; their share of the day; unused ones cut a connection to one a day', async () => {
  const r = relay({ env: { NAMES_RELAY_DAILY: '20', NAMES_RELAY_COMMIT_DAILY: '3', NAMES_RELAY_COMMIT_BITS: '8', NAMES_RELAY_PER_IP: '50', NAMES_RELAY_RPC_MS: '300' } });
  await refused(r.n.apiCommit(await commitReq(r, '198.51.100.2')), 400, /proof of work \(8 bits/);
  for (let i = 0; i < 3; i++) await r.n.apiCommit(await commitReq(r, `198.51.100.${10 + i}`, { bits: 8 }));
  await refused(r.n.apiCommit(await commitReq(r, '198.51.100.20', { bits: 8 })), 503, /no more reservations today/);
  assert.equal(r.st.sent.length, 3);
  // unused reservations: three of one connection this week left on the chain (the reconcile marks them revealed = 0)
  const u = relay({ env: { NAMES_RELAY_COMMIT_BITS: '0', NAMES_RELAY_PER_IP: '50', NAMES_RELAY_RPC_MS: '300' } });
  for (let i = 0; i < 3; i++) await u.n.apiCommit(await commitReq(u, '198.51.100.30'));
  u.db.exec("UPDATE names_relay SET revealed = 0, at = at - 2 * 86400");
  await u.n.apiCommit(await commitReq(u, '198.51.100.30'));
  await refused(u.n.apiCommit(await commitReq(u, '198.51.100.30')), 429, /one reservation a day/);
  await u.n.apiCommit(await commitReq(u, '198.51.100.31'));
});

test('SR-10: one reservation is relayed once in 72 hours (round 4, OYS-1213), signed or not', async () => {
  const r = relay({ testnet: true, env: { NAMES_RELAY_RPC_MS: '300' } });
  const one = await commitReq(r, '198.51.100.40');
  await r.n.apiCommit(one);
  await refused(r.n.apiCommit({ ...one, ip: '198.51.100.41' }), 409, /already sent/);
  const plain = await commitReq(r, '198.51.100.42', { sign: false });
  await r.n.apiCommit(plain);
  await refused(r.n.apiCommit(plain), 409, /already sent/);
  assert.equal(r.st.sent.length, 2);
});

test('SR-12 and the reconcile: receipts settle cost and status; two reverts in a day halve the connection\'s allowance', async () => {
  const r = relay({ testnet: true, env: { NAMES_RELAY_PER_IP: '4', NAMES_RELAY_RPC_MS: '300' } });
  const ip = '198.51.100.50';
  for (let i = 0; i < 2; i++) await r.n.apiCommit(await commitReq(r, ip));
  for (const h of r.st.sent) r.st.receipts[h] = { status: '0x0', gasUsed: toHex(40_000n), effectiveGasPrice: toHex(GWEI) };
  r.db.exec('UPDATE names_relay SET at = at - 60');
  await r.n.reconcile();
  const rows = r.db.prepare('SELECT status, cost FROM names_relay ORDER BY id').all();
  assert.deepEqual(rows.map((x) => [x.status, x.cost]), [[0, '40000000000000'], [0, '40000000000000']]);
  await refused(r.n.apiCommit(await commitReq(r, ip)), 429, /2 times in the last 24 hours/);
  await r.n.apiCommit(await commitReq(r, '198.51.100.51'));
});

test('SR-03: the gas price cap and the daily OYS cap', async () => {
  const st = node({ price: 4n * GWEI });
  const r = relay({ st, env: { NAMES_RELAY_COMMIT_BITS: '0', NAMES_RELAY_RPC_MS: '300' } });
  await refused(r.n.apiCommit(await commitReq(r, '198.51.100.60')), 503, /Gas is expensive/);
  assert.equal(st.sent.length, 0);
  st.price = 1n * GWEI;
  await r.n.apiCommit(await commitReq(r, '198.51.100.60'));
  // the offered fee never goes above the cap: 2 x price + tip = 3 gwei = the Mainnet cap
  assert.equal(st.sent.length, 1);
  // the day's spend (estimates until the receipts) reaches the cap: refused before sending
  const c = relay({ st: node({ gas: 300_000n }), env: { NAMES_RELAY_COMMIT_BITS: '0', NAMES_RELAY_DAILY_OYS: '0.002', NAMES_RELAY_RPC_MS: '300' } });
  await c.n.apiCommit(await commitReq(c, '198.51.100.61')); // 360,000 x 3 gwei = 0.00108 OYS
  await refused(c.n.apiCommit(await commitReq(c, '198.51.100.62')), 503, /gas budget/);
  assert.equal(c.st.sent.length, 1);
});

test('SR-05: a stalled node gives a 503 in time, and the queue goes on; a send without an answer still counts', async () => {
  const st = node();
  const r = relay({ testnet: true, st, env: { NAMES_RELAY_RPC_MS: '300' } });
  st.stall.add('eth_estimateGas');
  const t0 = Date.now();
  await refused(r.n.apiCommit(await commitReq(r, '198.51.100.70')), 503, /node is slow/);
  assert.ok(Date.now() - t0 < 3000, `gave up after ${Date.now() - t0} ms`);
  st.stall.delete('eth_estimateGas');
  await r.n.apiCommit(await commitReq(r, '198.51.100.71'));
  st.stall.add('eth_sendRawTransaction');
  await refused(r.n.apiCommit(await commitReq(r, '198.51.100.72')), 503, /did not hear back/);
  const rows = r.db.prepare('SELECT tx FROM names_relay ORDER BY id').all();
  assert.equal(rows.length, 2, 'the unanswered send is counted');
  assert.equal(rows[1].tx, null);
});

test('SR-05: at most NAMES_RELAY_MAX_QUEUE requests wait', async () => {
  const st = node();
  const r = relay({ testnet: true, st, env: { NAMES_RELAY_RPC_MS: '1000', NAMES_RELAY_MAX_QUEUE: '2' } });
  st.stall.add('eth_estimateGas');
  const reqs = await Promise.all([1, 2, 3].map((i) => commitReq(r, `198.51.100.8${i}`)));
  const out = await Promise.allSettled(reqs.map((q) => r.n.apiCommit(q)));
  const busy = out.filter((x) => x.status === 'rejected' && /busy/.test(x.reason.message));
  assert.equal(busy.length, 1, JSON.stringify(out.map((x) => x.reason && x.reason.message)));
});

test('SR-07: a powNonce of 2^256 or more is a 400 before any call; SR-04: a name received in its period is not renewed by the relay', async () => {
  const st = node({ latest: 5000, blockTime: Math.floor(Date.now() / 1000) - 3600 });
  const r = relay({ testnet: true, st, env: { NAMES_RELAY_RPC_MS: '300' } });
  const a = privateKeyToAccount(generatePrivateKey());
  const body = { action: 'renew', name: 'gotname1', owner: a.address, deadline: Math.floor(Date.now() / 1000) + 600, sig: '0x' + '1'.repeat(130) };
  await refused(r.n.apiRelay({ body: { ...body, powNonce: String(2n ** 256n) }, ip: '198.51.100.90' }), 400, /too large/);
  // the name came to `a` by a transfer an hour ago, and its period ends in 300 days
  st.expiry = BigInt(Math.floor(Date.now() / 1000) + 300 * 86400);
  const tokenId = BigInt(N.nameTokenId('gotname1'));
  st.logs.push({ address: NAMES, blockNumber: toHex(4990), logIndex: '0x0', transactionHash: '0x' + '77'.repeat(32), data: '0x',
    topics: encodeEventTopics({ abi: ABI, eventName: 'Transfer', args: { from: '0x' + '22'.repeat(20), to: a.address, tokenId } }) });
  const { powNonce } = await N.minePow({ name: 'gotname1', owner: a.address, chainId: 69798, contract: NAMES, difficulty: 8, round: st.expiry });
  await refused(r.n.apiRelay({ body: { ...body, powNonce: String(powNonce) }, ip: '198.51.100.90' }), 409, /came to this wallet by a transfer/);
  assert.equal(st.sent.length, 0);
  // the history of that name: from the index plus the live tail, and it says so
  const h = await r.n.get('/history', new URLSearchParams({ name: 'gotname1' }));
  assert.deepEqual([h.indexed, h.truncated, h.events.length, h.events[0].event, h.events[0].to], [true, false, 1, 'Transfer', a.address.toLowerCase()]);
});

test('SR-02: the history is read from the index; the node is asked for new blocks only; a node error is a 503', async () => {
  const st = node({ latest: 200_000 });
  const r = relay({ testnet: true, st });
  await r.n.get('/history', new URLSearchParams({ name: 'abcdefgh' }));
  const first = st.getLogs;
  assert.ok(first >= 4 && first <= 6, `first fill: ${first} eth_getLogs over 200,000 blocks`);
  await r.n.get('/history', new URLSearchParams({ name: 'zyxwvuts' }));
  assert.equal(st.getLogs - first, 1, 'a second name: only the live tail');
  st.latest = 9_000_000; // far ahead: one request fills at most 40 steps, the answer says truncated
  const far = await r.n.get('/history', new URLSearchParams({ name: 'qwertyui' }));
  assert.equal(far.truncated, true);
  st.rpc = async (m) => { throw new Error(`down (${m})`); };
  const r2 = relay({ testnet: true, st });
  await refused(r2.n.get('/history', new URLSearchParams({ name: 'asdfghjk' })), 503, /cannot be read/);
});

test('SR-02/SR-08: the history has its own limit; GET /api/names reads the balance at most every 15 s', async () => {
  const st = node();
  let balances = 0;
  const base = st.rpc;
  st.rpc = async (m, p, o) => { if (m === 'eth_getBalance') balances++; return base(m, p, o); };
  const hits = [];
  const network = { name: 'testnet', testnet: true, chainId: 69798, symbol: 'OYS' };
  const n = createNames({
    NETWORK: 'testnet', network, ROOT: os.tmpdir(), DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'names-sr-')), db: new DatabaseSync(':memory:'), rpc: st.rpc,
    systemContracts: () => ({ contracts: { OysBioNames: { address: NAMES, block: 1 } } }), envFor: () => undefined, httpError,
    rateLimit: (req, bucket, max, win) => hits.push([bucket, max, win]), readJson: async (r) => r.body, clientIp: (r) => r.ip, log: () => {},
    relayAccount: privateKeyToAccount(generatePrivateKey()),
  });
  for (let i = 0; i < 5; i++) await n.get('', new URLSearchParams(), { ip: '1.2.3.4' });
  assert.equal(balances, 1);
  await n.get('/history', new URLSearchParams({ name: 'abcdefgh' }), { ip: '1.2.3.4' });
  assert.deepEqual(hits.filter((h) => h[0] === 'names-history'), [['names-history', 20, 60]]);
});

test('SR-11: the explorer\'s Names page sends the proof of work; a refused relay renewal falls back to the wallet', () => {
  const vue = fs.readFileSync(path.join(HERE, '..', 'web', 'src', 'pages', 'Names.vue'), 'utf8');
  assert.match(vue, /kind: 'commit'/);
  assert.match(vue, /commitWork/);
  assert.match(vue, /409/);
});
