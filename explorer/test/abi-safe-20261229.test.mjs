// Finding 3-1 of 29 December 2026: ABI data whose offsets all name the same bytes made one transaction page take all the memory of
// the explorer. lib/abi-safe.js (what is decoded), lib/tx-logs.js (how much /api/tx returns), and a real server with a node that
// answers such a transaction.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const EXPLORER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { encodeAbiParameters, decodeAbiParameters, encodeFunctionData, encodeEventTopics, toFunctionSelector, toEventSelector, parseAbi } = require('viem');
const { affordable, decodeParams, decodeCall, decodeLog, MAX_BYTES } = require('../lib/abi-safe.js');
const { txLogs, LIMITS } = require('../lib/tx-logs.js');
const { constructorArgs } = require('../lib/verify.js');

const w = (n) => BigInt(n).toString(16).padStart(64, '0');
// bytes[] with n entries that all name one string of len bytes
const bomb = (n, len) => '0x' + w(32) + w(n) + w(n * 32).repeat(n) + w(len) + '61'.repeat(len);
const P = (type, components) => ({ name: 'x', type, ...(components ? { components } : {}) });
const FN = parseAbi(['function f(bytes[] x)'])[0];
const EV = parseAbi(['event E(address indexed who, bytes[] x)'])[0];
const REFUSED = /reads more than it holds/;

test('data whose offsets share the same bytes is refused, quickly', () => {
  const nested = '0x' + w(32) + w(60) + w(60 * 32).repeat(60) + bomb(60, 2048).slice(2 + 64);
  for (const [params, data] of [[[P('bytes[]')], bomb(1000, 32768)], [[P('string[]')], bomb(400, 8192)], [[P('bytes[40]')], '0x' + w(32) + w(1280).repeat(40) + w(4096) + '61'.repeat(4096)], [[P('bytes[][]')], nested], [[P('tuple[]', [P('bytes')])], '0x' + w(32) + w(200) + w(6400).repeat(200) + w(32) + w(8192) + '61'.repeat(8192)]]) {
    const t = performance.now();
    assert.equal(affordable(params, data), false, params[0].type);
    assert.ok(performance.now() - t < 200, 'no long work');
    assert.throws(() => decodeParams(params, data), REFUSED);
  }
  const abi = [EV, ...parseAbi(['event Other(uint256 a)'])];
  const topics = [toEventSelector(EV), '0x' + w(1)];
  assert.throws(() => decodeCall(FN, toFunctionSelector(FN) + bomb(1000, 32768).slice(2)), REFUSED);
  assert.throws(() => decodeLog({ abi, data: bomb(1000, 32768), topics }), REFUSED);
  assert.throws(() => decodeLog({ abi: [EV], data: bomb(1000, 32768), topics }), REFUSED);
});

test('a huge count of values without a size, and data over the limit, are refused', () => {
  for (const p of [P('tuple[]', []), P('uint256[0][]')]) assert.equal(affordable([p], '0x' + w(32) + w(2 ** 40)), false, p.type);
  assert.equal(affordable([P('tuple[4294967295]', [])], '0x' + w(0)), false);
  assert.equal(affordable([P('uint256[]')], '0x' + '00'.repeat(MAX_BYTES + 32)), false);
});

test('data that is cut off or points outside is left to the decoder and its own error', () => {
  for (const d of ['0x', '0x' + w(32), '0x' + w(2n ** 255n), '0x' + w(32) + w(5) + w(1), '0x' + w(32) + w(2 ** 40), '0x' + w(64) + w(1)]) {
    assert.equal(affordable([P('bytes[]')], d), true, d);
    assert.throws(() => decodeParams([P('bytes[]')], d), (e) => !REFUSED.test(e.message));
  }
});

