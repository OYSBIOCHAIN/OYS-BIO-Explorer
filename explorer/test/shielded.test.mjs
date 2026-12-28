// The explorer's pass-through to version 2 of the private transactions (lib/shielded.js): the public paths of the service only, on the
// networks of OysBio, to this machine only, and nothing of the visitor but the address its requests are counted by. On the Mainnet it also
// keeps the countries out where the trial is not offered, and lets everybody take out what is his.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createShielded } = require('../lib/shielded.js');
const { REFUSED, regionOf } = require('../lib/private-regions.js');
const httpError = (status, message) => Object.assign(new Error(message), { status });
const A = `0x${'ab'.repeat(20)}`, FOREVER = 'public, max-age=31536000, immutable';

async function upstream(t, handler) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => { seen.push({ method: req.method, url: req.url, headers: req.headers, body }); handler(req, res, body); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { seen, url: `http://127.0.0.1:${server.address().port}` };
}
const make = (url, { env = {}, ...o } = {}) => {
  const logs = [], limited = [], sizes = [];
  const tx = createShielded({ NETWORK: 'testnet', network: { testnet: true, chainId: 69798 }, envFor: (n) => (n === 'SHIELDED_URL' ? url : env[n]), httpError, rateLimit: (r, b, max, sec) => limited.push(`${b} ${max}/${sec}`), readJson: async (r, max) => { sizes.push(max); return r.json; }, clientIp: () => '203.0.113.7', log: (m) => logs.push(m), ...o });
  return { tx, logs, limited, sizes };
};
const req = (json) => ({ headers: { cookie: 'oys_session=secret', authorization: 'Bearer x', 'x-forwarded-for': '198.51.100.9', 'x-client-ip': '198.51.100.9', 'x-client-key': 'mine', 'user-agent': 'a browser' }, json });
const q = (s) => new URLSearchParams(s);
const ok = (res, value, headers = {}) => { res.writeHead(200, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(value)); };
const good = {
  '/order': { order: 'AQ-_z' }, '/withdraw': { order: { type: 'withdraw', from: A }, signature: '0x12' }, '/register': { entry: 'AQ', work: '00000000000000ff' },
  '/claim': { from: A, to: 'the same address, as a public withdrawal', until: 1_800_000_000, signature: '0x12' }, '/link': { box: 'abc-_9' },
};

test('passes the public answers on, with the address of the visitor and no header of his', async (t) => {
  const up = await upstream(t, (r, res) => ok(res, { url: r.url }));
  const { tx, limited } = make(up.url);
  assert.equal(tx.on, true);
  for (const p of ['/info', '/statement', '/blocked', '/keys', '/pages', '/withdrawals', `/registered/${A}`, `/waiting/${A}`]) {
    const r = await tx.get(req(), p);
    assert.deepEqual([r.status, r.type, JSON.parse(r.body), r.headers], [200, 'application/json', { url: p }, {}]);
  }
  // only the numbers the service knows, and only whole ones
  assert.equal(JSON.parse((await tx.get(req(), '/withdrawals', q('from=20&limit=500&more=1'))).body).url, '/withdrawals?from=20&limit=500');
  assert.equal(JSON.parse((await tx.get(req(), '/info', q('from=20'))).body).url, '/info');
  for (const bad of ['from=-1', 'from=1.5', 'from=', 'limit=a', 'from=1234567890', 'from=1%262']) await assert.rejects(tx.get(req(), '/pages', q(bad)), { status: 400 }, bad);
  for (const s of up.seen) {
    assert.equal(s.headers['x-client-ip'], '203.0.113.7', 'as the explorer sees the visitor, not as he says');
    for (const h of ['cookie', 'authorization', 'x-forwarded-for', 'x-client-key', 'user-agent']) assert.equal(s.headers[h], undefined, h);
  }
  assert.ok(limited.every((l) => l === 'shielded 240/60'));
});

test('the pages of the feed and of the list: the bytes as they are, with their cache header', async (t) => {
  const bytes = Buffer.from(Array.from({ length: 5000 }, (_, i) => (i * 37) & 255));
  const up = await upstream(t, (r, res) => {
    if (r.url === '/page/9') { res.writeHead(404, { 'content-type': 'application/json' }); return res.end('{"error":{"code":"none","message":"Not found."}}'); }
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': r.url === '/page/0' ? FOREVER : r.url === '/page/1' ? 'no-store' : 'public, max-age=60' }).end(bytes);
  });
  const { tx, limited } = make(up.url);
  for (const [p, cache] of [['/page/0', FOREVER], ['/page/1', 'no-store'], ['/directory/0', 'no-store']]) {
    const r = await tx.get(req(), p);
    assert.deepEqual([r.status, r.type, r.headers], [200, 'application/octet-stream', { 'cache-control': cache }], p);
    assert.ok(r.body.equals(bytes), p);
  }
  await tx.get(req(), '/directory/3', q('from=12'));
  assert.equal(up.seen.at(-1).url, '/directory/3?from=12');
  const none = await tx.get(req(), '/page/9');
  assert.deepEqual([none.status, none.type, JSON.parse(none.body)], [404, 'application/json', { error: { code: 'none', message: 'Not found.' } }]);
  assert.ok(limited.every((l) => l === 'shielded-read 1200/60'));
});

