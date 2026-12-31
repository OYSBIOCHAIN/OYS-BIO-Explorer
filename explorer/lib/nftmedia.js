'use strict';
// every node read here carries a gas limit, as the token reads of server.js do
const READ_GAS = '0x7a120';
// NFT pictures stored outside the chain, fetched by the explorer so that wallets and browsers do not
// have to contact the host named by an NFT contract (that host only ever sees this server).
//
// Anyone can deploy a contract whose tokenURI points anywhere, so every fetch is treated as hostile:
// HTTPS on port 443 only, no user name or password in the URL; the host name is resolved here and
// the connection goes to the checked address (no second lookup, so DNS rebinding does not work);
// private, loopback, link-local, reserved and this machine's own addresses are refused, also after
// every redirect (at most 3); answers are size-capped while streaming, time-limited, and pictures
// are accepted only when their first bytes are PNG, JPEG, GIF, WebP or SVG. A few fetches run at a
// time; results, good or bad, are cached.
const net = require('node:net');
const dns = require('node:dns');
const os = require('node:os');
const https = require('node:https');
const { getAddress } = require('viem');
const { decodeParams } = require('./abi-safe.js');
const { HIDDEN } = require('./tokenmeta.js');
const { contractSaidNo } = require('./contract-answer.js');

const SEL_TOKEN_URI = '0xc87b56dd';
const SEL_URI = '0x0e89341c';
const MAX_URI_BYTES = 512 * 1024;
const MAX_META_BYTES = 256 * 1024;
const MAX_IMAGE_BYTES = 1024 * 1024;
const TIMEOUT_MS = 10000;
const MAX_REDIRECTS = 3;
const OK_TTL_MS = 6 * 3600e3;
const BAD_TTL_MS = 10 * 60e3;
const CACHE_BYTES = 48 * 1024 * 1024;
const MAX_ACTIVE = 4;
const MAX_WAITING = 40;
const META_ENTRIES = 20000;
const META_BYTES = 32 * 1024 * 1024;
// the node did not answer: nothing is known about the contract, and nothing is kept
const nodeFailed = () => Object.assign(new Error('The contract could not be read just now. Try again in a minute.'), { status: 503 });
const RE_ADDR = /^0x[0-9a-fA-F]{40}$/;
const RE_ID = /^\d{1,78}$/;

const blocked = new net.BlockList();
for (const [a, p] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) blocked.addSubnet(a, p, 'ipv4');
for (const [a, p] of [
  ['::', 128], ['::1', 128], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 32], ['2001:db8::', 32],
  ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
]) blocked.addSubnet(a, p, 'ipv6');
// This machine's own addresses. Under the systemd sandbox (RestrictAddressFamilies without
// AF_NETLINK) the list cannot be read; then NFT_PROXY_BLOCK (comma-separated addresses) is used.
try {
  for (const list of Object.values(os.networkInterfaces())) for (const i of list || []) blocked.addAddress(i.address.split('%')[0], i.family === 'IPv6' || i.family === 6 ? 'ipv6' : 'ipv4');
} catch {
}
for (const a of String(process.env.NFT_PROXY_BLOCK || '').split(',').map((s) => s.trim()).filter(Boolean)) {
  if (net.isIP(a)) blocked.addAddress(a, net.isIP(a) === 6 ? 'ipv6' : 'ipv4');
}

function isBlockedIp(ip) {
  const family = net.isIP(ip);
  if (!family) return true;
  if (family === 4) return blocked.check(ip, 'ipv4');
  // IPv4-mapped addresses (::ffff:a.b.c.d) are refused outright. (A ::ffff:0:0/96 rule in the
  // BlockList would also match every plain IPv4 address.)
  if (/^::ffff:/i.test(ip) || /^0{0,4}:0{0,4}:0{0,4}:0{0,4}:0{0,4}:ffff:/i.test(ip)) return true;
  if (blocked.check(ip, 'ipv6')) return true;
  // Of IPv6 only global unicast (2000::/3) is reachable on the public internet.
  const first = ip.startsWith(':') ? 0 : parseInt(ip.split(':')[0], 16);
  return !(first >= 0x2000 && first <= 0x3fff);
}

const failure = (reason) => Object.assign(new Error(reason), { nft: true });

