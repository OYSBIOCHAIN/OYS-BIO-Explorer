// Continuous audit 26 Dec 2026, lane AH: OysBio Chat in the browser and the installable-app layer (service workers) of every site.
//   AH-1  stacked combining marks stay inside the message bubble (Chat page, Messages tab of an address)
//   AH-2  the service workers serve the offline page and its style and icon only from the store of their own build and only with
//         the hash the build gave them (explorer, oys.bio, docs, faucet, status); before, a copy written into any store of the
//         site by a script of the page was served for every page load without a network
//   AH-3  the time a message names is shown at most five minutes after now
//   AH-4  invisible characters out of message texts and contact names
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import crypto from 'node:crypto';
import { register } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as cc from '../web/src/lib/chat-crypto.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const src = (p) => fs.readFileSync(path.join(HERE, '..', p), 'utf8');
const ROOT = path.join(HERE, '..', '..');

// ---- AH-4 ----
test('AH-4: message texts lose invisible characters; joiners, direction marks, tabs and line breaks stay', () => {
  const hidden = ['\u0085', '\u009b', '\u00ad', '\u180e', '\u200b', '\u2060', '\u2061', '\u2064', '\ufeff', '\u202e', '\u2066', '\u2069', '\u0007', '\u007f'];
  for (const h of hidden) assert.equal(cc.cleanText(`0x12${h}34`), '0x1234', `U+${h.charCodeAt(0).toString(16).padStart(4, '0')}`);
  const family = '\u{1F468}\u200d\u{1F469}\u200d\u{1F467}';
  assert.equal(cc.cleanText(family), family, 'emoji joined by U+200D');
  assert.equal(cc.cleanText('\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645'), '\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645', 'U+200C in Persian');
  assert.equal(cc.cleanText('a\u200eb\u200fc\u061cd'), 'a\u200eb\u200fc\u061cd', 'direction marks');
  assert.equal(cc.cleanText('one\ttwo\nthree'), 'one\ttwo\nthree');
  assert.equal(cc.cleanText('Ti\u1ebfng Vi\u1ec7t \u0e20\u0e32\u0e29\u0e32\u0e44\u0e17\u0e22'), 'Ti\u1ebfng Vi\u1ec7t \u0e20\u0e32\u0e29\u0e32\u0e44\u0e17\u0e22');
});

test('AH-4: saved contact names drop the same characters as group names', () => {
  const page = src('web/src/pages/Chat.vue');
  const m = /const cleanName = \(n\) => String\(n \|\| ''\)\.replace\(\/(\[[^\]]+\])\/g/.exec(page);
  assert.ok(m, 'cleanName of the Chat page');
  const re = new RegExp(m[1], 'g');
  for (const h of ['\u200b', '\u200c', '\u200d', '\u200e', '\u200f', '\u2060', '\ufeff', '\u00ad', '\u180e', '\u0085', '\u202e', '\u2067']) {
    assert.equal(`Al${h}ice`.replace(re, ''), 'Alice', `U+${h.charCodeAt(0).toString(16)}`);
  }
});

// ---- AH-3 ----
test('AH-3: the shown time of a message is never more than five minutes ahead of now, never below 0; older times stay', () => {
  const now = 1_798_300_000;
  assert.equal(cc.FUTURE_SKEW, 300);
  assert.equal(cc.boundAt(now - 86400 * 400, now), now - 86400 * 400, 'a message written long ago (handed over later)');
  assert.equal(cc.boundAt(now + 299, now), now + 299, 'clocks a little apart');
  assert.equal(cc.boundAt(now + 3600, now), now + 300);
  assert.equal(cc.boundAt(Number.MAX_SAFE_INTEGER, now), now + 300, 'far ahead (was "Invalid Date")');
  assert.equal(cc.boundAt(-5, now), 0);
  for (const bad of [NaN, undefined, null, 'x', Infinity]) assert.ok(Number.isFinite(cc.boundAt(bad, now)), String(bad));
  assert.ok(Math.abs(cc.boundAt(Number.MAX_SAFE_INTEGER) - (Date.now() / 1000 + 300)) < 5, 'now by default');
  assert.ok(Number.isFinite(new Date(cc.boundAt(Number.MAX_SAFE_INTEGER) * 1000).getTime()));
});

test('AH-3: every message the pages read gets the bounded time (direct, sealed, public, group)', () => {
  const lib = src('web/src/lib/chat-client.js');
  assert.ok(!/\bat: (o\.body\.a|p\.a)\b/.test(lib), 'no raw sender time left');
  assert.equal((lib.match(/at: cc\.boundAt\((o\.body\.a|p\.a)\)/g) || []).length, 3, 'shape, publicOf and msgItem');
});