test('passes on only the fields of each request, within the sizes of the service', async (t) => {
  const up = await upstream(t, (r, res) => ok(res, { state: 'final', seq: 9 }));
  const { tx, limited, sizes } = make(up.url);
  for (const [p, body] of Object.entries(good)) {
    const r = await tx.post(req({ ...body, more: 'never passed on' }), p);
    assert.deepEqual([r.status, JSON.parse(r.body)], [200, { state: 'final', seq: 9 }]);
    assert.deepEqual([up.seen.at(-1).method, up.seen.at(-1).url, JSON.parse(up.seen.at(-1).body)], ['POST', p, body]);
    assert.equal(up.seen.at(-1).headers['x-client-ip'], '203.0.113.7');
  }
  // the calculation of an order is passed on when it is there
  const work = '000000000000b753';
  await tx.post(req({ order: 'AQ', work, more: 1 }), '/order');
  assert.deepEqual(JSON.parse(up.seen.pop().body), { order: 'AQ', work });
  assert.deepEqual([sizes.pop(), limited.pop()], [24_000, 'shielded 240/60']);
  assert.deepEqual(sizes, [24_000, 4_000, 4_000, 2_000, 901_000]);
  assert.deepEqual(limited, [...Array(4).fill('shielded 240/60'), 'shielded-link 600/60']);
});

test('refuses every other path and every other form before it leaves the explorer', async (t) => {
  const up = await upstream(t, (r, res) => ok(res, {}));
  const { tx } = make(up.url);
  for (const p of ['/health', '/', '', '/../health', '/info/', '/info?x=1', '//info', '/order', '/link', '/page/', '/page/a', '/page/-1', '/page/1/2', '/page/1234567890', '/registered/0x12', `/registered/${A.toUpperCase()}`, `/waiting/${A}/x`, '/constructor', '/INFO', '/%69nfo', '/page/0\n']) await assert.rejects(tx.get(req(), p), { status: 404 }, JSON.stringify(p));
  for (const p of ['/health', '/info', '/order/', '/__proto__', '/constructor', '/Order', '/order?a=1', '/admin', '/genesis', '']) await assert.rejects(tx.post(req(good['/order']), p), { status: 404 }, p);
  const bad = {
    '/order': [undefined, null, {}, { order: 5 }, { order: '' }, { order: 'a b' }, { order: ['a'] }, { order: 'A'.repeat(24_001) }, ...['', '000000000000B753', '000000000000b75', '000000000000b7530', 5, null].map((work) => ({ order: 'AQ', work })), Object.create({ order: 'AQ' })],
    '/withdraw': [{ order: 'x', signature: '0x' }, { order: [], signature: '0x12' }, { order: {} }, { order: {}, signature: 'x'.repeat(201) }],
    '/register': [{ entry: 'AQ' }, { entry: 'A!', work: '00' }, { entry: 'A'.repeat(1001), work: '00' }, { entry: 'AQ', work: 'x'.repeat(65) }],
    '/claim': [{ ...good['/claim'], until: '1800000000' }, { ...good['/claim'], until: 1.5 }, { ...good['/claim'], from: null }, { ...good['/claim'], to: 'x'.repeat(201) }],
    '/link': [{ box: 'a"b' }, { box: 'A'.repeat(900_001) }],
  };
  for (const [p, list] of Object.entries(bad)) for (const j of list) await assert.rejects(tx.post(req(j), p), { status: 400 }, `${p} ${JSON.stringify(j)?.slice(0, 60)}`);
  assert.equal(up.seen.length, 0);
});

test('a refusal keeps its status, code and Retry-After', async (t) => {
  const answers = { '/register': [422, { error: { code: 'work', message: 'More work.', bits: 19 } }], '/order': [503, { error: { code: 'busy', message: 'Too much to do.' } }, { 'retry-after': '7' }], '/claim': [422, { error: { code: 'claim', message: 'No balance.' } }], '/withdraw': [429, { error: { code: 'limit', message: 'Slowly.' } }, { 'retry-after': '60, or so' }] };
  const up = await upstream(t, (r, res) => { const [status, value, headers = {}] = answers[r.url]; res.writeHead(status, { ...headers, 'set-cookie': 'a=b', server: 'x' }); res.end(JSON.stringify(value)); });
  const { tx } = make(up.url);
  for (const [p, [status, value, headers]] of Object.entries(answers)) {
    const r = await tx.post(req(good[p]), p);
    assert.deepEqual([r.status, JSON.parse(r.body), r.headers], [status, value, headers?.['retry-after'] === '7' ? headers : {}], p);
  }
});

