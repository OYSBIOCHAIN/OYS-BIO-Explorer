'use strict';
// One part of a file, as a browser asks for it when it plays a film (Safari plays nothing else): "bytes=a-b", "bytes=a-" or "bytes=-n".
// null: the whole file (no header, or one that is not understood, for example several parts). false: no such part. Otherwise { start, end }.
function byteRange(header, size) {
  const m = /^bytes=(\d{0,15})-(\d{0,15})$/.exec(String(header || ''));
  if (!m || (!m[1] && !m[2]) || !(size > 0)) return null;
  if (!m[1]) { const n = Number(m[2]); return n === 0 ? false : { start: Math.max(0, size - n), end: size - 1 }; }
  const start = Number(m[1]), last = m[2] ? Number(m[2]) : size - 1;
  if (m[2] && last < start) return null; // not a valid range: the header does not count
  return start >= size ? false : { start, end: Math.min(size - 1, last) };
}
module.exports = { byteRange };