function checkedLookup(hostname, options, callback) {
  dns.lookup(hostname, { all: true, verbatim: true }, (err, addrs) => {
    if (err) return callback(failure(`the host ${hostname} could not be found`));
    const list = (addrs || []).filter((a) => net.isIP(a.address));
    if (!list.length) return callback(failure(`the host ${hostname} has no address`));
    const bad = list.find((a) => isBlockedIp(a.address));
    if (bad) return callback(failure(`the host ${hostname} points to a private or reserved address`));
    if (options && options.all) return callback(null, list.map((a) => ({ address: a.address, family: a.family })));
    callback(null, list[0].address, list[0].family);
  });
}

function checkUrl(u) {
  let url;
  try {
    url = new URL(u);
  } catch {
    throw failure('the address is not a valid URL');
  }
  if (url.protocol !== 'https:') throw failure('only https addresses are fetched');
  if (url.username || url.password) throw failure('addresses with a user name or password are not fetched');
  if (url.port && url.port !== '443') throw failure('only the standard https port is used');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && isBlockedIp(host)) throw failure('the address is private or reserved');
  if (!net.isIP(host) && (!/\./.test(host) || /\.(local|localhost|internal|lan|home|corp|intranet)$/i.test(host) || /^localhost$/i.test(host))) throw failure('the host name is not public');
  return url;
}

// Default fetcher: one request, the address checked before connecting, no redirects followed here.
function httpsGet(url, { maxBytes, accept, deadline }) {
  return new Promise((resolve, reject) => {
    const left = deadline - Date.now();
    if (left <= 0) return reject(failure('the host took too long'));
    const req = https.get(url, {
      lookup: checkedLookup, agent: false, timeout: left,
      headers: { 'user-agent': 'OysBio-Explorer-NFT/1.0 (+https://oys.bio)', accept, 'accept-encoding': 'identity' },
    }, (res) => {
      const done = (v) => {
        clearTimeout(timer);
        resolve(v);
      };
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.destroy(); // not resume(): the host could go on sending for as long as it likes
        return done({ redirect: res.headers.location });
      }
      if (res.statusCode !== 200) {
        res.destroy();
        clearTimeout(timer);
        return reject(failure(`the host answered ${res.statusCode}`));
      }
      const declared = Number(res.headers['content-length']);
      if (declared > maxBytes) {
        res.destroy();
        clearTimeout(timer);
        return reject(failure(`the file is larger than ${Math.round(maxBytes / 1024)} KB`));
      }
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > maxBytes) {
          res.destroy();
          clearTimeout(timer);
          reject(failure(`the file is larger than ${Math.round(maxBytes / 1024)} KB`));
        } else chunks.push(c);
      });
      res.on('end', () => done({ body: Buffer.concat(chunks), type: String(res.headers['content-type'] || '') }));
      res.on('error', (e) => {
        clearTimeout(timer);
        reject(e.nft ? e : failure('the download broke off'));
      });
    });
    const timer = setTimeout(() => req.destroy(failure('the host took too long')), left);
    req.on('timeout', () => req.destroy(failure('the host took too long')));
    req.on('error', (e) => {
      clearTimeout(timer);
      reject(e.nft ? e : failure(`the host could not be reached (${e.code || e.message})`));
    });
  });
}

async function fetchChecked(u, opts, get = httpsGet) {
  let url = checkUrl(u);
  const deadline = Date.now() + TIMEOUT_MS;
  for (let hop = 0; ; hop++) {
    const r = await get(url.toString(), { ...opts, deadline });
    if (!r.redirect) return { ...r, finalUrl: url.toString() };
    if (hop >= MAX_REDIRECTS) throw failure('too many redirects');
    let next;
    try {
      next = new URL(r.redirect, url);
    } catch {
      throw failure('a redirect pointed to an invalid address');
    }
    url = checkUrl(next.toString());
  }
}

function sniffImage(buf) {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.subarray(0, 6).toString('latin1'))) return 'image/gif';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  const head = buf.subarray(0, 1024).toString('utf8').replace(/^﻿/, '').trimStart();
  // an SVG: the declaration and the comments before <svg> are skipped step by step; one pattern for all of them can take
  // exponential time on a picture that is nothing but comments
  let at = (/^<\?xml[^>]*>\s*/i.exec(head) || [''])[0].length;
  while (head.startsWith('<!--', at)) {
    const end = head.indexOf('-->', at + 4);
    if (end < 0) return null;
    for (at = end + 3; at < head.length && /\s/.test(head[at]); at++);
  }
  return /^(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(head.slice(at)) ? 'image/svg+xml' : null;
}

