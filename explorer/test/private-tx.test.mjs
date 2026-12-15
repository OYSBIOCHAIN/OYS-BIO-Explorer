// The explorer's pass-through to the private transactions service (lib/private-tx.js): sealed boxes only, on the testnet, to
// this machine only, and nothing of the visitor but the key its requests are counted by.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createPrivateTx } = require('../lib/private-tx.js');
const httpError = (status, message) => Object.assign(new Error(message), { status });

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
const make = (url, o = {}) => {
  const logs = [], limited = [], sizes = [];
  const tx = createPrivateTx({ NETWORK: 'testnet', network: { testnet: true, chainId: 69798 }, envFor: (n) => (n === 'PRIVATE_TX_URL' ? url : undefined), httpError, rateLimit: (r, b) => limited.push(b), readJson: async (r, max) => { sizes.push(max); return r.json; }, clientKey: () => '203.0.113.7', log: (m) => logs.push(m), ...o });
  return { tx, logs, limited, sizes };
};
const req = (json) => ({ headers: { cookie: 'oys_session=secret', authorization: 'Bearer x', 'x-forwarded-for': '203.0.113.7' }, json });

test('passes info and sealed boxes on, with the client key and no header of the visitor', async (t) => {
  const up = await upstream(t, (q, res, body) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(q.url === '/info' ? { state: 'open' } : { box: JSON.parse(body).box + 'x' })); });
  const { tx, limited, sizes } = make(up.url);
  assert.equal(tx.on, true);
  assert.deepEqual(await tx.apiGet(req(), '/info'), { available: true, state: 'open' });
  assert.deepEqual(await tx.apiPost(req({ box: 'abc-_9', more: 'never passed on' }), '/box'), { box: 'abc-_9x' });
  assert.deepEqual(await tx.apiPost(req({ box: 'link' }), '/link'), { box: 'linkx' });
  assert.deepEqual(up.seen.map((s) => s.body), ['', '{"box":"abc-_9"}', '{"box":"link"}']);
  for (const s of up.seen) {
    assert.equal(s.headers['x-client-key'], '203.0.113.7');
    for (const h of ['cookie', 'authorization', 'x-forwarded-for', 'user-agent']) assert.equal(s.headers[h], undefined, h);
  }
  assert.deepEqual(limited, ['private-tx', 'private-tx', 'private-link']);
  assert.deepEqual(sizes, [400 * 1024, 1024 * 1024]);
});
test('refuses every other path, and everything that is not a box, before it leaves the explorer', async (t) => {
  const up = await upstream(t, (q, res) => { res.end('{}'); });
  const { tx } = make(up.url);
  for (const p of ['/health', '/', '', '/../health', '/info/', '/info?x=1', '/box', '//info', '/constructor']) await assert.rejects(tx.apiGet(req(), p), { status: 404 }, p);
  for (const p of ['/health', '/info', '/box/', '/__proto__', '/constructor', '/Box', '/box?for=send']) await assert.rejects(tx.apiPost(req({ box: 'a' }), p), { status: 404 }, p);
  for (const j of [undefined, null, {}, { box: 5 }, { box: '' }, { box: 'a b' }, { box: 'a"b' }, { box: ['a'] }, { box: { order: 1 } }, { order: {}, signature: '0x' }]) await assert.rejects(tx.apiPost(req(j), '/box'), { status: 400 });
  await assert.rejects(tx.apiPost(req({ box: 'A'.repeat(900_001) }), '/link'), { status: 400 }, 'longer than any message of a witness');
  assert.equal(up.seen.length, 0);
});
test('keeps the status and the message of a refusal; a service that is down or answers nonsense is one plain error', async (t) => {
  const no = await upstream(t, (q, res) => { res.writeHead(429); res.end(JSON.stringify({ error: 'Too many requests. Try again in a minute.' })); });
  await assert.rejects(make(no.url).tx.apiPost(req({ box: 'a' }), '/box'), { status: 429, message: 'Too many requests. Try again in a minute.' });
  const gone = http.createServer();
  await new Promise((r) => gone.listen(0, '127.0.0.1', r));
  const free = gone.address().port;
  await new Promise((r) => gone.close(r));
  await assert.rejects(make(`http://127.0.0.1:${free}`).tx.apiGet(req(), '/info'), { status: 503 });
  for (const end of [(res) => res.end('<html>'), (res) => { res.writeHead(200, { 'content-length': 100 }); res.write('{"a"'); setTimeout(() => res.destroy(), 20); }, (res) => res.end(JSON.stringify({ a: 'x'.repeat(70 * 1024) }))]) {
    const up = await upstream(t, (q, res) => end(res));
    await assert.rejects(make(up.url).tx.apiGet(req(), '/info'), { status: 503 });
  }
});
test('off on the mainnet, without an address, and with an address that is not this machine', async () => {
  for (const [url, o, logged] of [
    ['http://127.0.0.1:4341', { NETWORK: 'mainnet', network: { chainId: 69797 } }, true],
    ['http://127.0.0.1:4341', { network: { testnet: 'yes', chainId: 69798 } }, true],
    ['http://127.0.0.1:4341', { network: { testnet: true, chainId: 69797 } }, true],
    ['', {}, false], [undefined, {}, false],
    ['http://10.0.0.5:4341', {}, true], ['http://127.0.0.1.evil.example:80', {}, true], ['https://127.0.0.1:4341', {}, true], ['http://127.0.0.1:4341/x', {}, true],
  ]) {
    const { tx, logs } = make(url, o);
    assert.equal(tx.on, false, String(url));
    assert.equal(logs.length, logged ? 1 : 0, String(url));
    assert.deepEqual(await tx.apiGet(req(), '/info'), { available: false });
    await assert.rejects(tx.apiPost(req({ box: 'a' }), '/box'), { status: 404 });
    await assert.rejects(tx.apiPost(req({ box: 'a' }), '/link'), { status: 404 });
  }
});
