// Continuous audit 22 Dec 2026, explorer modules (audit/continuous-20261222/explorer-modules.md): M1 to M8 and the
// log line in privacy.js. Behaviour where a module can run on stubs; the order of checks in the source where a test
// would need a local chain (mining, the privacy relay).
//   node --test explorer/test/continuous-20261222b-modules.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXPLORER = path.resolve(HERE, '..');
const require = createRequire(import.meta.url);
const src = (f) => fs.readFileSync(path.join(EXPLORER, f), 'utf8');
const httpError = (code, message) => Object.assign(new Error(message), { status: code, code });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- M1: Treasury / timelock holdings are listed tokens only ----
test('M1: governance holdings show listed tokens only, picked before the cap of 20', () => {
  const { createGovernance } = require('../lib/governance.js');
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT);
    CREATE TABLE multisig_proposals (safe_tx_hash TEXT, safe TEXT, nonce INTEGER, tx TEXT, proposer TEXT, note TEXT, created_at INTEGER);
    CREATE TABLE multisig_signatures (safe_tx_hash TEXT, owner TEXT, signature TEXT, created_at INTEGER);
    CREATE TABLE tokens (address TEXT PRIMARY KEY, symbol TEXT, decimals INTEGER, kind TEXT);
    CREATE TABLE token_balances (holder TEXT, token TEXT, bal TEXT);`);
  const treasury = '0x' + '7'.repeat(40);
  const real = '0x' + 'a'.repeat(40);
  const addr = (i) => '0x' + i.toString(16).padStart(40, '0');
  // 30 spoof tokens whose symbols sort before the real one ("AAA..." < "USDT"), one named like the real one
  for (let i = 1; i <= 30; i++) {
    db.prepare("INSERT INTO tokens VALUES (?, ?, 18, 'ERC-20')").run(addr(i), i === 1 ? 'USDT' : `AAA${String(i).padStart(2, '0')}`);
    db.prepare('INSERT INTO token_balances VALUES (?, ?, ?)').run(treasury, addr(i), '1000000000000000000000000');
  }
  db.prepare("INSERT INTO tokens VALUES (?, 'WOYS', 18, 'ERC-20')").run(real);
  db.prepare('INSERT INTO token_balances VALUES (?, ?, ?)').run(treasury, real, '5');
  const reg = { governance: { timelocks: [{ address: '0x' + '1'.repeat(40), proposer: '0x' + '2'.repeat(40) }], treasury: [{ address: treasury, label: 'Treasury' }] }, swap: { woys: real, listed: [] } };
  const G = createGovernance({ db, rpc: async () => { throw new Error('no node'); }, systemContracts: () => reg, network: { chainId: 1, name: 'test' }, labels: {}, log: () => {} });
  const cfg = G.config();
  assert.ok(cfg.listed.has(real));
  const held = G.heldListed(cfg, treasury);
  assert.deepEqual(held.map((t) => t.token), [real]);
  assert.equal(held[0].balance, '5');
  // the SQL no longer cuts at 20 rows sorted by symbol before the listed filter
  assert.doesNotMatch(src('lib/governance.js'), /ORDER BY t\.symbol LIMIT 20"/);
  assert.equal((src('lib/governance.js').match(/tokens: heldListed\(cfg, t\.address\)/g) || []).length, 2);
});

// ---- M8: one computation at a time, and route limits ----
test('M8: parallel /governance, /staking and /earn requests share one computation', async () => {
  const counting = () => {
    const n = { calls: 0 };
    n.rpc = async () => {
      n.calls++;
      await sleep(30);
      throw new Error('node down');
    };
    return n;
  };
  {
    const { createGovernance } = require('../lib/governance.js');
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT); CREATE TABLE multisig_proposals (safe_tx_hash TEXT, safe TEXT, nonce INTEGER, tx TEXT, proposer TEXT, note TEXT, created_at INTEGER);
      CREATE TABLE multisig_signatures (safe_tx_hash TEXT, owner TEXT, signature TEXT, created_at INTEGER); CREATE TABLE tokens (address TEXT, symbol TEXT, decimals INTEGER, kind TEXT); CREATE TABLE token_balances (holder TEXT, token TEXT, bal TEXT);`);
    const n = counting();
    const reg = { governance: { timelocks: [{ address: '0x' + '1'.repeat(40), proposer: '0x' + '2'.repeat(40) }] } };
    const G = createGovernance({ db, rpc: n.rpc, systemContracts: () => reg, network: { chainId: 1, name: 'test' }, labels: {}, log: () => {} });
    const all = await Promise.allSettled(Array.from({ length: 20 }, () => G.apiGovernance()));
    assert.ok(all.every((r) => r.status === 'rejected'));
    assert.equal(n.calls, 1, 'one latest-block read for 20 parallel requests');
    await assert.rejects(G.apiGovernance());
    assert.equal(n.calls, 2, 'a failed computation is not kept');
  }
  const addr = '0x' + '5'.repeat(40);
  {
    const { createEarn } = require('../lib/earn.js');
    const n = counting();
    const E = createEarn({ NETWORK: 'testnet', network: { testnet: true, symbol: 'OYS' }, rpc: n.rpc, systemContracts: () => ({ holderStaking: { address: addr } }), envFor: () => '', httpError });
    await Promise.allSettled(Array.from({ length: 20 }, () => E.apiInfo()));
    const one = n.calls;
    assert.ok(one > 0 && one <= 12, `one computation's calls (${one})`);
  }
  {
    const { createStaking } = require('../lib/staking.js');
    const n = counting();
    const S = createStaking({ NETWORK: 'testnet', network: { testnet: true, symbol: 'OYS' }, rpc: n.rpc, systemContracts: () => ({ staking: { address: addr } }), envFor: () => '', httpError, getSigners: async () => null, log: () => {} });
    await Promise.allSettled(Array.from({ length: 20 }, () => S.apiInfo()));
    assert.ok(n.calls > 0 && n.calls <= 14, `one computation's calls (${n.calls})`);
  }
});

