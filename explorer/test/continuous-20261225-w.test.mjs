// Continuous audit 25 Dec 2026, lane W (relays that pay gas for users): W-2 chat relay gas budget kept in the database,
// W-3 chat relay tip and gas caps, W-6 balance and spend metrics, W-7 gas price caps of the faucet, the privacy relayer,
// the intents solver (here and on Base) and the mining relayer. Fake nodes only; no chain needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite');
const { parseTransaction, keccak256, concat, bytesToHex, formatEther, decodeFunctionData, parseAbi } = require('viem');
const { privateKeyToAccount } = require('viem/accounts');
const { createChat, ENVELOPE } = require('../lib/chat.js');
const { createFaucet } = require('../lib/faucet.js');
const { createNames } = require('../lib/names-relay.js');

const ROOT = path.resolve(import.meta.dirname, '..');
const src = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const GWEI = 1_000_000_000n;
const hx = (n) => '0x' + BigInt(n).toString(16);
const httpError = (status, message) => Object.assign(new Error(message), { status });
const network = { name: 'testnet', testnet: true, chainId: 69798, symbol: 'tOYS' };
const CHAT = '0x' + 'c1'.repeat(20);
const POST_MANY = parseAbi(['function postMany(bytes32[] tags, bytes[] datas)']);
const envelope = (n) => '0x0102' + n.toString(16).padStart(2, '0').repeat(ENVELOPE - 2);
const job = (n) => ({ id: 'j' + n, data: envelope(n), h: 'h' + n });

// a node that mines every transaction at once; the estimate grows with the call data (20 gas a byte)
function chatNode() {
  const st = { price: GWEI, nonce: 0, txs: [], receipt: () => ({ blockNumber: '0x10', status: '0x1' }), receipts: new Map() };
  st.rpc = async (m, p) => {
    if (m === 'eth_gasPrice') return hx(st.price);
    if (m === 'eth_getBalance') return hx(10n ** 18n);
    if (m === 'eth_getTransactionCount') return hx(st.nonce);
    if (m === 'eth_estimateGas') return hx(((p[0].data.length - 2) / 2) * 20);
    if (m === 'eth_sendRawTransaction') {
      const tx = parseTransaction(p[0]);
      const hash = keccak256(p[0]);
      st.txs.push(tx);
      st.nonce++;
      st.receipts.set(hash, st.receipt(tx));
      return hash;
    }
    if (m === 'eth_getTransactionReceipt') return st.receipts.get(p[0]) || null;
    if (m === 'eth_getTransactionByHash') return null;
    throw new Error('unexpected ' + m);
  };
  return st;
}
const relayAccount = privateKeyToAccount('0x' + '44'.repeat(32));
function chatWith(st, db, env = {}, logs = []) {
  const all = { CHAT_POW_BITS: '0', CHAT_MINED_SECONDS: '2', CHAT_BATCH_MS: '3600000', ...env };
  return createChat({
    NETWORK: 'testnet', network, ROOT: '/nonexistent', rpc: st.rpc, db, relayAccount,
    systemContracts: () => ({ contracts: { OysBioChat: { address: CHAT, block: 1, version: '1' } } }),
    envFor: (k) => all[k] ?? '', httpError, rateLimit: () => {}, readJson: async (r) => r.body, log: (m) => logs.push(m),
  });
}

test('W-3: the chat relay offers a tip of 1 gwei (not the whole price) and never a fee above CHAT_RELAY_MAX_GWEI', async () => {
  const st = chatNode();
  const chat = chatWith(st, new DatabaseSync(':memory:'));
  st.price = GWEI;
  chat._test.queue.push(job(1));
  await chat._test.flush();
  assert.equal(st.txs.length, 1);
  assert.equal(st.txs[0].type, 'eip1559');
  assert.equal(st.txs[0].maxPriorityFeePerGas, GWEI);
  assert.equal(st.txs[0].maxFeePerGas, 3n * GWEI);
  st.price = 6n * GWEI; // 2 x 6 + 1 = 13 gwei would be above the cap of 10
  chat._test.queue.push(job(2));
  await chat._test.flush();
  assert.equal(st.txs[1].maxPriorityFeePerGas, GWEI);
  assert.equal(st.txs[1].maxFeePerGas, 10n * GWEI);
  st.price = 10n * GWEI; // at the cap: the price plus the tip, never twice the price
  chat._test.queue.push(job(3));
  await chat._test.flush();
  assert.equal(st.txs[2].maxFeePerGas, 11n * GWEI);
  assert.equal(chat._test.state().posted, 3);
  assert.match(src('lib/chat.js'), /maxFeePerGas: max, maxPriorityFeePerGas: tip/);
  assert.doesNotMatch(src('lib/chat.js'), /maxPriorityFeePerGas: fee\b/);
});

