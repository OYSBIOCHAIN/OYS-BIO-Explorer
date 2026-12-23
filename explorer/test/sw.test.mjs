// The service worker of the installable apps (web/public/sw.js; 21 December 2026), run in a small model of a browser's
// worker: balances, transactions and every API answer must pass it untouched, built files come from the network and from its
// store only without a network, and without a network a page load gets the offline page.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// the site's worker is tested where the site is beside the explorer (not in the explorer's own repository)
const SOURCES = [path.join(HERE, '../web/public/sw.js'), path.join(HERE, '../../website/public/sw.js')].filter((f, i) => i === 0 || fs.existsSync(f));
const ORIGIN = 'https://app.oys.bio';

function world(file, { location = ORIGIN, bodyOf = null } = {}) {
  const stores = new Map();
  let failPut = false;
  const store = (name) => {
    if (!stores.has(name)) {
      const m = new Map();
      stores.set(name, {
        m,
        async match(r) { const u = typeof r === 'string' ? new URL(r, ORIGIN).href : r.url; const hit = m.get(u); return hit ? hit.clone() : undefined; },
        async put(r, res) { if (failPut) throw new Error('QuotaExceededError'); m.set(typeof r === 'string' ? new URL(r, ORIGIN).href : r.url, res); },
        async keys() { return [...m.keys()].map((u) => new Request(u)); },
        async delete(r) { return m.delete(typeof r === 'string' ? r : r.url); },
        async addAll(list) { for (const u of list) { const res = await net(new Request(new URL(u, ORIGIN).href)); m.set(new URL(u, ORIGIN).href, res); } },
      });
    }
    return stores.get(name);
  };
  const caches = {
    async open(name) { return store(name); },
    async keys() { return [...stores.keys()]; },
    async delete(name) { return stores.delete(name); },
    async match(r) { for (const s of stores.values()) { const hit = await s.match(r); if (hit) return hit; } return undefined; },
  };
  let online = true;
  let redirectOffline = false; // a site with clean addresses: /offline.html is redirected to /offline
  const fetched = [];
  const net = async (input) => {
    const req = typeof input === 'string' ? new Request(new URL(input, ORIGIN).href) : input;
    fetched.push(req.url);
    if (!online) throw new TypeError('Failed to fetch');
    const u = new URL(req.url);
    const body = u.pathname === '/offline.html' ? '<title>Offline · OysBio</title>You are offline' : (bodyOf && bodyOf(u.pathname)) || `live ${u.pathname} ${fetched.length}`;
    const res = Object.defineProperty(new Response(body, { status: 200 }), 'type', { value: u.origin === ORIGIN ? 'basic' : 'cors' });
    return u.pathname === '/offline.html' && redirectOffline ? Object.defineProperty(res, 'redirected', { value: true }) : res;
  };
  const handlers = {};
  const self = {
    location: new URL(location, ORIGIN), clients: { claim: async () => {} }, skipWaiting: async () => {},
    addEventListener: (t, f) => { handlers[t] = f; },
  };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { self, caches, fetch: net, URL, Response, Request, Headers, Blob, Promise, console });
  // one event; -> the answer the worker gave, or null when it let the browser go on by itself
  const fire = async (type, init = {}) => {
    let answer = null;
    const waits = [];
    const e = { request: init.request, respondWith: (p) => { answer = p; }, waitUntil: (p) => waits.push(p) };
    handlers[type](e);
    await Promise.all(waits);
    return answer ? await answer : null;
  };
  const get = (p, opts = {}) => {
    const r = new Request(new URL(p, ORIGIN).href, { method: opts.method || 'GET', headers: opts.headers || {} });
    if (opts.navigate) Object.defineProperty(r, 'mode', { value: 'navigate' });
    return r;
  };
  return { fire, get, stores, fetched, setFailPut: (v) => { failPut = v; }, setOnline: (v) => { online = v; }, setRedirect: (v) => { redirectOffline = v; } };
}