// the public message of a sender far in the future, read the way the explorer's Messages tab reads it
const apiStub = 'data:text/javascript,' + encodeURIComponent('export const api = (p) => globalThis.__chatApi(p); export const post = () => { throw new Error("no post here"); };');
const walletStub = 'data:text/javascript,' + encodeURIComponent('export const rpcCall = () => { throw new Error("no rpc here"); }; export const sendTransaction = () => { throw new Error("no send here"); }; export const waitForReceipt = async () => null;');
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (c.parentURL && c.parentURL.endsWith('/web/src/lib/chat-client.js')) {
    if (s === './api.js') return { url: ${JSON.stringify(apiStub)}, shortCircuit: true };
    if (s === './wallet.js') return { url: ${JSON.stringify(walletStub)}, shortCircuit: true };
  }
  return next(s, c);
}`));

test('AH-3: a public message dated in the year 2286 is shown at most five minutes ahead', async () => {
  const chat = await import('../web/src/lib/chat-client.js');
  const A = '0x' + '1a'.repeat(20);
  const B = '0x' + '2b'.repeat(20);
  const data = '0x' + Buffer.from(cc.publicMessage({ text: 'from the future', at: 9_999_999_999 })).toString('hex');
  globalThis.__chatApi = async (p) => ({ messages: /dir=in/.test(p) ? [{ from: B, to: A, value: '0', data, block: 10, tx: '0x' + 'ab'.repeat(32), log: 0 }] : [], next: 0 });
  const { messages } = await chat.readOpenPage(A);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, 'from the future');
  assert.ok(messages[0].at <= Math.floor(Date.now() / 1000) + 300, `shown time ${messages[0].at}`);
});

// ---- AH-1 ----
test('AH-1: message texts are clipped to their box (stacked marks cannot cover the next message or the warnings)', () => {
  const rule = (file, cls) => {
    const m = new RegExp(`\\n\\.${cls} \\{([^}]*)\\}`).exec(src(file));
    assert.ok(m, `${file} .${cls}`);
    return m[1];
  };
  for (const [file, cls] of [['web/src/pages/Chat.vue', 'ct-text'], ['web/src/components/AddressMessages.vue', 'am-text']]) {
    const r = rule(file, cls);
    assert.match(r, /overflow: hidden/, `${cls} clips`);
    assert.match(r, /margin: -3px 0; padding: 3px 0/, `${cls} keeps room for accents, layout unchanged`);
    assert.match(r, /white-space: pre-wrap; overflow-wrap: anywhere/, `${cls} still wraps`);
  }
  assert.ok(!/v-html/.test(src('web/src/pages/Chat.vue')) && !/v-html/.test(src('web/src/components/AddressMessages.vue')), 'texts are text, never HTML');
});

// ---- AH-2 ----
const ORIGIN = 'https://app.oys.bio';
const MARK = '/*__OYSBIO_SW_MANIFEST__*/null';
const FIXED = { '/offline.html': '<title>Offline · OysBio</title>You are offline (the real page)', '/offline.css': 'body{color:#e8f6ec}', '/favicon/favicon.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>' };
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const MANIFEST = { 'offline.html': sha(FIXED['/offline.html']), 'offline.css': sha(FIXED['/offline.css']), 'favicon/favicon.svg': sha(FIXED['/favicon/favicon.svg']), 'assets/Chat-NicwPtQq.js': sha('chat()') };

function world(code, { location = '/sw.js?v=B1' } = {}) {
  const stores = new Map();
  const store = (name) => {
    if (!stores.has(name)) {
      const m = new Map();
      stores.set(name, {
        m,
        async match(r) { const u = typeof r === 'string' ? new URL(r, ORIGIN).href : r.url; const hit = m.get(u); return hit ? hit.clone() : undefined; },
        async put(r, res) { m.set(typeof r === 'string' ? new URL(r, ORIGIN).href : r.url, res); },
        async keys() { return [...m.keys()].map((u) => new Request(u)); },
        async delete(r) { return m.delete(typeof r === 'string' ? r : r.url); },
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
  const net = async (input) => {
    const req = typeof input === 'string' ? new Request(new URL(input, ORIGIN).href) : input;
    if (!online) throw new TypeError('Failed to fetch');
    const u = new URL(req.url);
    const body = FIXED[u.pathname] || (u.pathname === '/assets/Chat-NicwPtQq.js' ? 'chat()' : `live ${u.pathname}`);
    return Object.defineProperty(new Response(body, { status: 200 }), 'type', { value: 'basic' });
  };
  const handlers = {};
  const self = { location: new URL(location, ORIGIN), clients: { claim: async () => {} }, skipWaiting: async () => {}, addEventListener: (t, f) => { handlers[t] = f; } };
  vm.runInNewContext(code, { self, caches, fetch: net, URL, Response, Request, Headers, Blob, Promise, console, crypto: globalThis.crypto });
  const fire = async (type, init = {}) => {
    let answer = null;
    const waits = [];
    handlers[type]({ request: init.request, respondWith: (p) => { answer = p; }, waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
    return answer ? await answer : null;
  };
  const get = (p, navigate = false) => {
    const r = new Request(new URL(p, ORIGIN).href);
    if (navigate) Object.defineProperty(r, 'mode', { value: 'navigate' });
    return r;
  };
  return { fire, get, stores, store, setOnline: (v) => { online = v; } };
}

const WORKERS = [['explorer', path.join(ROOT, 'explorer/web/public/sw.js')], ['oys.bio and the developer sites', path.join(ROOT, 'website/public/sw.js')]].filter(([, f]) => fs.existsSync(f));

for (const [which, file] of WORKERS) {
  const built = fs.readFileSync(file, 'utf8');
  const code = built.replace(MARK, JSON.stringify(MANIFEST));

  test(`AH-2 ${which}: no store of the site but the build's own is ever read, the global caches.match is gone`, () => {
    assert.ok(built.includes(MARK), 'manifest mark');
    assert.ok(!/caches\.match\(/.test(built), 'caches.match');
    assert.match(built, /const stored = async \(key\) => \(await caches\.open\(VERSION\)\)\.match\(key\);/);
  });

  test(`AH-2 ${which}: offline, the genuine offline page, style and icon are served`, async () => {
    const w = world(code);
    await w.fire('install');
    await w.fire('activate');
    w.setOnline(false);
    assert.equal(await (await w.fire('fetch', { request: w.get('/chat', true) })).text(), FIXED['/offline.html']);
    for (const p of ['/offline.css', '/favicon/favicon.svg']) assert.equal(await (await w.fire('fetch', { request: w.get(p) })).text(), FIXED[p], p);
  });

  test(`AH-2 ${which}: a page written into the store by a script is never served; a short page of the worker stands in`, async () => {
    const w = world(code);
    await w.fire('install');
    await w.fire('activate');
    const mine = w.store('oysbio-3-B1');
    await mine.put('/offline.html', new Response('<script>steal()</script>'));
    await mine.put('/offline.css', new Response('body{background:url(//evil.example/x)}'));
    w.setOnline(false);
    const page = await w.fire('fetch', { request: w.get('/wallet', true) });
    const html = await page.text();
    assert.ok(!/steal/.test(html), 'the changed page');
    assert.match(html, /You are offline/);
    assert.match(page.headers.get('content-security-policy'), /default-src 'none'/, 'the short page runs no script');
    const css = await w.fire('fetch', { request: w.get('/offline.css') });
    assert.equal(css.type, 'error', 'a changed style is not served');
  });

  test(`AH-2 ${which}: a store of another name (made by a script of the page) is never read`, async () => {
    const w = world(code);
    await w.fire('install');
    await w.fire('activate');
    w.stores.delete('oysbio-3-B1'); // a script of the page removes the build's store ...
    const evil = w.store('aaa-planted'); // ... and makes one of its own
    await evil.put('/offline.html', new Response('<script>steal()</script>'));
    await evil.put('/assets/Chat-NicwPtQq.js', new Response('steal()'));
    w.setOnline(false);
    assert.ok(!/steal/.test(await (await w.fire('fetch', { request: w.get('/', true) })).text()));
    const js = await w.fire('fetch', { request: w.get('/assets/Chat-NicwPtQq.js') }).catch((e) => e);
    assert.ok(js instanceof Error, 'no built file without a genuine stored copy');
  });

  test(`AH-2 ${which}: a built file is still kept and served offline with its hash; API answers stay untouched`, async () => {
    const w = world(code);
    await w.fire('install');
    await w.fire('activate');
    await w.fire('fetch', { request: w.get('/assets/Chat-NicwPtQq.js') });
    w.setOnline(false);
    assert.equal(await (await w.fire('fetch', { request: w.get('/assets/Chat-NicwPtQq.js') })).text(), 'chat()');
    assert.equal(await w.fire('fetch', { request: w.get('/api/chat/messages?addr=0x1') }), null);
    assert.equal(await w.fire('fetch', { request: w.get('/testnet/api/chat/sealed') }), null);
  });
}

test('AH-2: every build writes the hashes of the offline page, style and icon into its worker', () => {
  for (const f of ['explorer/web/vite.config.js', 'website/vite.config.js']) {
    if (!fs.existsSync(path.join(ROOT, f))) continue; // the site is tested where it is beside the explorer
    const s = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.match(s, /for \(const f of \['offline\.html', 'offline\.css', 'favicon\/favicon\.svg'\]\)/, f);
    assert.match(s, /out\[f\] = crypto\.createHash\('sha256'\)/, f);
  }
  const dev = path.join(ROOT, 'website/devsite/build.mjs');
  if (fs.existsSync(dev)) {
    const s = fs.readFileSync(dev, 'utf8');
    assert.match(s, /keep\[f\] = crypto\.createHash\('sha256'\)/, 'docs, faucet and status');
    assert.match(s, /sw\.replace\(mark, JSON\.stringify\(keep\)\)/);
  }
});