test('W-2: the chat relay books its gas in the database, corrects it to the receipt, waits at the budget and refuses (503) after a restart', async () => {
  const st = chatNode();
  const db = new DatabaseSync(':memory:');
  const A = chatWith(st, db, { CHAT_RELAY_DAILY_OYS: '0.002' });
  // 1) mined with a receipt: what it cost (93,000 gas at 1 gwei) replaces the most it could cost
  st.price = GWEI;
  st.receipt = () => ({ blockNumber: '0x10', status: '0x1', gasUsed: hx(93000), effectiveGasPrice: hx(GWEI) });
  A._test.queue.push(job(1));
  await A._test.flush();
  assert.equal(st.txs.length, 1);
  assert.equal(A.metrics().spent24h, Number(formatEther(93000n * GWEI)));
  assert.equal(A.metrics().dailyBudget, 0.002);
  // 2) mined without gasUsed in the receipt: it stays booked at gas x the fee offered
  st.price = 6n * GWEI;
  st.receipt = () => ({ blockNumber: '0x11', status: '0x1' });
  A._test.queue.push(job(2));
  await A._test.flush();
  assert.equal(st.txs.length, 2);
  const spent = 93000n * GWEI + st.txs[1].gas * st.txs[1].maxFeePerGas;
  assert.equal(A.metrics().spent24h, Number(formatEther(spent)));
  assert.ok(spent < 2n * 10n ** 15n);
  // 3) a restart (a new relay on the same database): the spend is still there; one more batch would pass the budget, so it
  // waits in the queue (nothing signed, nothing failed)
  const logs = [];
  const B = chatWith(st, db, { CHAT_RELAY_DAILY_OYS: '0.002' }, logs);
  assert.equal(B.metrics().spent24h, Number(formatEther(spent)));
  B._test.queue.push(job(3));
  await B._test.flush();
  assert.equal(st.txs.length, 2);
  assert.equal(B._test.queue.length, 1);
  assert.equal(B.metrics().failed, 0);
  assert.match(logs.join('\n'), /gas budget/);
  // 4) with the budget used up, a new message is refused at once with 503
  const C = chatWith(st, db, { CHAT_RELAY_DAILY_OYS: '0.001' });
  await assert.rejects(C.apiRelay({ body: { data: envelope(9) } }), (e) => e.status === 503 && /used its gas/.test(e.message));
  await assert.rejects(C.apiRelayMany({ body: { data: [envelope(10)] } }), (e) => e.status === 503 && /used its gas/.test(e.message));
  assert.equal(C.metrics().budget, 2);
  // 5) CHAT_RELAY_DAILY_OYS=0 turns the budget off
  const D = chatWith(st, db, { CHAT_RELAY_DAILY_OYS: '0' });
  const r = await D.apiRelay({ body: { data: envelope(11) } });
  assert.match(r.id, /^[0-9a-f]{32}$/);
  assert.equal(D.metrics().dailyBudget, null);
  // the table is in the explorer's database (kept across restarts), one row per nonce of the relay
  const rows = db.prepare('SELECT k, cost, final FROM chat_relay_spend ORDER BY k').all();
  assert.deepEqual(rows.map((x) => [x.k, x.final]), [[relayAccount.address.toLowerCase() + ':0', 1], [relayAccount.address.toLowerCase() + ':1', 0]]);
});