test('whatever an encoder writes is decoded as before (2,000 random types and values)', () => {
  let seed = 20261229;
  const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
  const hex = (n) => '0x' + Array.from({ length: n }, () => rnd(256).toString(16).padStart(2, '0')).join('');
  const type = (depth) => {
    const k = rnd(depth > 2 ? 5 : 9);
    if (k < 5) return { type: ['uint256', 'address', 'bytes', 'string', 'bytes32'][k] };
    if (k === 5) return { type: 'tuple', components: Array.from({ length: 1 + rnd(3) }, (_, i) => ({ name: 'c' + i, ...type(depth + 1) })) };
    const t = type(depth + 1);
    return { ...t, type: t.type + (k === 6 ? `[${1 + rnd(3)}]` : '[]') };
  };
  const value = (p) => {
    const m = /^(.*)\[(\d*)\]$/.exec(p.type);
    if (m) return Array.from({ length: m[2] ? Number(m[2]) : rnd(4) }, () => value({ ...p, type: m[1] }));
    if (p.type === 'tuple') return Object.fromEntries(p.components.map((c) => [c.name, value(c)]));
    return { uint256: () => BigInt(rnd(1e6)), address: () => '0x' + '11'.repeat(20), bytes: () => hex(rnd(70)), string: () => 'a'.repeat(rnd(70)), bytes32: () => hex(32) }[p.type]();
  };
  for (let i = 0; i < 2000; i++) {
    const params = Array.from({ length: 1 + rnd(3) }, (_, k) => ({ name: 'p' + k, ...type(0) }));
    const data = encodeAbiParameters(params, params.map(value));
    if (data === '0x') continue;
    assert.equal(affordable(params, data), true, JSON.stringify(params));
    assert.deepEqual(decodeParams(params, data), decodeAbiParameters(params, data));
  }
});

test('constructor arguments that share bytes are kept as hex and not decoded', () => {
  const c = { abi: [{ type: 'constructor', inputs: [P('bytes[]')] }], evm: { bytecode: { object: '6001', linkReferences: {} } } };
  const bad = constructorArgs(c, '0x6001' + bomb(500, 16384).slice(2));
  assert.equal(bad.found, true);
  assert.equal(bad.decoded, null);
  assert.equal(bad.hex, bomb(500, 16384));
  const good = constructorArgs(c, '0x6001' + encodeAbiParameters([P('bytes[]')], [['0x01', '0x02']]).slice(2));
  assert.deepEqual(good.decoded, [{ name: 'x', type: 'bytes[]', value: ['0x01', '0x02'] }]);
});

const log = (i, size = 32) => ({ logIndex: '0x' + i.toString(16), address: '0x' + 'Ab'.repeat(20), topics: ['0x' + w(9)], data: '0x' + '01'.repeat(size) });
test('/api/tx: the first logs and transfers, with the real number of each', () => {
  const num = (h) => parseInt(h, 16);
  const small = txLogs([log(0), log(1)], { num, decode: () => 'd', transfersOf: () => [{ a: 1 }] });
  assert.deepEqual([small.logs.length, small.logsTotal, small.transfers.length, small.transfersTotal, small.logs[0].dataCut], [2, 2, 2, 2, undefined]);
  const many = txLogs(Array.from({ length: 20000 }, (_, i) => log(i)), { num, decode: () => null, transfersOf: () => [{ a: 1 }] });
  assert.deepEqual([many.logs.length, many.logsTotal, many.transfers.length, many.transfersTotal], [LIMITS.logs, 20000, LIMITS.transfers, 20000]);
  let decoded = 0;
  const heavy = txLogs([log(0, 700000), log(1, 700000), log(2, 40)], { num, decode: () => { decoded++; return 'd'; }, transfersOf: () => [] });
  assert.equal(decoded, 2);
  assert.deepEqual(heavy.logs.map((l) => [l.data.length, !!l.dataCut, l.dataSize]), [[1400002, false, undefined], [2050, true, 700000], [82, false, undefined]]);
});

