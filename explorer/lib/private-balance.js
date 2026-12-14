'use strict';
// The way from the explorer's public API to the private balance service on the same machine (private-balance/). The
// explorer holds no key and no balance of it: it passes a short list of requests on, with the key the rate limits count
// a client by, and nothing else of the visitor. PRIVATE_BALANCE_URL_TESTNET=http://127.0.0.1:4340 turns it on.
const http = require('node:http');

const GET = new Set(['/info', '/reserves']);
const POST = new Set(['/challenge', '/login', '/logout', '/me', '/proof', '/transfer', '/withdraw']);
const LOCAL = /^http:\/\/(127\.0\.0\.1|\[::1\]|localhost):\d{2,5}$/;
const MAX_ANSWER = 512 * 1024;

function createPrivateBalance({ NETWORK, network, envFor, httpError, rateLimit, readJson, clientKey, log, onHouse = () => {}, retryMs = 30000 }) {
  const url = String(envFor('PRIVATE_BALANCE_URL', NETWORK) || '').replace(/\/+$/, '');
  const on = network.testnet === true && LOCAL.test(url);
  if (url && !on) log(`The private balance stays off: ${network.testnet === true ? 'its address must be on this machine' : 'it runs on the testnet only'}`);

  function ask(method, path, body, key) {
    return new Promise((resolve, reject) => {
      const data = body === undefined ? null : JSON.stringify(body);
      const down = () => reject(httpError(503, 'The private balance does not answer at the moment. Nothing is lost: send the same request again in a minute.'));
      const req = http.request(url + path, { method, timeout: 15000, headers: { 'x-client-key': key, ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}) } }, (res) => {
        const chunks = [];
        let size = 0;
        res.on('data', (c) => { size += c.length; if (size > MAX_ANSWER) req.destroy(new Error('too large')); else chunks.push(c); });
        res.on('error', down);
        res.on('end', () => {
          let j;
          try { j = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return down(); }
          if (res.statusCode === 200) return resolve(j);
          reject(httpError(res.statusCode, String((j && j.error) || 'Request failed.')));
        });
      });
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', down);
      req.end(data);
    });
  }
  // the address that holds the coins is public and gets its name in the explorer; asked until the service answers once
  async function learn() {
    try {
      const { house } = await ask('GET', '/info', undefined, 'explorer');
      if (!/^0x[0-9a-fA-F]{40}$/.test(house)) throw new Error('no address');
      onHouse(house.toLowerCase());
    } catch {
      setTimeout(learn, retryMs).unref();
    }
  }
  if (on) learn();
  async function apiGet(req, path) {
    if (!on) { if (path === '/info') return { available: false }; throw httpError(404, 'The private balance is not available on this network.'); }
    if (!GET.has(path)) throw httpError(404, 'Not found.');
    rateLimit(req, 'private-balance', 240, 60);
    return ask('GET', path, undefined, clientKey(req));
  }
  async function apiPost(req, path) {
    if (!on) throw httpError(404, 'The private balance is not available on this network.');
    if (!POST.has(path)) throw httpError(404, 'Not found.');
    rateLimit(req, 'private-balance', 240, 60);
    return ask('POST', path, await readJson(req), clientKey(req));
  }
  return { on, apiGet, apiPost };
}

module.exports = { createPrivateBalance };