test('a service that is down, cuts off, answers nonsense or too much: one plain answer; an order on its way may have been taken in', async (t) => {
  const gone = http.createServer();
  await new Promise((r) => gone.listen(0, '127.0.0.1', r));
  const free = gone.address().port;
  await new Promise((r) => gone.close(r));
  const check = async (url, path, code) => {
    const { tx } = make(url), r = path in good ? await tx.post(req(good[path]), path) : await tx.get(req(), path);
    assert.deepEqual([r.status, r.headers, JSON.parse(r.body).error.code], [503, { 'retry-after': '30' }, code], path);
    assert.ok(!/ECONN|127\.0|:\d{4}/.test(r.body), 'nothing about the machine');
  };
  await check(`http://127.0.0.1:${free}`, '/info', 'busy');
  await check(`http://127.0.0.1:${free}`, '/order', 'busy'); // never got there
  for (const end of [(res) => res.end('<html>'), (res) => { res.writeHead(200, { 'content-length': 100 }); res.write('{"a"'); setTimeout(() => res.destroy(), 20); }, (res) => res.end(JSON.stringify({ a: 'x'.repeat(2 * 1024 * 1024) })), (res) => { res.writeHead(500); res.end('{}'); }, (res) => { res.writeHead(302, { location: 'http://evil.example' }); res.end('{}'); }]) {
    const up = await upstream(t, (r, res) => end(res));
    await check(up.url, '/info', 'busy');
    await check(up.url, '/order', 'unknown');
  }
  // half a page is never handed over as a page
  const half = await upstream(t, (r, res) => { res.writeHead(200, { 'content-length': 100, 'cache-control': FOREVER }); res.write('abc'); setTimeout(() => res.destroy(), 20); });
  await check(half.url, '/page/0', 'busy');
});

// version, shape, key, deadline, receiver, amount, price, as encodeOrder writes them; the rest does not matter to the explorer
const orderOf = (out, rest = 400) => Buffer.concat([Buffer.from([2, 1]), Buffer.alloc(4, 7), Buffer.alloc(8, 1), Buffer.alloc(20, out ? 9 : 0), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(out)); return b; })(), Buffer.alloc(8), Buffer.alloc(rest)]).toString('base64url');
const from = (country, json) => { const r = req(json); if (country !== undefined) r.headers['cf-ipcountry'] = country; return r; };

test('the Mainnet: from countries where it is not offered nobody registers, sends or claims, and everybody reads and withdraws', async (t) => {
  const up = await upstream(t, (r, res) => ok(res, { open: true, url: r.url }));
  const { tx } = make(up.url, { NETWORK: 'mainnet', network: { chainId: 69797 } });
  assert.equal(tx.on, true);
  const send = { order: orderOf(0) }, leave = { order: orderOf(5_000_000_000n) };
  for (const c of ['ID', 'SG', 'JP', 'GB', 'CH', 'CN', 'US', 'PR', 'DE', 'FR', 'NO', 'RE', 'RU', 'BY', 'id', 'us']) {
    assert.deepEqual(JSON.parse((await tx.get(from(c), '/info')).body), { open: true, url: '/info', region: { country: c.toUpperCase(), allowed: true } }, c);
    for (const [p, body] of [...Object.entries(good), ['/order', send], ['/order', leave]]) assert.equal((await tx.post(from(c, body), p)).status, 200, `${c} ${p}`);
  }
  // a country that is not known, Tor, and a header that says anything else are refused like the countries on the list
  for (const c of ['IR', 'KP', 'SY', 'CU', 'ir', 'XX', 'T1', '', undefined, 'ID, US', 'IDN', 'ID\u0000', ['ID', 'US']]) {
    const region = JSON.parse((await tx.get(from(c), '/info')).body).region;
    assert.equal(region.allowed, false, String(c));
    const n = up.seen.length;
    for (const [p, body] of [['/register', good['/register']], ['/claim', good['/claim']], ['/order', send], ['/order', { ...send, work: '000000000000b753' }], ['/order', good['/order']]]) {
      const r = await tx.post(from(c, body), p);
      assert.deepEqual([r.status, JSON.parse(r.body).error.code], [451, 'region'], `${c} ${p}`);
    }
    assert.equal(up.seen.length, n, 'nothing of it left the explorer');
    for (const p of ['/statement', '/pages', '/withdrawals', `/waiting/${A}`, `/registered/${A}`]) assert.equal((await tx.get(from(c), p)).status, 200, p);
    assert.equal((await tx.post(from(c, leave), '/order')).status, 200, 'an order that takes coins out');
    assert.equal((await tx.post(from(c, good['/withdraw']), '/withdraw')).status, 200, 'what waits under an address goes back');
    assert.equal((await tx.post(from(c, good['/link']), '/link')).status, 200, 'the other validators are in Europe');
  }
  // the countries under a full embargo
  assert.deepEqual([...REFUSED].sort(), ['CU', 'IR', 'KP', 'SY']);
  assert.deepEqual(regionOf({ headers: {} }), { country: null, allowed: false });
  // the answer of a service that is down stays what it is
  const down = make('http://127.0.0.1:19', { NETWORK: 'mainnet', network: { chainId: 69797 } });
  const a = await down.tx.get(from('ID'), '/info');
  assert.deepEqual([a.status, JSON.parse(a.body).region], [503, undefined]);
});