// ipfs://, ar:// and https:// -> the https address that is fetched (and shown as a public link).
function publicUrl(raw, gateway) {
  const s = String(raw || '').trim();
  if (/^ipfs:\/\//i.test(s)) {
    const p = s.replace(/^ipfs:\/\/(ipfs\/)?/i, '');
    return /^[A-Za-z0-9._~\-/?=&%]{1,400}$/.test(p) && !p.includes('..') ? { url: `${gateway}/ipfs/${p}`, source: 'ipfs' } : null;
  }
  if (/^ar:\/\//i.test(s)) {
    const p = s.slice(5);
    return /^[A-Za-z0-9_-]{43}(\/[A-Za-z0-9._~\-/]{0,200})?$/.test(p) ? { url: `https://arweave.net/${p}`, source: 'arweave' } : null;
  }
  if (/^https:\/\//i.test(s) && s.length <= 2048) return { url: s, source: 'https' };
  return null;
}

function dataUri(s, max) {
  const m = /^data:([a-z0-9.+/-]+)((?:;[a-z0-9=-]+)*?)(;base64)?,(.*)$/is.exec(String(s || ''));
  if (!m) return null;
  let body;
  try {
    body = m[3] ? Buffer.from(m[4], 'base64') : Buffer.from(decodeURIComponent(m[4]), 'utf8');
  } catch {
    return null;
  }
  if (body.length > max) return null;
  return { type: m[1].toLowerCase(), body };
}

const clean = (v, max) => (typeof v === 'string' ? [...v.replace(HIDDEN, '').trim()].slice(0, max).join('') || null : null);

// live(token): true for a contract whose metadata changes with its state (OysBio Names: Kind and Expiry), read anew on every
// request (only one read at a time per token) instead of cached for six hours
function createNftMedia({ rpc, gateway = 'https://ipfs.io', log = () => {}, get = httpsGet, now = () => Date.now(), live = () => false } = {}) {
  const isLive = (token) => {
    try {
      return !!live(String(token).toLowerCase());
    } catch {
      return false;
    }
  };
  const cache = new Map();
  let cacheBytes = 0;
  let active = 0;
  const waiting = [];
  const stats = { served: 0, fetched: 0, refused: 0, failed: 0, cached: 0 };
  const gw = String(gateway || 'https://ipfs.io').replace(/\/+$/, '');

  async function slot(fn) {
    if (active >= MAX_ACTIVE) {
      if (waiting.length >= MAX_WAITING) throw Object.assign(new Error('The picture service is busy. Try again in a minute.'), { status: 503 });
      await new Promise((r) => waiting.push(r));
    }
    active++;
    try {
      return await fn();
    } finally {
      active--;
      const next = waiting.shift();
      if (next) next();
    }
  }
  const fetchUrl = (u, opts) => slot(async () => {
    stats.fetched++;
    return fetchChecked(u, opts, get);
  });

  async function readUri(token, id) {
    const arg = BigInt(id).toString(16).padStart(64, '0');
    for (const [sel, standard] of [[SEL_TOKEN_URI, 'ERC-721'], [SEL_URI, 'ERC-1155']]) {
      let hex;
      try {
        hex = await rpc('eth_call', [{ to: token, data: sel + arg, gas: READ_GAS }, 'latest']);
      } catch (e) {
        if (!contractSaidNo(e)) throw nodeFailed();
        continue;
      }
      if (!hex || hex === '0x' || hex.length > MAX_URI_BYTES * 2 + 300) continue;
      let uri;
      try {
        [uri] = decodeParams([{ type: 'string' }], hex);
      } catch {
        continue;
      }
      if (typeof uri !== 'string' || !uri.trim()) continue;
      if (standard === 'ERC-1155') uri = uri.replace(/\{id\}/gi, arg);
      return { uri: uri.trim(), standard };
    }
    return null;
  }

  async function loadImage(raw, out) {
    if (typeof raw !== 'string' || !raw.trim()) return;
    const s = raw.trim();
    if (/^<svg[\s>]/i.test(s) && Buffer.byteLength(s) <= MAX_IMAGE_BYTES) {
      out.image = 'data:image/svg+xml;base64,' + Buffer.from(s).toString('base64');
      out.imageType = 'image/svg+xml';
      out.sources.image = 'onchain';
      return;
    }
    if (/^data:/i.test(s)) {
      const d = dataUri(s, MAX_IMAGE_BYTES);
      const type = d && sniffImage(d.body);
      if (!type) return void (out.error = out.error || 'the picture stored on the chain is not a PNG, JPEG, GIF, WebP or SVG image');
      out.image = `data:${type};base64,${d.body.toString('base64')}`;
      out.imageType = type;
      out.sources.image = 'onchain';
      return;
    }
    const p = publicUrl(s, gw);
    if (!p) return void (out.error = out.error || 'the picture address is not https, ipfs or ar');
    out.imageUrl = p.url;
    out.sources.image = p.source;
    try {
      const r = await fetchUrl(p.url, { maxBytes: MAX_IMAGE_BYTES, accept: 'image/png,image/jpeg,image/gif,image/webp,image/svg+xml;q=0.9' });
      const type = sniffImage(r.body);
      if (!type) throw failure('the file is not a PNG, JPEG, GIF, WebP or SVG image');
      out.image = `data:${type};base64,${r.body.toString('base64')}`;
      out.imageType = type;
      out.bytes = r.body.length;
    } catch (e) {
      if (!e.nft) throw e;
      out.error = `picture: ${e.message}`;
    }
  }

  // The metadata alone (name, description, traits, and the picture's address), without fetching the picture: what the
  // NFT market reads for every item of a collection to list its traits. Cached apart from the pictures.
  async function readMeta(token, id) {
    const out = { token, tokenId: id, standard: null, name: null, description: null, attributes: [], image: null, imageType: null, bytes: null, metadataUrl: null, imageUrl: null, sources: { metadata: null, image: null }, error: null };
    const found = await readUri(token, id);
    if (!found) return { out: { ...out, error: 'this contract has no tokenURI or uri for this token' }, raw: null };
    out.standard = found.standard;
    let meta = null;
    if (/^data:/i.test(found.uri)) {
      const d = dataUri(found.uri, MAX_META_BYTES);
      if (d && /json/.test(d.type)) {
        try {
          meta = JSON.parse(d.body.toString('utf8'));
        } catch {
          meta = null;
        }
      }
      out.sources.metadata = 'onchain';
      if (!meta) return { out: { ...out, error: 'the metadata stored on the chain is not valid JSON' }, raw: null };
    } else {
      const p = publicUrl(found.uri, gw);
      if (!p) return { out: { ...out, error: 'the metadata address is not https, ipfs or ar' }, raw: null };
      out.metadataUrl = p.url;
      out.sources.metadata = p.source;
      try {
        const r = await fetchUrl(p.url, { maxBytes: MAX_META_BYTES, accept: 'application/json,*/*;q=0.5' });
        meta = JSON.parse(r.body.toString('utf8').replace(/^﻿/, ''));
      } catch (e) {
        if (e instanceof SyntaxError) return { out: { ...out, error: 'metadata: not valid JSON' }, raw: null };
        if (!e.nft) throw e;
        return { out: { ...out, error: `metadata: ${e.message}` }, raw: null };
      }
    }
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return { out: { ...out, error: 'metadata: not a JSON object' }, raw: null };
    out.name = clean(meta.name, 80);
    out.description = clean(meta.description, 400);
    out.attributes = attributesOf(meta);
    const raw = meta.image || meta.image_url || meta.image_data;
    // where the picture is, for the market's list (a picture stored on the chain has no address)
    if (typeof raw === 'string') {
      const p = publicUrl(raw.trim(), gw);
      if (p) out.imageUrl = p.url;
    }
    return { out, raw };
  }

  async function build(token, id) {
    const m = await meta(token, id, true);
    const out = { ...m.out, attributes: [...m.out.attributes], sources: { ...m.out.sources } };
    if (m.raw != null) await loadImage(m.raw, out);
    return out;
  }

  // metadata cache: key -> { at, ttl, value: { out, raw } }; raw is kept only when it is a short address, so the cache
  // stays small (a picture stored on the chain is read again with the picture)
  const metaCache = new Map();
  let metaBytes = 0;
  // limited by what the entries hold too: 40 traits, a description and two links are up to 10 KB, and anybody can make NFTs with them
  function keepMeta(key, value, ttl) {
    const drop = (k) => { metaBytes -= metaCache.get(k).size; metaCache.delete(k); };
    if (metaCache.has(key)) drop(key);
    const size = 200 + JSON.stringify(value).length;
    metaCache.set(key, { at: now(), ttl, size, value });
    metaBytes += size;
    while (metaCache.size > META_ENTRIES || metaBytes > META_BYTES) drop(metaCache.keys().next().value);
  }
  const metaPending = new Map();
  async function meta(token, id, keepRaw = false) {
    const key = `${token}:${id}`;
    const fresh = isLive(token);
    const hit = fresh ? undefined : metaCache.get(key);
    if (hit && now() - hit.at < hit.ttl && (!keepRaw || hit.value.raw !== undefined)) return hit.value;
    if (!metaPending.has(key)) {
      metaPending.set(key, readMeta(token, id).then((v) => {
        if (fresh) return v;
        const small = v.raw == null || (typeof v.raw === 'string' && v.raw.length <= 2048);
        keepMeta(key, small ? v : { out: v.out, raw: undefined }, v.out.error ? BAD_TTL_MS : OK_TTL_MS);
        return v;
      }).finally(() => metaPending.delete(key)));
    }
    return metaPending.get(key);
  }
  // The metadata of one NFT for a list: name, traits and the picture's address; no picture bytes.
  async function metadata(tokenIn, idIn) {
    if (!RE_ADDR.test(String(tokenIn || ''))) throw Object.assign(new Error('Bad contract address.'), { status: 400 });
    if (!RE_ID.test(String(idIn || '')) || BigInt(idIn) >= 2n ** 256n) throw Object.assign(new Error('The token ID must be a whole number.'), { status: 400 });
    const { out } = await meta(getAddress(tokenIn).toLowerCase(), BigInt(idIn).toString());
    return { name: out.name, description: out.description, attributes: out.attributes, imageUrl: out.imageUrl, metadataUrl: out.metadataUrl, error: out.error };
  }

  function remember(key, value) {
    // what the entry really holds: the picture and the metadata (traits, links and description can be several KB each), so
    // entries without a picture cannot grow the cache far past its byte cap
    let rest = 200;
    try {
      rest += JSON.stringify({ ...value, image: undefined }).length;
    } catch {}
    const size = (value.image ? value.image.length : 0) + rest;
    const old = cache.get(key);
    if (old) {
      cacheBytes -= old.size;
      cache.delete(key);
    }
    cache.set(key, { at: now(), ttl: value.image || !value.error ? OK_TTL_MS : BAD_TTL_MS, size, value });
    cacheBytes += size;
    for (const [k, v] of cache) {
      if (cacheBytes <= CACHE_BYTES) break;
      cache.delete(k);
      cacheBytes -= v.size;
    }
  }

  // The collection's own description (ERC-7572 contractURI(), which OysBio Studio collections set): name, description
  // and picture, fetched under the same rules as an NFT's. Cached like a picture.
  const SEL_CONTRACT_URI = '0xe8a3d485';
  const colPending = new Map();
  async function readContractMeta(token) {
    const out = { token, name: null, description: null, image: null, imageType: null, error: null };
    let uri, hex;
    try {
      hex = await rpc('eth_call', [{ to: token, data: SEL_CONTRACT_URI, gas: READ_GAS }, 'latest']);
      if (!hex || hex === '0x' || hex.length > MAX_URI_BYTES * 2 + 300) return { ...out, error: 'no contractURI' };
      [uri] = decodeParams([{ type: 'string' }], hex);
    } catch (e) {
      if (hex === undefined && !contractSaidNo(e)) throw nodeFailed();
      return { ...out, error: 'no contractURI' };
    }
    if (typeof uri !== 'string' || !uri.trim()) return { ...out, error: 'no contractURI' };
    let meta = null;
    try {
      if (/^data:/i.test(uri.trim())) {
        const d = dataUri(uri.trim(), MAX_META_BYTES);
        meta = d ? JSON.parse(d.body.toString('utf8')) : null;
      } else {
        const p = publicUrl(uri, gw);
        if (!p) return { ...out, error: 'the collection metadata address is not https, ipfs or ar' };
        const r = await fetchUrl(p.url, { maxBytes: MAX_META_BYTES, accept: 'application/json,*/*;q=0.5' });
        meta = JSON.parse(r.body.toString('utf8').replace(/^﻿/, ''));
      }
    } catch (e) {
      if (e instanceof SyntaxError || e.nft) return { ...out, error: 'collection metadata: not readable' };
      throw e;
    }
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return { ...out, error: 'collection metadata: not a JSON object' };
    out.name = clean(meta.name, 80);
    out.description = clean(meta.description, 600);
    const pic = { image: null, imageType: null, sources: { image: null }, error: null };
    await loadImage(meta.image || meta.image_url, pic);
    out.image = pic.image;
    out.imageType = pic.imageType;
    return out;
  }
  async function contractMeta(tokenIn) {
    if (!RE_ADDR.test(String(tokenIn || ''))) throw Object.assign(new Error('Bad contract address.'), { status: 400 });
    const token = getAddress(tokenIn).toLowerCase();
    const key = `${token}:contract`;
    const hit = cache.get(key);
    if (hit && now() - hit.at < hit.ttl) return hit.value;
    if (!colPending.has(key)) {
      colPending.set(key, readContractMeta(token).then((v) => {
        remember(key, v);
        return v;
      }).finally(() => colPending.delete(key)));
    }
    return colPending.get(key);
  }
  // the collection's metadata only when it is already cached (nothing is read): undefined when unknown
  function cachedContractMeta(tokenIn) {
    const hit = cache.get(`${String(tokenIn || '').toLowerCase()}:contract`);
    return hit && now() - hit.at < hit.ttl ? hit.value : undefined;
  }

  const pending = new Map();
  async function media(tokenIn, idIn) {
    if (!RE_ADDR.test(String(tokenIn || ''))) throw Object.assign(new Error('Bad contract address.'), { status: 400 });
    if (!RE_ID.test(String(idIn || '')) || BigInt(idIn) >= 2n ** 256n) throw Object.assign(new Error('The token ID must be a whole number.'), { status: 400 });
    const token = getAddress(tokenIn).toLowerCase();
    const id = BigInt(idIn).toString();
    const key = `${token}:${id}`;
    const fresh = isLive(token);
    const hit = fresh ? undefined : cache.get(key);
    stats.served++;
    if (hit && now() - hit.at < hit.ttl) {
      stats.cached++;
      return hit.value;
    }
    if (!pending.has(key)) {
      pending.set(key, build(token, id).then((v) => {
        if (v.error && !v.image) (/private|reserved|not public|only https|standard https|user name/.test(v.error) ? stats.refused++ : stats.failed++);
        if (!fresh) remember(key, v);
        return v;
      }).finally(() => pending.delete(key)));
    }
    return pending.get(key);
  }

  function metrics() {
    return { ...stats, cacheEntries: cache.size, cacheBytes, metaEntries: metaCache.size, metaBytes, active, waiting: waiting.length };
  }
  // room in the fetch queue (the market reads a collection's metadata only while the queue has room for pages)
  const idle = () => waiting.length < MAX_WAITING / 2;
  return { media, metadata, contractMeta, cachedContractMeta, metrics, idle };
}

// The traits of an NFT from its metadata (OpenSea style "attributes", or "traits"): at most 40, each a type and a short
// text value; anything else is left out.
function attributesOf(meta) {
  const list = Array.isArray(meta.attributes) ? meta.attributes : Array.isArray(meta.traits) ? meta.traits : [];
  const out = [];
  for (const a of list.slice(0, 80)) {
    if (!a || typeof a !== 'object') continue;
    const type = clean(typeof a.trait_type === 'string' ? a.trait_type : typeof a.type === 'string' ? a.type : 'Trait', 40) || 'Trait';
    const v = a.value;
    const value = typeof v === 'string' ? clean(v, 60) : typeof v === 'number' && Number.isFinite(v) ? String(v) : typeof v === 'boolean' ? String(v) : null;
    if (value == null) continue;
    const display = typeof a.display_type === 'string' && /^[a-z_]{1,20}$/.test(a.display_type) ? a.display_type : null;
    out.push(display ? { type, value, display } : { type, value });
    if (out.length >= 40) break;
  }
  return out;
}

module.exports = { createNftMedia, isBlockedIp, checkUrl, checkedLookup, fetchChecked, httpsGet, sniffImage, publicUrl, dataUri };
