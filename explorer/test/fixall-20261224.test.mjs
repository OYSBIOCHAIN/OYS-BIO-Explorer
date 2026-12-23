// Fixes of 24 Dec 2026 for the explorer rows of the internal audit register (OYS-26 ... OYS-1101).
//   node --test explorer/test/fixall-20261224.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { safeTxHash, queueExport, queueImportList } from '../web/src/lib/multisig-core.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXPLORER = path.join(HERE, '..');
const require = createRequire(import.meta.url);
const src = (f) => fs.readFileSync(path.join(EXPLORER, f), 'utf8');
const httpError = (status, message) => Object.assign(new Error(message), { status });

// ---- OYS-736: the plain view is the default of the address API and its CSV ----
test('OYS-736: address API and CSV leave out the private vault unless plain=0 or raw=1 is asked', () => {
  const s = src('server.js');
  assert.match(s, /const plain = !!SERVICE && params\.get\('plain'\) !== '0' && params\.get\('raw'\) !== '1'/);
  assert.ok((s.match(/params\.get\('plain'\) !== '0' && params\.get\('raw'\) !== '1'/g) || []).length >= 2, 'the CSV uses the same default');
});

// ---- OYS-1101: a payment through a child contract of the vault that destroys itself is hidden too ----
test('OYS-1101: plain internal rows and their count leave out what a child created by the vault in the same transaction sends', () => {
  const { addressQueries, NOT_CHILD } = require('../lib/addr-pages.js');
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE txs (hash TEXT PRIMARY KEY, block INTEGER, idx INTEGER, ts INTEGER, sender TEXT, recipient TEXT, value TEXT, status INTEGER, contract TEXT, gas_used TEXT, fee TEXT, burned TEXT, method TEXT);
    CREATE TABLE transfers (tx TEXT, log_idx INTEGER, block INTEGER, token TEXT, sender TEXT, recipient TEXT, value TEXT);
    CREATE TABLE tokens (address TEXT, name TEXT, symbol TEXT, decimals INTEGER, kind TEXT);
    CREATE TABLE internal_txs (tx TEXT, idx INTEGER, block INTEGER, sender TEXT, recipient TEXT, type TEXT, PRIMARY KEY (tx, idx));`);
  const X = '0xaa', Y = '0xbb', S = '0xee', C = '0xcc';
  const it = db.prepare('INSERT INTO internal_txs (tx, idx, block, sender, recipient, type) VALUES (?, ?, ?, ?, ?, ?)');
  it.run('h1', 0, 5, S, C, 'CREATE2'); // the vault makes a child
  it.run('h1', 1, 5, C, X, 'SELFDESTRUCT'); // the child pays X and is gone
  it.run('h2', 0, 6, Y, X, 'CALL'); // an ordinary payment
  it.run('h3', 0, 7, C, X, 'CALL'); // the same address in another transaction, not created there: shown
  const Q = addressQueries(db);
  const rows = Q.plainInternals.all(X, X, S, S, 50, 0).map((r) => r.tx).sort();
  assert.deepEqual(rows, ['h2', 'h3']);
  const count = db.prepare('SELECT COUNT(*) AS n FROM internal_txs WHERE (sender = ? OR recipient = ?) AND sender IS NOT ? AND recipient IS NOT ? AND ' + NOT_CHILD).get(X, X, S, S, S).n;
  assert.equal(count, 2);
  assert.equal(Q.addrInternals.all(X, X, 50, 0).length, 3, 'the full view keeps every row');
  assert.match(src('server.js'), /plainInternalCount\.get\(a, a, V, V, V\)/);
});

// ---- OYS-1100: block and pending lists ----
test('OYS-1100: block and pending lists leave out vault operations by default, say how many, and can show them', () => {
  for (const f of ['web/src/pages/Block.vue', 'web/src/pages/Pending.vue']) {
    const s = src(f);
    assert.match(s, /isVaultTx/);
    assert.match(s, /route\.query\.show === 'all'/);
    assert.match(s, /of service contracts left out of this list/);
    assert.match(s, /List every transaction/);
  }
});

// ---- OYS-1010: a reverted call is answered with its reason ----
test('OYS-1010: a node "execution reverted" becomes a 400 with printable text; other errors stay internal', () => {
  const s = src('server.js');
  const body = /const revertError = \(e\) => \{[\s\S]*?\n\};/.exec(s)[0];
  const revertError = vm.runInNewContext(body + ';revertError', { httpError });
  const a = revertError(new Error('execution reverted: Not owner'));
  assert.equal(a.status, 400);
  assert.equal(a.message, 'The contract call reverted: Not owner');
  assert.equal(revertError(new Error('execution reverted')).message, 'The contract call reverted.');
  assert.equal(revertError(new Error('execution reverted: \u0007bad\u0000' + 'x'.repeat(300))).message.length, 'The contract call reverted: '.length + 200);
  assert.equal(revertError(new Error('ECONNRESET')), null);
  assert.equal(revertError(httpError(404, 'execution reverted')), null, 'answers that already have a status are kept');
  assert.match(s, /const e = revertError\(e0\) \|\| e0;/);
});

// ---- OYS-1007: the keeper's waiting list survives a restart ----
test('OYS-1007: transactions the keeper waits for are stored; a restart keeps the fresh ones and drops the old', () => {
  const { createIntents } = require('../lib/intents.js');
  const db = new DatabaseSync(':memory:');
  const make = () => createIntents({
    NETWORK: 'testnet', network: { chainId: 69798, testnet: true, symbol: 'OYS', name: 'test' }, ROOT: EXPLORER, db, rpc: async () => null, systemContracts: () => null, envFor: () => '', httpError,
    rateLimit: () => {}, readJson: async (r) => r.body, log: () => {}, swap: null, bridge: null, solverKey: '0x' + '11'.repeat(32), depositWait: { waitMs: 200, stepMs: 50 },
  });
  make();
  const put = db.prepare('INSERT INTO intents_awaiting (id, hash, at) VALUES (?, ?, ?)');
  put.run('fresh', '0x' + '1'.repeat(64), Date.now() - 60_000);
  put.run('old', '0x' + '2'.repeat(64), Date.now() - 11 * 60_000);
  make();
  assert.deepEqual(db.prepare('SELECT id FROM intents_awaiting ORDER BY id').all().map((r) => r.id), ['fresh']);
  const s = src('lib/intents.js');
  assert.match(s, /QA\.put\.run\(q\.id, r\.hash, at\)/);
});

// ---- OYS-1008: the mining relayer nonce (no change; the behaviour the review found correct stays tested) ----
test('OYS-1008: the relayer keeps its own nonce while the node lags and goes back to the chain only after 30 s', () => {
  const { createMining } = require('../lib/mining.js');
  const M = createMining({ NETWORK: 'testnet', network: { testnet: true, chainId: 1 }, ROOT: fs.mkdtempSync(path.join(os.tmpdir(), 'oys-1008-')), rpc: async () => null, systemContracts: () => null, envFor: () => '', httpError, rateLimit: () => {}, readJson: async () => ({}), clientIp: () => '127.0.0.1', log: () => {} });
  const N = M._nonce;
  N.set(12);
  const t = 5_000_000;
  for (const dt of [0, 10_000, 29_000]) assert.equal(N.pick(10, t + dt), 12, 'a lagging node does not pull the nonce back');
  assert.equal(N.pick(10, t + 31_000), 10);
  N.set(12);
  assert.equal(N.pick(12, t + 40_000), 12, 'the node caught up: the gap clock is reset');
  assert.equal(N.pick(11, t + 41_000), 12);
  const body = src('lib/mining.js');
  assert.match(body, /const release = \(\) => \{/);
});

// ---- OYS-227: one network cannot use the portfolio reads of everyone ----
test('OYS-227: fresh portfolio reads are capped per network, and the last quarter of a minute is for quiet networks', async () => {
  const { createPortfolio } = require('../lib/portfolio.js');
  let t = 1_000_000;
  let who = '203.0.113.1';
  const P = createPortfolio({
    network: { name: 'OysBio Chain', chainId: 69797, symbol: 'OYS', testnet: false }, own: async () => ({ balance: '0', holdings: [] }),
    prices: { apiPrices: async () => ({ assets: {}, fiat: { usd: 1 } }) }, httpError, rateLimit: () => {}, fetchImpl: async () => { throw new Error('offline'); },
    now: () => t, maxFreshPerMin: 40, maxFreshPerClient: 3, clientKey: () => who, chains: [],
  });
  let n = 0;
  const ask = () => P.apiPortfolio({}, new URLSearchParams({ address: '0x' + (++n).toString(16).padStart(40, '0') }));
  // ten addresses of one /24, three reads each: the network stops at a quarter (10) of the minute
  let ok = 0, busy = 0;
  for (let h = 1; h <= 10; h++) {
    who = `198.51.100.${h}`;
    for (let i = 0; i < 3; i++) await ask().then(() => ok++, (e) => { assert.equal(e.status, 429); busy++; });
  }
  assert.equal(ok, 10);
  assert.equal(busy, 20);
  // other networks fill up to the reserve; then only networks with fewer than 3 reads get in
  for (let k = 1; k <= 3; k++) { who = `192.0.1.${k}`; await ask(); }
  for (let k = 2; k <= 18; k++) { who = `192.0.${k}.1`; await ask(); }
  who = '192.0.1.4';
  await assert.rejects(ask(), (e) => e.status === 429, 'a network with 3 reads waits once only the reserve is left');
  who = '10.9.9.9';
  await ask();
  t += 60_000;
  who = '198.51.100.1';
  await ask();
});

// ---- OYS-70: the Safe queue can be kept and loaded again by its owners ----
test('OYS-70: a saved queue loads back; a changed transaction, another Safe or another network is refused', () => {
  const chainId = 69797, safe = '0x' + 'ab'.repeat(20);
  const tx = { to: '0x' + '12'.repeat(20), value: '1000', data: '0x', operation: 0, nonce: '4' };
  const h = safeTxHash({ chainId, safe, tx: { to: tx.to, value: 1000n, data: '0x', operation: 0, safeTxGas: 0n, baseGas: 0n, gasPrice: 0n, gasToken: '0x0000000000000000000000000000000000000000', refundReceiver: '0x0000000000000000000000000000000000000000', nonce: 4n } });
  const sig = '0x' + 'cd'.repeat(65);
  const file = JSON.parse(JSON.stringify(queueExport({ chainId, safe, queue: [{ safeTxHash: h, nonce: 4, tx, note: 'pay', signatures: [{ signature: sig }] }] })));
  const back = queueImportList(file, { chainId, safe, hashOf: safeTxHash });
  assert.equal(back.length, 1);
  assert.equal(back[0].safeTxHash, h.toLowerCase());
  assert.deepEqual(back[0].signatures, [sig]);
  const bad = JSON.parse(JSON.stringify(file));
  bad.proposals[0].tx.value = '9999';
  assert.equal(queueImportList(bad, { chainId, safe, hashOf: safeTxHash }).length, 0, 'a changed amount no longer matches its hash');
  assert.throws(() => queueImportList(file, { chainId: 69798, safe, hashOf: safeTxHash }), /another network/);
  assert.throws(() => queueImportList(file, { chainId, safe: '0x' + 'ef'.repeat(20), hashOf: safeTxHash }), /another Safe/);
  assert.throws(() => queueImportList({ kind: 'x' }, { chainId, safe, hashOf: safeTxHash }), /not a saved Safe queue/);
  const page = src('web/src/pages/MultiSig.vue');
  assert.match(page, /\/multisig\/propose/);
  assert.match(page, /Save the queue as a file/);
});

// ---- OYS-756: a stored built file is served offline only when it has the hash of the build ----
test('OYS-756: the worker serves a stored built file offline only when its SHA-256 is the one of the build', async () => {
  const good = 'console.log("built")';
  const want = crypto.createHash('sha256').update(good).digest('hex');
  const base = src('web/public/sw.js');
  const mark = '/*__OYSBIO_SW_MANIFEST__*/null';
  assert.ok(base.includes(mark));
  const code = base.replace(mark, JSON.stringify({ 'assets/index-Bx8sK2aQ.js': want }));
  const stores = new Map();
  const cache = { m: stores, async match(r) { const hit = stores.get(typeof r === 'string' ? r : r.url); return hit ? hit.clone() : undefined; }, async put(r, res) { stores.set(r.url, res); }, async keys() { return [...stores.keys()].map((u) => new Request(u)); }, async delete(r) { return stores.delete(r.url); }, async addAll() {} };
  const caches = { async open() { return cache; }, async keys() { return ['v']; }, async delete() { return true; }, async match(r) { return cache.match(r); } };
  let online = true;
  const net = async (req) => {
    if (!online) throw new TypeError('Failed to fetch');
    return Object.defineProperty(new Response(good, { status: 200 }), 'type', { value: 'basic' });
  };
  const handlers = {};
  const self = { location: new URL('https://explorer.oys.bio/'), clients: { claim: async () => {} }, skipWaiting: async () => {}, addEventListener: (t, f) => { handlers[t] = f; } };
  vm.runInNewContext(code, { self, caches, fetch: net, URL, Response, Request, Headers, Blob, Promise, console, crypto: globalThis.crypto });
  const fire = async (url) => { let a = null; handlers.fetch({ request: new Request(url), respondWith: (p) => { a = p; }, waitUntil: () => {} }); return a ? await a : null; };
  const U = 'https://explorer.oys.bio/assets/index-Bx8sK2aQ.js';
  assert.equal(await (await fire(U)).text(), good);
  assert.ok(stores.has(U), 'stored on the way');
  online = false;
  assert.equal(await (await fire(U)).text(), good, 'the genuine copy is served offline');
  stores.set(U, new Response('steal()', { status: 200 }));
  await assert.rejects(fire(U), 'a changed copy is not served');
  stores.set('https://explorer.oys.bio/assets/other-Zz9yY8xQ.js', new Response('x'));
  await assert.rejects(fire('https://explorer.oys.bio/assets/other-Zz9yY8xQ.js'), 'a file the build does not name is not served');
  assert.match(src('web/vite.config.js'), /swManifest\(\)/);
});

// ---- OYS-26 / OYS-27 / OYS-61 are in solc-checksum.test.mjs and pins.test.mjs; page and module checks here ----
test('OYS-26: compile workers run at the lowest CPU priority', () => {
  assert.match(src('lib/verify.js'), /setPriority\(p\.pid, 19\)/);
});

test('OYS-133 / OYS-159 / OYS-1011: Studio tokens name their issuer, unlisted pool tokens get no dollar price, the bridge asks when the account type is unknown', () => {
  const server = src('server.js');
  assert.match(server, /verified_by === 'OysBio Studio'/);
  assert.match(src('web/src/pages/Token.vue'), /data-test="token-studio"/);
  assert.match(src('lib/swap.js'), /p\.priceUsd = per == null \|\| !c\.listed\.has\(p\.base\) \? null : p\.price \* per;/);
  const bridge = src('web/src/pages/Bridge.vue');
  assert.match(bridge, /walletCodeRead/);
  assert.match(bridge, /if \(!walletCodeRead\.value && !window\.confirm\(/);
});

// ---- OYS-795: chat relay use is measured ----
test('OYS-795: the chat relay counts bytes and busy answers; the metrics and an alert carry them', () => {
  const chat = src('lib/chat.js');
  assert.match(chat, /stats\.bytes \+= \(m\.data\.length - 2\) \/ 2/);
  assert.match(chat, /const refuse = \(\) => \{ stats\.busy\+\+;/);
  assert.equal((chat.match(/'The relay is busy\. Try again in a few minutes\.'/g) || []).length, 1, 'every busy answer goes through refuse()');
  const server = src('server.js');
  for (const m of ['oysbio_explorer_chat_relayed_bytes_total', 'oysbio_explorer_chat_busy_total', 'oysbio_explorer_chat_queue']) assert.ok(server.includes(m), m);
  const rules = path.join(EXPLORER, '../monitor/prometheus-rules.yml');
  if (fs.existsSync(rules)) assert.match(fs.readFileSync(rules, 'utf8'), /oysbio_explorer_chat_busy_total/);
});