test('W-3: a batch that needs more than CHAT_RELAY_MAX_GAS is sent in smaller batches, not as one', async () => {
  const st = chatNode();
  const logs = [];
  const chat = chatWith(st, new DatabaseSync(':memory:'), { CHAT_RELAY_MAX_GAS: '200000' }, logs);
  chat._test.queue.push(job(1), job(2)); // two messages: about 240,000 gas
  await chat._test.flush();
  assert.equal(st.txs.length, 0);
  assert.equal(chat._test.queue.length, 2);
  assert.match(logs.join('\n'), /above the relay's limit of 200000.*smaller batches/);
  await chat._test.flush();
  await chat._test.flush();
  assert.equal(st.txs.length, 2);
  for (const tx of st.txs) {
    assert.ok(tx.gas <= 200000n);
    assert.equal(decodeFunctionData({ abi: POST_MANY, data: tx.data }).args[1].length, 1);
  }
  assert.equal(chat.metrics().failed, 0);
});

test('W-6: chat metrics carry the relay balance, the spend of 24 hours and the budget; without a relay they are null', async () => {
  const st = chatNode();
  const chat = chatWith(st, new DatabaseSync(':memory:'));
  chat.metrics(); // starts a balance read in the background
  await new Promise((r) => setTimeout(r, 20));
  const m = chat.metrics();
  assert.equal(m.relay, true);
  assert.equal(m.balance, 1);
  assert.equal(m.spent24h, 0);
  assert.equal(m.dailyBudget, 5, 'Testnet default 5 OYS a day');
  const main = createChat({
    NETWORK: 'mainnet', network: { ...network, name: 'mainnet', testnet: false, chainId: 69797 }, ROOT: '/nonexistent', rpc: st.rpc, db: new DatabaseSync(':memory:'), relayAccount,
    systemContracts: () => ({ contracts: {} }), envFor: () => '', httpError, rateLimit: () => {}, readJson: async (r) => r.body, log: () => {},
  });
  assert.equal(main.metrics().dailyBudget, 0.25, 'Mainnet default 0.25 OYS a day');
  const off = createChat({
    NETWORK: 'testnet', network, ROOT: '/nonexistent', rpc: st.rpc, db: new DatabaseSync(':memory:'),
    systemContracts: () => ({ contracts: {} }), envFor: (k) => (k === 'CHAT_RELAY' ? 'off' : ''), httpError, rateLimit: () => {}, readJson: async (r) => r.body, log: () => {},
  });
  assert.deepEqual([off.metrics().relay, off.metrics().balance, off.metrics().spent24h, off.metrics().dailyBudget], [false, null, null, null]);
});

// ---- the faucet
const FAUCET_KEY = '0x' + '11'.repeat(32);
const FAUCET_ADDR = '0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a';
function keystore(dir, password) {
  const salt = crypto.randomBytes(32);
  const iv = crypto.randomBytes(16);
  const dk = crypto.pbkdf2Sync(Buffer.from(password), salt, 1000, 32, 'sha256');
  const c = crypto.createCipheriv('aes-128-ctr', dk.subarray(0, 16), iv);
  const ct = Buffer.concat([c.update(Buffer.from(FAUCET_KEY.slice(2), 'hex')), c.final()]);
  const mac = keccak256(concat([bytesToHex(dk.subarray(16, 32)), bytesToHex(ct)])).slice(2);
  fs.writeFileSync(path.join(dir, 'UTC--test'), JSON.stringify({ version: 3, crypto: {
    cipher: 'aes-128-ctr', ciphertext: ct.toString('hex'), cipherparams: { iv: iv.toString('hex') },
    kdf: 'pbkdf2', kdfparams: { c: 1000, dklen: 32, prf: 'hmac-sha256', salt: salt.toString('hex') }, mac,
  } }));
  fs.writeFileSync(path.join(dir, 'password.txt'), password);
}
function faucetWith(env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'faucet-w-'));
  keystore(dir, 'pw');
  const st = { price: GWEI, nonce: 0, sent: [], logs: [] };
  const rpc = async (method, params) => {
    if (method === 'eth_getBalance') return params[0].toLowerCase() === FAUCET_ADDR ? hx(10n ** 21n) : '0x0';
    if (method === 'eth_getTransactionCount') return hx(st.nonce);
    if (method === 'eth_gasPrice') return hx(st.price);
    if (method === 'eth_estimateGas') return '0xc350'; // 50,000 for a mint
    if (method === 'eth_sendRawTransaction') { st.nonce++; st.sent.push(parseTransaction(params[0])); return '0x' + String(st.nonce).padStart(64, '0'); }
    if (method === 'eth_getTransactionByHash') return null;
    throw new Error('unexpected ' + method);
  };
  const REG = { testTokens: { TUSD: { address: '0x1a1c6343038afcc526ff5a187e2b31d1e967e313', symbol: 'tUSD', name: 'OysBio Test USD', decimals: 6 } } };
  const faucet = createFaucet({
    NETWORK: 'testnet', network, ROOT: dir, DATA_DIR: dir, db: new DatabaseSync(':memory:'), rpc, systemContracts: () => REG, httpError,
    envFor: (k) => ({ FAUCET_KEY_DIR: dir, ...env })[k], rateLimit: () => {}, readJson: async (req) => req.body, clientIp: (req) => req.ip,
    log: (m) => st.logs.push(m), logos: { get: async () => null },
  });
  return { faucet, st };
}

