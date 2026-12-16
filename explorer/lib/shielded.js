'use strict';
// The way from the explorer's public API to version 2 of the private transactions on the same machine (shielded/service/).
// Everything that passes is public data or sealed and signed already; the explorer holds no key and writes nothing down. It passes on the
// service's own answers: status, text with the code of a refusal, Retry-After, and the bytes of the pages as they are.
//   GET  /api/shielded/info, statement, pages, page/<n>, directory/<n>, registered/<address>, waiting/<address>, withdrawals, blocked, keys
//   POST /api/shielded/order, withdraw, register, claim      of a wallet
//   POST /api/shielded/link                                  messages of the two other validator servers, encrypted and signed
// The numbers for the operators (/health) are not passed on. The service counts its limits by x-client-ip: the address this explorer sees the
// visitor with. A header of that name from the visitor himself is never read.
// SHIELDED_URL_TESTNET=http://127.0.0.1:4351 turns it on, SHIELDED_URL_MAINNET the one of the Mainnet (a trial, with a vault of its own).
// On the Mainnet it is not offered everywhere (private-regions.js): from those countries nobody registers or takes a balance over, and an order
// is passed on only when it takes coins out. This is a rule of the offer and no wall: whoever withdraws a little can move the rest inside in
// the same order (the proof hides it), and a visitor can come over another country. Everything can be read and withdrawn from everywhere.
// SHIELDED_LEAVING_MAINNET=on ends the trial: the same rule then holds for every country, and /info says leaving: true. The answer of /info tells the page where the visitor stands: region { country, allowed }.
const http = require('node:http');
const { regionOf, REGION_TEXT, ENDED_TEXT } = require('./private-regions.js');

const LOCAL = /^http:\/\/127\.0\.0\.1:\d{2,5}$/;
const ADDRESS = '0x[0-9a-f]{40}';
// path -> the numbers that may stand behind it
const GET = [
  [/^\/info$/, []], [/^\/statement$/, []], [/^\/blocked$/, []], [/^\/keys$/, []],
  [/^\/pages$/, ['from', 'limit']], [/^\/withdrawals$/, ['from', 'limit']],
  [/^\/page\/\d{1,9}$/, [], 'bytes'], [/^\/directory\/\d{1,9}$/, ['from'], 'bytes'],
  [new RegExp(`^/registered/${ADDRESS}$`), []], [new RegExp(`^/waiting/${ADDRESS}$`), []],
];
const text = (max) => (v) => typeof v === 'string' && v.length > 0 && v.length <= max;
const letters = (max) => (v) => text(max)(v) && /^[A-Za-z0-9_-]+$/.test(v);
// body: as in shielded/service/api.mjs (SIZES); fields: what is passed on, may: the same when it is there, and nothing else
const POST = {
  '/order': { body: 24_000, wait: 60_000, fields: { order: letters(24_000) }, may: { work: (v) => typeof v === 'string' && /^[0-9a-f]{16}$/.test(v) } }, // work: asked for while many orders wait
  '/withdraw': { body: 4_000, wait: 30_000, fields: { order: (v) => !!v && typeof v === 'object' && !Array.isArray(v), signature: text(200) } },
  '/register': { body: 4_000, wait: 30_000, fields: { entry: letters(1_000), work: text(64) } },
  '/claim': { body: 2_000, wait: 30_000, fields: { from: text(64), to: text(200), until: Number.isSafeInteger, signature: text(200) } },
  '/link': { body: 901_000, wait: 45_000, fields: { box: letters(900_000) } }, // private-tx/link.js, MAX_BOX; a message waits until there is something to say
};
// An order that takes coins out to an address on the chain: the 8 bytes behind its version, shape, key, deadline and receiver are the amount
// (encodeOrder in explorer/web/src/lib/shielded-core.js). Anything else that comes here as an order only moves something inside.
const leaves = (order) => { const b = Buffer.from(String(order).slice(0, 56), 'base64url'); return b.length === 42 && b.readBigUInt64BE(34) > 0n; };
const WAIT = 15_000;
const MAX = 2 * 1024 * 1024, MAX_LINK = 8 * 1024 * 1024; // answers
const PASSED = new Set([200, 400, 403, 404, 413, 422, 429, 503]);
const FOREVER = 'public, max-age=31536000, immutable'; // a full page of the feed never changes
const DOWN = 'The private service does not answer right now. Try again in a minute.';
const UNKNOWN = 'It is not clear whether this was taken in. Send the same request again.'; // the service's own words for the same case

const json = (status, value, headers = {}) => ({ status, type: 'application/json', body: JSON.stringify(value), headers });
// the address of the visitor as a header: only what an internet address can hold
const ipOf = (ip) => { const s = String(ip ?? '').trim().split('%')[0]; return /^[0-9a-fA-F:.]{2,45}$/.test(s) ? s : ''; };

