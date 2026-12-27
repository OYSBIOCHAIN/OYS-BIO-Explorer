// What the continuous audit of 25 December 2026 (area m-explorer, round 2) found in the explorer indexer and modules, as
// tests. No node and no network: the RPCs are stand-ins.
//   node --test explorer/test/continuous-20261225-m.test.mjs
// M1: after a reorg the index pointer (meta last_block/last_hash) was written after the COMMIT and after one more node
//     read; when that read failed the pointer stayed on the old tip: the next round recorded a reorg that never happened
//     in the public reorg log, and a restart in that window could skip blocks. A failed statement in the rewind also
//     left the transaction open (no ROLLBACK).
// M2: /api/privacy gave the raw text of the last failed refresh (file paths, node answers) in "error".
// M3: input that passes the checks reached the ABI encoder and came back as 502 "Internal error": a mixed-case address
//     with a wrong checksum on /api/earn/account, a multisig amount above 2^256-1 on propose/sign.
// M4: the ABI cache of the API kept an entry for every distinct address it was asked about, without a limit.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { SAFE_ABI, safeTxHash, safeTxTypedData } from '../web/src/lib/multisig-core.js';
import { ENTRYPOINT_ABI, POOL_ABI } from '../web/src/lib/privacy-core.js';
import { EARN_ABI } from '../web/src/lib/earn-core.js';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite');
const { decodeFunctionData, encodeFunctionResult, encodeFunctionData, toFunctionSelector, toEventSelector, isAddress, pad, toHex, keccak256 } = require('viem');
const { privateKeyToAccount } = require('viem/accounts');
const ROOT = path.resolve(import.meta.dirname, '..');
const SERVER = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const httpError = (status, message) => Object.assign(new Error(message), { status });
const keepAlive = setInterval(() => {}, 1000);
after(() => clearInterval(keepAlive));

// ---------- pieces of server.js, taken from its source (server.js starts a server when loaded) ----------
function block(startText, what) {
  const at = SERVER.indexOf(startText);
  assert.ok(at > 0, `${what} not found in server.js`);
  const end = SERVER.indexOf('\n  }\n', at);
  assert.ok(end > at, `end of ${what} not found`);
  return SERVER.slice(at, end + 4);
}
const SCHEMA = (() => {
  const m = SERVER.match(/db\.exec\(`(\s*CREATE TABLE IF NOT EXISTS txs \([\s\S]*?)`\);/);
  assert.ok(m, 'index schema not found');
  return m[1];
})();
const sqlOf = (name) => {
  const m = SERVER.match(new RegExp(`\\n    ${name}: db\\.prepare\\((['\`])([\\s\\S]*?)\\1\\)`));
  assert.ok(m, `statement ${name} not found`);
  return m[2];
};
const REWIND = block('  async function rewindIfReorg() {', 'rewindIfReorg');
const { commonAncestor } = require('../lib/status.js');

// ---------- M1: the index pointer after a reorg ----------
const A = '0x' + 'aa'.repeat(20);
const B = '0x' + 'bb'.repeat(20);
const ours = (n) => '0x' + n.toString(16).padStart(64, '0');
const theirs = (n) => '0x' + 'f' + n.toString(16).padStart(63, '0');

