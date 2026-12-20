// Where the rings of the film are (assets/rings.mp4): the same curve and camera that drew it (audit/rings-20261217/scenes.mjs, scene "band").
// The film is 1920 by 480 and one loop moves the chain by two rings. Ring number i stands at place k = i - 2 * (part of the loop).
export const FILM = { w: 1920, h: 480, perLoop: 2 };
const PITCH = 1.42, RAD = 1.14, HALF = 0.2; // half the width of the band of a ring
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], norm = (a) => mul(a, 1 / Math.hypot(...a));
const curve = (s) => [s * 0.96, Math.sin(s * 0.33 + 0.5) * 0.3, -s * 0.2 + Math.sin(s * 0.24) * 0.9], twist = (s) => 0.1 + s * 0.09;
const EYE = [-2.4, 1.6, 13.6], F = norm(sub([1.6, 0.02, 0], EYE)), R = norm(cross(F, [0, 1, 0])), U = cross(R, F), K = Math.tan((12.8 * Math.PI) / 360);
const onFilm = (p) => { const d = sub(p, EYE), z = dot(d, F) * K; return [(dot(d, R) / z + FILM.w / FILM.h) * (FILM.h / 2), (1 - dot(d, U) / z) * (FILM.h / 2)]; };

/** { x, y } on the film: the middle of the ring at place k, and the lowest point of the chain there. */
export function place(k) {
  const s = k * PITCH, c = curve(s), t = norm(sub(curve(s + 0.01), curve(s - 0.01))), n = norm(cross([0, 1, 0], t)), b = cross(t, n); let y = 0;
  for (const half of [0, Math.PI / 2]) { // the two kinds of rings, so that the line of the numbers is smooth
    const a = Math.PI / 4 + half + twist(s), w = norm(add(mul(n, Math.cos(a)), mul(b, Math.sin(a)))), v = cross(w, t);
    for (let q = 0; q < 24; q++) { const e = (q / 24) * 2 * Math.PI; const p = add(c, add(mul(t, Math.cos(e) * RAD), mul(v, Math.sin(e) * RAD))); y = Math.max(y, onFilm(add(p, mul(w, HALF)))[1], onFilm(sub(p, mul(w, HALF)))[1]); }
  }
  return { x: onFilm(c)[0], y };
}

const STEP = 0.05, FROM = -6, table = [];
/** The same from a table, for every picture of the film. */
export function at(k) {
  if (!table.length) for (let q = FROM; q <= 12; q += STEP) table.push(place(q));
  const i = Math.min(table.length - 2, Math.max(0, (k - FROM) / STEP)), j = Math.floor(i), f = i - j, a = table[j], b = table[j + 1];
  return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
}
