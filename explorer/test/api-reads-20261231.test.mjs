// What the explorer's API answers when one read of the node fails, when a reorg takes blocks away, and when somebody fills its
// tables on purpose: the real modules on made-up data, with an invented node and a database in memory.
//   node --test test/api-reads-20261231.test.mjs
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import * as V from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

const require = createRequire(import.meta.url);
const lib = (n) => require(`../lib/${n}.js`);
const SERVER = fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const keepAlive = setInterval(() => {}, 1000);
const dirs = [];
after(() => { clearInterval(keepAlive); for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'api-reads-')); dirs.push(d); return d; };
const hx = (n) => '0x' + BigInt(n).toString(16);
const A = (n) => '0x' + n.toString(16).padStart(40, '0');
const h32 = (n) => '0x' + n.toString(16).padStart(64, '0');
const E18 = 10n ** 18n;
const httpError = (status, message) => Object.assign(new Error(message), { status });
const timeout = () => new Error('node timeout');
const reverted = () => Object.assign(new Error('eth_call: execution reverted'), { code: 3 });

// ---- governance ----
const SAFE = A(0x5afe), GUARD = A(0x9a4d), TL = A(0x7101), TREAS = A(0x7ea5), OWNERS = [A(1), A(2), A(3), A(4)];
const GOV = V.parseAbi(['event SafeReceived(address indexed sender, uint256 value)', 'event CallScheduled(bytes32 indexed id, uint256 indexed index, address target, uint256 value, bytes data, bytes32 predecessor, uint256 delay)',
  'function getOwners() view returns (address[])', 'function getThreshold() view returns (uint256)', 'function nonce() view returns (uint256)', 'function hasRole(bytes32,address) view returns (bool)', 'function getMinDelay() view returns (uint256)']);
