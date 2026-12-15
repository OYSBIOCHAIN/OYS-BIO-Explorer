'use strict';
// The way from the explorer's public API to the private transactions service on the same machine (private-tx/, Testnet).
// The explorer passes sealed boxes on and reads nothing in them; it holds no key and writes nothing down.
//   GET  /api/private/info    public: the validators that sign, limits, the last signed sum
//   POST /api/private/box     a request of a wallet, encrypted to the service
//   POST /api/private/link    messages of the two other validator servers, encrypted and signed
// PRIVATE_TX_URL_TESTNET=http://127.0.0.1:4341 turns it on. The Mainnet has no such service.
const http = require('node:http');

const LOCAL = /^http:\/\/127\.0\.0\.1:\d{2,5}$/;
const MAX = { '/info': 64 * 1024, '/box': 2 * 1024 * 1024, '/link': 8 * 1024 * 1024 }; // answers
const BODY = { '/box': 400 * 1024, '/link': 1024 * 1024 }; // private-tx/link.js, MAX_BOX: a message is at most 900,000 characters
const WAIT = { '/info': 8000, '/box': 25000, '/link': 45000 }; // the link keeps a request open until there is something to say

function createPrivateTx({ NETWORK, network, envFor, httpError, rateLimit, readJson, clientKey, log }) {
  const url = String(envFor('PRIVATE_TX_URL', NETWORK) || '').replace(/\/+$/, '');
  const on = network.testnet === true && Number(network.chainId) === 69798 && LOCAL.test(url);
  if (url && !on) log('Private transactions stay off: they run on the OysBio Testnet only, at an address of this machine');

  function ask(method, path, body, key) {
    return new Promise((resolve, reject) => {
      const data = body === undefined ? null : JSON.stringify(body);
      const down = () => reject(httpError(503, 'Private transactions do not answer at the moment. Send the same request again in a minute.'));
      const req = http.request(url + path, { method, timeout: WAIT[path.split('?')[0]], headers: { 'x-client-key': key, ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}) } }, (res) => {
        const chunks = [];
        let size = 0;
        res.on('data', (c) => { size += c.length; if (size > MAX[path.split('?')[0]]) req.destroy(new Error('too large')); else chunks.push(c); });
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
  const off = () => httpError(404, 'Private transactions are not available on this network.');
  async function apiGet(req, path) {
    if (path !== '/info') throw httpError(404, 'Not found.');
    if (!on) return { available: false };
    rateLimit(req, 'private-tx', 240, 60);
    return { available: true, ...(await ask('GET', '/info', undefined, clientKey(req))) };
  }
  async function apiPost(req, path) {
    if (!on) throw off();
    if (!Object.hasOwn(BODY, path)) throw httpError(404, 'Not found.');
    if (path === '/link') rateLimit(req, 'private-link', 600, 60); else rateLimit(req, 'private-tx', 240, 60);
    const { box } = (await readJson(req, BODY[path])) || {};
    if (typeof box !== 'string' || !/^[A-Za-z0-9_-]{1,900000}$/.test(box)) throw httpError(400, 'This request cannot be read.');
    return ask('POST', path, { box }, clientKey(req));
  }
  return { on, apiGet, apiPost };
}

module.exports = { createPrivateTx };
