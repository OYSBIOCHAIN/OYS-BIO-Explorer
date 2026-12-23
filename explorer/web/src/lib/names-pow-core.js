// OysBio Names: a fast search for the two proofs of work of a registration, without dependencies, so the same file runs in
// the page's Web Workers and in the tests. The hashes are exactly those of names.js:
//   the name's work:        keccak256(abi.encodePacked(name, owner, chainId, contract, round, powNonce))     (powHash)
//   the reservation's work: keccak256(abi.encodePacked(commitment, owner, chainId, contract, day, nonce))    (commitPowHash)
// In both messages the nonce is the last 32 bytes. The search keeps the Keccak state after every block but the last
// one, and per try changes only the 4 lowest bytes of the nonce in the last block: one Keccak-f per try, no BigInt.
import { keccakF } from './keccak-f.js';

const RATE = 136;

function hexInto(out, at, hex, len) {
  const h = String(hex).toLowerCase().replace(/^0x/, '').padStart(len * 2, '0');
  if (h.length !== len * 2 || !/^[0-9a-f]*$/.test(h)) throw new Error('names-pow: a field is not ' + len + ' bytes');
  for (let i = 0; i < len; i++) out[at + i] = parseInt(h.slice(2 * i, 2 * i + 2), 16);
}
const word = (x) => BigInt(x).toString(16);

/** The message of the name's work (as powHash) with the given nonce. */
export function namePowMessage({ name, owner, chainId, contract, round = 0 }, nonce = 0) {
  const enc = new TextEncoder().encode(name);
  const m = new Uint8Array(enc.length + 136);
  m.set(enc, 0);
  hexInto(m, enc.length, owner, 20);
  hexInto(m, enc.length + 20, word(chainId), 32);
  hexInto(m, enc.length + 52, contract, 20);
  hexInto(m, enc.length + 72, word(round), 32);
  hexInto(m, enc.length + 104, word(nonce), 32);
  return m;
}

/** The message of the reservation's work (as commitPowHash) with the given nonce. */
export function commitPowMessage({ commitment, owner, chainId, contract, day }, nonce = 0) {
  const m = new Uint8Array(168);
  hexInto(m, 0, commitment, 32);
  hexInto(m, 32, owner, 20);
  hexInto(m, 52, word(chainId), 32);
  hexInto(m, 84, contract, 20);
  hexInto(m, 104, word(day), 32);
  hexInto(m, 136, word(nonce), 32);
  return m;
}

/** The message of a job ({ kind: 'name' | 'commit', ... }) with the given nonce. */
export function jobMessage(job, nonce = 0) {
  return job.kind === 'commit' ? commitPowMessage(job, nonce) : namePowMessage(job, nonce);
}

/**
 * A search over the 2^32 nonces base .. base + 2^32 - 1 of a message whose last 32 bytes are the nonce (the message holds
 * the nonce `base`, whose lowest 32 bits are zero). run(from, count) tries the counters from .. from + count - 1 and
 * returns the first counter whose hash starts with `bits` zero bits, or -1.
 */
export function createTailSearch(msg, bits) {
  const d = Number(bits);
  if (!(d >= 0 && d <= 64)) throw new Error('names-pow: bits out of range');
  const L = msg.length;
  const last = Math.floor(L / RATE) * RATE;
  if (L - 4 < last) throw new Error('names-pow: the nonce crosses a block');
  const padded = new Uint8Array(last + RATE);
  padded.set(msg);
  for (let i = L - 4; i < L; i++) padded[i] = 0;
  padded[L] ^= 0x01;
  padded[padded.length - 1] ^= 0x80;
  const w = (o) => (padded[o] | (padded[o + 1] << 8) | (padded[o + 2] << 16) | (padded[o + 3] << 24)) >>> 0;
  const s = new Uint32Array(50);
  for (let b = 0; b < last; b += RATE) {
    for (let i = 0; i < 34; i++) s[i] ^= w(b + 4 * i);
    keccakF(s);
  }
  const pre = new Uint32Array(50);
  pre.set(s);
  for (let i = 0; i < 34; i++) pre[i] ^= w(last + 4 * i);
  // counter byte j (0: the highest) sits at offset p of the last block: word p >> 2, shift 8 * (p & 3) (little-endian)
  const p0 = L - 4 - last;
  const w0 = (p0 + 0) >> 2, s0 = 8 * ((p0 + 0) & 3);
  const w1 = (p0 + 1) >> 2, s1 = 8 * ((p0 + 1) & 3);
  const w2 = (p0 + 2) >> 2, s2 = 8 * ((p0 + 2) & 3);
  const w3 = (p0 + 3) >> 2, s3 = 8 * ((p0 + 3) & 3);
  const st = new Uint32Array(50);
  const bswap = (x) => (((x & 0xff) << 24) | ((x & 0xff00) << 8) | ((x >>> 8) & 0xff00) | (x >>> 24)) >>> 0;
  const hiShift = 32 - Math.min(32, d);
  const loShift = 64 - d;
  return {
    run(from, count) {
      if (d === 0) return from;
      const end = Math.min(from + count, 4294967296);
      for (let c = from; c < end; c++) {
        st.set(pre);
        st[w0] ^= ((c >>> 24) & 0xff) << s0;
        st[w1] ^= ((c >>> 16) & 0xff) << s1;
        st[w2] ^= ((c >>> 8) & 0xff) << s2;
        st[w3] ^= (c & 0xff) << s3;
        keccakF(st);
        const h = bswap(st[0]);
        if (d <= 32) {
          if (h >>> hiShift === 0) return c;
        } else if (h === 0 && bswap(st[1]) >>> loShift === 0) return c;
      }
      return -1;
    },
  };
}

const TWO32 = 4294967296n;

/**
 * A worker's search from nonce `start` up (any number; the search begins at the 2^32 block that holds it). next(count)
 * tries `count` nonces and returns the nonce found (BigInt) or null; tries says how many were tried in all.
 */
export function createJobSearch(job, start = 0n) {
  let base = (BigInt(start) / TWO32) * TWO32;
  let c = Number(BigInt(start) - base);
  let search = createTailSearch(jobMessage(job, base), job.bits);
  let tries = 0;
  return {
    get tries() { return tries; },
    next(count) {
      const r = search.run(c, count);
      if (r >= 0) {
        tries += r - c + 1;
        return base + BigInt(r);
      }
      const did = Math.min(count, 4294967296 - c);
      tries += did;
      c += did;
      if (c >= 4294967296) {
        base += TWO32;
        c = 0;
        search = createTailSearch(jobMessage(job, base), job.bits);
      }
      return null;
    },
  };
}
