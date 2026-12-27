// The isometric drawing of OysBio, in one place: the eye, the light and the colours of the map on oys.bio and of the cards on
// app.oys.bio (iso-cards.js), as SVG paths. The floor is x (down to the right) and z (down to the left), y is up.
export const TILT = 0.56; // how far the eye stands above the ground, in radians
export const S = Math.sin(TILT), C = Math.cos(TILT), A = Math.SQRT1_2;
export const INK = '#062420', EDGE = '#7fa79a', FLOOR = '#5d8579';
export const TONE = { top: '#123f39', foot: '#10362f', core: '#17524a', plate: '#eef4e4', old: '#1f7a70', lime: '#b9f055', sand: '#e6cd9c', mint: '#a9e8cb' };

const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
/** The colour between two: 0 is the first, 1 the second. */
export function mix(from, to, k) {
  const b = rgb(to);
  return '#' + rgb(from).map((v, i) => Math.round(v + (b[i] - v) * k).toString(16).padStart(2, '0')).join('');
}
/** The three sides that can be seen of a solid of this colour: the light comes from the upper left. */
export const shades = (color) => ({ top: color, left: mix(INK, color, 0.8), right: mix(INK, color, 0.58) });

/** A point of the room on the picture, in units of the floor times k. */
export const px = (x, y, z, k = 1) => [(x - z) * A * k, ((x + z) * A * S - y * C) * k];
const f = (n) => String(Math.round(n * 100) / 100);
/** Points as the d of an SVG path. */
export const path = (pts, close = true) => pts.map(([x, y], i) => `${i ? 'L' : 'M'}${f(x)} ${f(y)}`).join('') + (close ? 'Z' : '');

/** A rectangle w by d with round corners, around the middle. */
export function rounded(w, d, r, n = 5) {
  const p = [];
  [[1, 1], [-1, 1], [-1, -1], [1, -1]].forEach(([sx, sy], q) => {
    for (let i = 0; i <= n; i++) { const a = ((q + i / n) * Math.PI) / 2; p.push([sx * (w / 2 - r) + r * Math.cos(a), sy * (d / 2 - r) + r * Math.sin(a)]); }
  });
  return p;
}
export function hull(pts) {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]), cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (q) => { const s = []; for (const t of q) { while (s.length > 1 && cr(s[s.length - 2], s[s.length - 1], t) <= 0) s.pop(); s.push(t); } s.pop(); return s; };
  return [...half(p), ...half(p.reverse())];
}
/** A solid that stands at x, y, z: its outline (fill it as the right side), its left side and its top. */
export function solid({ x = 0, y = 0, z = 0, w, d = w, h, r = 0.3, k = 1 }) {
  const o = rounded(w, d, r), at = (u) => o.map(([a, b]) => px(x + a, y + u, z + b, k)), top = at(h), low = at(0);
  const mx = w / 2 - r * 0.29, mz = d / 2 - r * 0.29, m = px(x + mx, y, z + mz, k), n = px(x + mx, y + h, z + mz, k);
  const all = hull([...top, ...low]);
  return { all: path(all), top: path(top), left: path(hull([...all.filter((p) => p[0] <= m[0] + 0.05), m, n])) };
}
/** The SVG matrix of a side: one unit in it is one unit of the floor. Give it the middle of the side. */
export const onLeft = (x, y, z, k = 1) => `matrix(${[A * k, A * S * k, 0, C * k, ...px(x, y, z, k)].map((n) => n.toFixed(4)).join(' ')})`;
export const onRight = (x, y, z, k = 1) => `matrix(${[A * k, -A * S * k, 0, C * k, ...px(x, y, z, k)].map((n) => n.toFixed(4)).join(' ')})`;
export const onTop = (x, y, z, k = 1) => `matrix(${[A * k, A * S * k, -A * k, A * S * k, ...px(x, y, z, k)].map((n) => n.toFixed(4)).join(' ')})`;
