// explorer/lib/chainstats.js (the Stats page) against a small index in memory: days, kinds of transactions, fees,
// new addresses and contracts, the window against the one before it, the top lists, and the cache.
//   node --test explorer/test/chainstats.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

const require = createRequire(import.meta.url);
const { createChainStats } = require('../lib/chainstats.js');

const DAY = 86400;
const NOW = 20000 * DAY + 3600; // one hour into day 20000
const A = (n) => '0x' + String(n).padStart(40, '0');

function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE txs (hash TEXT PRIMARY KEY, block INTEGER, idx INTEGER, ts INTEGER, sender TEXT, recipient TEXT, value TEXT, status INTEGER, contract TEXT, gas_used TEXT, fee TEXT, burned TEXT, method TEXT);
    CREATE TABLE transfers (tx TEXT, log_idx INTEGER, block INTEGER, ts INTEGER, token TEXT, sender TEXT, recipient TEXT, value TEXT, token_id TEXT, PRIMARY KEY (tx, log_idx));
    CREATE TABLE tokens (address TEXT PRIMARY KEY, name TEXT, symbol TEXT, decimals INTEGER, kind TEXT, first_block INTEGER);
    CREATE TABLE internal_txs (tx TEXT, idx INTEGER, block INTEGER, ts INTEGER, type TEXT, depth INTEGER, sender TEXT, recipient TEXT, value TEXT, error TEXT, PRIMARY KEY (tx, idx));
    CREATE TABLE blocks (number INTEGER PRIMARY KEY, hash TEXT, ts INTEGER, signer TEXT, inturn INTEGER, vote_addr TEXT, vote_auth INTEGER);
    CREATE TABLE token_balances (token TEXT, holder TEXT, bal TEXT NOT NULL, rank_key TEXT, PRIMARY KEY (token, holder));
    CREATE TABLE accounts (addr TEXT PRIMARY KEY, txs INTEGER NOT NULL DEFAULT 0, wei TEXT, rank_key TEXT, dirty INTEGER NOT NULL DEFAULT 1, checked INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE contracts (address TEXT PRIMARY KEY, name TEXT, file TEXT, compiler TEXT, optimizer INTEGER, runs INTEGER, evm_version TEXT, via_ir INTEGER, match TEXT, abi TEXT, sources TEXT, settings TEXT, constructor_args TEXT, constructor_decoded TEXT, license TEXT, verified_by TEXT, verified_at INTEGER);
  `);
  // a block every 3 seconds is too many for a test: 10 blocks a day from day 19990 to now
  let num = 0;
  const insB = db.prepare('INSERT INTO blocks (number, hash, ts, signer) VALUES (?, ?, ?, ?)');
  for (let d = 19990; d <= 20000; d++) for (let i = 0; i < 10; i++) insB.run(num++, '0x', d * DAY + i * 300, A(900));
  insB.run(num++, '0x', NOW - 3, A(900));
  const insT = db.prepare('INSERT INTO txs VALUES (?, ?, 0, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)');
  let h = 0;
  const tx = (ts, from, to, { method = null, contract = null, gas = 21000, fee = 21000e9, burned = 21000e9 } = {}) => insT.run('0x' + (h++), 1, ts, from, to, '0', contract, String(gas), String(fee), String(burned), method);
  // day 19996 (previous 3-day window): 2 transfers
  tx(19996 * DAY + 10, A(1), A(2)); tx(19996 * DAY + 20, A(1), A(3));
  // day 19998: a deployment and a call
  tx(19998 * DAY + 10, A(1), null, { method: '0x60806040', contract: A(50), gas: 500000, fee: 500000e9 });
  tx(19998 * DAY + 20, A(4), A(50), { method: '0xa9059cbb', gas: 60000, fee: 60000e9 });
  // day 20000 (today): 3 calls to the same contract from two senders, one transfer in the last five minutes
  for (let i = 0; i < 3; i++) tx(20000 * DAY + 100 + i, i ? A(4) : A(5), A(50), { method: '0xa9059cbb', gas: 50000, fee: 50000e9 });
  tx(NOW - 60, A(5), A(6));
  db.prepare("INSERT INTO internal_txs VALUES ('0x9', 0, 1, ?, 'CREATE2', 1, ?, ?, '0', NULL)").run(20000 * DAY + 200, A(50), A(51));
  db.prepare("INSERT INTO contracts (address, name, match, verified_at) VALUES (?, 'Coin', 'exact', ?)").run(A(50), 19999 * DAY + 5);
  db.prepare("INSERT INTO tokens VALUES (?, 'Test Coin', 'TC', 18, 'ERC-20', 25)").run(A(50));
  db.prepare("INSERT INTO transfers VALUES ('0x3', 0, 1, ?, ?, ?, ?, '5', NULL)").run(19998 * DAY + 20, A(50), A(4), A(7));
  db.prepare("INSERT INTO token_balances VALUES (?, ?, '5', 'x')").run(A(50), A(7));
  for (const a of [1, 2, 3, 4, 5, 6, 7]) db.prepare('INSERT INTO accounts (addr) VALUES (?)').run(A(a));
  return db;
}

test('chain stats: days, kinds of transactions, fees, gas, new addresses and contracts, window against the one before', async () => {
  let calls = 0;
  const rpc = async (m) => { calls++; if (m === 'eth_feeHistory') return { baseFeePerGas: ['0x3b9aca00', '0x3b9aca00'], reward: [['0x0', '0x1', '0x2'], ['0x0', '0x3', '0x4']] }; throw new Error(m); };
  const S = createChainStats({ db: makeDb(), rpc, labelFor: (a) => (a === A(50) ? 'Test contract' : null), network: { name: 'OysBio Chain', symbol: 'OYS', chainId: 69797 }, signers: async () => [A(900)], now: () => NOW * 1000 });
  const s = await S.apiChainStats(new URLSearchParams('days=7'));
  assert.equal(s.window, '7');
  assert.equal(s.daily.length, 7);
  assert.equal(s.daily[s.daily.length - 1].day, 20000 * DAY);
  const today = s.daily[s.daily.length - 1];
  assert.deepEqual([today.txs, today.calls, today.coin, today.deploys], [4, 3, 1, 0]);
  assert.equal(today.blocks, 11);
  assert.equal(today.newContracts, 1, 'the CREATE2 of a factory counts');
  const d98 = s.daily.find((d) => d.day === 19998 * DAY);
  assert.deepEqual([d98.deploys, d98.calls, d98.newContracts, d98.tokenTransfers], [1, 1, 1, 1]);
  assert.equal(s.daily.find((d) => d.day === 19999 * DAY).verified, 1);
  assert.equal(s.sums.txs, 8);
  assert.ok(Math.abs(s.sums.fees - (2 * 21000 + 500000 + 60000 + 150000 + 21000) * 1e-9) < 1e-12);
  assert.equal(s.sums.active, 3, 'distinct senders in the window (A1, A4, A5)');
  assert.equal(s.sums.newAccounts, 8, 'addresses first seen in the window (A1-A6, the contract A50, the token receiver A7)');
  assert.equal(s.now.txs5m, 1);
  assert.equal(s.now.gas.base, 1, 'base fee in gwei');
  assert.equal(s.totals.txs, 8);
  assert.equal(s.totals.contracts, 2);
  assert.equal(s.totals.validators, 1);
  assert.equal(s.busiest[0].address, A(50));
  assert.deepEqual([s.busiest[0].txs, s.busiest[0].callers, s.busiest[0].label, s.busiest[0].verified], [4, 2, 'Test contract', true]);
  assert.equal(s.gasHeavy[0].address, A(50));
  assert.equal(s.topSpenders[0].address, A(1));
  assert.deepEqual([s.topTokens[0].symbol, s.topTokens[0].transfers, s.topTokens[0].holders], ['TC', 1, 1]);
  const s3 = await S.apiChainStats(new URLSearchParams('days=7'));
  assert.equal(s3, s, 'cached five minutes');
  const before = calls;
  const all = await S.apiChainStats(new URLSearchParams('days=all'));
  assert.equal(all.window, 'all');
  assert.equal(all.daily[0].day, 19990 * DAY, 'all starts at the first block after genesis');
  assert.equal(all.change, null);
  assert.ok(calls > before);
});

test('chain stats: the contracts of the genesis block count, and blocks without a transaction do not make gas look free', async () => {
  const rpc = async (m) => {
    if (m === 'eth_feeHistory') return { baseFeePerGas: ['0x7', '0x7', '0x7'], gasUsedRatio: [0, 0], reward: [['0x0', '0x0', '0x0'], ['0x0', '0x0', '0x0']] };
    if (m === 'eth_gasPrice') return '0x3b9aca07';
    throw new Error(m);
  };
  const opts = { rpc, labelFor: () => null, network: { name: 'X', symbol: 'X', chainId: 1 }, now: () => NOW * 1000 };
  const s = await createChainStats({ db: makeDb(), ...opts, genesisContracts: 32 }).apiChainStats(new URLSearchParams('days=7'));
  assert.equal(s.totals.contracts, 34, 'two created by transactions, 32 in the genesis block');
  assert.deepEqual([s.now.gas.slow, s.now.gas.average, s.now.gas.fast], [1.000000007, 1.000000007, 1.000000007], 'the price the node suggests');
  const busy = async (m) => (m === 'eth_feeHistory' ? { baseFeePerGas: ['0x7'], gasUsedRatio: [0, 0.1], reward: [['0x0', '0x0', '0x0'], ['0x3b9aca00', '0x77359400', '0xb2d05e00']] } : null);
  const b = await createChainStats({ db: makeDb(), ...opts, rpc: busy }).apiChainStats(new URLSearchParams('days=7'));
  assert.deepEqual([b.now.gas.slow, b.now.gas.average, b.now.gas.fast], [1.000000007, 2.000000007, 3.000000007], 'only the block with a transaction counts');
});

test('chain stats: an unknown window falls back to 30 days, and the window before is compared', async () => {
  const S = createChainStats({ db: makeDb(), rpc: async () => { throw new Error('down'); }, labelFor: () => null, network: { name: 'X', symbol: 'X', chainId: 1 }, now: () => NOW * 1000 });
  const s = await S.apiChainStats(new URLSearchParams('days=__proto__'));
  assert.equal(s.window, '30');
  assert.equal(s.now.gas, null, 'no fee history: no gas tiers, no failure');
  const w = await S.apiChainStats(new URLSearchParams('days=7'));
  assert.ok(w.previous && w.change);
  const w3 = createChainStats({ db: makeDb(), rpc: async () => ({}), labelFor: () => null, network: { name: 'X', symbol: 'X', chainId: 1 }, now: () => NOW * 1000 });
  const s7 = await w3.apiChainStats(new URLSearchParams('days=7'));
  assert.equal(s7.previous.txs, 0);
  assert.equal(s7.change.txs, null, 'no change in percent against an empty window');
});