function createShielded({ NETWORK, network, envFor, httpError, rateLimit, readJson, clientIp, log }) {
  const url = String(envFor('SHIELDED_URL', NETWORK) || '').replace(/\/+$/, '');
  const mainnet = network.testnet !== true && Number(network.chainId) === 69797;
  const on = (mainnet || (network.testnet === true && Number(network.chainId) === 69798)) && LOCAL.test(url);
  const leaving = mainnet && String(envFor('SHIELDED_LEAVING', NETWORK) || '').trim() === 'on';
  const regionFor = (req) => { const r = regionOf(req); return leaving ? { ...r, allowed: false } : r; };
  if (url && !on) log('Private transactions version 2 stay off: they run on the networks of OysBio only, at an address of this machine');

  // Returns { status, type, body, headers }. data: the body as text, or undefined.
  function ask(req, method, path, { data, bytes = false, wait = WAIT, max = MAX } = {}) {
    return new Promise((resolve) => {
      let over = false;
      // an order that was on its way may be in the ledger: the wallet sends the same one again
      const down = (sent) => { if (!over) { over = true; resolve(json(503, { error: sent && method === 'POST' ? { code: 'unknown', message: UNKNOWN } : { code: 'busy', message: DOWN } }, { 'retry-after': '30' })); } };
      const out = http.request(url + path, { method, agent: false, timeout: wait, headers: { 'x-client-ip': ipOf(clientIp(req)), ...(data === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) }) } }, (res) => {
        const chunks = [];
        let size = 0;
        res.on('data', (c) => { size += c.length; if (size > max) out.destroy(new Error('too large')); else chunks.push(c); });
        res.on('error', () => down(true));
        res.on('close', () => { if (!res.complete) down(true); });
        res.on('end', () => {
          if (over || !res.complete) return down(true);
          const body = Buffer.concat(chunks), headers = {};
          if (!PASSED.has(res.statusCode)) return down(true);
          if (/^\d{1,5}$/.test(res.headers['retry-after'] || '')) headers['retry-after'] = res.headers['retry-after'];
          if (bytes && res.statusCode === 200) {
            over = true;
            return resolve({ status: 200, type: 'application/octet-stream', body, headers: { ...headers, 'cache-control': res.headers['cache-control'] === FOREVER ? FOREVER : 'no-store' } });
          }
          let value;
          try { value = JSON.parse(body.toString('utf8')); } catch { return down(true); }
          over = true;
          resolve(json(res.statusCode, value, headers));
        });
      });
      const wall = setTimeout(() => out.destroy(new Error('timeout')), wait); // also for an answer that comes in drops
      out.on('close', () => clearTimeout(wall));
      out.on('timeout', () => out.destroy(new Error('timeout')));
      out.on('error', (e) => down(e.code !== 'ECONNREFUSED'));
      out.end(data);
    });
  }

  const off = () => httpError(404, 'Private transactions version 2 are not available on this network.');
  async function get(req, path, params = new URLSearchParams()) {
    const found = GET.find(([re]) => re.test(path));
    if (!found) throw httpError(404, 'Not found.');
    if (!on) { if (path === '/info') return json(200, { available: false, open: false }); throw off(); }
    const region = mainnet && path === '/info' ? regionFor(req) : null;
    const [, names, kind] = found, q = new URLSearchParams();
    for (const n of names) { const v = params.get(n); if (v === null) continue; if (!/^\d{1,9}$/.test(v)) throw httpError(400, `${n} is a whole number`); q.set(n, v); }
    // a wallet reads the whole feed, page by page: as many as the service itself lets one sender read
    if (kind === 'bytes') rateLimit(req, 'shielded-read', 1200, 60); else rateLimit(req, 'shielded', 240, 60);
    const a = await ask(req, 'GET', path + (q.size ? `?${q}` : ''), { bytes: kind === 'bytes' });
    return region && a.status === 200 ? { ...a, body: JSON.stringify({ ...JSON.parse(a.body), region, ...(leaving ? { leaving } : {}) }) } : a;
  }
  async function post(req, path) {
    if (!Object.hasOwn(POST, path)) throw httpError(404, 'Not found.');
    if (!on) throw off();
    const { body, wait, fields, may = {} } = POST[path];
    if (path === '/link') rateLimit(req, 'shielded-link', 600, 60); else rateLimit(req, 'shielded', 240, 60);
    const given = (await readJson(req, body)) || {};
    const passed = {};
    for (const [k, good] of Object.entries(fields)) { if (!Object.hasOwn(given, k) || !good(given[k])) throw httpError(400, 'This request cannot be read.'); passed[k] = given[k]; }
    for (const [k, good] of Object.entries(may)) if (Object.hasOwn(given, k)) { if (!good(given[k])) throw httpError(400, 'This request cannot be read.'); passed[k] = given[k]; }
    // /link: the other validator servers; /withdraw: what waits under an address, back on the chain
    if (mainnet && path !== '/link' && path !== '/withdraw' && !(path === '/order' && leaves(passed.order)) && !regionFor(req).allowed) return json(451, { error: { code: 'region', message: leaving ? ENDED_TEXT : REGION_TEXT } });
    return ask(req, 'POST', path, { data: JSON.stringify(passed), wait, max: path === '/link' ? MAX_LINK : MAX });
  }
  return { on, get, post };
}

module.exports = { createShielded, leaves };
