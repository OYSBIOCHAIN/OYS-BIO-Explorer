// The free name relay after round 4 of 24 Dec 2026 (audit/agents-20261224/round4/findings.md), against a stand-in node (no
// chain): a relayed transaction that reverts because a copy got in first is no failure of the wallet (OYS-1204), /held
// answers are cached until a names log names the address (OYS-1205), "had a name before" finds the log past 500 other rows
// (OYS-1212), and a reservation is relayed once in 72 hours (OYS-1213).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import * as N from '../web/src/lib/names.js';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite');
const { decodeFunctionData, encodeFunctionResult, encodeEventTopics, encodeAbiParameters, parseAbi, keccak256, toHex } = require('viem');
const { privateKeyToAccount, generatePrivateKey } = require('viem/accounts');
const { createNames } = require('../lib/names-relay.js');

const NAMES = '0x' + '5a'.repeat(20);
const ZERO = '0x' + '0'.repeat(40);
const ABI = parseAbi([
  'function difficulty() view returns (uint8)', 'function period() view returns (uint64)', 'function grace() view returns (uint64)',
  'function fee() view returns (uint256)', 'function feeVault() view returns (address)', 'function VERSION() view returns (string)',
  'function expiryOf(string name) view returns (uint64)', 'function commits(bytes32 commitment) view returns (uint64 block, uint64 time)',
  'function namesOf(address owner, uint256 start, uint256 max) view returns (string[] names, uint64[] expiries, uint256 total)',
  'function heldBy(address addr) view returns (string name, uint64 expiry)',
  'function registrationFee(address owner) view returns (uint256)',
  'function freeRenewalFrom(address owner) view returns (uint64)',
  'event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)',
  'event Registered(bytes32 indexed key, string name, address indexed owner, uint64 expiry, uint256 paid)',
  'event Released(bytes32 indexed key, string name, address indexed owner)',
  'event Committed(bytes32 indexed commitment, address indexed sender)',
]);
const GWEI = 1_000_000_000n;
const keepAlive = setInterval(() => {}, 1000);
after(() => clearInterval(keepAlive));
const httpError = (status, message) => Object.assign(new Error(message), { status });
async function refused(p, status, re) {
  try { await p; } catch (e) { assert.equal(e.status, status, e.message); if (re) assert.match(e.message, re); return e; }
  assert.fail('expected a refusal');
}
const nowS = () => Math.floor(Date.now() / 1000);

