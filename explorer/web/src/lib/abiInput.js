import { getAddress, isAddress, isHex } from 'viem';

// JSON.parse rounds whole numbers above 2^53: they are read as text, so every digit reaches the transaction
const parse = (text) => JSON.parse(text.replace(/"(?:[^"\\]|\\.)*"|-?\d{16,}(?![\d.eE])/g, (m) => (m[0] === '"' ? m : `"${m}"`)));

export function coerce(p, raw) {
  const t = p.type;
  const label = p.name || t;
  if (t.endsWith(']')) {
    let arr = raw;
    if (typeof raw === 'string') {
      try {
        arr = parse(raw || '[]');
      } catch {
        throw new Error(`${label}: enter a JSON array, for example [1, 2, 3]`);
      }
    }
    if (!Array.isArray(arr)) throw new Error(`${label}: enter a JSON array, for example [1, 2, 3]`);
    const inner = { ...p, type: t.slice(0, t.lastIndexOf('[')) };
    return arr.map((x) => coerce(inner, x));
  }
  if (t === 'tuple') {
    let obj = raw;
    if (typeof raw === 'string') {
      try {
        obj = parse(raw);
      } catch {
        throw new Error(`${label}: enter the tuple as JSON, for example ["0x…", 1]`);
      }
    }
    if (Array.isArray(obj)) return p.components.map((c, i) => coerce(c, obj[i]));
    return Object.fromEntries(p.components.map((c) => [c.name, coerce(c, obj[c.name])]));
  }
  const s = typeof raw === 'string' ? raw.trim() : raw;
  if (/^u?int\d*$/.test(t)) {
    if (s === '' || s == null) throw new Error(`${label}: enter a number`);
    if (typeof s !== 'string' && !Number.isSafeInteger(s)) throw new Error(`${label}: "${s}" is not a whole number; write a large one with all its digits`);
    try {
      return BigInt(s);
    } catch {
      throw new Error(`${label}: "${s}" is not a whole number`);
    }
  }
  if (t === 'bool') {
    if (s === true || s === 'true' || s === '1') return true;
    if (s === false || s === 'false' || s === '0') return false;
    throw new Error(`${label}: enter true or false`);
  }
  if (t === 'address') {
    if (!isAddress(s || '', { strict: false })) throw new Error(`${label}: not a valid address`);
    const body = s.slice(2);
    if (body === body.toLowerCase() || body === body.toUpperCase()) return getAddress(s.toLowerCase());
    if (!isAddress(s, { strict: true })) throw new Error(`${label}: the capital letters do not match the address checksum (possible typo)`);
    return s;
  }
  if (t.startsWith('bytes')) {
    if (!isHex(s || '')) throw new Error(`${label}: enter hex data starting with 0x`);
    if (s.length % 2) throw new Error(`${label}: a hex digit is missing (${s.length - 2} digits, two for each byte)`);
    return s;
  }
  return s == null ? '' : String(s);
}

export function placeholder(p) {
  const t = p.type;
  if (t.endsWith(']')) return `${t} as JSON, e.g. []`;
  if (t === 'tuple') return 'tuple as JSON array';
  return `${p.name || ''} (${t})`.trim();
}