for (const file of SOURCES) {
  const which = path.basename(path.dirname(path.dirname(file)));
  test(`${which}: install keeps the offline page; without a network a page load gets it`, async () => {
    const w = world(file);
    await w.fire('install');
    await w.fire('activate');
    const live = await w.fire('fetch', { request: w.get('/chat', { navigate: true }) });
    assert.match(await live.text(), /^live \/chat/);
    w.setOnline(false);
    const off = await w.fire('fetch', { request: w.get('/portfolio', { navigate: true }) });
    assert.match(await off.text(), /You are offline/);
  });

  test(`${which}: a store that refuses the copy does not fail the answer of the network (WF7)`, async () => {
    const w = world(file);
    await w.fire('install');
    w.setFailPut(true);
    const res = await w.fire('fetch', { request: w.get('/assets/Chat-NicwPtQq.js') });
    assert.match(await res.text(), /^live \/assets\/Chat/);
  });

  test(`${which}: API and node answers are never touched, online or offline`, async () => {
    const w = world(file);
    await w.fire('install');
    for (const p of ['/api/address/0x1/balance', '/testnet/api/chat/messages?addr=0x1', '/api/prices', '/api/tx/0xab']) {
      assert.equal(await w.fire('fetch', { request: w.get(p) }), null, p);
    }
    assert.equal(await w.fire('fetch', { request: w.get('https://rpc.oys.bio/') }), null, 'another origin');
    assert.equal(await w.fire('fetch', { request: w.get('/api/chat/relay', { method: 'POST' }) }), null, 'POST');
    w.setOnline(false);
    assert.equal(await w.fire('fetch', { request: w.get('/api/address/0x1') }), null, 'offline API');
  });

  test(`${which}: only built files with a hash in their name are kept, and a kept one is used only without a network`, async () => {
    const w = world(file);
    await w.fire('install');
    const a = '/assets/Chat-NicwPtQq.js';
    const first = await w.fire('fetch', { request: w.get(a) });
    const second = await w.fire('fetch', { request: w.get(a) });
    assert.notEqual(await first.text(), await second.text(), 'online, the network answers every time (final audit 21 Dec 2026, CL2)');
    assert.equal(w.fetched.filter((u) => u.endsWith(a)).length, 2);
    w.setOnline(false);
    assert.match(await (await w.fire('fetch', { request: w.get(a) })).text(), /^live \/assets\/Chat-NicwPtQq\.js/, 'offline, the kept copy');
    w.setOnline(true);
    // a script of the page writes a changed copy into the store: online it is never served
    const store = [...w.stores.values()][0];
    await store.put(w.get(a), new Response('evil()'));
    assert.match(await (await w.fire('fetch', { request: w.get(a) })).text(), /^live /);
    for (const p of ['/favicon/icon-192.png', '/brand/logo.svg', '/theme-init.js', '/shielded-circuits.json', '/vendor/shielded/s.zkey', '/assets/film.mp4']) {
      assert.equal(await w.fire('fetch', { request: w.get(p) }), null, p);
    }
    assert.equal(await w.fire('fetch', { request: w.get(a, { headers: { range: 'bytes=0-10' } }) }), null, 'a range request');
  });

  test(`${which}: offline, the offline page keeps its style and icon, also where /offline.html is redirected`, async () => {
    const w = world(file);
    w.setRedirect(true);
    await w.fire('install');
    await w.fire('activate');
    w.setOnline(false);
    const page = await w.fire('fetch', { request: w.get('/wallet', { navigate: true }) });
    assert.equal(page.redirected, false, 'a redirected answer cannot stand for a page load (final audit 21 Dec 2026, FL-L4)');
    assert.match(await page.text(), /You are offline/);
    for (const p of ['/offline.css', '/favicon/favicon.svg']) {
      const r = await w.fire('fetch', { request: w.get(p) });
      assert.ok(r && r.status === 200, `${p} offline (final audit 21 Dec 2026, CL1)`);
    }
    w.setOnline(true);
    assert.match(await (await w.fire('fetch', { request: w.get('/offline.css') })).text(), /^live \/offline\.css \d+/, 'online from the network');
  });

  test(`${which}: an older store is removed and the store stays bounded`, async () => {
    const w = world(file);
    const fake = { keys: async () => [], match: async () => undefined };
    w.stores.set('oysbio-0', fake);
    w.stores.set('oysbio-1', fake);
    await w.fire('install');
    await w.fire('activate');
    assert.ok(!w.stores.has('oysbio-0') && !w.stores.has('oysbio-1'));
    for (let i = 0; i < 405; i++) await w.fire('fetch', { request: w.get(`/assets/x${i}-ABCDEFGH${String(i).padStart(3, '0')}.js`) });
    const kept = [...w.stores.values()][0].m;
    assert.ok(kept.size <= 400 + 3, `kept ${kept.size}`);
    assert.ok(kept.has(`${ORIGIN}/offline.html`), 'the offline page stays');
  });
}

// OYS-762 (23 Dec 2026): the explorer's worker names its store after the build and keeps it under a size in bytes
test('explorer: the store is named after the build of the page, and an older build store is removed (OYS-762)', async () => {
  const file = SOURCES[0];
  const w = world(file, { location: '/sw.js?v=AbC123_-xyz' });
  w.stores.set('oysbio-3-OLDBUILD1', { keys: async () => [], match: async () => undefined });
  await w.fire('install');
  await w.fire('activate');
  assert.deepEqual([...w.stores.keys()], ['oysbio-3-AbC123_-xyz']);
  const odd = world(file, { location: '/sw.js?v=<script>' });
  await odd.fire('install');
  assert.deepEqual([...odd.stores.keys()], ['oysbio-3-script'], 'only safe characters reach the name');
  const plain = world(file);
  await plain.fire('install');
  assert.deepEqual([...plain.stores.keys()], ['oysbio-3']);
  const main = fs.readFileSync(path.join(HERE, '../web/src/main.js'), 'utf8');
  assert.match(main, /register\(build \? `\/sw\.js\?v=\$\{build\}` : '\/sw\.js'/);
});

test('explorer: the store keeps at most MAX_BYTES of built files and never one above MAX_ONE (OYS-762)', async () => {
  const file = SOURCES[0];
  const MB = 1024 * 1024;
  const big = (p) => (/big/.test(p) ? 'x'.repeat(20 * MB) : /mid/.test(p) ? 'y'.repeat(9 * MB) : null);
  const w = world(file, { bodyOf: big });
  await w.fire('install');
  await w.fire('activate');
  const r = await w.fire('fetch', { request: w.get('/assets/big-ABCDEFGH.wasm') });
  assert.equal((await r.text()).length, 20 * MB, 'the network answer is served in full');
  const kept = () => [...[...w.stores.values()][0].m.keys()].filter((u) => /\/assets\//.test(u));
  assert.deepEqual(kept(), [], 'a file above 16 MB is not stored');
  for (let i = 0; i < 9; i++) await w.fire('fetch', { request: w.get(`/assets/mid${i}-ABCDEFGH.wasm`) });
  const left = kept();
  assert.ok(left.length * 9 <= 60, `kept ${left.length} files of 9 MB`);
  assert.ok(left.includes(`${ORIGIN}/assets/mid8-ABCDEFGH.wasm`), 'the newest stays');
  assert.ok(!left.includes(`${ORIGIN}/assets/mid0-ABCDEFGH.wasm`), 'the oldest goes first');
});
