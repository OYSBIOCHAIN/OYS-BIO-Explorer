'use strict';
// Look-alike names for the send warnings of OysBio Names (OYS-1158, round 3 of 24 Dec 2026).
//
// The contract already refuses a name whose skeleton equals a held name (contracts/lib/names.mjs: 0/o, 1/i/l, 5/s, 8/b,
// w/vv, rn/m, cl/d). Some pairs stay apart on chain because folding them would refuse too many honest names: nn and m,
// uu and w, 9 / g / q, 6 and b, 2 and z, 7 and t, j and i. This wider skeleton folds those too. It refuses nothing: the
// explorer uses it only to warn, at the moment a name is looked up or a payment is about to go to it, that another held
// name looks almost the same and points somewhere else.
const MAP = { 0: 'o', 1: 'l', i: 'l', j: 'l', 5: 's', 8: 'b', 6: 'b', 9: 'g', q: 'g', 2: 'z', 7: 't', u: 'v', w: 'vv' };
const PAIRS = [[/rn/g, 'm'], [/nn/g, 'm'], [/vv/g, 'w'], [/cl/g, 'd']];

function wideSkeleton(name) {
  let s = [...String(name || '').toLowerCase()].map((c) => MAP[c] || c).join('');
  for (let prev = ''; prev !== s;) {
    prev = s;
    for (const [re, to] of PAIRS) s = s.replace(re, to);
  }
  return s;
}

// a names_log key (the name's characters left-aligned in 32 bytes) -> the name, or '' when it is not one
function nameOfKey(key) {
  const hex = String(key || '').toLowerCase().replace(/^0x/, '').replace(/(00)+$/, '');
  if (!hex || hex.length % 2 || hex.length > 20) return '';
  const s = Buffer.from(hex, 'hex').toString('latin1');
  return /^[a-z0-9]{5,10}$/.test(s) ? s : '';
}

// the names among `names` (other than `name`) with the same wide skeleton as `name`
function lookalikesOf(name, names) {
  const w = wideSkeleton(name);
  const out = [];
  for (const n of names) if (n !== name && wideSkeleton(n) === w) out.push(n);
  return out.sort();
}

module.exports = { wideSkeleton, nameOfKey, lookalikesOf };