// a stand-in node; calls[method] counts the calls (eth_call per function name)
function node(over = {}) {
  const st = { price: 1n * GWEI, gas: 46_000n, sent: [], receipts: {}, logs: [], latest: 1000, tokens: {}, primary: {}, fee: {}, calls: {}, ...over };
  st.rpc = async (method, params = []) => {
    if (method === 'eth_call') {
      const { functionName, args } = decodeFunctionData({ abi: ABI, data: params[0].data });
      st.calls[functionName] = (st.calls[functionName] || 0) + 1;
      let v;
      if (functionName === 'namesOf') {
        const all = st.tokens[args[0].toLowerCase()] || [];
        const win = all.slice(Number(args[1]), Number(args[1] + args[2]));
        v = [win.map((t) => t.name), win.map((t) => t.expiry), BigInt(all.length)];
      } else if (functionName === 'heldBy') v = st.primary[args[0].toLowerCase()] || ['', 0n];
      else if (functionName === 'registrationFee') v = st.fee[args[0].toLowerCase()] || 0n;
      else if (functionName === 'freeRenewalFrom') v = 0n;
      else v = { difficulty: 8, period: 86400n * 365n, grace: 86400n * 30n, fee: 10n ** 21n, feeVault: '0x' + '11'.repeat(20), VERSION: '1.5.0', expiryOf: 0n, commits: [0n, 0n] }[functionName];
      return encodeFunctionResult({ abi: ABI, functionName, result: v });
    }
    st.calls[method] = (st.calls[method] || 0) + 1;
    if (method === 'eth_estimateGas') return toHex(st.gas);
    if (method === 'eth_getTransactionCount') return toHex(st.sent.length);
    if (method === 'eth_gasPrice') return toHex(st.price);
    if (method === 'eth_getBalance') return toHex(10n ** 18n);
    if (method === 'eth_sendRawTransaction') { const h = keccak256(params[0]); st.sent.push(h); return h; }
    if (method === 'eth_getTransactionReceipt') return st.receipts[params[0]] || null;
    if (method === 'eth_blockNumber') return toHex(st.latest);
    if (method === 'eth_getBlockByNumber') return { number: params[0], timestamp: toHex(nowS() - 3600) };
    if (method === 'eth_getLogs') {
      if (st.logsDown) throw new Error('logs down');
      // like a node: the block range, and the topics when the request gives them
      const want = params[0].topics || [];
      return st.logs.filter((l) => Number(l.blockNumber) >= Number(params[0].fromBlock) && Number(l.blockNumber) <= Number(params[0].toBlock)
        && want.every((w, i) => w === null || (Array.isArray(w) ? w.map((x) => x.toLowerCase()).includes(String(l.topics[i] || '').toLowerCase()) : String(w).toLowerCase() === String(l.topics[i] || '').toLowerCase())));
    }
    throw new Error(`stand-in: ${method}`);
  };
  return st;
}
function relay({ testnet = false, env = {}, st = node() } = {}) {
  const network = { name: testnet ? 'testnet' : 'mainnet', testnet, chainId: testnet ? 69798 : 69797, symbol: 'OYS' };
  const db = new DatabaseSync(':memory:');
  const logs = [];
  const limits = [];
  const n = createNames({
    NETWORK: network.name, network, ROOT: os.tmpdir(), DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'names-r4-')), db, rpc: st.rpc,
    systemContracts: () => ({ contracts: { OysBioNames: { address: NAMES, block: 1 } } }), envFor: (k) => ({ NAMES_RELAY_RPC_MS: '300', NAMES_RELAY_COMMIT_BITS: '0', ...env })[k], httpError,
    rateLimit: (req, bucket) => limits.push(bucket), readJson: async (r) => r.body, clientIp: (r) => r.ip, log: (m) => logs.push(m), relayAccount: privateKeyToAccount(generatePrivateKey()),
  });
  return { n, st, db, logs, limits, chainId: network.chainId };
}
const keyOf = (name) => '0x' + BigInt(N.nameTokenId(name)).toString(16).padStart(64, '0');
let txN = 0;
function logOf(eventName, args, data, block) {
  txN++;
  return { address: NAMES, blockNumber: toHex(block), logIndex: toHex(txN), transactionHash: '0x' + txN.toString(16).padStart(64, 'c'), data, topics: encodeEventTopics({ abi: ABI, eventName, args }) };
}
const registered = (name, owner, block) => logOf('Registered', { key: keyOf(name), owner }, encodeAbiParameters([{ type: 'string' }, { type: 'uint64' }, { type: 'uint256' }], [name, BigInt(nowS() + 300 * 86400), 0n]), block);
const released = (name, owner, block) => logOf('Released', { key: keyOf(name), owner }, encodeAbiParameters([{ type: 'string' }], [name]), block);
const transfer = (name, from, to, block) => logOf('Transfer', { from, to, tokenId: BigInt(N.nameTokenId(name)) }, '0x', block);
const committed = (commitment, sender, block) => logOf('Committed', { commitment, sender }, '0x', block);
async function commitReq(r, ip, account = privateKeyToAccount(generatePrivateKey()), commitment = N.newSecret()) {
  const deadline = nowS() + 600;
  const sig = await account.signTypedData(N.namesTypedData('commit', { chainId: r.chainId, contract: NAMES, owner: account.address, commitment, deadline }));
  return { body: { owner: account.address, commitment, deadline, sig }, ip };
}
async function registerReq(r, ip, name, account = privateKeyToAccount(generatePrivateKey())) {
  const { powNonce } = await N.minePow({ name, owner: account.address, chainId: r.chainId, contract: NAMES, difficulty: N.nameDifficulty(name, 8) });
  return { body: { action: 'register', name, owner: account.address, deadline: nowS() + 600, powNonce: String(powNonce), secret: N.newSecret(), sig: '0x' + '1'.repeat(130) }, ip };
}
const releaseReq = (name, account, ip) => ({ body: { action: 'release', name, owner: account.address, deadline: nowS() + 600, sig: '0x' + '1'.repeat(130) }, ip });
const REVERT = { status: '0x0', gasUsed: toHex(40_000n), effectiveGasPrice: toHex(GWEI) };
const OK = { status: '0x1', gasUsed: toHex(40_000n), effectiveGasPrice: toHex(GWEI) };
const statuses = (r) => r.db.prepare('SELECT status FROM names_relay ORDER BY id').all().map((x) => x.status);