function governance() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT); CREATE TABLE tokens (address TEXT PRIMARY KEY, name TEXT, symbol TEXT, decimals INTEGER, kind TEXT, first_block INTEGER);
    CREATE TABLE token_balances (token TEXT, holder TEXT, bal TEXT NOT NULL, rank_key TEXT, PRIMARY KEY (token, holder));
    CREATE TABLE multisig_proposals (safe_tx_hash TEXT PRIMARY KEY, safe TEXT, nonce INTEGER, tx TEXT, proposer TEXT, note TEXT, created_at INTEGER);
    CREATE TABLE multisig_signatures (safe_tx_hash TEXT, owner TEXT, signature TEXT, created_at INTEGER);
    CREATE TABLE txs (hash TEXT PRIMARY KEY, block INTEGER, idx INTEGER, ts INTEGER, sender TEXT, recipient TEXT, value TEXT, status INTEGER);
    CREATE TABLE transfers (tx TEXT, log_idx INTEGER, block INTEGER, ts INTEGER, token TEXT, sender TEXT, recipient TEXT, value TEXT, token_id TEXT);
    CREATE TABLE internal_txs (tx TEXT, idx INTEGER, block INTEGER, ts INTEGER, type TEXT, depth INTEGER, sender TEXT, recipient TEXT, value TEXT, error TEXT);`);
  const st = { head: 1000, logs: [], down: () => false, topics: null, asked: 0 };
  const rpc = async (m, p) => {
    if (st.down(m, p)) throw timeout();
    if (m === 'eth_blockNumber') return hx(st.head);
    if (m === 'eth_getBlockByNumber') { const n = p[0] === 'latest' ? st.head : Number(p[0]); return { number: hx(n), timestamp: hx(1_800_000_000 + n * 3) }; }
    if (m === 'eth_getLogs') {
      st.topics = p[0].topics[0];
      if (st.hold) await st.hold;
      return st.logs.filter((l) => Number(l.blockNumber) >= Number(p[0].fromBlock) && Number(l.blockNumber) <= Number(p[0].toBlock) && st.topics.includes(l.topics[0]));
    }
    if (m === 'eth_getBalance') return '0x0';
    let f;
    try { f = V.decodeFunctionData({ abi: GOV, data: p[0].data }).functionName; } catch { throw reverted(); }
    if (st.none === f) throw reverted();
    return V.encodeFunctionResult({ abi: GOV, functionName: f, result: { getOwners: OWNERS, getThreshold: 3n, nonce: 5n, hasRole: true, getMinDelay: 172800n }[f] });
  };
  const g = lib('governance').createGovernance({ db, rpc, network: { chainId: 1, name: 'Made-up', symbol: 'OYS' }, labels: {}, log: () => {},
    systemContracts: () => ({ governance: { governanceSafe: { address: SAFE }, guardian: { address: GUARD, block: 0 }, delaySeconds: 172800, timelocks: [{ address: TL, block: 0, proposer: SAFE, cancellers: [GUARD], label: 'Treasury timelock' }], treasury: [{ address: TREAS, label: 'Treasury' }] } }) });
  return { db, st, g };
}
const logOf = (block, i, address, eventName, args, data) => ({ address, blockNumber: hx(block), transactionHash: h32(block * 1e6 + i), logIndex: hx(i), topics: V.encodeEventTopics({ abi: GOV, eventName, args }), data });
const queued = (block, id = 77) => logOf(block, 0, TL, 'CallScheduled', { id: h32(id), index: 0n }, V.encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }, { type: 'bytes' }, { type: 'bytes32' }, { type: 'uint256' }], [A(9), 1n, '0x', h32(0), 172800n]));
const names = (x) => x.db.prepare('SELECT name, COUNT(*) AS n FROM gov_events GROUP BY name').all().map((r) => `${r.name}=${r.n}`).join();
const is503 = (e) => e.status === 503 && /could not be read/.test(e.message);

test('governance: payments of 0 to a Safe are neither asked for nor kept, and those of earlier versions go', async () => {
  const x = governance();
  const ins = x.db.prepare('INSERT INTO gov_events (contract, block, tx, log_idx, ts, name, op_id, args) VALUES (?, ?, ?, ?, 1, ?, NULL, ?)');
  x.db.prepare('INSERT INTO meta VALUES (?, ?)').run('gov_scanned:' + [SAFE, GUARD, TL].sort().join(','), '950'); // an earlier version read up to here
  x.db.exec('BEGIN');
  for (let i = 0; i < 7000; i++) ins.run(SAFE, 1, h32(9e9 + i), i, 'SafeReceived', '{}');
  x.db.exec('COMMIT');
  x.st.logs = [queued(990), ...Array.from({ length: 5 }, (_, i) => logOf(995, i, SAFE, 'SafeReceived', { sender: A(666) }, h32(0)))];
  assert.equal((await x.g.apiGovernance()).totals.queued, 1);
  assert.ok(!x.st.topics.includes(V.toEventSelector('SafeReceived(address,uint256)')), 'not asked for');
  assert.equal(names(x), 'CallScheduled=1,SafeReceived=2000', 'at most 5,000 rows in one scan');
  x.st.head++;
  await x.g.scan();
  assert.equal(names(x), 'CallScheduled=1');
});

test('governance: a scan that fails is an error, never "nothing is queued"', async () => {
  const x = governance();
  x.st.logs = [queued(990)];
  x.st.down = (m) => m === 'eth_getLogs';
  await assert.rejects(x.g.apiGovernance(), is503);
  x.st.down = () => false;
  const b = await x.g.apiGovernance();
  // what linux/stock-keeper.mjs asks of an answer
  assert.ok(b.available === true && Array.isArray(b.operations) && b.block === 1000);
  assert.equal(b.operations[0].status, 'queued');
  x.st.head = 1001;
  x.st.down = (m) => m === 'eth_getLogs';
  await assert.rejects(x.g.apiGovernance(), is503, 'also with older events in the table');
});

test('governance: a contract read that fails is an error; a function that is not there is null', async () => {
  for (const f of ['getOwners', 'getThreshold', 'nonce', 'hasRole', 'getMinDelay']) {
    const x = governance();
    const sel = V.toFunctionSelector(GOV.find((y) => y.name === f));
    x.st.down = (m, p) => m === 'eth_call' && p[0].data.startsWith(sel);
    await assert.rejects(x.g.apiGovernance(), is503, f);
  }
  const x = governance();
  x.st.none = 'getMinDelay';
  assert.equal((await x.g.apiGovernance()).timelocks[0].minDelay, null);
});

test('governance: the events of a branch that is gone leave with it, also when a scan is under way', async () => {
  const x = governance();
  x.st.logs = [queued(700, 1), queued(990)];
  await x.g.apiGovernance();
  x.st.head = 1100;
  await x.g.scan();
  x.st.logs = [queued(700, 1), queued(985, 2)]; // the other branch
  let go;
  x.st.hold = new Promise((r) => { go = r; });
  const under = x.g.scan(); // reads from block 1037 on
  await new Promise((r) => setTimeout(r, 20));
  x.g.onRewind(980);
  x.st.hold = null;
  go();
  await under;
  const ids = (await x.g.apiGovernance()).operations.map((o) => `${o.id.slice(-3)} ${o.scheduled.block}`);
  assert.deepEqual(ids, [`${h32(2).slice(-3)} 985`, `${h32(1).slice(-3)} 700`]);
  assert.match(SERVER, /vstats\.onRewind\(back\);\n\s+govern\.onRewind\(back\);/);
});

test('governance: all pages of the treasury share one read; same rows and total as before; a rate limit', async () => {
  const x = governance();
  const ins = x.db.prepare('INSERT INTO txs VALUES (?, ?, 0, 1, ?, ?, ?, ?)');
  x.db.exec('BEGIN');
  for (let i = 0; i < 300; i++) ins.run(h32(i), i, i % 2 ? TREAS : A(6), i % 2 ? A(6) : TREAS, i % 3 ? '5' : '0', i % 5 ? 1 : 0);
  x.db.exec('COMMIT');
  const want = Array.from({ length: 300 }, (_, i) => 299 - i).filter((i) => i % 3 && i % 5);
  const rows = [];
  for (let p = 1; p <= 7; p++) {
    const r = await x.g.apiTreasury(new URLSearchParams({ page: p }));
    assert.equal(r.total, want.length);
    rows.push(...r.rows.map((y) => y.block));
    if (p === 1) x.db.exec('DELETE FROM txs'); // the other pages come from the read of the first
  }
  assert.deepEqual(rows, want);
  assert.match(SERVER, /p === '\/governance\/treasury'\) \{\n\s+rateLimit\(req, 'governance-treasury'/);
});

// ---- validators ----
function validators(answer) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT); CREATE TABLE blocks (number INTEGER PRIMARY KEY, hash TEXT, ts INTEGER, signer TEXT, inturn INTEGER, vote_addr TEXT, vote_auth INTEGER)');
  for (let n = 0; n <= 200; n++) db.prepare("INSERT INTO blocks VALUES (?, '0x', ?, ?, 1, ?, 1)").run(n, n * 3, A(1), n === 50 || n === 100 ? A(4) : null);
  const signers = (n) => (Number(n) >= 100 ? [A(1), A(2), A(3), A(4)] : [A(1), A(2), A(3)]);
  const s = lib('validators').createValidatorStats({ db, hex: hx, log: () => {}, clique: {}, rpc: async (m, p) => signers(p[0]), rpcBatch: async (c) => c.map(([, p]) => (answer(Number(p[0])) ? signers(p[0]) : null)) });
  return { s, sets: () => db.prepare('SELECT from_block, signers FROM signer_sets ORDER BY from_block').all().map((r) => `${r.from_block}:${JSON.parse(r.signers).length}`).join(' ') };
}
test('validators: a list the node did not give is asked for again, and not for ever', async () => {
  let down = true;
  const v = validators((n) => !(down && n === 100));
  await v.s.syncSignerSets(150);
  await v.s.syncSignerSets(200);
  assert.equal(v.sets(), '0:3');
  down = false;
  await v.s.syncSignerSets(200);
  assert.equal(v.sets(), '0:3 101:4');
  const w = validators((n) => n !== 50); // the node never has this one
  for (let i = 0; i < 205; i++) await w.s.syncSignerSets(200);
  assert.equal(w.sets(), '0:3 101:4', 'the later change is still found');
});

// ---- names and mining: settings that are kept ----
const NAMES = V.parseAbi(['function difficulty() view returns (uint8)', 'function period() view returns (uint64)', 'function grace() view returns (uint64)', 'function fee() view returns (uint256)', 'function feeVault() view returns (address)', 'function VERSION() view returns (string)']);
function namesApi(fail) {
  const rpc = async (m, p) => {
    const { functionName: f } = V.decodeFunctionData({ abi: NAMES, data: p[0].data });
    const e = fail(f);
    if (e) throw e;
    return V.encodeFunctionResult({ abi: NAMES, functionName: f, result: { difficulty: 8, period: 86400n * 365n, grace: 86400n * 30n, fee: 1000n * E18, feeVault: A(0x11), VERSION: '1.6.0' }[f] });
  };
  return lib('names-relay').createNames({ NETWORK: 'mainnet', network: { name: 'x', chainId: 1, symbol: 'OYS' }, ROOT: os.tmpdir(), DATA_DIR: tmp(), db: new DatabaseSync(':memory:'), rpc,
    systemContracts: () => ({ contracts: { OysBioNames: { address: A(0x5a), block: 1 } } }), envFor: () => '', httpError, rateLimit: () => {}, readJson: async (r) => r.body, clientIp: () => '203.0.113.1', log: () => {}, relayAccount: null });
}
test('names: one read that fails does not turn the contract into an old one until a restart', async () => {
  let down = true;
  const n = namesApi((f) => down && ['fee', 'feeVault', 'VERSION'].includes(f) && timeout());
  await assert.rejects(n.apiInfo(), /timeout/);
  down = false;
  const b = await n.apiInfo();
  assert.deepEqual([b.version, b.fee, b.registerSignsSecret, b.makePermanent], ['1.6.0', '1000', true, true]);
  const old = await namesApi((f) => ['fee', 'feeVault', 'VERSION'].includes(f) && reverted()).apiInfo(); // a contract without them
  assert.deepEqual([old.version, old.fee, old.feeVault], ['', '0', null]);
});

const MINING = JSON.parse(fs.readFileSync(new URL('../../contracts/artifacts/OysBioMining.json', import.meta.url), 'utf8')).abi;
function mining({ capDown = () => false, noCap = false, gas = 200_000 } = {}) {
  const key = generatePrivateKey(), acc = privateKeyToAccount(key), root = tmp(), dir = path.join(root, 'keys', 'mainnet', 'mining-relayer');
  fs.mkdirSync(dir, { recursive: true });
  const salt = crypto.randomBytes(32), dk = crypto.pbkdf2Sync('made-up', salt, 2, 32, 'sha256'), iv = crypto.randomBytes(16), c = crypto.createCipheriv('aes-128-ctr', dk.subarray(0, 16), iv);
  const ct = Buffer.concat([c.update(Buffer.from(key.slice(2), 'hex')), c.final()]);
  fs.writeFileSync(path.join(dir, 'UTC--made-up'), JSON.stringify({ address: acc.address.slice(2).toLowerCase(), version: 3, id: crypto.randomUUID(), crypto: { cipher: 'aes-128-ctr', ciphertext: ct.toString('hex'), cipherparams: { iv: iv.toString('hex') }, kdf: 'pbkdf2', kdfparams: { c: 2, dklen: 32, prf: 'hmac-sha256', salt: salt.toString('hex') }, mac: V.keccak256(V.concat([V.bytesToHex(dk.subarray(16, 32)), V.bytesToHex(ct)])).slice(2) } }));
  fs.writeFileSync(path.join(dir, 'password.txt'), 'made-up');
  const sent = [];
  const val = { startBlock: 1n, epochBlocks: 100n, targetPerEpoch: 50n, maxPerEpoch: 100n, durationEpochs: 3000n, endBlock: 300001n, baseReward: E18 / 10n, maxRelayFeeBps: 1000n, maxBoostBps: 30000n, scheduledTotal: 120000n * E18, freeDailyCap: 5n * E18, paused: false, totalPaid: 0n, totalSolutions: 0n, boostOf: 20000n };
  const rpc = async (m, p) => {
    if (m === 'eth_blockNumber') return hx(500);
    if (m === 'eth_getLogs') return [];
    if (m === 'eth_getBlockByNumber') return { timestamp: hx(1000) };
    if (m === 'eth_getBalance') return hx(100n * E18);
    if (m === 'eth_gasPrice') return hx(1e9);
    if (m === 'eth_getTransactionCount') return '0x0';
    if (m === 'eth_estimateGas') return hx(typeof gas === 'function' ? gas() : gas);
    if (m === 'eth_sendRawTransaction') { sent.push(V.parseTransaction(p[0])); return V.keccak256(p[0]); }
    let f;
    try { f = V.decodeFunctionData({ abi: MINING, data: p[0].data }).functionName; } catch { throw reverted(); }
    if (f === 'ghaiPool' || (f === 'freeDailyCap' && noCap)) throw reverted();
    if (f === 'freeDailyCap' && capDown()) throw timeout();
    const out = MINING.find((x) => x.type === 'function' && x.name === f).outputs;
    const r = f === 'work' ? [5n, V.keccak256('0x01'), 2n ** 256n - 1n, 0n, E18 / 10n, 400n] : val[f];
    return V.encodeAbiParameters(out, out.length > 1 ? r : [typeof r === 'bigint' && /^uint(8|16|32)$/.test(out[0].type) ? Number(r) : r]);
  };
  const m = lib('mining').createMining({ NETWORK: 'mainnet', network: { name: 'x', symbol: 'OYS', chainId: 1, blockPeriodSeconds: 3 }, ROOT: root, rpc, systemContracts: () => ({ mining: { address: A(0x3131), deployBlock: 1 } }), envFor: (k) => (k === 'MINING' ? 'on' : ''),
    httpError, rateLimit: () => {}, readJson: async (r) => r.body, clientIp: () => '203.0.113.1', log: () => {} });
  const submit = () => m.apiSubmit({ body: { epoch: 5, nonce: '1', beneficiary: A(0xbad), feeBps: 200, feeRecipient: acc.address } });
  return { m, sent, submit };
}
test('mining: the free daily limit is read again after a node that did not answer', async () => {
  let down = true;
  const { m } = mining({ capDown: () => down });
  await assert.rejects(m.apiInfo(), /timeout/);
  down = false;
  assert.equal((await m.apiInfo()).params.freeDailyCap, '5');
  assert.equal((await mining({ noCap: true }).m.apiInfo()).params.freeDailyCap, '0', 'a contract without the limit');
});
test('mining: the relayer signs no submission that burns more gas than its cap', async () => {
  const x = mining({ gas: 22_000_000 });
  await assert.rejects(x.submit(), (e) => e.status === 400 && /more gas than the relayer pays for/.test(e.message));
  assert.equal(x.sent.length, 0);
  await assert.rejects(x.submit(), /more gas/, 'the refusal gives the solution back');
  const y = mining();
  assert.equal((await y.submit()).ok, true);
  assert.equal(y.sent[0].gas, 260_000n);
});

test('mining: a solution is not called refused when the node did not answer', async () => {
  let how = timeout;
  const x = mining({ gas: () => { if (how) throw how(); return 200_000; } });
  await assert.rejects(x.submit(), (e) => e.status === 503 && /could not be read/.test(e.message));
  how = reverted;
  await assert.rejects(x.submit(), (e) => e.status === 400 && /refused the solution/.test(e.message));
  how = null;
  assert.equal((await x.submit()).ok, true, 'and it can be sent again');
});

// ---- pictures ----
test('NFT metadata and logos: a node that does not answer is not "this contract has none"', async () => {
  let mode = 'down';
  const t = Date.now();
  const uri = 'data:application/json;base64,' + Buffer.from('{"name":"Real NFT"}').toString('base64');
  const m = lib('nftmedia').createNftMedia({ now: () => t, rpc: async () => { if (mode === 'down') throw timeout(); if (mode === 'none') throw reverted(); return V.encodeAbiParameters([{ type: 'string' }], [uri]); } });
  for (const read of [() => m.metadata(A(7), '1'), () => m.media(A(7), '1'), () => m.contractMeta(A(7))]) await assert.rejects(read(), (e) => e.status === 503);
  assert.equal(m.cachedContractMeta(A(7)), undefined);
  mode = 'none';
  assert.match((await m.metadata(A(8), '1')).error, /no tokenURI/);
  assert.equal((await m.contractMeta(A(8))).error, 'no contractURI');
  mode = 'fine';
  assert.equal((await m.metadata(A(7), '1')).name, 'Real NFT');
  assert.equal((await m.contractMeta(A(7))).name, 'Real NFT');
  assert.match((await m.metadata(A(8), '1')).error, /no tokenURI/, 'the clear answer is kept');
});
test('token logos: asked again soon after a node that did not answer', async (t) => {
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  let down = true;
  const l = lib('tokenlogo').createTokenLogos({ rpc: async () => { if (down) throw timeout(); return V.encodeAbiParameters([{ type: 'string' }], [PNG]); } });
  const start = Date.now();
  t.mock.method(Date, 'now', () => start);
  assert.equal(await l.get(A(8)), null);
  down = false;
  t.mock.method(Date, 'now', () => start + 20_000);
  assert.equal(await l.get(A(8)), PNG);
  down = true;
  t.mock.method(Date, 'now', () => start + 11 * 60_000);
  assert.equal(await l.get(A(8)), PNG, 'the picture it had stays');
});
test('NFT metadata: the cache is limited by what it holds', async () => {
  const uri = 'data:application/json;base64,' + Buffer.from(JSON.stringify({ attributes: Array.from({ length: 40 }, (_, i) => ({ trait_type: 'T' + i + 'x'.repeat(36), value: 'v'.repeat(60) })), description: 'd'.repeat(400), image: 'https://example.com/' + 'p'.repeat(1900) })).toString('base64');
  const answer = V.encodeAbiParameters([{ type: 'string' }], [uri]);
  const m = lib('nftmedia').createNftMedia({ rpc: async () => answer });
  for (let i = 0; i < 6000; i++) await m.metadata(A(9), String(i));
  const { metaEntries, metaBytes } = m.metrics();
  assert.ok(metaEntries > 1000 && metaEntries < 6000, `${metaEntries} entries`);
  assert.ok(metaBytes > 0 && metaBytes <= 32 * 1024 * 1024);
});

// ---- bridge ----
const ROUTER = V.parseAbi(['event SentTransferRemote(uint32 indexed destination, bytes32 indexed recipient, uint256 amountOrId)', 'function totalSupply() view returns (uint256)', 'function quoteTransferRemote(uint32 destination, bytes32 recipient, uint256 amount) view returns ((address token, uint256 amount)[])']);
const MAILBOX = V.parseAbi(['event DispatchId(bytes32 indexed messageId)', 'event ProcessId(bytes32 indexed messageId)', 'function delivered(bytes32) view returns (bool)']);
function bridge(t) {
  const L = { mailbox: A(0x11), router: A(0x12) }, R = { mailbox: A(0x13), router: A(0x14) };
  const w = { local: { head: 1000, logs: [], down: () => false }, remote: { head: 1000, logs: [], down: () => false }, delivered: true };
  const node = (side) => async (m, p = []) => {
    const c = w[side];
    if (c.down(m, p)) throw timeout();
    if (m === 'eth_chainId') return hx(side === 'local' ? 69798 : 11155111);
    if (m === 'eth_blockNumber') return hx(c.head);
    if (m === 'eth_gasPrice') return hx(1e9);
    if (m === 'eth_getBlockByNumber') return { timestamp: hx(Math.floor(Date.now() / 1000) - 7200) };
    if (m === 'eth_getTransactionByHash') return { from: A(0xaa) };
    if (m === 'eth_getBalance') return hx(1000n * E18);
    if (m === 'eth_getLogs') return c.logs.filter((l) => l.n >= Number(p[0].fromBlock) && l.n <= Number(p[0].toBlock) && l.topics[0] === p[0].topics[0]).map((l) => ({ ...l, blockNumber: hx(l.n), logIndex: hx(l.i) }));
    const abi = [...ROUTER, ...MAILBOX], d = V.decodeFunctionData({ abi, data: p[0].data });
    return V.encodeFunctionResult({ abi, functionName: d.functionName, result: { totalSupply: 5n * E18, delivered: w.delivered, quoteTransferRemote: [{ token: A(0), amount: 7n }] }[d.functionName] });
  };
  t.mock.method(globalThis, 'fetch', async (u, i) => {
    const q = JSON.parse(i.body);
    try { return new Response(JSON.stringify({ result: await node('remote')(q.method, q.params) })); } catch (e) { return new Response(JSON.stringify({ error: { message: e.message } })); }
  });
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT)');
  const make = () => lib('bridge').createBridge({ db, rpc: node('local'), network: { chainId: 69798, testnet: true, name: 'T', symbol: 'tOYS' }, httpError, log: () => {},
    systemContracts: () => ({ bridge: { status: 'live', name: 't', local: { mailbox: L.mailbox, deployBlock: 900 }, remote: { chainId: 11155111, name: 'Sepolia', symbol: 'ETH', explorer: 'https://e.example', rpc: ['https://r.example'], mailbox: R.mailbox, deployBlock: 900 }, routes: [{ symbol: 'sepETH', remoteSymbol: 'ETH', kind: 'native', decimals: 18, local: L.router, remote: R.router }], relayer: A(5) } }) });
  const send = (n, tx, id) => [{ n, i: 1, address: L.router, transactionHash: tx, topics: V.encodeEventTopics({ abi: ROUTER, eventName: 'SentTransferRemote', args: { destination: 11155111, recipient: V.pad(A(0xaa), { size: 32 }) } }), data: V.encodeAbiParameters([{ type: 'uint256' }], [E18]) },
    { n, i: 2, address: L.mailbox, transactionHash: tx, topics: V.encodeEventTopics({ abi: MAILBOX, eventName: 'DispatchId', args: { messageId: id } }), data: '0x' }];
  const arrive = (n, tx, id) => ({ n, i: 3, address: R.mailbox, transactionHash: tx, topics: V.encodeEventTopics({ abi: MAILBOX, eventName: 'ProcessId', args: { messageId: id } }), data: '0x' });
  return { w, make, send, arrive, router: R.router };
}
test('bridge: "ok" only when the coins behind it could be read', async (t) => {
  const x = bridge(t);
  let b = x.make();
  assert.equal((await b.apiInfo()).health.in.state, 'ok');
  assert.equal(b.metrics().backed, 1);
  x.w.remote.down = (m, p) => m === 'eth_getBalance' && String(p[0]).toLowerCase() === x.router;
  b = x.make();
  const i = await b.apiInfo();
  assert.deepEqual([i.routes[0].backed, i.health.in.state, i.health.out.state, b.metrics().backed], [null, 'unknown', 'unknown', null]);
});
test('bridge: transfers and deliveries of a block that a reorg took away go with it', async (t) => {
  const x = bridge(t), b = x.make(), one = '0x' + 'ab'.repeat(32), two = '0x' + 'cd'.repeat(32), tx = (n) => '0x' + String(n).repeat(64);
  const rows = () => Object.fromEntries(b.db.prepare('SELECT id, block, delivered_block AS d FROM bridge_msgs').all().map((r) => [r.id.slice(2, 4), [r.block, r.d]]));
  x.w.local.logs = [...x.send(990, tx(1), one), ...x.send(995, tx(2), two)];
  x.w.remote.logs = [x.arrive(990, tx(3), one)];
  await b.refresh();
  assert.deepEqual(rows(), { ab: [990, 990], cd: [995, null] });
  x.w.local.head = 1003;
  x.w.local.logs = x.send(991, tx(1), one); // mined again one block later; the other one never
  x.w.remote.logs = [];
  await b.refresh();
  assert.deepEqual(rows(), { ab: [991, null] });
  x.w.remote.logs = [x.arrive(992, tx(3), one)];
  await b.refresh();
  assert.deepEqual(rows(), { ab: [991, 992] });
});
test('bridge: a message is "not delivered" only when both chains said so', async (t) => {
  const x = bridge(t), b = x.make(), id = '0x' + 'ef'.repeat(32);
  await b.refresh();
  x.w.delivered = false;
  assert.deepEqual(await b.apiMessage(id), { found: false, id, delivered: false });
  x.w.remote.down = (m) => m === 'eth_call';
  assert.equal((await b.apiMessage(id)).delivered, null);
  x.w.delivered = true;
  assert.equal((await b.apiMessage(id)).delivered, true, 'one yes is enough');
});

// ---- supply, stats, market, portfolio, release ----
test('supply: rewards that nobody has earned yet are not circulating; stakes are', async () => {
  const CO = A(0x5afe), POOL = A(0x3131), STAKE = A(0x3232);
  let pool = 120_000n * E18, down = false;
  const sel = V.toFunctionSelector('function rewardPool()');
  const s = lib('supply').createSupply({ totalSupplyWei: 1_000_000n * E18, burnedWei: () => 0, network: { symbol: 'OYS', totalSupply: 1_000_000, allocations: [{ key: 'm', label: 'Mining', percent: 100, safe: CO }] },
    contracts: { OysBioMining: { address: POOL }, OysBioValidatorStaking: { address: STAKE } },
    rpcBatch: async (c) => c.map(([m, p]) => (m === 'eth_getBalance' ? hx(p[0] === CO ? 500_000n * E18 : 9_000n * E18) : p[0].data !== sel || down ? null : p[0].to === POOL ? V.pad(hx(pool)) : '0x')) });
  const r = await s.apiSupply();
  assert.equal(r.buckets.company, (620_000n * E18).toString());
  assert.equal(r.buckets.circulating, (380_000n * E18).toString());
  assert.deepEqual(r.rewardPools.map((x) => [x.name, x.balance]), [['OysBioMining', pool.toString()], ['OysBioValidatorStaking', '0']]);
  down = true;
  await assert.rejects(s.apiSupply(), (e) => e.status === 503);
});

test('stats: no change is given against days before the chain began', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE blocks (number INTEGER PRIMARY KEY, hash TEXT, ts INTEGER, signer TEXT, inturn INTEGER, vote_addr TEXT, vote_auth INTEGER);
   CREATE TABLE txs (hash TEXT PRIMARY KEY, block INTEGER, idx INTEGER, ts INTEGER, sender TEXT, recipient TEXT, value TEXT, status INTEGER, contract TEXT, gas_used TEXT, fee TEXT, burned TEXT, method TEXT);
   CREATE TABLE internal_txs (tx TEXT, idx INTEGER, block INTEGER, ts INTEGER, type TEXT, depth INTEGER, sender TEXT, recipient TEXT, value TEXT, error TEXT);
   CREATE TABLE contracts (address TEXT, name TEXT, match TEXT, verified_at INTEGER); CREATE TABLE tokens (address TEXT, name TEXT, symbol TEXT, decimals INTEGER, kind TEXT, first_block INTEGER);
   CREATE TABLE transfers (tx TEXT, log_idx INTEGER, block INTEGER, ts INTEGER, token TEXT, sender TEXT, recipient TEXT, value TEXT, token_id TEXT);
   CREATE TABLE token_balances (token TEXT, holder TEXT, bal TEXT, rank_key TEXT); CREATE TABLE accounts (addr TEXT PRIMARY KEY, txs INTEGER, wei TEXT, rank_key TEXT, dirty INTEGER, checked INTEGER)`);
  const day0 = 20_000;
  let i = 0;
  db.exec('BEGIN');
  for (let d = 0; d < 40; d++) for (let k = 0; k < 10; k++, i++) {
    const ts = (day0 + d) * 86400 + k * 100;
    db.prepare("INSERT INTO blocks VALUES (?, '0x', ?, ?, 1, NULL, 1)").run(i, ts, A(1));
    db.prepare("INSERT INTO txs VALUES (?, ?, 0, ?, ?, ?, '1', 1, NULL, '21000', '21', '0', NULL)").run('0x' + i, i, ts, A(1), A(2));
  }
  db.exec('COMMIT');
  const t = (day0 + 40) * 86400 - 1;
  assert.ok(Object.values(lib('chainstats').readStats(db, { key: '30', t }).change).every((c) => c === null));
  assert.equal(lib('chainstats').readStats(db, { key: '7', t }).change.txs, 0);
});

