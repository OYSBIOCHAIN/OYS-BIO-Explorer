// What the continuous audit of 22 December 2026 found in the explorer backend (audit/continuous-20261222/explorer-backend.md,
// F1-F5), as tests. No node and no network: the RPCs and the Ethereum client are stand-ins.
//   node --test explorer/test/continuous-20261222.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { encodeEventTopics, encodeAbiParameters } from 'viem';
import { SAFE_ABI } from '../web/src/lib/multisig-core.js';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');
const src = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const httpError = (status, message) => Object.assign(new Error(message), { status });

const { createTtlCache } = require('../lib/ttlcache.js');
const { createMultisig } = require('../lib/multisig.js');
const { createPortfolio } = require('../lib/portfolio.js');
const { createEns, ENS_CONTRACT_NOTE } = require('../lib/ens.js');

// ---------- the small cache ----------
test('ttl cache: entries expire after their time, the oldest goes first at the cap', () => {
  let t = 0;
  const c = createTtlCache({ ttlMs: 15000, max: 3, now: () => t });
  c.set('a', 1); c.set('b', 2); c.set('c', 3);
  assert.equal(c.get('a'), 1);
  c.set('d', 4);
  assert.equal(c.size, 3);
  assert.equal(c.get('a'), undefined, 'the oldest entry went first');
  assert.equal(c.get('d'), 4);
  t = 15000;
  assert.equal(c.get('b'), undefined, 'expired after 15 s');
  c.delete('c');
  assert.equal(c.get('c'), undefined);
});

