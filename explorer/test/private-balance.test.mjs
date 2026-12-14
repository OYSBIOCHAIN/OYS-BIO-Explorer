// The explorer's pass-through to the private balance service (lib/private-balance.js): a short list of requests, on the
// testnet, to this machine only, and nothing of the visitor but the key its requests are counted by.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createPrivateBalance } = require('../lib/private-balance.js');
const houses = [];
const httpError = (status, message) => Object.assign(new Error(message), { status });

async function upstream(t, handler) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => { if (req.headers['x-client-key'] === 'explorer') { res.end(JSON.stringify(houses.shift() || {})); return; } seen.push({ method: req.method, url: req.url, headers: req.headers, body }); handler(req, res, body); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { seen, url: `http://127.0.0.1:${server.address().port}` };
}
const make = (url, o = {}) => {
  const logs = [];
  const limited = [];
  const pb = createPrivateBalance({ NETWORK: 'testnet', network: { testnet: true }, envFor: (n) => (n === 'PRIVATE_BALANCE_URL' ? url : undefined), httpError, rateLimit: (r, b) => limited.push(b), readJson: async (r) => r.json, clientKey: () => '203.0.113.7', log: (m) => logs.push(m), ...o });
  return { pb, logs, limited };
};
const req = { headers: { cookie: 'oys_session=secret', authorization: 'Bearer x', 'x-forwarded-for': '203.0.113.7' }, json: { token: 'abc' } };

test('passes the listed requests on, with the client key and no header of the visitor', async (t) => {
  const up = await upstream(t, (q, res, body) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ path: q.url, body: body && JSON.parse(body) })); });
  const { pb, limited } = make(up.url);
  assert.equal(pb.on, true);
  assert.deepEqual(await pb.apiGet(req, '/info'), { path: '/info', body: '' });
  assert.deepEqual(await pb.apiPost(req, '/me'), { path: '/me', body: { token: 'abc' } });
  assert.equal(up.seen.length, 2);
  for (const s of up.seen) {
    assert.equal(s.headers['x-client-key'], '203.0.113.7');
    for (const h of ['cookie', 'authorization', 'x-forwarded-for']) assert.equal(s.headers[h], undefined, h);
  }
  assert.deepEqual(limited, ['private-balance', 'private-balance']);
});
test('refuses every other path before it leaves the explorer', async (t) => {
  const up = await upstream(t, (q, res) => { res.end('{}'); });
  const { pb } = make(up.url);
  for (const p of ['/health', '/', '', '/../health', '/info/', '/info?x=1', '/me', '//info', '/constructor']) await assert.rejects(pb.apiGet(req, p), { status: 404 }, p);
  for (const p of ['/health', '/info', '/reserves', '/__proto__', '/transfer/', '/Transfer']) await assert.rejects(pb.apiPost(req, p), { status: 404 }, p);
  assert.equal(up.seen.length, 0);
});
test('keeps the status and the message of a refusal', async (t) => {
  const up = await upstream(t, (q, res) => { res.writeHead(429); res.end(JSON.stringify({ error: 'Too many requests.', code: 'rate' })); });
  await assert.rejects(make(up.url).pb.apiPost(req, '/transfer'), { status: 429, message: 'Too many requests.' });
});
test('a service that is down, slow to the end or answers nonsense is one plain error', async (t) => {
  // a port nobody listens on any more
  const gone = http.createServer();
  await new Promise((r) => gone.listen(0, '127.0.0.1', r));
  const free = gone.address().port;
  await new Promise((r) => gone.close(r));
  const down = make(`http://127.0.0.1:${free}`).pb;
  assert.equal(down.on, true);
  await assert.rejects(down.apiGet(req, '/info'), { status: 503 });
  const html = await upstream(t, (q, res) => res.end('<html>'));
  await assert.rejects(make(html.url).pb.apiGet(req, '/info'), { status: 503 });
  const cut = await upstream(t, (q, res) => { res.writeHead(200, { 'content-length': 100 }); res.write('{"a"'); setTimeout(() => res.destroy(), 20); });
  await assert.rejects(make(cut.url).pb.apiGet(req, '/info'), { status: 503 });
  const big = await upstream(t, (q, res) => res.end(JSON.stringify({ a: 'x'.repeat(600 * 1024) })));
  await assert.rejects(make(big.url).pb.apiGet(req, '/info'), { status: 503 });
});
test('off on the mainnet, without an address, and with an address that is not this machine', async () => {
  for (const [url, o, logged] of [
    ['http://127.0.0.1:4340', { NETWORK: 'mainnet', network: {} }, true],
    ['http://127.0.0.1:4340', { NETWORK: 'mainnet', network: { testnet: 'yes' } }, true],
    ['', {}, false], [undefined, {}, false],
    ['http://10.0.0.5:4340', {}, true], ['http://127.0.0.1.evil.example:80', {}, true], ['https://127.0.0.1:4340', {}, true], ['http://127.0.0.1:4340/x', {}, true],
  ]) {
    const { pb, logs } = make(url, o);
    assert.equal(pb.on, false, String(url));
    assert.deepEqual(await pb.apiGet(req, '/info'), { available: false });
    await assert.rejects(pb.apiGet(req, '/reserves'), { status: 404 });
    await assert.rejects(pb.apiPost(req, '/login'), { status: 404 });
    assert.equal(logs.length > 0, logged, String(url));
  }
});
test('learns the address of the coins when it starts, and asks again until the service answers', async (t) => {
  const up = await upstream(t, (q, res) => res.end('{}'));
  houses.push({}, { house: 'x' }, { house: '0xAB' + 'cd'.repeat(19) }, { house: '0x' + '11'.repeat(20) });
  const got = [];
  make(up.url, { onHouse: (a) => got.push(a), retryMs: 20 });
  for (let i = 0; i < 100 && !got.length; i++) await new Promise((r) => setTimeout(r, 20));
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(got, ['0xab' + 'cd'.repeat(19)]);
  houses.length = 0;
});