test('M8: /staking, /staking/operator, /governance and /earn/account have a per-connection limit', () => {
  const s = src('server.js');
  assert.match(s, /p === '\/governance'\) \{\s*rateLimit\(req, 'governance', 60, 60\)/);
  assert.match(s, /p === '\/staking'\) \{\s*rateLimit\(req, 'staking', 60, 60\)/);
  assert.match(s, /earn\\\/account[^\n]*\{\s*rateLimit\(req, 'earn-account', 60, 60\)/);
  assert.match(s, /staking\\\/operator[^\n]*\{\s*rateLimit\(req, 'staking-operator', 60, 60\)/);
});

// ---- M2 / M3: mining relayer ----
test('M2: the mining relayer reserves the digest and the counters before its first await after the checks', () => {
  const s = src('lib/mining.js');
  const body = s.slice(s.indexOf('async function apiSubmit'), s.indexOf('function metrics()'));
  const reserve = body.indexOf('recentDigests.set(digest');
  const boost = body.indexOf("'boostOf'");
  assert.ok(reserve > 0 && boost > reserve, 'digest reserved before boostOf');
  assert.ok(body.indexOf('hit.n++') < boost && body.indexOf('day.n++') < boost, 'hour and day counts reserved before boostOf');
  assert.ok(body.indexOf('recentDigests.has(digest)') < reserve);
  // a refusal gives them back; only one place counts the day
  assert.match(body, /const release = \(\) => \{[\s\S]*recentDigests\.delete\(digest\)[\s\S]*hit\.n--[\s\S]*day\.n--/);
  assert.equal((body.match(/day\.n\+\+/g) || []).length, 1);
});

test('M3: the mining relayer goes back to the chain pending nonce when a transaction was dropped', () => {
  const { createMining } = require('../lib/mining.js');
  const lines = [];
  const M = createMining({ NETWORK: 'testnet', network: { testnet: true, chainId: 1 }, ROOT: fs.mkdtempSync(path.join(os.tmpdir(), 'oys-m3-')), rpc: async () => null, systemContracts: () => null, envFor: () => '', httpError, rateLimit: () => {}, readJson: async () => ({}), clientIp: () => '127.0.0.1', log: (l) => lines.push(l) });
  const N = M._nonce;
  const t = 1_000_000;
  assert.equal(N.pick(5, t), 5);
  N.set(8); // three sent, the node shows 5 pending: wait a little first (the node may lag right after a send)
  assert.equal(N.pick(5, t), 8);
  assert.equal(N.pick(5, t + 20_000), 8);
  assert.equal(N.pick(5, t + 31_000), 5, 'back to the chain nonce after the gap lasted 30 s');
  assert.equal(N.get(), null);
  assert.ok(lines.some((l) => /nonce went back from 8 to the chain's pending 5/.test(l)));
  N.set(8);
  assert.equal(N.pick(9, t + 40_000), 9, 'the node ahead of us: its nonce');
});

// ---- M4: privacy relay ----
test('M4: the privacy relay has a minimum, holds nullifiers in flight, reserves counts first, waits for receipts outside the queue', () => {
  const s = src('lib/privacy.js');
  assert.match(s, /RELAY_MIN_AMOUNT = BigInt\(Math\.round\(num\('PRIVACY_RELAY_MIN', 1\)/);
  const body = s.slice(s.indexOf('async function apiRelay'), s.indexOf('function metrics()'));
  assert.match(body, /proof\.pubSignals\[2\] < RELAY_MIN_AMOUNT\) throw httpError\(400/);
  const reserve = body.indexOf('inflight.add(nullifier)');
  const simulate = body.indexOf("rpc('eth_call'");
  assert.ok(reserve > 0 && simulate > reserve, 'nullifier reserved before the simulation');
  assert.ok(body.indexOf('inflight.has(nullifier)') < reserve);
  assert.ok(body.indexOf('day.n++') < simulate && body.indexOf('hit.n++') < simulate);
  assert.match(body, /finally \{\s*inflight\.delete\(nullifier\);/);
  // the fee must cover the gas, checked before signing
  assert.match(body, /if \((?:want > 0n && )?fee < gas \* gasPrice\) throw httpError\(400/);
  assert.match(s, /if \(check\) check\(BigInt\(gas\), BigInt\(fee\)\);\s*(?:const nonce = nonces\.pick\([^;]*\);\s*)?const raw = await account\.signTransaction/); // OYS-1006: the local nonce is picked in between
  // the serial queue only sends; the receipt is waited for after it (relay and postman)
  assert.match(body, /const hash = await serial\([\s\S]*?\}\);\s*\{\s*const r = await waitReceipt\(hash\);/);
  assert.match(s, /const sent = await serial\(\(\) => sendRaw\(postman[\s\S]*?\);\s*const r = await waitReceipt\(sent\);/);
  assert.doesNotMatch(s.slice(s.indexOf('async function sendRaw'), s.indexOf('async function waitReceipt')), /eth_getTransactionReceipt/);
  // Info: the log line is in English
  assert.doesNotMatch(s, /dibatalkan/);
  assert.match(s, /updateRoot was reverted/);
  assert.match(s, /minAmount: formatEther\(RELAY_MIN_AMOUNT\)/);
});

// ---- M5, M6, M7: intents ----
function intents({ rpc = async () => null, reg = null, bridge = null, extra = {} } = {}) {
  const { createIntents } = require('../lib/intents.js');
  const db = new DatabaseSync(':memory:');
  const I = createIntents({
    NETWORK: 'testnet', network: { chainId: 69798, testnet: true, symbol: 'OYS', name: 'test' }, ROOT: EXPLORER, db, rpc, systemContracts: () => reg, envFor: () => '', httpError,
    rateLimit: () => {}, readJson: async (r) => r.body, log: () => {}, swap: null, bridge, solverKey: '0x' + '11'.repeat(32), depositWait: { waitMs: 200, stepMs: 50 }, ...extra,
  });
  return { I, db };
}
const DEP = '0x' + 'd'.repeat(40);
function addQuote(db, status = 'PENDING_DEPOSIT') {
  db.prepare(`INSERT INTO intents_quotes (id, deposit, terms, created, deadline, token_in, token_out, amount_in, amount_out, min_out, action, status, updated)
              VALUES ('q1', ?, '{}', 1, 9999999999, 'native', 'native', '1', '1', '1', 0, ?, 1)`).run(DEP, status);
}
const pad = (a) => '0x' + a.slice(2).padStart(64, '0');
const H = (c) => '0x' + c.repeat(64);

test('M5: a reported deposit transaction is stored only when its receipt paid the deposit address on that network', async () => {
  const receipts = {
    [H('1')]: { status: '0x1', to: '0x' + '9'.repeat(40), logs: [] }, // paid someone else
    [H('2')]: { status: '0x0', to: DEP, logs: [] }, // failed
    [H('3')]: { status: '0x1', to: '0x' + '9'.repeat(40), logs: [{ topics: [H('e'), pad('0x' + '8'.repeat(40)), pad(DEP)], data: '0x' }] }, // token Transfer to it
    [H('4')]: { status: '0x1', to: DEP, logs: [] }, // the coin to it
  };
  const rpc = async (m, [h]) => (m === 'eth_getTransactionReceipt' ? receipts[h] || null : null);
  const { I, db } = intents({ rpc });
  addQuote(db);
  const report = (txHash, chain = 'oysbio') => I.apiDepositTx({ body: { depositAddress: DEP, txHash, chain } });
  await assert.rejects(report(H('5')), (e) => e.status === 400, 'a hash the node does not know');
  await assert.rejects(report(H('1')), (e) => e.status === 400);
  await assert.rejects(report(H('2')), (e) => e.status === 400);
  await assert.rejects(report(H('3'), 'remote'), (e) => e.status === 400, 'no bridge to read the other network');
  assert.equal(I.apiStatus(DEP).txs.deposit, null);
  const s = await report(H('3'));
  assert.equal(s.txs.deposit, H('3'));
  assert.equal(s.status, 'KNOWN_DEPOSIT_TX');
  // first valid report stays
  const again = await report(H('4'));
  assert.equal(again.txs.deposit, H('3'));
});

test('M5: a pending deposit is waited for; one from the other network is read there', async () => {
  let mined = false;
  const rpc = async (m) => (m === 'eth_getTransactionReceipt' ? (mined ? { status: '0x1', to: DEP, logs: [] } : null) : m === 'eth_getTransactionByHash' ? { hash: H('6') } : null);
  const { I, db } = intents({ rpc });
  addQuote(db);
  setTimeout(() => { mined = true; }, 80);
  assert.equal((await I.apiDepositTx({ body: { depositAddress: DEP, txHash: H('6'), chain: 'oysbio' } })).txs.deposit, H('6'));
  // the bridge's transfer on the other network: the recipient is in a log topic there
  const remote = async (m, [h]) => (m === 'eth_getTransactionReceipt' && h === H('7') ? { status: '0x1', to: '0x' + '3'.repeat(40), logs: [{ topics: [H('f'), pad('0x' + '0'.repeat(39) + '1'), pad(DEP)], data: '0x' }] } : null);
  const b = intents({ rpc: async () => null, bridge: { remoteRpc: remote } });
  addQuote(b.db);
  await assert.rejects(b.I.apiDepositTx({ body: { depositAddress: DEP, txHash: H('7'), chain: 'oysbio' } }), (e) => e.status === 400, 'not on this network');
  const s = await b.I.apiDepositTx({ body: { depositAddress: DEP, txHash: H('7'), chain: 'remote' } });
  assert.equal(s.txs.deposit, H('7'));
  assert.equal(s.txs.depositChain, 'remote');
});

test('M6: the intents keeper waits briefly for receipts, follows them in later ticks, and caps work per tick', () => {
  const s = src('lib/intents.js');
  assert.match(s, /receiptWaitMs = 8000, maxPerTick = 200, tickBudgetMs = 20000/);
  assert.doesNotMatch(s, /for \(let i = 0; i < 90; i\+\+\)/);
  assert.match(s, /if \(await followUp\(q, now\)\) return;/);
  assert.equal((s.match(/return afterSend\(q, r, now, /g) || []).length, 3, 'refund, solver execute and router execute');
  const tick = s.slice(s.indexOf('async function tick'), s.indexOf('function start()'));
  assert.match(tick, /const work = first\.concat\(waiting\.slice\(from\), waiting\.slice\(0, from\)\)\.slice\(0, maxPerTick\)/);
  assert.match(tick, /if \(Date\.now\(\) - t0 > tickBudgetMs\) break;/);
});

test('M7: solver mode does not start without a TWAP and deviation cap', async () => {
  const lines = [];
  const reg = { intents: { status: 'live', mode: 'solver', verifier: '0x' + '4'.repeat(40), deposits: '0x' + '5'.repeat(40), tokens: [], solver: '0x' + '6'.repeat(40) } };
  const { I } = intents({ reg, extra: { log: (l) => lines.push(l) } });
  await assert.rejects(I.apiQuote({ body: {} }), (e) => e.status === 503 && /solver mode is switched off/.test(e.message));
  I.start();
  I.stop();
  assert.ok(lines.some((l) => /refusing to start: .*TWAP/.test(l)));
  assert.equal(await I.tick(), undefined);
});
