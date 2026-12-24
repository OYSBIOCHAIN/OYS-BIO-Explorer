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
  assert.doesNotMatch(src('web/src/developers/api.md'), /N[E]AR|1Click/);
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

// ---- app.oys.bio review (AW1-AW4) ----

test('AW1: values from /stats are escaped before the docs markdown is drawn, and odd values fall back to the built-in text', async () => {
  const { fillDoc, plainValue, escapeHtml } = await import('../web/src/lib/doc-values.js');
  assert.equal(escapeHtml(`<a href="x">'&\``), '&#60;a href=&#34;x&#34;&#62;&#39;&#38;&#96;');
  assert.equal(plainValue('OYS', 'X'), 'OYS');
  assert.equal(plainValue('<img src=x onerror=alert(1)>', 'OYS'), 'OYS', 'markup is never used; the built-in text is');
  assert.equal(plainValue('a'.repeat(200), 'OYS'), 'OYS', 'an overlong value is dropped');
  assert.equal(plainValue(null, 'OYS'), 'OYS');
  const out = fillDoc('Name {{NAME}}, coin {{SYMBOL}}, rpc {{RPC_URL}}', { NAME: '<script>x</script>', SYMBOL: 'OYS', RPC_URL: 'https://rpc.oys.bio' }, { NAME: 'OysBio Chain' });
  assert.equal(out, 'Name OysBio Chain, coin OYS, rpc https://rpc.oys.bio');
  assert.doesNotMatch(fillDoc('{{NAME}}', { NAME: '"><b>' }, {}), /</);
  for (const f of ['web/src/pages/AppDocs.vue', 'web/src/pages/Developers.vue']) {
    const s = src(f);
    assert.match(s, /from '\.\.\/lib\/doc-values\.js'/, `${f} uses the escaping filler`);
    assert.match(s, /fillDoc\(source\(doc\.value\)/, `${f} fills the markdown through fillDoc`);
    assert.doesNotMatch(s, /\.replace\(\/\\\{\\\{/, `${f} has no raw {{KEY}} replace left`);
  }
});

test('AW2: staking, holder staking, the booster shop and the DEX refuse a contract other than the pinned one', () => {
  const earn = src('web/src/pages/Earn.vue');
  assert.match(earn, /fundsMismatch\(\(await network\(\)\)\.chainId, 'earn', info\.value\.address\)/);
  const st = src('web/src/pages/Staking.vue');
  assert.match(st, /fundsMismatch\(\(await network\(\)\)\.chainId, 'staking', to\)/);
  const m = src('web/src/pages/Mining.vue');
  assert.match(m, /shopMismatch\(n\.chainId, shop, t\.id, t\.priceRaw\)/);
  assert.ok(m.indexOf('shopMismatch(n.chainId') < m.indexOf("'approve'"), 'the shop is checked before the approval');
  const d = src('web/src/lib/dex.js');
  assert.match(d, /async function pinnedDex\(\)/);
  for (const fn of ['executeSwap', 'addLiquidity', 'removeLiquidity']) {
    const body = d.slice(d.indexOf(`function ${fn}`));
    assert.match(body.slice(0, 1500), /await pinnedDex\(\)/, `${fn} checks the router pin`);
  }
});

test('AW3: the pages carry no name of the intents provider in their own identifiers; wire fields are mapped once', async () => {
  const files = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(js|vue)$/.test(e.name)) files.push(p); } };
  walk(path.join(ROOT, 'web', 'src'));
  for (const f of files) {
    const s = fs.readFileSync(f, 'utf8').replace(/linear/gi, '').replace(/['"`][^'"`\n]*\.near['"`]/g, '');
    for (const m of s.matchAll(/near/gi)) {
      const line = s.slice(s.lastIndexOf('\n', m.index) + 1, s.indexOf('\n', m.index));
      const ok = /WIRE_LEG = 'near'|WIRE_ASSET = 'nearAsset'|r === 'near'|\|near\|apt\|sui|near the bottom of the window/.test(line);
      assert.ok(ok, `${path.relative(ROOT, f)}: ${line.trim().slice(0, 120)}`);
    }
  }
  const { fromWire } = await import('../web/src/lib/intents-client.js');
  const raw = { remote: { near: { depositAddress: '0xabc' }, chains: [{ key: 'btc', nearAsset: 'nep141:btc.omft.near' }] } };
  const m = fromWire(raw);
  assert.equal(m.remote.intents.depositAddress, '0xabc');
  assert.equal(m.remote.chains[0].intentsAsset, 'nep141:btc.omft.near');
  assert.ok(!('nearAsset' in m.remote.chains[0]));
  assert.ok(raw.remote.near && !raw.remote.intents, 'the server object is not changed');
  assert.deepEqual(fromWire(m), m, 'mapping twice changes nothing');
  const { openRouters } = await import('../web/src/lib/smart-bridge.js');
  assert.deepEqual(openRouters(['relay', 'near']), ['relay', 'intents']);
});

test('AW4: pages are isolated from the windows that open them and ask for no payment or device access', () => {
  const s = src('server.js');
  assert.match(s, /'cross-origin-opener-policy': 'same-origin'/);
  assert.match(s, /'permissions-policy': 'camera=\(\), microphone=\(\), geolocation=\(\), payment=\(\), usb=\(\), serial=\(\), hid=\(\)'/);
  assert.doesNotMatch(s, /strict-transport-security[^\n]*preload/i, 'no HSTS preload');
  assert.doesNotMatch(src('web/src/App.vue') + src('web/src/lib/wallet.js'), /window\.opener|window\.open\(/);
});
