// What the evening review of 22 December 2026 found in the explorer (register 12.7), as tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');
const src = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

const OWNER = '0x' + 'ab'.repeat(20);
const word = (a) => '0x' + a.slice(2).toLowerCase().padStart(64, '0');

test('E3: 500 made-up approvals in an early range do not hide a real approval given later', async () => {
  const { scanApprovals, TOPIC_APPROVAL } = require('../lib/approvals.js');
  const REAL = '0x' + '11'.repeat(20);
  const logs = [];
  for (let c = 0; c < 25; c++) {
    const fake = '0x' + (0x9000 + c).toString(16).padStart(40, '0');
    for (let s = 0; s < 20; s++) logs.push({ blockNumber: '0x5', address: fake, topics: [TOPIC_APPROVAL, word(OWNER), word('0x' + (s + 1).toString(16).padStart(40, '0'))] });
  }
  logs.push({ blockNumber: '0x' + (600000).toString(16), address: REAL, topics: [TOPIC_APPROVAL, word(OWNER), word('0x' + '33'.repeat(20))] });
  const rpc = async (m, [f]) => logs.filter((l) => parseInt(l.blockNumber, 16) >= parseInt(f.fromBlock, 16) && parseInt(l.blockNumber, 16) <= parseInt(f.toBlock, 16));
  const r = await scanApprovals({ rpc, owner: OWNER, head: 700000, known: (t) => t === REAL });
  assert.ok(r.approvals.some((a) => a.token === REAL), 'the later real approval is listed');
  assert.equal(r.approvals[0].token, REAL, 'indexed tokens come first');
  assert.equal(r.complete, false);
  assert.equal(r.scannedTo, 700000);
});

function chatWith(rpc, env = {}, logs = []) {
  const { createChat } = require('../lib/chat.js');
  const { DatabaseSync } = require('node:sqlite');
  return createChat({
    NETWORK: 'testnet', network: { name: 'T', chainId: 1, testnet: true }, ROOT: '/nonexistent', rpc, db: new DatabaseSync(':memory:'),
    systemContracts: () => ({ contracts: { OysBioChat: { address: '0x' + 'c1'.repeat(20), block: 1, version: '1' } } }),
    envFor: (n) => (n === 'CHAT_RELAY' ? 'off' : env[n] || ''),
    httpError: (s, m) => Object.assign(new Error(m), { status: s }), rateLimit: () => {}, readJson: async () => ({}), log: (m) => logs.push(m),
  });
}

test('E2: readers who come while the head has not moved do not make the server read blocks again', async () => {
  let head = 100, ranges = 0;
  const rpc = async (m) => {
    if (m === 'eth_blockNumber') return '0x' + head.toString(16);
    if (m === 'eth_getLogs') { ranges++; return []; }
    throw new Error('unexpected ' + m);
  };
  const chat = chatWith(rpc, { CHAT_RELAY_ADDRESSES: '0x' + 'd2'.repeat(20) });
  await chat.get('/sealed', new URLSearchParams());
  const first = ranges;
  assert.ok(first >= 1);
  for (let i = 0; i < 5; i++) await chat.get('/sealed', new URLSearchParams());
  assert.equal(ranges, first, 'same head: no new log reads');
  head = 101;
  await chat.get('/sealed', new URLSearchParams());
  assert.ok(ranges > first, 'a new block is read');
});

test('E4: a chat without any known relay says so once in the log', () => {
  const logs = [];
  chatWith(async () => '0x1', {}, logs);
  assert.ok(logs.some((l) => /no relay address is known/.test(l)));
  const quiet = [];
  chatWith(async () => '0x1', { CHAT_RELAY_ADDRESSES: '0x' + 'd2'.repeat(20) }, quiet);
  assert.ok(!quiet.some((l) => /no relay address is known/.test(l)));
});

test('E1: address pages stop at 400 and the whole-history counts are cached', () => {
  const s = src('server.js');
  assert.match(s, /Math\.min\(400, Number\(p\) \|\| 1\)/);
  assert.match(s, /statsOf\(a, plain, V\)/);
});

// the gateway and the private-tx sequencer live beside the explorer in the full repository, not in the explorer release
const GATEWAY = path.join(ROOT, '..', 'rpc-gateway', 'gateway.js'), SEQUENCER = path.join(ROOT, '..', 'private-tx', 'sequencer.js');

test('E5: the RPC gateway refuses log ranges while no head is known', { skip: !fs.existsSync(GATEWAY) && 'no rpc-gateway here' }, () => {
  const g = fs.readFileSync(GATEWAY, 'utf8');
  assert.ok((g.match(/the chain head is not known yet/g) || []).length >= 2);
});

test('W1, W3, W4: no outside product name in the API page; the picked wallet and the signed chain are bound', () => {
  assert.doesNotMatch(src('web/src/developers/api.md'), /NEAR|1Click/);
  const w = src('web/src/lib/wallet.js');
  assert.match(w, /pickedUuid/);
  assert.match(w, /domain\?\.chainId/);
  assert.match(w, /Nothing was signed/);
});

test('G3: bridging into OysBio sends to the chain this host lists, never only to what /bridge names', () => {
  const b = src('web/src/pages/Bridge.vue');
  assert.match(b, /network as listedNetwork/);
  assert.match(b, /const home = await listedNetwork\(\);\s+if \(Number\(info\.value\.chainId\) !== Number\(home\.chainId\)\) throw/);
  assert.match(src('web/src/lib/wallet.js'), /export async function network\(\)/);
});

test('G4: the private payment texts of the pages and the sequencer never count the validators', () => {
  const texts = (s) => s.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  const bad = /['"`][^'"`\n]*?(?:\b(?:two|2|three|3) validators|Two validators|Fewer than two)/;
  assert.doesNotMatch(texts(src('web/src/lib/private-tx-client.js')), bad);
  if (fs.existsSync(SEQUENCER)) assert.doesNotMatch(texts(fs.readFileSync(SEQUENCER, 'utf8')), bad);
});