// an index of blocks 0..10 (one transaction each, A to B), and a node whose chain has other blocks from 8 on
function rewinder() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);');
  db.exec(SCHEMA);
  const Q = {};
  for (const n of ['meta', 'setMeta', 'blockHash', 'transfersAfter', 'txsAfter', 'internalsAfter', 'signersAfter', 'accTouch']) Q[n] = db.prepare(sqlOf(n));
  const meta = (k) => {
    const r = Q.meta.get(k);
    return r ? r.v : null;
  };
  const setMeta = (k, v) => Q.setMeta.run(k, String(v));
  for (let n = 0; n <= 10; n++) {
    db.prepare('INSERT INTO blocks (number, hash, ts, signer) VALUES (?, ?, ?, ?)').run(n, ours(n), 1000 + n, A);
    db.prepare('INSERT INTO txs (hash, block, idx, ts, sender, recipient, value, status) VALUES (?, ?, 0, ?, ?, ?, ?, 1)').run('0x' + (0xabc00 + n).toString(16).padStart(64, '0'), n, 1000 + n, A, B, '1');
    Q.accTouch.run(A, 1);
    Q.accTouch.run(B, 1);
  }
  setMeta('last_block', 10);
  setMeta('last_hash', ours(10));
  const chain = { head: 10, fork: 8, failOn: null, reorgs: [], broadcasts: [], calls: [] };
  const maxBlock = () => db.prepare('SELECT MAX(number) AS m FROM blocks').get().m;
  const rpc = async (m, p = []) => {
    chain.calls.push(m);
    if (m === 'eth_syncing') return false;
    if (m === 'eth_blockNumber') return toHex(chain.head);
    if (m === 'eth_getBlockByNumber') {
      const n = Number(BigInt(p[0]));
      // the node stops answering once the rows above that block are gone (a node restart, a timeout)
      if (chain.failOn === n && maxBlock() === n) throw new Error('connect ECONNREFUSED 127.0.0.1:8545');
      if (n > chain.head) return null;
      return { number: toHex(n), hash: n >= chain.fork ? theirs(n) : ours(n) };
    }
    throw new Error('stand-in: ' + m);
  };
  const deps = {
    db, Q, rpc, meta, setMeta, commonAncestor, log: () => {}, lastSafeHead: null, safeReorgs: 0, ZERO: '0x' + '00'.repeat(20),
    hex: (n) => '0x' + n.toString(16), num: (h) => Number(BigInt(h)), applyFlows: () => {},
    broadcast: (type, body) => chain.broadcasts.push([type, body]),
    status: { recordReorg: (r) => chain.reorgs.push(r) },
    vstats: { onRewind: () => {} }, heavy: { forget: () => {} },
    indexed: Number(meta('last_block')),
  };
  const make = new Function('deps', `let { db, Q, rpc, hex, num, meta, setMeta, commonAncestor, log, lastSafeHead, safeReorgs, broadcast, status, applyFlows, ZERO, vstats, heavy } = deps;
let indexed = deps.indexed;
${REWIND}
return { run: rewindIfReorg, indexed: () => indexed };`);
  return { db, meta, chain, maxBlock, r: make(deps) };
}

test('M1: the rewind keeps the pointer on the last kept block even when the node fails right after the COMMIT', async () => {
  const { db, meta, chain, maxBlock, r } = rewinder();
  chain.failOn = 7;
  await r.run().catch(() => {});
  assert.equal(maxBlock(), 7, 'the blocks after the common block are gone');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM txs WHERE block > 7').get().n, 0);
  assert.equal(meta('last_block'), '7', 'a restart now goes on from the kept block, not from the old tip');
  assert.equal(meta('last_hash'), ours(7), 'the pointer names the hash this index keeps for that block');
  assert.equal(chain.reorgs.length, 1);
  // the next round: the node answers again; the index and the node agree, so no second reorg is recorded
  chain.failOn = null;
  await r.run();
  assert.equal(chain.reorgs.length, 1, 'no reorg that never happened in the public reorg log');
  assert.equal(r.indexed(), 7);
  assert.equal(meta('last_block'), '7');
});

test('M1: a normal rewind moves rows, account counts and pointer together, without asking the node after the COMMIT', async () => {
  const { db, meta, chain, maxBlock, r } = rewinder();
  await r.run();
  assert.equal(maxBlock(), 7);
  assert.equal(r.indexed(), 7);
  assert.equal(meta('last_block'), '7');
  assert.equal(meta('last_hash'), ours(7));
  assert.equal(db.prepare('SELECT txs FROM accounts WHERE addr = ?').get(A).txs, 8, 'three transactions fewer');
  assert.deepEqual(chain.broadcasts, [['reorg', { from: 8 }]]);
  assert.deepEqual(chain.reorgs.map((x) => [x.oldHead, x.ancestor, x.oldHash]), [[10, 7, ours(10)]]);
  // a node whose every block differs: the whole index goes, the pointer says "nothing indexed"
  const all = rewinder();
  all.chain.fork = 0;
  await all.r.run();
  assert.equal(all.maxBlock(), null);
  assert.equal(all.meta('last_block'), '-1');
  assert.equal(all.meta('last_hash'), '');
  assert.equal(all.r.indexed(), -1);
});