test('OYS-1204: a revert because a copy got in first is no failure; a real revert still is', async () => {
  const r = relay({ testnet: true, env: { NAMES_RELAY_PER_IP: '50', NAMES_RELAY_REG_WEEK_PER_IP: '2' } });
  const w = privateKeyToAccount(generatePrivateKey());
  // 1) a registration: somebody copies it from the pool and sends it first; the relay's own transaction reverts
  await r.n.apiRelay(await registerReq(r, '203.0.113.60', 'copyname1', w));
  assert.equal(r.db.prepare('SELECT block FROM names_relay').get().block, 1000, 'the head when it was sent is kept');
  r.st.logs.push(registered('copyname1', w.address, 1001));
  r.st.latest = 1002;
  r.st.receipts[r.st.sent[0]] = REVERT;
  // 2) a release of another name, copied too
  await r.n.apiRelay(releaseReq('copyname2', w, '203.0.113.61'));
  assert.deepEqual(statuses(r), [2, null], 'settled at once as done elsewhere');
  assert.ok(r.logs.some((m) => /reverted, but the chain already has what it asked for/.test(m)));
  r.st.logs.push(released('copyname2', w.address, 1003));
  r.st.latest = 1003;
  r.st.receipts[r.st.sent[1]] = REVERT;
  // the wallet is not paused after two copied reverts (two real ones pause it, OYS-1188)
  await r.n.apiRelay(releaseReq('copyname3', w, '203.0.113.62'));
  assert.deepEqual(statuses(r), [2, 2, null]);
  // 3) a real revert: the log is for another owner, or older than the block it was sent in, or in the relay's own transaction
  r.st.logs.push(released('copyname3', '0x' + '77'.repeat(20), 1004), released('copyname3', w.address, 500));
  r.st.latest = 1004;
  r.st.receipts[r.st.sent[2]] = REVERT;
  await r.n.apiRelay(releaseReq('copyname4', w, '203.0.113.63'));
  const own = released('copyname4', w.address, 1005);
  own.transactionHash = r.st.sent[3];
  r.st.logs.push(own);
  r.st.latest = 1005;
  r.st.receipts[r.st.sent[3]] = REVERT;
  await refused(r.n.apiRelay(releaseReq('copyname5', w, '203.0.113.64')), 429, /Two requests of this wallet failed/);
  assert.deepEqual(statuses(r), [2, 2, 0, 0]);
  // a registration done by a copy still counts as a registration of this connection (2 a week here)
  await r.n.apiRelay(await registerReq(r, '203.0.113.60', 'copyname6'));
  await refused(r.n.apiRelay(await registerReq(r, '203.0.113.60', 'copyname7')), 429, /registered 2 names through the free relay/);
});

test('OYS-1204: a copied reservation; a node that cannot read logs leaves the record open, then counts it after an hour', async () => {
  const r = relay({ testnet: true, env: { NAMES_RELAY_PER_IP: '50' } });
  const q = await commitReq(r, '203.0.113.70');
  await r.n.apiCommit(q);
  r.st.logs.push(committed(q.body.commitment, '0x' + '88'.repeat(20), 1001));
  r.st.latest = 1001;
  r.st.receipts[r.st.sent[0]] = { ...REVERT, blockNumber: toHex(1001) };
  // the reconcile reads the receipt and finds the copy
  r.db.exec('UPDATE names_relay SET at = at - 60');
  await r.n.reconcile();
  assert.deepEqual(statuses(r), [2]);
  // the logs cannot be read: the record stays open (no strike, no guess) until it is an hour old
  const d = relay({ testnet: true, st: node({ logsDown: true }) });
  const w = privateKeyToAccount(generatePrivateKey());
  await d.n.apiRelay(releaseReq('downname1', w, '203.0.113.71'));
  d.st.receipts[d.st.sent[0]] = REVERT;
  await d.n.apiRelay(releaseReq('downname2', w, '203.0.113.72'));
  assert.deepEqual(statuses(d), [null, null]);
  d.db.exec('UPDATE names_relay SET at = at - 60');
  await d.n.reconcile();
  assert.deepEqual(statuses(d), [null, null], 'still open within the hour');
  d.db.exec('UPDATE names_relay SET at = at - 3600 WHERE id = 1');
  await d.n.reconcile();
  assert.deepEqual(statuses(d), [0, null], 'counted as a revert after an hour');
});

