// Limits, address filters and input checks of the explorer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { encodeFunctionData, getAddress, parseAbi, toFunctionSelector } from 'viem';
const require = createRequire(import.meta.url);
const lib = (f) => require(`../lib/${f}.js`);
const ms = await import('../web/src/lib/multisig-core.js');
const gov = await import('../web/src/lib/governance-core.js');
const sb = await import('../web/src/lib/smart-bridge.js');
const A = (b) => getAddress('0x' + b.repeat(20));
const w = (x) => BigInt(x).toString(16).padStart(64, '0');
const httpError = (status, m) => Object.assign(new Error(m), { status });
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

test('a Transfer event with megabytes of data costs nothing: one word of it is the amount', () => {
  const { tokenTransfers, big } = lib('decode');
  const log = (data) => ({ address: A('70'), logIndex: '0x1', topics: [TRANSFER, '0x' + w(1), '0x' + w(2)], data });
  const t = Date.now();
  const [r] = tokenTransfers(log('0x' + w(7) + 'ff'.repeat(1_400_000)));
  assert.equal(r.value, '7');
  assert.equal(big('0x' + w(9) + 'ff'.repeat(1_400_000)), 9n, 'an answer of a contract as well');
  assert.ok(Date.now() - t < 200);
  assert.deepEqual(tokenTransfers(log('0x')), [], 'no amount: no transfer');
  assert.deepEqual(tokenTransfers(log('0x1234')), []);
});

test('a payment inside a call that was rolled back is marked as rolled back', () => {
  const { flattenCalls } = lib('decode');
  const pay = { type: 'CALL', from: A('11'), to: A('22'), value: '0x64' };
  const rows = flattenCalls({ calls: [{ ...pay, value: '0x0', error: 'execution reverted', calls: [pay, { type: 'CALL', value: '0x0', calls: [pay] }] }, pay] });
  assert.deepEqual(rows.map((r) => !!r.error), [true, true, false]);
  assert.ok(flattenCalls({ error: 'execution reverted', calls: [pay] })[0].error, 'the whole transaction failed');
});

test('the explorer and the PostgreSQL indexer read a transfer the same way', (t) => {
  const f = new URL('../../indexer/lib/decode.js', import.meta.url);
  if (!fs.existsSync(f)) return t.skip('the indexer is not beside this copy');
  const idx = require(f.pathname.replace(/^\/([A-Za-z]:)/, '$1')).tokenTransfers;
  const log = { address: A('70'), logIndex: '0x1', topics: [TRANSFER, '0x' + w(1), '0x' + w(2)], data: '0x' + w(7) + 'ff'.repeat(64) };
  assert.deepEqual(idx(log), lib('decode').tokenTransfers(log));
  assert.deepEqual(idx({ ...log, data: '0x' }), []);
});

