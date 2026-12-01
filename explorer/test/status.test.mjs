import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

const require = createRequire(import.meta.url);
const { createStatus, commonAncestor } = require('../lib/status.js');
const hex = (n) => '0x' + n.toString(16);

function index({ blocks = 300, period = 3, txEvery = 10, start = Math.floor(Date.now() / 1000) - 300 * 3 } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT);
           CREATE TABLE blocks (number INTEGER PRIMARY KEY, hash TEXT, ts INTEGER, signer TEXT, inturn INTEGER, vote_addr TEXT, vote_auth INTEGER);
           CREATE TABLE txs (hash TEXT PRIMARY KEY, block INTEGER, idx INTEGER, ts INTEGER);`);
  const ins = db.prepare('INSERT INTO blocks (number, hash, ts, signer) VALUES (?, ?, ?, ?)');
  const tx = db.prepare('INSERT INTO txs (hash, block, idx, ts) VALUES (?, ?, 0, ?)');
  const signers = ['0xa1', '0xb2', '0xc3', '0xd4'];
  for (let n = 1; n <= blocks; n++) {
    ins.run(n, hex(1000 + n), start + n * period, signers[n % 4]);
    if (n % txEvery === 0) tx.run(hex(5000 + n), n, start + n * period);
  }
  const meta = (k) => (db.prepare('SELECT v FROM meta WHERE k = ?').get(k) || {}).v;
  const setMeta = (k, v) => db.prepare('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)').run(k, String(v));
  return { db, meta, setMeta, start, period, signers };
}
function node(ix, head, { peers = 5, safeBehind = 5 } = {}) {
  return async (method, params) => {
    if (method === 'eth_blockNumber') return hex(head);
    if (method === 'net_peerCount') return hex(peers);
    if (method === 'clique_getSigners') return ix.signers;
    if (method === 'eth_getBlockByNumber') {
      const n = params[0] === 'latest' ? head : params[0] === 'safe' ? head - safeBehind : Number(params[0]);
      return { number: hex(n), hash: hex(1000 + n), timestamp: hex(ix.start + n * ix.period) };
    }
    throw new Error('unexpected ' + method);
  };
}
async function endpoint(handler) {
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => handler(JSON.parse(body), res));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${srv.address().port}`, close: () => srv.close() };
}
const reply = (res, chainId, head) => res.end(JSON.stringify([{ id: 1, result: hex(chainId) }, { id: 2, result: hex(head) }]));
const consensus = async () => ({ validators: 4, active: 3, activeSigners: ['0xa1', '0xb2', '0xc3'], required: 3, safeQuorum: 3, mode: 'normal', safeHead: 295 });

test('commonAncestor finds the newest shared block between a shared one and a different one', async () => {
  const shared = (k) => async (n) => n <= k;
  for (const [match, miss, k] of [[0, 1, 0], [10, 100, 57], [-1, 64, -1], [3, 4096, 4000], [50, 51, 50]]) {
    assert.equal(await commonAncestor(match, miss, shared(k)), k, `${match}..${miss} -> ${k}`);
  }
});

test('status: head, safe, peers, validators, block time and TPS come from the node and the index', async () => {
  const ix = index();
  const s = createStatus({ db: ix.db, rpc: node(ix, 300), network: { name: 'T', chainId: 7, symbol: 'T', blockPeriodSeconds: 3 }, publicRpcUrls: [], consensus, registry: () => [{ address: '0xa1', name: 'Validator 1' }], labels: {}, getIndexed: () => 300, meta: ix.meta, setMeta: ix.setMeta, log: () => {} });
  const r = await s.apiStatus();
  assert.equal(r.head.number, 300);
  assert.equal(r.safe.number, 295);
  assert.equal(r.safe.behindBlocks, 5);
  assert.equal(r.safe.source, 'node');
  assert.equal(r.peers.count, 5);
  assert.equal(r.validators.total, 4);
  assert.equal(r.validators.active, 3);
  assert.equal(r.validators.list.find((v) => v.address === '0xa1').name, 'Validator 1');
  assert.equal(r.validators.list.find((v) => v.address === '0xd4').active, false);
  assert.equal(r.validators.list.find((v) => v.address === '0xa1').lastBlock, 300, 'last block sealed by 0xa1 (300 % 4 = 0)');
  assert.deepEqual([r.blockTime.last100.fromBlock, r.blockTime.last100.toBlock, r.blockTime.last100.seconds, r.blockTime.last100.txs], [200, 300, 300, 10]);
  assert.equal(r.blockTime.last100.avgBlockTime, 3);
  assert.equal(r.blockTime.last100.tps, 10 / 300);
  assert.equal(r.blockTime.last24h.fromBlock, 1);
  assert.equal(r.blockTime.last24h.avgBlockTime, 3);
  assert.equal(r.blockTime.last24h.txs, 30);
  assert.equal(r.latency.blockArrival, null, 'no block seen live yet: not measured');
  s.recordArrivals([{ number: hex(301), timestamp: hex(Math.floor(Date.now() / 1000) - 1) }]);
  const r2 = await s.apiStatus();
  assert.ok(r2.latency.blockArrival.medianMs >= 1000 && r2.latency.blockArrival.blocks === 1);
});