test('OYS-1205: /held is cached per address until a names log names it; a fresh read has its own limit', async () => {
  const st = node();
  const o = '0x' + '61'.repeat(20);
  const other = '0x' + '62'.repeat(20);
  st.tokens[o] = [{ name: 'heldone1', expiry: 2n ** 64n - 1n }];
  const r = relay({ st });
  const req = { ip: '203.0.113.80' };
  const q = () => r.n.get('/held', new URLSearchParams({ address: o }), req);
  const a = await q();
  assert.deepEqual(a.names.map((x) => x.name), ['heldone1']);
  const reads = st.calls.namesOf;
  assert.deepEqual(r.limits.filter((b) => b === 'names-held').length, 1);
  // same block, and new blocks whose logs name somebody else: from the cache, not counted against the /held limit
  assert.deepEqual(await q(), a);
  st.logs.push(transfer('otherone', ZERO, other, 1001));
  st.latest = 1001;
  assert.deepEqual(await q(), a);
  assert.equal(st.calls.namesOf, reads);
  assert.deepEqual(r.limits.filter((b) => b === 'names-held').length, 1);
  assert.equal(r.limits.filter((b) => b === 'names-read').length, 3, 'every request still counts against all name look-ups');
  // a log that names the address: read anew
  st.tokens[o].push({ name: 'heldtwo2', expiry: 2n ** 64n - 1n });
  st.logs.push(transfer('heldtwo2', ZERO, o, 1002));
  st.latest = 1002;
  assert.deepEqual((await q()).names.map((x) => x.name), ['heldone1', 'heldtwo2']);
  assert.equal(st.calls.namesOf, reads + 1);
  assert.deepEqual(r.limits.filter((b) => b === 'names-held').length, 2);
  // a gap of more than 500 blocks or logs that cannot be read: the cache is emptied
  st.latest = 2000;
  await q();
  assert.equal(st.calls.namesOf, reads + 2);
  st.logsDown = true;
  st.latest = 2001;
  await q();
  assert.equal(st.calls.namesOf, reads + 3);
  st.logsDown = false;
  // a relayed request of the wallet drops its answer at once (Mainnet: its free registration is used)
  const w = privateKeyToAccount(generatePrivateKey());
  const hw = () => r.n.get('/held', new URLSearchParams({ address: w.address }), req);
  assert.equal((await hw()).relayFree, true);
  await r.n.apiRelay(await registerReq(r, '203.0.113.81', 'wallname1', w));
  assert.equal((await hw()).relayFree, false);
  // more than 30 fresh reads a minute: the stand-in limiter only records; the bucket is the one the server limits
  assert.ok(r.limits.includes('names-held'));
});

test('OYS-1212: "had a name before" finds the log behind 600 rows that name the wallet otherwise', async () => {
  const st = node({ latest: 2000 });
  const busy = privateKeyToAccount(generatePrivateKey());
  const receiver = privateKeyToAccount(generatePrivateKey());
  const giver = '0x' + '99'.repeat(20);
  // 600 names received (Transfer to: not counted), then one registration of its own (counted). Its name sorts after
  // the others and its block is the last, so the row is the 601st in block order and in key order alike
  for (let i = 0; i < 600; i++) st.logs.push(transfer(`rcv${String(i).padStart(5, '0')}`, giver, busy.address, 10 + i), transfer(`rcx${String(i).padStart(5, '0')}`, giver, receiver.address, 10 + i));
  st.logs.push(registered('zzzown01', busy.address, 1500));
  const r = relay({ st });
  await refused(r.n.apiCommit(await commitReq(r, '203.0.113.90', busy)), 409, /had a name before/);
  assert.equal((await r.n.get('/held', new URLSearchParams({ address: busy.address }), { ip: '203.0.113.90' })).relayFree, false);
  // a wallet that only received names has not had one of its own
  assert.equal((await r.n.get('/held', new URLSearchParams({ address: receiver.address }), { ip: '203.0.113.91' })).relayFree, true);
  await r.n.apiCommit(await commitReq(r, '203.0.113.91', receiver));
  assert.equal(st.sent.length, 1);
});

test('OYS-1213: the same reservation is refused for 72 hours, the whole time its proof of work is accepted', async () => {
  const r = relay({ testnet: true, env: { NAMES_RELAY_PER_IP: '50', NAMES_RELAY_PER_OWNER: '50' } });
  const w = privateKeyToAccount(generatePrivateKey());
  const q = await commitReq(r, '203.0.113.95', w);
  await r.n.apiCommit(q);
  r.st.receipts[r.st.sent[0]] = OK;
  for (const hours of [25, 48, 71]) {
    r.db.exec(`UPDATE names_relay SET at = ${nowS() - hours * 3600}`);
    await refused(r.n.apiCommit(await commitReq(r, '203.0.113.95', w, q.body.commitment)), 409, /already sent in the last 3 days/);
  }
  r.db.exec(`UPDATE names_relay SET at = ${nowS() - 73 * 3600}`);
  await r.n.apiCommit(await commitReq(r, '203.0.113.95', w, q.body.commitment));
  assert.equal(r.st.sent.length, 2);
});