// ---- long reads away from the visitors ----
function transfersDb(file, rows) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE transfers (tx TEXT, log_idx INTEGER, block INTEGER, ts INTEGER, token TEXT, sender TEXT, recipient TEXT, value TEXT, token_id TEXT); CREATE INDEX transfers_token ON transfers (token, block DESC);');
  const ins = db.prepare('INSERT INTO transfers VALUES (?, ?, ?, 1, ?, ?, ?, NULL, ?)');
  db.exec('BEGIN');
  for (const r of rows) ins.run(...r);
  db.exec('COMMIT');
  return db;
}
test('the owners of a collection with very many transfers are worked out in another thread, once', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'heavy-'));
  const file = path.join(dir, 'index.db');
  const COL = A('c0').toLowerCase();
  function* rows() { for (let i = 0; i < 120_000; i++) yield ['t' + i, 0, i, COL, A('11'), i % 3 ? A('aa').toLowerCase() : A('bb').toLowerCase(), String(i % 500)]; }
  const db = transfersDb(file, rows());
  const heavy = lib('heavy').createHeavy({ file });
  let late = 0;
  let last = Date.now();
  const beat = setInterval(() => { late = Math.max(late, Date.now() - last); last = Date.now(); }, 10);
  const many = await Promise.all(Array.from({ length: 20 }, () => heavy.ask('owners:x', 'owners', { token: COL, limit: 100 }, 4000)));
  clearInterval(beat);
  assert.equal(new Set(many).size, 1, 'twenty visitors, one piece of work');
  assert.equal(many[0].items, 500);
  assert.equal(many[0].owners, 2);
  assert.deepEqual(many[0].rows.slice(0, 3).map((r) => r.token_id), ['0', '1', '2'], 'by number');
  assert.equal(many[0].rows.length, 100);
  assert.ok(late < 400, `the thread of the visitors waited ${late} ms`);
  const c = await heavy.ask('counts', 'counts', { tokens: [COL, A('d0').toLowerCase()] }, 4000);
  assert.deepEqual(c[COL], { items: 500, owners: 2, first: '0' });
  assert.equal(c[A('d0').toLowerCase()].items, 0);
  db.close();
});
test('long reads: an error is only the error of its question, the old answer stays while a new one is worked out', async () => {
  const db = transfersDb(':memory:', [['t', 0, 1, 'c', '0x1', '0xaa', '1']]);
  const heavy = lib('heavy').createHeavy({ db });
  await assert.rejects(heavy.ask('p', 'performance', { window: 'x' }, 1));
  const a = await heavy.ask('o', 'owners', { token: 'c', limit: 5 }, 0);
  db.exec("INSERT INTO transfers VALUES ('t2', 0, 2, 1, 'c', '0xaa', '0xbb', NULL, '1')");
  await new Promise((r) => setTimeout(r, 30));
  const b = await heavy.ask('o', 'owners', { token: 'c', limit: 5 }, 0);
  assert.equal(b, a, 'the old answer at once');
  // the new answer is worked out in the background: wait for it, not for a fixed time (a busy server needs more than 30 ms)
  let c = b;
  for (let i = 0; i < 100 && c.rows[0].owner !== '0xbb'; i++) { await new Promise((r) => setTimeout(r, 30)); c = await heavy.ask('o', 'owners', { token: 'c', limit: 5 }, 0); }
  assert.equal(c.rows[0].owner, '0xbb');
});
test('long reads: a round of counts stops in time, and a question that failed waits before it is worked out again (L11)', async () => {
  const db = transfersDb(':memory:', [['t', 0, 1, 'c', '0x1', '0xaa', '1']]);
  const heavy = lib('heavy').createHeavy({ db });
  assert.deepEqual(await heavy.ask('c0', 'counts', { tokens: ['c', 'd'], budgetMs: -1 }, 1000), {}, 'no time left: nothing, and no wait');
  const all = await heavy.ask('c1', 'counts', { tokens: ['c', 'd'] }, 1000);
  assert.deepEqual(Object.keys(all), ['c', 'd']);
  // a question that fails is not started again by the next visitor at once
  const bare = new DatabaseSync(':memory:');
  const h2 = lib('heavy').createHeavy({ db: bare });
  await assert.rejects(h2.ask('o', 'owners', { token: 'c', limit: 5 }, 80), /no such table/);
  bare.exec("CREATE TABLE transfers (tx TEXT, log_idx INTEGER, block INTEGER, ts INTEGER, token TEXT, sender TEXT, recipient TEXT, token_id TEXT, value TEXT)");
  await assert.rejects(h2.ask('o', 'owners', { token: 'c', limit: 5 }, 80), /no such table/, 'the same failure, not a new run');
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual((await h2.ask('o', 'owners', { token: 'c', limit: 5 }, 80)).rows, [], 'worked out again after its time');
});

test('validator statistics: only the three windows', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT); CREATE TABLE blocks (number INTEGER PRIMARY KEY, ts INTEGER, signer TEXT, inturn INTEGER, vote_addr TEXT, vote_auth INTEGER)');
  const v = lib('validators').createValidatorStats({ db, clique: { period: 3 }, log: () => {} });
  assert.equal(v.performance('24h').window, '24h');
  for (const x of ['any text', '', 'toString', '__proto__']) assert.throws(() => v.performance(x), /24h, 7d or 30d/);
});

