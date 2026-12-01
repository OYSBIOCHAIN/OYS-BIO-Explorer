'use strict';

const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff\ufff9-\ufffb]/g;
const MAX_BYTES = 1024;

function decodeAbiString(h, max) {
  try {
    const d = String(h || '').slice(2);
    if (!d) return null;
    let s;
    if (d.length === 64) s = Buffer.from(d, 'hex').toString('utf8').replace(/\0+$/, '');
    else {
      const off = parseInt(d.slice(0, 64), 16) * 2;
      const len = Math.min(parseInt(d.slice(off, off + 64), 16), MAX_BYTES) * 2;
      s = Buffer.from(d.slice(off + 64, off + 64 + len), 'hex').toString('utf8');
    }
    s = s.replace(HIDDEN, '').trim();
    return s ? [...s].slice(0, max).join('') : null;
  } catch {
    return null;
  }
}

function decodeDecimals(h) {
  if (!h || h === '0x') return null;
  try {
    const v = BigInt(h);
    return v <= 77n ? Number(v) : null;
  } catch {
    return null;
  }
}

module.exports = { decodeAbiString, decodeDecimals, HIDDEN };