test('W-7: the faucet signs nothing above FAUCET_MAX_GWEI (the drip is given back) and caps the fee it offers', async () => {
  const { faucet, st } = faucetWith({ FAUCET_MAX_GWEI: '5' });
  const to = '0x00000000000000000000000000000000000b0b0b';
  st.price = 6n * GWEI;
  await assert.rejects(faucet.apiDrip({ body: { address: to }, ip: '203.0.113.9' }), /above the faucet's limit/);
  assert.equal(st.sent.length, 0);
  // nothing went out: the same address and connection may ask again
  st.price = GWEI;
  const r = await faucet.apiDrip({ body: { address: to }, ip: '203.0.113.9' });
  assert.equal(r.ok, true);
  assert.equal(st.sent.length, 2, 'the coin and one mint');
  assert.equal(st.sent[0].maxFeePerGas, 3n * GWEI);
  assert.equal(st.sent[0].maxPriorityFeePerGas, GWEI);
  // 2 x 3 + 1 = 7 gwei would be above the cap of 5: the cap
  st.price = 3n * GWEI;
  await faucet.apiDrip({ body: { address: '0x00000000000000000000000000000000000c0c0c' }, ip: '198.51.100.7' });
  assert.equal(st.sent[2].maxFeePerGas, 5n * GWEI);
});

test('W-7: no faucet transaction gets more gas than FAUCET_MAX_GAS', async () => {
  const { faucet, st } = faucetWith({ FAUCET_MAX_GAS: '50000' });
  const r = await faucet.apiDrip({ body: { address: '0x00000000000000000000000000000000000d0d0d' }, ip: '203.0.113.10' });
  assert.equal(st.sent.length, 1, 'the coin (25,200 gas) goes; the mint (60,000 gas) does not');
  assert.equal(st.sent[0].gas, 25200n);
  assert.equal(r.tokens.length, 0);
  assert.match(st.logs.join('\n'), /minting tUSD failed: the transaction needs 60000 gas, above the faucet's limit of 50000/);
});

test('W-6: faucet metrics carry its balance, the drip amount and the drips of 24 hours', async () => {
  const { faucet } = faucetWith();
  await faucet.apiDrip({ body: { address: '0x00000000000000000000000000000000000e0e0e' }, ip: '203.0.113.11' });
  const m = faucet.metrics();
  assert.deepEqual({ ...m }, { faucet: true, balance: 1000, amount: 0.1, drips24h: 1, dailyLimit: 1000 });
  const off = createFaucet({ NETWORK: 'mainnet', network: { ...network, testnet: false }, envFor: () => '', httpError });
  assert.deepEqual(off.metrics(), { faucet: false, balance: null });
});

test('W-6: names relay metrics carry its balance, the spend of 24 hours and its budget', async () => {
  const rpc = async (m) => {
    if (m === 'eth_getBalance') return hx(25n * 10n ** 17n);
    throw new Error('stand-in: ' + m);
  };
  const mk = (env = {}) => createNames({
    NETWORK: 'testnet', network, ROOT: os.tmpdir(), DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'names-w-')), db: new DatabaseSync(':memory:'), rpc,
    systemContracts: () => ({ contracts: {} }), envFor: (k) => env[k], httpError, rateLimit: () => {}, readJson: async (r) => r.body, clientIp: () => '127.0.0.1',
    log: () => {}, relayAccount: env.NAMES_RELAY === 'off' ? undefined : relayAccount,
  });
  const n = mk();
  assert.deepEqual(n.metrics(), { relay: true, balance: null, spent24h: 0, dailyBudget: 5 });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(n.metrics().balance, 2.5);
  assert.deepEqual(mk({ NAMES_RELAY: 'off' }).metrics(), { relay: false, balance: null, spent24h: null, dailyBudget: null });
});