// ---- the DEX ----
test('hundreds of empty pools cannot hide the pools of checked tokens, nor the ones that hold something', async () => {
  const W = '0x' + '77'.repeat(20), F = '0x' + 'fa'.repeat(20), USDC = '0x' + 'dc'.repeat(20);
  const N = 900, OFFICIAL = 850, FILLED = 700;
  const ad = (n) => '0x' + (0xa000000 + n).toString(16).padStart(40, '0');
  const side = (x) => '0x' + w(x);
  const S = (s) => toFunctionSelector(s);
  const str = (s) => '0x' + w(32) + w(s.length) + Buffer.from(s).toString('hex').padEnd(64, '0');
  const filters = [];
  const one = (m, p) => {
    if (m === 'eth_blockNumber') return '0x5';
    if (m === 'eth_getLogs') { filters.push(p[0]); return []; }
    const c = p[0], s = c.data.slice(0, 10), to = c.to.toLowerCase();
    if (to === F) {
      if (s === S('allPairsLength()')) return side(N);
      if (s === S('allPairs(uint256)')) return side(ad(Number(BigInt('0x' + c.data.slice(10)))));
      if (s === S('getPair(address,address)')) return c.data.includes(W.slice(2)) && c.data.includes(USDC.slice(2)) ? side(ad(OFFICIAL)) : side(0);
      return side(0);
    }
    const i = Number(BigInt(to) - 0xa000000n);
    if (i >= 0 && i < N) {
      if (s === S('token0()')) return side([OFFICIAL, FILLED].includes(i) ? W : 0xb000000 + i);
      if (s === S('token1()')) return side(i === OFFICIAL ? USDC : 0xc000000 + i);
      if (s === S('getReserves()')) return i === OFFICIAL ? side(10n ** 24n) + w(3n * 10n ** 11n) + w(1) : i === FILLED ? side(10n ** 21n) + w(10n ** 21n) + w(1) : side(0) + w(0) + w(0);
      if (s === S('totalSupply()')) return side(10n ** 18n);
    }
    if (s === S('symbol()') || s === S('name()')) return str(to === USDC ? 'USDC' : to === W ? 'WOYS' : 'JUNK');
    if (s === S('decimals()')) return side(to === USDC ? 6 : 18);
    return side(0);
  };
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT); CREATE TABLE blocks (number INTEGER PRIMARY KEY, ts INTEGER)');
  const swap = lib('swap').createSwap({
    db, rpc: async (m, p) => one(m, p), rpcBatch: async (c) => c.map(([m, p]) => one(m, p)), httpError, log: (m) => assert.fail(m), logos: null,
    systemContracts: () => ({ swap: { router: '0x' + '0b'.repeat(20), factory: F, woys: W, deployBlock: 1, listed: [USDC] } }), network: { chainId: 69798, testnet: true, symbol: 'OYS', name: 'OysBio Chain' },
  });
  const b = await swap.apiInfo();
  assert.equal(b.pairs.length, 400);
  assert.equal(b.pairs[0].address, ad(OFFICIAL), 'the pool of two checked tokens is first');
  assert.equal(b.pairs[1].address, ad(FILLED), 'then the one that holds coins');
  assert.ok(Math.abs(b.oysUsd - 0.3) < 1e-9, 'and the price is there');
  // the scan of their events never reads the logs of the whole chain: always an address filter, at most 400 pools each
  assert.ok(filters.length >= 3, `${filters.length} log requests`);
  for (const f of filters) assert.ok(Array.isArray(f.address) && f.address.length >= 1 && f.address.length <= 400, JSON.stringify(Object.keys(f)));
  assert.equal(new Set(filters.flatMap((f) => f.address)).size, N, 'every pool is asked for');
});