test('the trial is over: in every country only the way out stays', async (t) => {
  const up = await upstream(t, (r, res) => ok(res, { open: true }));
  const { tx } = make(up.url, { NETWORK: 'mainnet', network: { chainId: 69797 }, env: { SHIELDED_LEAVING: 'on' } });
  for (const c of ['ID', 'US', undefined]) {
    const info = JSON.parse((await tx.get(from(c), '/info')).body);
    assert.deepEqual([info.leaving, info.region.allowed], [true, false]);
    for (const [p, body] of [['/register', good['/register']], ['/claim', good['/claim']], ['/order', { order: orderOf(0) }]]) {
      const r = await tx.post(from(c, body), p);
      assert.equal(r.status, 451);
      assert.match(JSON.parse(r.body).error.message, /has ended.*can still be withdrawn/);
    }
    assert.equal((await tx.post(from(c, { order: orderOf(10_000_000n) }), '/order')).status, 200);
    assert.equal((await tx.post(from(c, good['/withdraw']), '/withdraw')).status, 200);
    assert.equal((await tx.post(from(c, good['/link']), '/link')).status, 200);
  }
  // the setting says nothing on the Testnet, and nothing but "on" means it
  const testnet = make(up.url, { env: { SHIELDED_LEAVING: 'on' } });
  assert.equal((await testnet.tx.post(from('ID', good['/register']), '/register')).status, 200);
  assert.deepEqual(JSON.parse((await testnet.tx.get(from('ID'), '/info')).body), { open: true });
  const no = make(up.url, { NETWORK: 'mainnet', network: { chainId: 69797 }, env: { SHIELDED_LEAVING: 'off' } });
  assert.equal((await no.tx.post(from('ID', good['/register']), '/register')).status, 200);
});

test('the Testnet has no countries: test coins are for everybody', async (t) => {
  const up = await upstream(t, (r, res) => ok(res, { open: true }));
  const { tx } = make(up.url);
  for (const c of ['US', 'XX', undefined]) {
    assert.deepEqual(JSON.parse((await tx.get(from(c), '/info')).body), { open: true });
    assert.equal((await tx.post(from(c, good['/register']), '/register')).status, 200);
  }
});

test('off on other networks, without an address, and with an address that is not this machine', async () => {
  for (const [url, o, logged] of [
    ['http://127.0.0.1:4351', { NETWORK: 'mainnet', network: { chainId: 1 } }, true],
    ['http://10.0.0.5:4351', { NETWORK: 'mainnet', network: { chainId: 69797 } }, true],
    ['http://127.0.0.1:4351', { network: { testnet: 'yes', chainId: 69798 } }, true],
    ['http://127.0.0.1:4351', { network: { testnet: true, chainId: 69797 } }, true],
    ['', {}, false], [undefined, {}, false],
    ['http://10.0.0.5:4351', {}, true], ['http://127.0.0.1.evil.example:80', {}, true], ['https://127.0.0.1:4351', {}, true], ['http://127.0.0.1:4351/x', {}, true], ['http://127.0.0.1:4351@evil.example', {}, true],
  ]) {
    const { tx, logs } = make(url, o);
    assert.equal(tx.on, false, String(url));
    assert.equal(logs.length, logged ? 1 : 0, String(url));
    assert.deepEqual(JSON.parse((await tx.get(req(), '/info')).body), { available: false, open: false });
    for (const p of ['/statement', '/page/0', '/withdrawals']) await assert.rejects(tx.get(req(), p), { status: 404 });
    for (const [p, body] of Object.entries(good)) await assert.rejects(tx.post(req(body), p), { status: 404 });
  }
});