test('M1: a statement that fails inside the rewind rolls the whole rewind back and leaves no transaction open', async () => {
  const { db, meta, maxBlock, r } = rewinder();
  db.exec("CREATE TRIGGER stop_delete BEFORE DELETE ON blocks BEGIN SELECT RAISE(ABORT, 'disk I/O error'); END;");
  await assert.rejects(r.run(), /disk I\/O error/);
  assert.doesNotThrow(() => db.exec('BEGIN'), 'no transaction is left open for the next round');
  db.exec('ROLLBACK');
  assert.equal(maxBlock(), 10, 'nothing was removed');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM txs').get().n, 11);
  assert.equal(db.prepare('SELECT txs FROM accounts WHERE addr = ?').get(A).txs, 11, 'the account counts are unchanged');
  assert.equal(meta('last_block'), '10');
  assert.equal(meta('last_hash'), ours(10));
  assert.equal(r.indexed(), 10);
  // the next try (the disk is fine again) goes through
  db.exec('DROP TRIGGER stop_delete');
  await r.run();
  assert.equal(maxBlock(), 7);
  assert.equal(meta('last_block'), '7');
});

// ---------- M2: no raw error text in /api/privacy ----------
const ENTRY = '0x' + '11'.repeat(20);
const POOL = '0x' + '22'.repeat(20);
test('M2: /api/privacy says that the last refresh failed, without the raw text (paths, node answers)', async () => {
  const { createPrivacy } = require('../lib/privacy.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oys-m2-'));
  const RAW = "ENOSPC: no space left on device, open '/opt/oysbio/explorer/data/testnet/privacy/asp-0x1234.json.tmp'";
  const node = { fail: false, logs: [] };
  const rpc = async (m, p = []) => {
    if (node.fail) throw new Error(RAW);
    if (m === 'eth_blockNumber') return '0x64';
    if (m === 'eth_getLogs') return [];
    if (m === 'eth_getBalance') return '0x0';
    if (m === 'eth_call') {
      const to = p[0].to.toLowerCase();
      const abi = to === ENTRY ? ENTRYPOINT_ABI : POOL_ABI;
      const { functionName } = decodeFunctionData({ abi, data: p[0].data });
      const result = { SCOPE: 5n, dead: false, assetConfig: [POOL, 10n ** 18n, 500n, 0n] }[functionName];
      if (result === undefined) throw new Error('stand-in: ' + functionName);
      return encodeFunctionResult({ abi, functionName, result });
    }
    throw new Error('stand-in: ' + m);
  };
  const p = createPrivacy({
    NETWORK: 'testnet', network: { name: 'testnet', symbol: 'OYS', chainId: 69798, testnet: true }, ROOT: dir, DATA_DIR: path.join(dir, 'data'), rpc,
    systemContracts: () => ({ privacy: { entrypoint: ENTRY, pool: POOL, deployBlock: 1 } }), envFor: () => '', httpError, rateLimit: () => {},
    readJson: async () => ({}), clientIp: () => '127.0.0.1', log: (line) => node.logs.push(line),
  });
  try {
    const ok = await p.apiInfo();
    assert.equal(ok.available, true);
    assert.equal(ok.error, null, 'no error while the refresh works');
    // the background refresh fails (a full disk, the node away); the answer within the next seconds comes from what was read
    node.fail = true;
    p.start();
    for (let i = 0; i < 50 && !node.logs.some((l) => l.includes('ENOSPC')); i++) await new Promise((res) => setTimeout(res, 10));
    p.stop();
    assert.ok(node.logs.some((l) => l.includes(RAW)), 'the server log keeps the full text');
    const info = await p.apiInfo();
    assert.equal(info.available, true);
    assert.equal(typeof info.error, 'string', 'the answer still says that the refresh failed');
    assert.ok(!info.error.includes('/opt/') && !info.error.includes('ENOSPC') && !info.error.includes('127.0.0.1'), `raw text in the public answer: ${info.error}`);
  } finally {
    p.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- M3: input that passes the checks is answered 400 or served, never 502 ----------
test('M3: /api/earn/account accepts any letter case, as its check says (a wrong checksum stopped in the encoder: 502)', async () => {
  const { createEarn } = require('../lib/earn.js');
  const STAKING = '0x' + '55'.repeat(20);
  const MIXED = '0xAbCdEf0000000000000000000000000000000001';
  assert.equal(isAddress(MIXED), false, 'a mixed-case address with a wrong checksum');
  assert.throws(() => encodeFunctionData({ abi: EARN_ABI, functionName: 'positionsOf', args: [MIXED] }), /invalid/i, 'what made the server answer 502');
  const asked = [];
  const rpc = async (m, p) => {
    if (m !== 'eth_call') throw new Error('stand-in: ' + m);
    const { functionName, args } = decodeFunctionData({ abi: EARN_ABI, data: p[0].data });
    assert.equal(functionName, 'positionsOf');
    asked.push(args[0]);
    return encodeFunctionResult({ abi: EARN_ABI, functionName, result: [[], []] });
  };
  const E = createEarn({ NETWORK: 'testnet', network: { testnet: true, symbol: 'OYS' }, rpc, systemContracts: () => ({ holderStaking: { address: STAKING } }), envFor: () => '', httpError });
  for (const a of [MIXED, MIXED.toLowerCase(), '0x' + 'AB'.repeat(20)]) {
    const r = await E.apiAccount(a);
    assert.deepEqual(r, { enabled: true, account: a.toLowerCase(), positions: [] });
  }
  assert.equal(asked.length, 3);
  await assert.rejects(E.apiAccount('0x12'), (e) => e.status === 400);
});

const SAFE = '0x' + 'a1'.repeat(20);
const SINGLETON = '0x' + '11'.repeat(20);
const FACTORY = '0x' + '22'.repeat(20);
const CHAIN_ID = 69797;
const OWNER = privateKeyToAccount('0x' + '01'.repeat(32));
const lc = (a) => a.toLowerCase();
const PROXY_FILE = path.join(ROOT, '..', 'contracts', 'vendor', 'safe-1.4.1', 'SafeProxy.json');
const PROXY_CODE = fs.existsSync(PROXY_FILE) ? require(PROXY_FILE).deployedBytecode : null;
const MAX = 2n ** 256n - 1n;
const HUGE = '9'.repeat(78);
function safeNode() {
  const ch = { calls: [] };
  ch.rpc = async (m, p = []) => {
    ch.calls.push(m);
    if (m === 'eth_blockNumber') return '0x3e8';
    if (m === 'eth_getCode') return lc(p[0]) === SAFE && PROXY_CODE ? PROXY_CODE : '0x';
    if (m === 'eth_getStorageAt') return pad(SINGLETON, { size: 32 });
    if (m === 'eth_getBalance') return '0x0';
    if (m === 'eth_getLogs') return [];
    if (m === 'oys_pqAccount') throw Object.assign(new Error('the method oys_pqAccount does not exist/is not available'), { code: -32601 });
    if (m === 'eth_call') {
      const { functionName, args } = decodeFunctionData({ abi: SAFE_ABI, data: p[0].data });
      const result = {
        getOwners: () => [OWNER.address], getThreshold: () => 1n, nonce: () => 0n, VERSION: () => '1.4.1',
        getTransactionHash: () => safeTxHash({ chainId: CHAIN_ID, safe: SAFE, tx: { to: args[0], value: args[1], data: args[2], operation: Number(args[3]), nonce: args[9] } }),
        approvedHashes: () => 1n,
      }[functionName];
      if (!result) throw new Error('stand-in: ' + functionName);
      return encodeFunctionResult({ abi: SAFE_ABI, functionName, result: result() });
    }
    throw new Error('stand-in: ' + m);
  };
  return ch;
}
function msig(ch) {
  const { createMultisig } = require('../lib/multisig.js');
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE tokens (address TEXT PRIMARY KEY, name TEXT, symbol TEXT, decimals INTEGER, kind TEXT, first_block INTEGER);
           CREATE TABLE token_balances (token TEXT, holder TEXT, bal TEXT NOT NULL, rank_key TEXT, PRIMARY KEY (token, holder));`);
  return createMultisig({
    db, rpc: ch.rpc, network: { name: 'mainnet', chainId: CHAIN_ID, symbol: 'OYS' }, httpError, rateLimit: () => {}, readJson: async (r) => r.body, log: () => {}, now: () => Date.now(),
    systemContracts: () => ({
      contracts: { SafeL2: { address: SINGLETON }, SafeProxyFactory: { address: FACTORY, block: 0 }, CompatibilityFallbackHandler: { address: '0x' + '33'.repeat(20) } },
      genesisSafes: [{ address: SAFE }],
    }),
  });
}
async function status(p) {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return { status: e.status, message: e.message };
  }
}

test('M3: a multisig amount above 2^256-1 is refused with 400 before the node is asked', async () => {
  assert.throws(() => encodeFunctionData({ abi: SAFE_ABI, functionName: 'getTransactionHash', args: [SAFE, BigInt(HUGE), '0x', 0, 0n, 0n, 0n, SAFE, SAFE, 0n] }), /IntegerOutOfRange|out of range|not in safe/i, 'what made the server answer 502');
  const tx = { to: '0x' + '44'.repeat(20), value: HUGE, data: '0x', operation: 0, nonce: '0' };
  for (const body of [{ safe: SAFE, tx, signature: '0x' + '00'.repeat(65) }, { safe: SAFE, tx, approvedBy: OWNER.address }]) {
    const ch = safeNode();
    const r = await status(msig(ch).apiPropose({ body }));
    assert.equal(r.status, 400, JSON.stringify(r));
    assert.match(r.message, /too large/);
    assert.deepEqual(ch.calls, [], 'refused before any node call');
  }
});

test('M3: with a real Safe the amount above 2^256-1 gets 400, the largest amount still goes through', { skip: PROXY_CODE ? false : 'needs contracts/vendor of the full repository' }, async () => {
  assert.equal(keccak256(PROXY_CODE), '0xd7d408ebcd99b2b70be43e20253d6d92a8ea8fab29bd3be7f55b10032331fb4c');
  const huge = { to: '0x' + '44'.repeat(20), value: HUGE, data: '0x', operation: 0, nonce: '0' };
  {
    const M = msig(safeNode());
    const sig = await OWNER.signTypedData(safeTxTypedData({ chainId: CHAIN_ID, safe: SAFE, tx: { ...huge, value: MAX.toString() } }));
    const r1 = await status(M.apiPropose({ body: { safe: SAFE, tx: huge, signature: sig } }));
    assert.equal(r1.status, 400, `propose with a signature: ${JSON.stringify(r1)}`);
    const r2 = await status(M.apiPropose({ body: { safe: SAFE, tx: huge, approvedBy: OWNER.address } }));
    assert.equal(r2.status, 400, `propose approved on chain: ${JSON.stringify(r2)}`);
  }
  {
    const M = msig(safeNode());
    const tx = { ...huge, value: MAX.toString() };
    const sig = await OWNER.signTypedData(safeTxTypedData({ chainId: CHAIN_ID, safe: SAFE, tx }));
    const ok = await M.apiPropose({ body: { safe: SAFE, tx, signature: sig } });
    assert.equal(ok.ok, true);
    assert.equal(ok.signer, lc(OWNER.address));
  }
});

// ---------- M4: the ABI cache has a limit ----------
test('M4: the ABI cache of the API keeps at most its limit, the oldest entries go first, a verified contract is read again', () => {
  const src = block('  const abiCache = new Map();', 'abiCache and abiOf');
  assert.match(src, /function abiOf\(address\)/);
  const VERIFIED = '0x' + 'ce'.repeat(20);
  const abi = [{ type: 'function', name: 'ping', inputs: [], outputs: [], stateMutability: 'view' }, { type: 'event', name: 'Pong', inputs: [], anonymous: false }];
  let reads = 0;
  const Q = { contract: { get: (a) => { reads++; return a === VERIFIED ? { abi: JSON.stringify(abi), name: 'Pinger' } : undefined; } } };
  const { abiOf, abiCache } = new Function('Q', 'toFunctionSelector', 'toEventSelector', `${src}\nreturn { abiOf, abiCache };`)(Q, toFunctionSelector, toEventSelector);
  assert.equal(abiOf(VERIFIED).name, 'Pinger');
  for (let i = 0; i < 6000; i++) abiOf('0x' + i.toString(16).padStart(40, '0'));
  assert.ok(abiCache.size <= 5000, `entries kept: ${abiCache.size}`);
  assert.equal(abiCache.has(VERIFIED), false, 'the oldest entry went first');
  const again = abiOf(VERIFIED);
  assert.equal(again.name, 'Pinger');
  assert.ok(again.fns.has(toFunctionSelector('ping()')));
  const before = reads;
  abiOf(VERIFIED);
  assert.equal(reads, before, 'a cached entry is not read again');
});