// ---- what signers read ----
const SAFE = A('5a'), EVIL = A('e1'), BOB = A('b0');
const call = (sig, args) => encodeFunctionData({ abi: parseAbi([`function ${sig}`]), args });
const M = 5_000_000n * 10n ** 18n;
test('Multisig: coins that travel with a known call are in the sentence the signers read', () => {
  const transfer = call('transfer(address to, uint256 amount)', [BOB, 100_000_000n]);
  const tokens = { [EVIL.toLowerCase()]: { symbol: 'USDC', decimals: 6 } };
  const d = ms.describeTx({ safe: SAFE, tx: { to: EVIL, value: M, data: transfer, nonce: 1 }, tokens });
  assert.match(d.text, /5000000 OYS/);
  assert.equal(d.sent, '5000000 OYS');
  assert.ok(d.text.includes(EVIL), 'a token that is not on the list is named with its address');
  const listed = ms.describeTx({ safe: SAFE, tx: { to: EVIL, value: 0n, data: transfer, nonce: 1 }, tokens: { [EVIL.toLowerCase()]: { symbol: 'USDC', decimals: 6, listed: true } } });
  assert.equal(listed.text, `Send 100 USDC to ${BOB}`);
  assert.equal(listed.sent, null);
});
test('Multisig: a call that hands over the Safe is named and warned about; changes of owners are not', () => {
  const mod = ms.describeTx({ safe: SAFE, tx: { to: SAFE, value: 0n, data: call('enableModule(address m)', [EVIL]), nonce: 1 } });
  assert.match(mod.text, /enableModule/);
  assert.match(mod.warn, /without any signature/);
  assert.match(ms.describeTx({ safe: SAFE, tx: { to: SAFE, value: 0n, data: '0x12345678', nonce: 1 } }).warn, /does not know/);
  const own = ms.templates.changeThreshold({ safe: SAFE, threshold: 2 });
  assert.equal(ms.describeTx({ safe: SAFE, tx: { ...own, nonce: 1 } }).warn, null);
  assert.equal(ms.describeTx({ safe: SAFE, tx: { to: SAFE, value: 0n, data: '0x', nonce: 1 } }).warn, null, 'the transaction that rejects another one');
});
test('Governance: coins that travel with a known call are in the sentence', () => {
  const pause = gov.actions.pause({ contract: EVIL }).data;
  assert.match(gov.describeAction({ target: EVIL, value: M, data: pause }).text, /Pause .*5000000 OYS/);
  assert.equal(gov.describeAction({ target: EVIL, data: pause }, { names: { [EVIL.toLowerCase()]: 'Multi-Send V2' } }).text, 'Pause Multi-Send V2');
  const fake = gov.describeAction({ target: EVIL, data: call('transfer(address to, uint256 amount)', [BOB, 1n]) }, { tokens: { [EVIL.toLowerCase()]: { symbol: 'OYS', decimals: 0 } } });
  assert.ok(fake.text.includes(EVIL));
});

// ---- addresses with a typing error ----
test('an address with a typing error is refused where money goes', () => {
  const right = getAddress('0xfb6916095ca1df60bb79ce92ce3ea74c37c5d359');
  const typo = right.slice(0, -1) + '8';
  assert.equal(ms.normalizeTx({ to: right, value: 1n, data: '0x', nonce: 0 }).to, right);
  assert.equal(ms.normalizeTx({ to: right.toLowerCase(), value: 1n, data: '0x', nonce: 0 }).to, right);
  assert.throws(() => ms.normalizeTx({ to: typo, value: 1n, data: '0x', nonce: 0 }), /typing error/);
  assert.throws(() => ms.templates.sendToken({ token: right, to: typo, amount: '1', decimals: 6 }), /typing error/);
  assert.equal(sb.addressHex(typo), null);
  const tron = 'TLyqzVGLV1srkB7dToTAEqgDSfPtXRJZYH';
  const bad = tron.slice(0, 10) + (tron[10] === 's' ? 't' : 's') + tron.slice(11);
  assert.equal(sb.addressHex(tron).length, 40);
  assert.equal(sb.addressHex(bad), null);
  const { soundAddress } = lib('addresses');
  assert.deepEqual([right, typo, tron, bad, '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', 'DH5yaieqoZN36fDVciNyRueRGvGLR3mr7L'].map((a, i) => soundAddress(a, i < 2)), [true, false, true, false, true, true]);
});

