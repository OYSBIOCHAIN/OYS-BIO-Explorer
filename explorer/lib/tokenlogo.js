'use strict';
// Token pictures for the explorer: a token or collection that publishes ERC-7572 metadata (contractURI(),
// as OysBio Studio tokens do) shows its picture. Only small on-chain data: images are used: nothing is
// fetched from other hosts, so a picture can never track visitors or slow the explorer.
const SELECTOR = '0xe8a3d485'; // contractURI()
const MAX_URI = 40000;
const MAX_IMAGE = 16000;
const TTL = 10 * 60 * 1000;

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

function createTokenLogos({ rpc }) {
  const cache = new Map();
  async function load(a) {
    let logo = null;
    try {
      logo = pictureOf(decodeString(await rpc('eth_call', [{ to: a, data: SELECTOR }, 'latest'])));
    } catch {
      logo = null;
    }
    cache.set(a, { logo, at: Date.now() });
    return logo;
  }
  // For one token page: wait for the answer.
  async function get(address) {
    const a = String(address).toLowerCase();
    const c = cache.get(a);
    if (c && !c.pending && Date.now() - c.at < TTL) return c.logo;
    return load(a);
  }
  // For lists: answer from the cache at once and refresh in the background.
  function peek(address) {
    const a = String(address).toLowerCase();
    const c = cache.get(a);
    if (!c || (!c.pending && Date.now() - c.at >= TTL)) {
      cache.set(a, { logo: c ? c.logo : null, at: c ? c.at : 0, pending: true });
      load(a).catch(() => {});
    }
    return c ? c.logo : null;
  }
  return { get, peek };
}

module.exports = { createTokenLogos, pictureOf, decodeString };
