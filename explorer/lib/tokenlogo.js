'use strict';
// Token pictures for the explorer: a token or collection that publishes ERC-7572 metadata (contractURI(),
// as OysBio Studio tokens do) shows its picture. Only small on-chain data: images are used: nothing is
// fetched from other hosts, so a picture can never track visitors or slow the explorer.
// The coins of OysBio itself may have a newer picture than the one fixed in their contract (own-logos.js).
const { contractSaidNo } = require('./contract-answer.js');

const SELECTOR = '0xe8a3d485'; // contractURI()
const MAX_URI = 40000;
const MAX_IMAGE = 16000;
const TTL = 10 * 60 * 1000;
const RETRY = 15 * 1000; // after a node that did not answer

function decodeString(h) {
  const d = String(h || '').slice(2);
  if (d.length < 128) return null;
  const off = parseInt(d.slice(0, 64), 16) * 2;
  const len = parseInt(d.slice(off, off + 64), 16);
  if (!Number.isFinite(len) || len <= 0 || len > MAX_URI) return null;
  return Buffer.from(d.slice(off + 64, off + 64 + len * 2), 'hex').toString('utf8');
}

// The picture inside contractURI: a data: JSON with "image" as a small data: image, or a data: image itself.
function pictureOf(uri) {
  const s = String(uri || '');
  const img = (x) => (typeof x === 'string' && /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(x) && x.length <= MAX_IMAGE ? x : null);
  if (/^data:image\//.test(s)) return img(s);
  const m = /^data:application\/json([^,]*),(.*)$/s.exec(s);
  if (!m) return null;
  try {
    const body = /;base64/.test(m[1]) ? Buffer.from(m[2], 'base64').toString('utf8') : decodeURIComponent(m[2]);
    return img(JSON.parse(body).image);
  } catch {
    return null;
  }
}

// Reads are bounded, because anyone can hold thousands of made-up tokens: each call carries READ_GAS, at most LOADS calls run at
// once, at most QUEUE wait (others are skipped and tried on a later visit), and the cache keeps at most CACHE_BYTES of pictures
// and CACHE_ITEMS entries, dropping the oldest first. READ_GAS is 3,000,000: a logo of 9 to 12 KB made in OysBio Studio needs up
// to 1,000,000, the largest picture we accept (MAX_IMAGE) about twice that.
const READ_GAS = '0x2dc6c0';
const LOADS = 4;
const QUEUE = 64;
const CACHE_ITEMS = 5000;
const CACHE_BYTES = 8 * 1024 * 1024;

function createTokenLogos({ rpc, own = {} }) {
  const cache = new Map();
  let bytes = 0;
  let running = 0;
  const waiting = [];
  const sizeOf = (e) => (e && e.logo ? e.logo.length : 0) + 64;
  function put(a, e) {
    const old = cache.get(a);
    if (old) { bytes -= sizeOf(old); cache.delete(a); }
    cache.set(a, e);
    bytes += sizeOf(e);
    for (const [k, v] of cache) {
      if (cache.size <= CACHE_ITEMS && bytes <= CACHE_BYTES) break;
      if (k === a) continue;
      bytes -= sizeOf(v);
      cache.delete(k);
    }
  }
  async function read(a) {
    let logo = null;
    try {
      logo = pictureOf(decodeString(await rpc('eth_call', [{ to: a, data: SELECTOR, gas: READ_GAS }, 'latest'])));
    } catch (e) {
      if (!contractSaidNo(e)) {
        const old = cache.get(a);
        logo = old ? old.logo : null;
        put(a, { logo, at: Date.now() - TTL + RETRY });
        return logo;
      }
    }
    put(a, { logo, at: Date.now() });
    return logo;
  }
  function next() {
    while (running < LOADS && waiting.length) {
      const job = waiting.shift();
      running++;
      read(job.a).then(job.ok, job.ok).finally(() => { running--; next(); });
    }
  }
  const load = (a) => new Promise((ok) => { waiting.push({ a, ok }); next(); });
  // For one token page: wait for the answer.
  async function get(address) {
    const a = String(address).toLowerCase();
    if (Object.hasOwn(own, a)) return own[a];
    const c = cache.get(a);
    if (c && !c.pending && Date.now() - c.at < TTL) return c.logo;
    return load(a);
  }
  // For lists: answer from the cache at once and refresh in the background, while the queue has room.
  function peek(address) {
    const a = String(address).toLowerCase();
    if (Object.hasOwn(own, a)) return own[a];
    const c = cache.get(a);
    if ((!c || (!c.pending && Date.now() - c.at >= TTL)) && waiting.length < QUEUE) {
      put(a, { logo: c ? c.logo : null, at: c ? c.at : 0, pending: true });
      load(a).catch(() => {});
    }
    return c ? c.logo : null;
  }
  const stats = () => ({ items: cache.size, bytes, running, waiting: waiting.length });
  return { get, peek, stats };
}

module.exports = { createTokenLogos, pictureOf, decodeString };