// ---- the private bridge ----
test('one address cannot use up the key of the bridge with made-up deposit addresses', async () => {
  const { createXchain } = lib('xchain');
  const { createKeyBudget } = lib('key-budget');
  const reg = JSON.parse(fs.readFileSync(new URL('../../chain/mainnet/contracts.json', import.meta.url)));
  let up = 0;
  const x = createXchain({
    NETWORK: 'mainnet', network: { chainId: 69797 }, systemContracts: () => reg, envFor: () => 'key-of-the-test', httpError, rateLimit: () => {}, readJson: async (q) => q.body, log: () => {}, keyBudget: createKeyBudget({ env: {} }),
    fetchImpl: async () => { up++; return { ok: true, status: 200, json: async () => ({ status: 'PENDING_DEPOSIT', swapDetails: {} }) }; },
  });
  let refused = 0;
  for (let i = 0; i < 240; i++) await x.apiStatus({}, new URLSearchParams({ depositAddress: 'made-up-' + i })).catch(() => refused++);
  assert.ok(up <= 36 && refused >= 200, `${up} passed on`);
  up = 0;
  for (let i = 0; i < 50; i++) await x.apiStatus({}, new URLSearchParams({ depositAddress: 'made-up-0' }));
  assert.equal(up, 0, 'the same question within seconds is answered from the last answer');
  // one address within its own limits cannot use the whole status share of everybody: 30 a minute of the key
  const hits = new Map();
  const limit = (req, bucket, max) => { const n = (hits.get(bucket) || 0) + 1; hits.set(bucket, n); if (n > max) throw httpError(429, 'Too many requests.'); };
  let up2 = 0;
  const y = createXchain({
    NETWORK: 'mainnet', network: { chainId: 69797 }, systemContracts: () => reg, envFor: () => 'key-of-the-test', httpError, rateLimit: limit, readJson: async (q) => q.body, log: () => {}, keyBudget: createKeyBudget({ env: {} }),
    fetchImpl: async () => { up2++; return { ok: true, status: 200, json: async () => ({ status: 'PENDING_DEPOSIT', swapDetails: {} }) }; },
  });
  for (let i = 0; i < 200; i++) await y.apiStatus({}, new URLSearchParams({ depositAddress: 'mine-' + i })).catch(() => {});
  assert.ok(up2 <= 30, `${up2} status questions of one address went on with the key`);
  // room for a paying user is left
  const b = createKeyBudget({ env: {} });
  for (let i = 0; i < 1000; i++) { b.take('lookup'); b.take('status'); b.take('estimate'); }
  assert.equal(b.take('quote'), true);
});

// ---- Governance and Safes ----
test('Governance: signature blocks behind the needed ones say nothing, and broken ones break nothing', async () => {
  const src = fs.readFileSync(new URL('../lib/governance.js', import.meta.url), 'utf8');
  // signersOf is private to the module: its two rules are checked on the code, the page itself in contracts/test/governance-e2e.mjs
  assert.match(src, /slice\(2, 2 \+ 130 \* Math\.min\(Number\(threshold\), 100\)\)/);
  assert.match(src, /catch \{\s*continue; \/\/ not a signature/);
  // only the transaction that queued an operation gives it its title (the behaviour: signing-pages.test.mjs)
  assert.match(src, /x\.operationId === lc\(o\.id\) && \/\^schedule\/\.test\(x\.operationKind\)/);
});

test('governance: an address with a typing error is refused, not written down as if it were right (E13)', async () => {
  const { actions } = await import('../web/src/lib/governance-core.js');
  const good = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed';
  const bad = good.replace('5aA', '5AA');
  assert.equal(actions.sendNative({ to: good, amount: '1' }).target, good);
  for (const make of [
    () => actions.sendNative({ to: bad, amount: '1' }),
    () => actions.sendToken({ token: good, to: bad, amount: '1', decimals: 18 }),
    () => actions.setGuardian({ contract: good, guardian: bad }),
    () => actions.grantRole({ timelock: good, role: 'PROPOSER_ROLE', account: bad }),
  ]) assert.throws(make, /typing error/);
  assert.equal(actions.sendNative({ to: good.toLowerCase(), amount: '1' }).target, good);
});

test('the app manifest answers HEAD as it answers GET (register 12.0)', () => {
  const src = fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(src, /if \(mf && \(req\.method === 'GET' \|\| req\.method === 'HEAD'\)\) return send\(res, 200,/);
});