test('holdings: 500 worthless tokens hide no listed one, and the portfolio says that there may be more', async () => {
  const src = /  function heldTokens\(a\) \{[\s\S]*?\n  \}\n/.exec(SERVER);
  assert.ok(src, 'heldTokens in server.js');
  const spam = Array.from({ length: 500 }, (_, i) => ({ token: A(i + 1000), bal: '1' }));
  const make = (rows) => new Function('Q', 'HELD_MAX', 'listedTokens', 'systemContracts', `${src[0]}return heldTokens;`)(
    { tbHolder: { all: () => rows }, tbGet: { get: (t) => ({ [A(1)]: { bal: '7' }, [A(2)]: { bal: '0' } })[t] } }, 500, lib('addresses').listedTokens, () => ({ swap: { woys: A(1), listed: [A(2), A(3), A(1000)] } }));
  const h = make(spam)(A(9));
  assert.deepEqual([h.cut, h.rows.length, h.rows[0].token], [true, 501, A(1)]);
  assert.deepEqual(make(spam.slice(0, 3))(A(9)), { cut: false, rows: spam.slice(0, 3) });
  const p = lib('portfolio').createPortfolio({ network: { chainId: 1, name: 'x', symbol: 'OYS' }, chains: [], httpError, rateLimit: () => {}, clientKey: () => '203.0.113.1', prices: { apiPrices: async () => ({}) }, own: async () => ({ balance: '0', holdings: [], partial: true }) });
  assert.equal((await p.apiPortfolio({}, new URLSearchParams({ address: A(9) }))).chains[0].partial, true);
});

test('market and release: unread credits are not 0; one limit over all positions of an account', () => {
  const market = fs.readFileSync(new URL('../lib/market.js', import.meta.url), 'utf8');
  assert.match(market, /'credits', \[a\]\)\.catch\(\(\) => null\)/);
  assert.match(market, /credit: credit == null \? null : formatEther\(credit\)/);
  const release = fs.readFileSync(new URL('../lib/release.js', import.meta.url), 'utf8');
  assert.match(release, /const rows = every\.slice\(0, MAX_ASKED\);/);
  assert.match(release, /more: every\.length - shown\.length/);
});