// ---- a real server, and a node that answers with such a transaction ----
const TO = '0x' + '42'.repeat(20), H = '0x' + 'a1'.repeat(32), OK = '0x' + 'b2'.repeat(32), BLOCK = '0x' + 'c3'.repeat(32);
const LARGE = '0x' + '43'.repeat(20);
const good = encodeFunctionData({ abi: [FN], args: [['0x01', '0x0203']] });
const box = fs.mkdtempSync(path.join(os.tmpdir(), 'oys-abi-'));
let child, node, port, out = '';
const get = (p) => new Promise((ok, no) => {
  const q = http.get({ host: '127.0.0.1', port, path: p, timeout: 60000 }, (r) => { const c = []; r.on('data', (x) => c.push(x)); r.on('end', () => ok({ status: r.statusCode, body: Buffer.concat(c).toString() })); r.on('error', no); });
  q.on('error', no); q.on('timeout', () => q.destroy(new Error('timeout')));
});
const free = () => new Promise((ok) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const n = s.address().port; s.close(() => ok(n)); }); });

before(async () => {
  const chainId = JSON.parse(fs.readFileSync(path.join(EXPLORER, '../chain/mainnet/network.json'), 'utf8').replace(/^\uFEFF/, '')).chainId;
  const block = { number: '0x0', hash: BLOCK, parentHash: '0x' + '00'.repeat(32), timestamp: '0x1', transactions: [], gasUsed: '0x0', gasLimit: '0x1c9c380', difficulty: '0x1', miner: '0x' + '00'.repeat(20), nonce: '0x0000000000000000', extraData: '0x', size: '0x1', stateRoot: BLOCK };
  const tx = (h, input) => ({ hash: h, from: TO, to: TO, value: '0x0', gas: '0x1c9c380', gasPrice: '0x1', nonce: '0x0', type: '0x0', input, blockHash: BLOCK, blockNumber: '0x0', transactionIndex: '0x0', r: '0x1', s: '0x1' });
  // 128 KB, the most a transaction may hold
  const txs = { [H]: tx(H, toFunctionSelector(FN) + bomb(2000, 65000).slice(2)), [OK]: tx(OK, good) };
  const logs = { [H]: [{ address: TO, logIndex: '0x0', topics: encodeEventTopics({ abi: [EV], args: { who: TO } }), data: bomb(8000, 700000) }], [OK]: [] };
  const answer = ({ method, params }) => {
    if (method === 'eth_chainId') return '0x' + chainId.toString(16);
    if (method === 'eth_getBlockByNumber' || method === 'eth_getBlockByHash') return block;
    if (method === 'eth_blockNumber') return '0x0';
    if (method === 'eth_getTransactionByHash') return txs[params[0]] || null;
    if (method === 'eth_getTransactionReceipt') return txs[params[0]] ? { status: '0x0', gasUsed: '0x1', effectiveGasPrice: '0x1', logs: logs[params[0]] } : null;
    if (method === 'clique_getSigners' || method === 'eth_getLogs' || method === 'eth_getBlockReceipts') return [];
    return method === 'eth_getCode' ? '0x6001' : '0x0';
  };
  node = http.createServer((req, res) => {
    const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => {
      const b = JSON.parse(Buffer.concat(c));
      const one = (x) => ({ jsonrpc: '2.0', id: x.id, result: answer(x) });
      res.end(JSON.stringify(Array.isArray(b) ? b.map(one) : one(b)));
    });
  });
  const rpcPort = await new Promise((ok) => node.listen(0, '127.0.0.1', () => ok(node.address().port)));
  const ex = path.join(box, 'explorer');
  fs.mkdirSync(path.join(ex, 'data/mainnet'), { recursive: true });
  for (const f of ['server.js', 'package.json']) fs.copyFileSync(path.join(EXPLORER, f), path.join(ex, f));
  for (const d of ['lib', 'node_modules']) fs.symlinkSync(path.join(EXPLORER, d), path.join(ex, d), 'junction');
  fs.symlinkSync(path.join(EXPLORER, '../chain'), path.join(box, 'chain'), 'junction');
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(ex, 'data/mainnet/index.db'));
  db.exec(`CREATE TABLE contracts (address TEXT PRIMARY KEY, name TEXT, file TEXT, compiler TEXT, optimizer INTEGER, runs INTEGER,
    evm_version TEXT, via_ir INTEGER, match TEXT, abi TEXT, sources TEXT, settings TEXT, constructor_args TEXT, constructor_decoded TEXT, license TEXT, verified_by TEXT, verified_at INTEGER)`);
  db.prepare('INSERT INTO contracts (address, name, match, abi, sources) VALUES (?, ?, ?, ?, ?)').run(TO, 'T', 'exact', JSON.stringify([FN, EV]), '{}');
  db.prepare('INSERT INTO contracts (address, name, match, abi, sources) VALUES (?, ?, ?, ?, ?)').run(LARGE, 'L', 'exact', '[]', JSON.stringify({ 'L.sol': { content: 'x'.repeat(600 * 1024) } }));
  db.close();
  port = await free();
  const env = { PATH: process.env.PATH, HOME: process.env.HOME || '', SystemRoot: process.env.SystemRoot || '', NETWORKS: 'mainnet', HOST: '127.0.0.1', PORT: String(port), RPC_URL: `http://127.0.0.1:${rpcPort}`, EXPLORER_URL: 'https://explorer.oys.bio', TRACE: 'off', EXPLORER_METRICS_LISTEN: 'off' };
  // a small heap, so that the old code fails here at once and takes no memory from the machine
  child = spawn(process.execPath, ['--no-warnings', '--max-old-space-size=256', 'server.js'], { cwd: ex, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => (out += d)); child.stderr.on('data', (d) => (out += d));
  for (let i = 0; i < 150; i++) {
    if (child.exitCode !== null) break;
    try { if ((await get('/api/tx/' + OK)).status === 200) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`server.js did not start (exit ${child.exitCode}): ${out.slice(-1500)}`);
});
after(async () => {
  if (child && child.exitCode === null && child.signalCode === null) { const gone = new Promise((r) => child.once('exit', r)); child.kill('SIGKILL'); await gone; }
  node.close(); node.closeAllConnections();
  fs.rmSync(box, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test('server.js: the page of such a transaction answers at once with the raw data, and the server goes on', async () => {
  const t = performance.now();
  const r = await get('/api/tx/' + H).catch((e) => assert.fail(`the server ended: ${e.message}`));
  const ms = performance.now() - t;
  assert.equal(r.status, 200);
  const j = JSON.parse(r.body);
  assert.equal(j.decodedInput, null);
  assert.equal(j.toVerified, true);
  assert.equal(j.input.length, 2 + 2 * (4 + (bomb(2000, 65000).length - 2) / 2));
  assert.equal(j.logs[0].decoded, null);
  assert.ok(r.body.length < 3e6, `${r.body.length} bytes`);
  assert.ok(ms < 3000, `${Math.round(ms)} ms`);
  const again = JSON.parse((await get('/api/tx/' + OK)).body);
  assert.deepEqual(again.decodedInput.params, [{ name: 'x', type: 'bytes[]', value: ['0x01', '0x0203'] }]);
  assert.equal(again.logsTotal, 0);
});

test('server.js: a contract with very long sources has a limit per visitor, the others have none', async () => {
  const id = JSON.parse(fs.readFileSync(path.join(EXPLORER, '../chain/mainnet/network.json'), 'utf8').replace(/^\uFEFF/, '')).chainId;
  const seen = [];
  for (let i = 0; i < 22; i++) seen.push((await get(i % 2 ? `/api/sourcify/v2/contract/${id}/${LARGE}?fields=all` : '/api/contract/' + LARGE)).status);
  assert.deepEqual(seen, [...Array(20).fill(200), 429, 429]);
  for (let i = 0; i < 22; i++) assert.equal((await get('/api/contract/' + TO)).status, 200);
});