test('W-7: the privacy relayer and postman and the intents solver sign nothing above their gas price cap', () => {
  const p = src('lib/privacy.js');
  assert.match(p, /const MAX_FEE = BigInt\(Math\.round\(num\('PRIVACY_MAX_GWEI', 50, 1\) \* 1e9\)\)/);
  assert.equal((p.match(/if \(BigInt\(fee\) > MAX_FEE\) throw httpError\(503, PRICEY\)/g) || []).length, 2, 'the signer path and the local key path');
  assert.match(p, /maxFeePerGas: most < ceil \? most : ceil/);
  assert.doesNotMatch(p, /maxFeePerGas: BigInt\(fee\) \* 2n \+ tip/);
  const i = src('lib/intents.js');
  assert.match(i, /envFor\('INTENTS_MAX_GWEI', NETWORK\)/);
  assert.match(i, /if \(BigInt\(fee\) > MAX_FEE\) throw new Error\(`gas costs .* above the solver's limit/);
  assert.match(i, /maxFeePerGas: most < ceil \? most : ceil/);
  assert.doesNotMatch(i, /maxFeePerGas: BigInt\(fee\) \* 2n \+ tip/);
});

test('W-7: the mining relayer signs nothing above MINING_RELAY_MAX_GWEI and caps the fee it offers', () => {
  const m = src('lib/mining.js');
  assert.match(m, /const MAX_FEE = BigInt\(Math\.round\(num\('MINING_RELAY_MAX_GWEI', 50, 1\) \* 1e9\)\)/);
  assert.match(m, /if \(BigInt\(gasPrice\) > MAX_FEE\) throw httpError\(503, /);
  assert.match(m, /maxFeePerGas: most < ceil \? most : ceil/);
  assert.doesNotMatch(m, /maxFeePerGas: BigInt\(gasPrice\) \* 2n \+ tip/);
  // the check sits inside the send queue, before the relayer signs (a refusal gives the counts back through release())
  const body = m.slice(m.indexOf('return serial(async () => {'));
  assert.ok(body.indexOf('> MAX_FEE) throw') > 0 && body.indexOf('> MAX_FEE) throw') < body.indexOf('signTransaction'));
});

test('W-7: on Base the intents server signs nothing above INTENTS_REMOTE_MAX_GWEI, tips at most the price and caps the fee', async () => {
  const { createRemote } = require('../lib/intents-remote.js');
  assert.match(src('lib/intents.js'), /maxGwei: Number\(envFor\('INTENTS_REMOTE_MAX_GWEI', NETWORK\)\) \|\| 5/);
  const solver = privateKeyToAccount('0x' + '22'.repeat(32));
  const r = { name: 'Base', chainId: 8453, deposits: '0x' + '33'.repeat(20) };
  const run = async (price, tip) => {
    const raws = [];
    const bridge = { remoteRpc: async (method, params) => {
      if (method === 'eth_getTransactionCount') return '0x0';
      if (method === 'eth_gasPrice') return '0x' + price.toString(16);
      if (method === 'eth_estimateGas') return '0x5208';
      if (method === 'eth_maxPriorityFeePerGas') return '0x' + tip.toString(16);
      if (method === 'eth_sendRawTransaction') { raws.push(params[0]); return keccak256(params[0]); }
      if (method === 'eth_getTransactionReceipt') return { status: '0x1', logs: [] };
      throw new Error('unexpected ' + method);
    } };
    const ext = createRemote({ solver, bridge, log: () => {}, maxGwei: 5 });
    const out = await ext.send(r, r.deposits, '0x');
    return { out, tx: parseTransaction(raws[0]) };
  };
  const G = 1_000_000_000n;
  let { out, tx } = await run(10_000_000n, 50_000_000n); // 0.01 gwei, a tip of 0.05 gwei asked
  assert.equal(out.ok, true);
  assert.equal(tx.maxPriorityFeePerGas, 10_000_000n, 'the tip is never above the whole price');
  assert.equal(tx.maxFeePerGas, 30_000_000n);
  ({ tx } = await run(3n * G, 1_000_000n));
  assert.equal(tx.maxFeePerGas, 5n * G, 'twice the price would be 6 gwei: the cap of 5 gwei wins');
  await assert.rejects(run(6n * G, 1_000_000n), /above this server's limit/);
});

test('W-7: the privacy relayer keeps its day count in a file, so a restart does not start it again', () => {
  const p = src('lib/privacy.js');
  assert.match(p, /const dayFile = path\.join\(aspDir, 'relay-day\.json'\)/);
  assert.match(p, /fs\.renameSync\(dayFile \+ '\.tmp', dayFile\)/);
  assert.match(p, /day\.n\+\+;\n\s+saveDay\(\);/);
  assert.match(p, /\{ day\.n--; saveDay\(\); \}/);
  assert.match(p, /Object\.assign\(day, \{ start: Date\.now\(\), n: 0 \}\); saveDay\(\);/);
  // the module still starts with a broken or missing file
  const { createPrivacy } = require('../lib/privacy.js');
  const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'privacy-w-'));
  fs.mkdirSync(path.join(DATA_DIR, 'privacy'));
  fs.writeFileSync(path.join(DATA_DIR, 'privacy', 'relay-day.json'), '{not json');
  const pr = createPrivacy({
    NETWORK: 'testnet', network: { name: 'x', symbol: 'OYS', chainId: 1, testnet: true }, ROOT: path.join(DATA_DIR, 'none'), DATA_DIR,
    rpc: async () => { throw new Error('no node'); }, systemContracts: () => null, envFor: () => '', httpError, rateLimit: () => {}, readJson: async () => ({}), clientIp: () => '127.0.0.1', log: () => {},
  });
  assert.equal(pr.enabled, true);
});

test('W-6: /metrics has the relay and faucet gauges, and the alert rules use them', { skip: !fs.existsSync(path.join(import.meta.dirname, '..', '..', 'monitor/prometheus-rules.yml')) && 'needs the full repository' }, () => {
  const s = src('server.js');
  for (const name of ['chat_relay_balance', 'chat_relay_spent_24h', 'chat_relay_daily_budget', 'chat_budget_total', 'names_relay_balance', 'names_relay_spent_24h', 'names_relay_daily_budget', 'faucet_balance', 'faucet_drip_amount', 'faucet_drips_24h']) {
    assert.match(s, new RegExp(`g\\('oysbio_explorer_${name}'`), name);
  }
  assert.match(s, /names: names\.metrics\(\), faucet: faucet\.metrics\(\)/);
  const rules = fs.readFileSync(path.join(ROOT, '..', 'monitor', 'prometheus-rules.yml'), 'utf8');
  for (const a of ['OysbioChatRelayLow', 'OysbioChatRelayBudget', 'OysbioNamesRelayLow', 'OysbioFaucetLow']) assert.match(rules, new RegExp(`alert: ${a}\\n`), a);
  assert.match(rules, /oysbio_explorer_chat_relay_spent_24h >= 0\.8 \* oysbio_explorer_chat_relay_daily_budget/);
  assert.match(rules, /oysbio_explorer_faucet_balance < 20 \* oysbio_explorer_faucet_drip_amount/);
});
