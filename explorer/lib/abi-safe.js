'use strict';
// Decoding of ABI data that somebody else wrote: the input and the logs of any transaction, constructor arguments, answers of any
// contract. Every such place uses the functions here, never the ones of viem directly.
//
// The offsets inside ABI data may point anywhere, so a thousand entries of a bytes[] can all name the same 60 KB. The decoder of
// viem limits how often a place is read again (8,192 times), not how much is copied each time: 65 KB of input became an answer of
// 65 MB. What a contract or a wallet encodes names every byte once, so reading it never costs more than the data is long.
// affordable() walks the data the way the decoder does, copies nothing, and stops as soon as more is read than the data holds.
const { decodeAbiParameters, decodeEventLog, decodeFunctionData, toEventSelector } = require('viem');

const WORD = 32;
const MAX_BYTES = 1024 * 1024; // longer data is shown raw: no page needs a megabyte of decoded values

class Over extends Error {}
class Outside extends Error {}

const arrayOf = (type) => {
  const m = /^(.*)\[(\d+)?\]$/.exec(type);
  return m ? { item: m[1], length: m[2] === undefined ? null : Number(m[2]) } : null;
};
function dynamic(p) {
  if (p.type === 'string' || p.type === 'bytes') return true;
  if (p.type === 'tuple') return (p.components || []).some(dynamic);
  const a = arrayOf(p.type);
  return !!a && (a.length === null || dynamic({ ...p, type: a.item }));
}

// true: decode it; false: reading it costs more than its own length. Data that is cut off or points outside itself counts as
// affordable: the decoder stops at the same place with its own error.
function affordable(params, data) {
  const digits = String(data || '').replace(/^0x/, '');
  if (digits.length > MAX_BYTES * 2) return false;
  const bytes = Buffer.from(digits, 'hex');
  let left = bytes.length + 64 * WORD; // a little room for encoders that let empty values share a place
  const pay = (n) => { left -= n; if (left < 0) throw new Over(); };
  const need = (at) => { if (at + WORD > bytes.length) throw new Outside(); pay(WORD); };
  const wordAt = (at) => {
    need(at);
    for (let i = at; i < at + 26; i++) if (bytes[i]) throw new Outside(); // 2^48 and more: outside any data
    return bytes.readUIntBE(at + 26, 6);
  };
  // reads one value whose head lies at `at`; offsets count from `base`. Returns the size of its head.
  const walk = (p, at, base) => {
    const a = arrayOf(p.type);
    const tuple = !a && p.type === 'tuple';
    if (!a && !tuple) {
      if (p.type !== 'string' && p.type !== 'bytes') { need(at); return WORD; }
      const start = base + wordAt(at);
      const length = wordAt(start);
      if (start + WORD + length > bytes.length) throw new Outside();
      pay(length);
      return WORD;
    }
    const far = dynamic(p);
    let start = far ? base + wordAt(at) : at;
    let count;
    if (tuple) count = (p.components || []).length;
    else if (a.length !== null) count = a.length;
    else { count = wordAt(start); start += WORD; }
    const item = tuple ? null : { ...p, type: a.item };
    let used = 0;
    for (let i = 0; i < count; i++) {
      const size = walk(tuple ? p.components[i] : item, start + used, far ? start : base);
      if (!size) pay(WORD); // an empty type takes no room in the data; without this its count would be free
      used += size;
    }
    return far ? WORD : used;
  };
  try {
    let at = 0;
    for (const p of params || []) at += walk(p, at, 0);
    return true;
  } catch (e) {
    if (e instanceof Over) return false;
    if (e instanceof Outside) return true;
    throw e;
  }
}

function check(params, data) {
  if (!affordable(params, data)) throw new Error('This data reads more than it holds; it is not decoded.');
}

// decodeAbiParameters of viem
function decodeParams(params, data) {
  check(params, data);
  return decodeAbiParameters(params, data);
}
// decodeFunctionData of viem for one known function
function decodeCall(fn, input) {
  check(fn.inputs, '0x' + String(input).slice(10));
  return decodeFunctionData({ abi: [fn], data: input });
}
// decodeEventLog of viem: abi is a list of events
const eventsOf = new WeakMap(); // abi -> Map(topic0 -> the parameters that lie in the data, of each event with this topic)
function decodeLog({ abi, data, topics }) {
  if (abi.length === 1) {
    check((abi[0].inputs || []).filter((p) => !p.indexed), data);
    return decodeEventLog({ abi, data, topics });
  }
  let known = eventsOf.get(abi);
  if (!known) {
    known = new Map();
    for (const e of abi) {
      if (e.type !== 'event') continue;
      const t = toEventSelector(e);
      known.set(t, [...(known.get(t) || []), (e.inputs || []).filter((p) => !p.indexed)]);
    }
    eventsOf.set(abi, known);
  }
  for (const params of known.get(topics && topics[0]) || []) check(params, data);
  return decodeEventLog({ abi, data, topics });
}

module.exports = { affordable, decodeParams, decodeCall, decodeLog, MAX_BYTES };