test('status: reorganisations are listed exactly as recorded, with 24 h / 7 d counts', async () => {
  const ix = index();
  const s = createStatus({ db: ix.db, rpc: node(ix, 300), network: { name: 'T', chainId: 7, blockPeriodSeconds: 3 }, publicRpcUrls: [], consensus, registry: () => [], labels: {}, getIndexed: () => 300, meta: ix.meta, setMeta: ix.setMeta, log: () => {} });
  assert.equal((await s.apiStatus()).reorgs.all.count, 0);
  s.recordReorg({ oldHead: 120, oldHash: '0xold', ancestor: 117, newHash: '0xnew', safeReverted: false });
  s.recordReorg({ oldHead: 250, oldHash: '0xold2', ancestor: 249, newHash: '0xnew2', safeReverted: false });
  ix.db.prepare('UPDATE reorg_log SET at = at - 3 * 86400 WHERE old_head = 120').run();
  const r = await s.apiStatus();
  assert.equal(r.reorgs.last24h.count, 1);
  assert.equal(r.reorgs.last7d.count, 2);
  assert.equal(r.reorgs.last7d.deepest, 3);
  assert.equal(r.reorgs.all.safeReverted, 0);
  assert.deepEqual(r.reorgs.recent.map((x) => [x.old_head, x.ancestor, x.depth, x.new_hash]), [[250, 249, 1, '0xnew2'], [120, 117, 3, '0xnew']]);
});

test('status: RPC probes record up, wrong chain, no answer and lagging; availability counts only real checks', async () => {
  const ix = index();
  const ok = await endpoint((b, res) => reply(res, 7, 299));
  const wrong = await endpoint((b, res) => reply(res, 8, 299));
  const lagging = await endpoint((b, res) => reply(res, 7, 250));
  const silent = await endpoint(() => {});
  const s = createStatus({ db: ix.db, rpc: node(ix, 300), network: { name: 'T', chainId: 7, blockPeriodSeconds: 3 }, publicRpcUrls: [ok.url, wrong.url, lagging.url, silent.url, ok.url], consensus, registry: () => [], labels: {}, getIndexed: () => 300, meta: ix.meta, setMeta: ix.setMeta, log: () => {} });
  try {
    let r = await s.apiStatus();
    assert.equal(r.rpc.length, 4, 'duplicate URL probed once');
    assert.ok(r.rpc.every((x) => x.state === 'unknown' && x.day.checks === 0 && x.day.availability === null), 'nothing claimed before the first check');
    s.startProbes();
    for (let i = 0; i < 80 && ix.db.prepare('SELECT COUNT(*) AS n FROM rpc_checks').get().n < 4; i++) await new Promise((rs) => setTimeout(rs, 100));
    r = await s.apiStatus();
    const by = Object.fromEntries(r.rpc.map((x) => [x.url, x]));
    assert.equal(by[ok.url].state, 'up');
    assert.equal(by[ok.url].behind, 1);
    assert.ok(by[ok.url].latencyMs >= 0);
    assert.equal(by[ok.url].day.availability, 1);
    assert.equal(by[wrong.url].state, 'down');
    assert.match(by[wrong.url].error, /wrong chain ID 8/);
    assert.equal(by[lagging.url].state, 'lagging');
    assert.equal(by[lagging.url].behind, 50);
    assert.equal(by[silent.url].state, 'down');
    assert.match(by[silent.url].error, /within 5 s/);
    assert.equal(by[silent.url].day.availability, 0);
    assert.equal(by[silent.url].day.checks, 1);
  } finally {
    for (const e of [ok, wrong, lagging, silent]) e.close();
  }
});