// ---------- F1: Safe history and answers ----------
const SAFE = '0x' + '5a'.repeat(20);
const SINGLETON = '0x' + '11'.repeat(20);
const FACTORY = '0x' + '22'.repeat(20);
const ev = (name) => SAFE_ABI.find((x) => x.type === 'event' && x.name === name);
function execLog(block, n, ok = true) {
  const e = ev(ok ? 'ExecutionSuccess' : 'ExecutionFailure');
  const txHash = '0x' + n.toString(16).padStart(64, '0');
  return {
    address: SAFE, blockNumber: '0x' + block.toString(16), transactionHash: '0x' + (0xabc000 + n).toString(16).padStart(64, '0'),
    topics: encodeEventTopics({ abi: [e], eventName: e.name, args: { txHash } }), data: encodeAbiParameters([{ type: 'uint256' }], [0n]),
  };
}
function msigWith(chain, { now = Date.now } = {}) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE tokens (address TEXT PRIMARY KEY, name TEXT, symbol TEXT, decimals INTEGER, kind TEXT, first_block INTEGER);
           CREATE TABLE token_balances (token TEXT, holder TEXT, bal TEXT NOT NULL, rank_key TEXT, PRIMARY KEY (token, holder));`);
  const rpc = async (m, p) => {
    chain.calls.push([m, p]);
    if (chain.fail) throw new Error('node down');
    if (m === 'eth_blockNumber') return '0x' + chain.head.toString(16);
    if (m === 'eth_getLogs') {
      const f = parseInt(p[0].fromBlock, 16), t = parseInt(p[0].toBlock, 16);
      chain.ranges.push([f, t]);
      return chain.logs.filter((l) => { const b = parseInt(l.blockNumber, 16); return b >= f && b <= t; });
    }
    if (m === 'eth_getCode') return '0x';
    throw new Error('unexpected ' + m);
  };
  return createMultisig({
    db, rpc, network: { name: 'T', chainId: 1 }, httpError, rateLimit: () => {}, readJson: async () => ({}), log: () => {}, now,
    systemContracts: () => ({ contracts: { SafeL2: { address: SINGLETON }, SafeProxyFactory: { address: FACTORY, block: 0 }, CompatibilityFallbackHandler: { address: '0x' + '33'.repeat(20) } } }),
  });
}

test('F1: Safe history keeps a cursor: old blocks are read once, only new blocks after that', async () => {
  const chain = { head: 1000, logs: [execLog(10, 1), execLog(500, 2, false)], calls: [], ranges: [] };
  const M = msigWith(chain);
  let h = await M.history(SAFE, 0);
  assert.deepEqual(h.map((x) => [x.block, x.success]), [[500, false], [10, true]]);
  assert.deepEqual(chain.ranges, [[0, 936], [937, 1000]], 'settled range once, the newest 64 blocks apart');
  chain.ranges.length = 0;
  chain.head = 1100;
  chain.logs.push(execLog(1090, 3));
  h = await M.history(SAFE, 0);
  assert.equal(h.length, 3);
  assert.ok(chain.ranges.every(([f]) => f >= 937), 'nothing before the cursor is read again: ' + JSON.stringify(chain.ranges));
  // a newest block that goes away in a reorg is not kept
  chain.logs.pop();
  chain.ranges.length = 0;
  h = await M.history(SAFE, 0);
  assert.equal(h.length, 2, 'the unsettled log is read fresh, never stored');
  assert.ok(chain.ranges.every(([f]) => f >= 1037));
});

test('F1: a long history is read in spans of 20,000 blocks; the number of Safes kept is capped', async () => {
  const chain = { head: 50064, logs: [], calls: [], ranges: [] };
  const M = msigWith(chain);
  await M.history(SAFE, 0);
  assert.deepEqual(chain.ranges.slice(0, 3), [[0, 19999], [20000, 39999], [40000, 50000]]);
  for (let i = 0; i < 201; i++) await M.history('0x' + (i + 1).toString(16).padStart(40, '0'), 50000);
  chain.ranges.length = 0;
  await M.history(SAFE, 0);
  assert.equal(chain.ranges[0][0], 0, 'the oldest Safe was dropped at the cap of 200 and is read from its start again');
});

test('F1: one answer per Safe for 15 s, failures are not kept', async () => {
  let t = 1_000_000;
  const chain = { head: 10, logs: [], calls: [], ranges: [] };
  const M = msigWith(chain, { now: () => t });
  const a = await M.apiSafe(SAFE);
  assert.equal(a.isSafe, false);
  const n = chain.calls.length;
  await Promise.all([M.apiSafe(SAFE), M.apiSafe(SAFE.toUpperCase().replace('0X', '0x'))]);
  assert.equal(chain.calls.length, n, 'answered from the cache');
  t += 15_000;
  await M.apiSafe(SAFE);
  assert.ok(chain.calls.length > n, 'read again after 15 s');
  const other = '0x' + '77'.repeat(20);
  chain.fail = true;
  await assert.rejects(M.apiSafe(other), /node down/);
  chain.fail = false;
  assert.equal((await M.apiSafe(other)).isSafe, false, 'a failed read is not kept');
  assert.throws(() => M.apiSafe('0x12'), (e) => e.status === 400);
});

test('F1: the Safe routes are rate-limited in server.js; a proposal or signature drops the cached answer', () => {
  const s = src('server.js');
  assert.match(s, /rateLimit\(req, 'multisig-safes', 30, 60\); return msig\.apiSafes\(params\)/);
  assert.match(s, /rateLimit\(req, 'multisig-safe', 30, 60\); return msig\.apiSafe\(m\[1\]\)/);
  const m = src('lib/multisig.js');
  assert.match(m, /answers\.delete\(safe\);\n\s+return \{ ok: true, safeTxHash: hash, signer \}/);
  assert.match(m, /answers\.delete\(p\.safe\);/);
  assert.doesNotMatch(m, /toBlock: 'latest'/, 'no scan from the creation block to latest on every request');
});

// ---------- F2: the address CSV ----------
test('F2: the CSV export is rate-limited (10 a minute) and kept 15 s, bounded', () => {
  const s = src('server.js');
  assert.match(s, /if \(csv\) \{[\s\S]{0,200}rateLimit\(req, 'csv', 10, 60\);\s*\n\s*return send\(res, 200, net\.csv\(/);
  assert.match(s, /const csvCache = createTtlCache\(\{ ttlMs: 15000, max: 8 \}\);/);
  assert.match(s, /const csvKey = a \+ '\|' \+/);
  assert.match(s, /return csvCache\.set\(csvKey, buildAddressCsv\(a, params\)\);/);
});

// ---------- F3: portfolio fresh reads per client ----------
test('F3: one client gets at most 10 fresh portfolio reads a minute; others still get theirs', async () => {
  let t = 10_000_000;
  let reads = 0;
  const P = createPortfolio({
    network: { name: 'OysBio Chain', chainId: 69797, symbol: 'OYS' }, chains: [], httpError, rateLimit: () => {}, now: () => t,
    own: async () => { reads++; return { balance: '0x0', holdings: [] }; }, prices: { apiPrices: async () => ({}) },
    clientKey: (req) => req.ip,
  });
  const addr = (i) => '0x' + i.toString(16).padStart(40, '0');
  const ask = (ip, i) => P.apiPortfolio({ ip }, new URLSearchParams({ address: addr(i) }));
  for (let i = 1; i <= 10; i++) await ask('a', i);
  await assert.rejects(ask('a', 11), (e) => e.status === 429 && /many portfolios/.test(e.message));
  await ask('a', 1); // a cached answer is not a fresh read
  for (let i = 100; i < 110; i++) await ask('b', i);
  await ask('c', 200);
  assert.equal(reads, 21);
  t += 60_000;
  await ask('a', 11);
  assert.equal(reads, 22, 'the share comes back with the next minute');
});

test('F3: the shared budget still applies on top of the per-client share', async () => {
  let t = 10_000_000;
  const P = createPortfolio({
    network: { name: 'OysBio Chain', chainId: 69797, symbol: 'OYS' }, chains: [], httpError, rateLimit: () => {}, now: () => t,
    own: async () => ({ balance: '0x0', holdings: [] }), prices: { apiPrices: async () => ({}) }, clientKey: (req) => req.ip, maxFreshPerMin: 3,
  });
  for (let i = 1; i <= 3; i++) await P.apiPortfolio({ ip: 'ip' + i }, new URLSearchParams({ address: '0x' + i.toString(16).padStart(40, '0') }));
  await assert.rejects(P.apiPortfolio({ ip: 'ip9' }, new URLSearchParams({ address: '0x' + '9'.repeat(40) })), /busy/);
  assert.match(src('server.js'), /clientKey: \(req\) => ipKey\(clientIp\(req\)\)/, 'the server keys clients like its other limits (IPv6 /64)');
});

// ---------- F4: no internal error text in public answers ----------
test('F4: stats, health and the generic error answer carry no internal error text', () => {
  const s = src('server.js');
  assert.match(s, /const publicIndexerError = \(\) => \(indexerError \? PUBLIC_INDEXER_ERROR : null\);/);
  assert.match(s, /indexerError: publicIndexerError\(\),\n\s+tracing,/, '/api/stats');
  assert.match(s, /indexLag: lag, tracing, indexerError: publicIndexerError\(\),/, '/api/health');
  assert.match(s, /nodeReachable: false, indexed, indexerError: publicIndexerError\(\),/, '/api/health when the node is down');
  assert.doesNotMatch(s, /\{ error: e\.message \}\), 'application\/json', cors\)/, 'the generic catch no longer sends e.message');
  assert.match(s, /JSON\.stringify\(e\.health \|\| \{ error: publicError\(e\) \}\)/);
  // the helper itself: our own errors keep their words, anything else is generic
  const helper = s.match(/const PUBLIC_INTERNAL_ERROR = '([^']+)';\nconst publicError = (\(e\) => [^\n]+);/);
  assert.ok(helper);
  const publicError = new Function('PUBLIC_INTERNAL_ERROR', `return ${helper[2]}`)(helper[1]);
  assert.equal(publicError(httpError(400, 'That is not an address.')), 'That is not an address.');
  assert.equal(publicError(new Error('connect ENOENT /home/x/oysbio.ipc')), helper[1]);
  assert.doesNotMatch(helper[1], /ENOENT|sqlite|\//);
});

// ---------- F5: ENS and contract wallets ----------
const A1 = '0x' + '1'.padStart(40, '0');
const SAFE_ON_ETH = '0x' + 'aa'.repeat(20);
function ensClient(calls = { code: 0 }) {
  return {
    calls,
    getEnsName: async () => null,
    getEnsAddress: async ({ name }) => (name === 'alice.eth' ? A1 : name === 'dao.eth' ? SAFE_ON_ETH : null),
    getCode: async ({ address }) => { calls.code++; return address === SAFE_ON_ETH ? '0x6080' : undefined; },
  };
}

test('F5: an ENS name that points to a contract on Ethereum is marked, with a warning; a key-held address is not', async () => {
  const c = ensClient();
  const E = createEns({ client: c });
  assert.deepEqual(await E.apiResolve(new URLSearchParams('name=alice.eth')), { name: 'alice.eth', address: A1 });
  const r = await E.apiResolve(new URLSearchParams('name=dao.eth'));
  assert.equal(r.contract, true);
  assert.equal(r.note, ENS_CONTRACT_NOTE);
  assert.match(r.note, /contract on Ethereum/);
  assert.match(r.note, /may not be controlled the same way/);
  assert.doesNotMatch(r.note, /same key controls/);
  const n = c.calls.code;
  await E.resolve('dao.eth');
  assert.equal(c.calls.code, n, 'the code check is kept with the name');
});

test('F5: a client without a code check, or a failing one, gives the plain answer', async () => {
  const E = createEns({ client: { getEnsName: async () => null, getEnsAddress: async () => SAFE_ON_ETH } });
  assert.deepEqual(await E.resolve('dao.eth'), { name: 'dao.eth', address: SAFE_ON_ETH });
  const F = createEns({ client: { getEnsName: async () => null, getEnsAddress: async () => SAFE_ON_ETH, getCode: async () => { throw new Error('rpc down'); } } });
  assert.deepEqual(await F.resolve('dao.eth'), { name: 'dao.eth', address: SAFE_ON_ETH });
});

test('F5: search passes the contract warning on, the wrong "same key controls here" text is gone, ENS stays out of sending', () => {
  const s = src('server.js');
  assert.doesNotMatch(s, /which the same key controls here/);
  assert.match(s, /ens: r\.name, \.\.\.\(r\.contract \? \{ ensContract: true, note: r\.note \} : \{\}\)/);
  assert.doesNotMatch(src('lib/ens.js'), /the same key controls the same\n\/\/ address on every EVM chain, and/);
  // no page that sends funds asks the ENS resolver
  const pages = path.join(ROOT, 'web', 'src', 'pages');
  for (const f of fs.readdirSync(pages)) {
    const t = fs.readFileSync(path.join(pages, f), 'utf8');
    if (/sendTransaction|eth_sendTransaction/.test(t)) assert.doesNotMatch(t, /\/ens\/resolve/, f);
  }
});
