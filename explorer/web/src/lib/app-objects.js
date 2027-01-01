// The apps of app.oys.bio as small isometric objects, one for each app, standing on the platform of their group (components/AppPlatform.vue).
// Same eye, light and colours as the other drawings (iso.js). Everything here is an illustration: no figure and no word is drawn, the bars of
// the chart and the stacks of coins stand for no real number. An object is a list of SVG paths, back to front, around the middle of its pad.
import { INK, EDGE, TONE, mix, shades, px, path, rounded, hull, solid, onLeft, onTop, C, S } from './iso.js';

export const K = 40; // pixels of the drawing for one unit of the floor
export const PAD = 2.72, STEP = 3, PAD_H = 0.42;
const { sand, mint, plate, core, foot, top: deep } = TONE;
export const at = (x, y, z) => px(x, y, z, K), r2 = (n) => Math.round(n * 100) / 100;

/** A pen that collects paths: d, fill, stroke, width, matrix, opacity, dashes. */
function pen() {
  const out = [], add = (d, fill, o = {}) => { out.push({ d, fill, ...o }); return p; };
  const edge = (d, o) => add(d, 'none', { stroke: EDGE, ...o });
  const p = {
    out, add, edge,
    /** What stands on the pad darkens it a little, to the lower right. */
    shade: (x, z, w, d = w, r = 0.2, by = 0.12) => add(path(rounded(w, d, r).map(([a, b]) => at(x + a + by, 0, z + b + by))), '#000', { o: 0.26 }),
    box(x, y, z, w, d, h, color, r = 0.12) {
      const s = solid({ x, y, z, w, d, h, r, k: K }), c = shades(color);
      return add(s.all, c.right).add(s.left, c.left).add(s.top, c.top).edge(s.all).edge(s.top);
    },
    coin(x, y, z, r, h, color) {
      const [cx, low] = at(x, y, z), a = r2(r * K), b = r2(r * K * S), up = r2(h * C * K), c = shades(color), l = r2(cx - a), t = r2(low - up), q = r2(a * 0.24), m = r2(b * Math.sqrt(1 - 0.24 ** 2));
      const top = `M${l} ${t}a${a} ${b} 0 1 1 ${2 * a} 0a${a} ${b} 0 1 1 ${-2 * a} 0Z`, all = `M${l} ${t}a${a} ${b} 0 1 1 ${2 * a} 0v${up}a${a} ${b} 0 0 1 ${-2 * a} 0Z`;
      return add(all, c.right).add(`M${l} ${t}v${up}A${a} ${b} 0 0 0 ${r2(cx + q)} ${r2(low + m)}v${-up}Z`, c.left).add(top, c.top).edge(all).edge(top);
    },
    coins(x, z, r, h, n, color, last = color) { p.shade(x, z, r * 2, r * 2, r, 0.09); for (let i = 0; i < n; i++) p.coin(x, i * h, z, r, h, i === n - 1 ? last : color); return p; },
    /** An upright plate: its outline in x and y, its front at z, looking to the lower left. */
    stand(x, y, z, pts, thick, color) {
      const f = pts.map(([a, b]) => at(x + a, y + b, z)), g = pts.map(([a, b]) => at(x + a, y + b, z - thick)), all = path(hull([...f, ...g]));
      return add(all, mix(INK, color, 0.62)).edge(all).add(path(f), color, { stroke: EDGE });
    },
    sheet: (x, z, w, h, color, thick = 0.24, y = 0, r = 0.2) => p.stand(x, y + h / 2, z, rounded(w, h, r), thick, color),
    /** A sign of 24 by 24 on the front of an upright plate, or lying on something. */
    sign: (x, y, z, d, size, color = INK, w = 1.9, fill = 'none') => add(d, fill, { stroke: fill === 'none' ? color : 'none', w, own: true, t: `${onLeft(x, y, z, K)} scale(${r2(size) / 24}) translate(-12 -12)` }),
    flat: (x, y, z, d, size, color = INK, w = 1.9, fill = 'none') => add(d, fill, { stroke: fill === 'none' ? color : 'none', w, own: true, t: `${onTop(x, y, z, K)} rotate(-45) scale(${r2(size) / 24}) translate(-12 -12)` }),
    picture(x, y, z, w, h, sky, hill) { // the front of a framed picture, w by h
      const q = (pts) => path(pts.map(([a, b]) => at(x + a * w, y + b * h, z))), [sx, sy] = at(x + w * 0.2, y + h * 0.2, z), s = h * 0.1;
      return add(q([[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]]), sky).add(q([[-0.5, -0.5], [0.5, -0.5], [0.5, -0.3], [0.24, 0], [0.06, -0.2], [-0.2, 0.2], [-0.5, -0.16]]), hill)
        .add(path(rounded(2 * s, 2 * s, s).map(([a, b]) => [sx + (at(a, b, 0)[0]), sy + at(a, b, 0)[1]])), plate);
    },
  };
  return p;
}
const row = (d, x = 0, z = 0) => [x + d, z - d]; // places beside each other for the reader
const CHECK = 'M19 6.8 9.8 17l-4.8-4.8', PLUS = 'M12 4.5v15M4.5 12h15', LOCK = 'M6.5 10.8h11a1.4 1.4 0 0 1 1.4 1.4v6.4a1.4 1.4 0 0 1-1.4 1.4h-11a1.4 1.4 0 0 1-1.4-1.4v-6.4a1.4 1.4 0 0 1 1.4-1.4zM8 10.8V8a4 4 0 0 1 8 0v2.8';
const EYE = 'M3 12.5c2.4 3.4 5.4 5 9 5s6.6-1.6 9-5M6.6 16.3l-1.7 2.4M12 17.7v2.9M17.4 16.3l1.7 2.4', SWAP = 'M4.5 8.5H19l-4-4M19.5 15.5H5l4 4';

// wide: the first app of a group has the place of two
const THING = {
  trade(p, wide) { // a screen with a chart of candles
    const w = wide ? 4.7 : 2.1, h = wide ? 2.15 : 1.7, n = wide ? 9 : 4, y = 0.34, z = -0.1, all = [[0.1, 0.3, 0, 0.42, 1], [0.2, 0.42, 0.12, 0.5, 1], [0.24, 0.42, 0.14, 0.52, 0], [0.24, 0.52, 0.18, 0.6, 1], [0.38, 0.52, 0.28, 0.62, 0], [0.34, 0.48, 0.24, 0.56, 0], [0.38, 0.7, 0.32, 0.78, 1], [0.58, 0.72, 0.5, 0.82, 0], [0.62, 0.92, 0.54, 1, 1]].slice(-n);
    p.shade(0, 0, w * 0.5, 0.9, 0.2).box(0, 0, z - 0.05, w * 0.4, 0.8, 0.1, plate, 0.2).box(0, 0.1, z - 0.12, 0.5, 0.16, 0.3, plate, 0.05).sheet(0, z, w, h, plate, 0.16, y, 0.12);
    const q = (a, b, c, d) => path([[a, b], [c, b], [c, d], [a, d]].map(([u, v]) => at(u, v, z))), X = w - 0.26, Y = h - 0.26; p.add(path(rounded(X, Y, 0.06).map(([a, b]) => at(a, y + h / 2 + b, z))), INK);
    for (const l of [0.25, 0.5, 0.75]) p.add(path([at(-X / 2 + 0.12, y + 0.13 + Y * l, z), at(X / 2 - 0.12, y + 0.13 + Y * l, z)], false), 'none', { stroke: EDGE, o: 0.3 });
    all.forEach(([lo, hi, a, b, up], i) => { const x = (i - (n - 1) / 2) * 0.47, s = (v) => y + 0.3 + v * (Y - 0.34), c = up ? mint : sand; p.add(q(x - 0.025, s(a), x + 0.025, s(b)), c).add(q(x - 0.13, s(lo), x + 0.13, s(hi)), c); });
  },
  swap(p) { const [a, b] = row(-0.5), [c, d] = row(0.5); p.coins(a, b, 0.52, 0.2, 3, sand).coins(c, d, 0.52, 0.2, 3, mint).flat(0.74, 0, 0.74, SWAP, 0.95, plate, 2.4); },
  bridge(p) {
    p.shade(0, 0, 2.3, 0.8, 0.1); const arc = Array.from({ length: 13 }, (_, i) => { const w = Math.PI - (i / 12) * Math.PI; return [0.68 * Math.cos(w), 0.72 * Math.sin(w)]; }), z = 0.42, t = 0.84, X = 1.15, H = 1;
    const front = [[-X, 0], ...arc, [X, 0], [X, H], [-X, H]].map(([a, b]) => at(a, b, z)), all = path(hull([...front, ...[[X, 0], [X, H], [-X, H]].map(([a, b]) => at(a, b, z - t))]));
    p.add(all, shades(plate).right).add(path(arc.map(([a, b]) => at(a, b, z))), deep)
      .add(path([...arc.slice(0, 7).map(([a, b]) => at(a, b, z)), ...arc.slice(0, 7).reverse().map(([a, b]) => at(a, Math.min(b, 0.72), z - 0.5))]), mix(INK, plate, 0.42)).add(path(front), shades(plate).left, { stroke: EDGE }).add(path([at(-X, H, z), at(X, H, z), at(X, H, z - t), at(-X, H, z - t)]), plate).edge(all);
    p.box(-0.92, H, 0, 0.42, 0.84, 0.34, sand, 0.08).box(0.92, H, 0, 0.42, 0.84, 0.34, mint, 0.08);
  },
  liquidity(p) {
    p.shade(0, 0, 2, 2, 0.4).box(0, 0, 0, 2.05, 2.05, 0.4, core, 0.4); const s = solid({ y: 0.4, w: 1.72, d: 1.72, h: 0.001, r: 0.28, k: K }); p.add(s.top, INK, { stroke: EDGE });
    for (const [x, z, n, c] of [[-0.42, -0.42, 2, mint], [0.44, -0.4, 1, sand], [-0.4, 0.44, 1, sand], [0.42, 0.42, 2, mint]]) for (let i = 0; i < n; i++) p.coin(x, 0.4 + i * 0.17, z, 0.38, 0.17, c);
  },
  market(p) { p.shade(0, -0.25, 1.9, 0.5).sheet(0, -0.15, 2, 1.7, plate, 0.22, 0, 0.1).picture(0, 0.87, -0.15, 1.62, 1.3, mix(INK, mint, 0.75), core).coins(0.72, 0.72, 0.36, 0.16, 2, sand); },
  'private-pool'(p) { p.shade(-0.5, -0.5, 1.4, 0.4).sheet(-0.55, -0.45, 1.35, 1.9, plate).sign(-0.55, 0.95, -0.45, LOCK, 0.98); const [a, b] = row(-0.4, 0.55, 0.55), [c, d] = row(0.4, 0.55, 0.55); p.coins(a, b, 0.36, 0.17, 2, sand).coins(c, d, 0.36, 0.17, 2, mint); },
  earn(p, wide) { const n = wide ? 5 : 3; for (let i = 0; i < n; i++) p.coins((i - (n - 1) / 2) * 1.02, 0, 0.42, 0.17, wide ? [1, 3, 5, 8, 12][i] : 1 + i * 2, mint, plate); },
  mining(p) { // a computer that works on a block
    p.shade(0, 0, 2, 1.9, 0.12).box(0, 0, 0.3, 1.9, 1.25, 0.12, plate, 0.12).add(path([[-0.76, -0.14], [0.76, -0.14], [0.76, 0.36], [-0.76, 0.36]].map(([a, b]) => at(a, 0.12, b + 0.12))), mix(INK, plate, 0.6));
    p.sheet(0, -0.38, 1.9, 1.35, plate, 0.12, 0.1, 0.1).add(path(rounded(1.7, 1.13, 0.05).map(([a, b]) => at(a, 0.78 + b, -0.38))), deep).sign(0, 0.78, -0.38, 'M12 3.2l7.7 4.4v8.8L12 20.8l-7.7-4.4V7.6zM4.3 7.6 12 12l7.7-4.4M12 12v8.8', 0.86, mint, 1.7);
  },
  staking(p) { // a machine of the network
    p.shade(0, 0, 1.5, 1.5, 0.16).box(0, 0, 0, 1.4, 1.4, 1.44, core, 0.16);
    for (const y of [0.42, 1]) p.add(path(rounded(1.06, 0.36, 0.08).map(([a, b]) => at(a, y + b, 0.7))), INK).add(path(rounded(0.42, 0.09, 0.04).map(([a, b]) => at(a + 0.24, y + b, 0.7))), EDGE).add(path(rounded(0.13, 0.13, 0.06).map(([a, b]) => at(a - 0.34, y + b, 0.7))), mint);
  },
  token(p) { p.coins(0, 0, 0.92, 0.26, 2, plate).flat(0, 0.52, 0, PLUS, 1, INK, 2.4); },
  meme(p) { const o = rounded(1.72, 1.72, 0.86, 9); p.shade(0, -0.1, 1.3, 0.4).stand(0, 0.88, 0.12, o, 0.32, sand).sign(0, 0.88, 0.12, 'M8.2 9.3v.7M15.8 9.3v.7M7 14.2c1.2 2 2.9 3 5 3s3.8-1 5-3', 1.5, INK, 1.7); },
  nft(p) { [[-0.75, core], [-0.1, mint], [0.55, plate]].forEach(([z, c], i) => { const x = -0.12 + i * 0.12; p.shade(x, z - 0.05, 1.55, 0.25).sheet(x, z, 1.62, 1.5, c, 0.16, 0, 0.1); }); p.picture(0.12, 0.77, 0.55, 1.3, 1.16, mix(INK, sand, 0.86), core); },
  lock(p) {
    const bow = (z, color, w) => { const a = [], n = 12; a.push(at(-0.42, 1.2, z)); for (let i = 0; i <= n; i++) { const u = Math.PI - (i / n) * Math.PI; a.push(at(0.42 * Math.cos(u), 1.55 + 0.42 * Math.sin(u), z)); } a.push(at(0.42, 1.2, z)); p.add(path(a, false), 'none', { stroke: color, w: w * K, own: true }); };
    p.shade(0, 0, 1.7, 0.8).sheet(0, 0.34, 1.65, 1.2, sand, 0.68, 0, 0.18); bow(-0.08, EDGE, 0.25); bow(-0.08, mix(INK, plate, 0.6), 0.2); bow(0.02, plate, 0.17); p.sign(0, 0.6, 0.34, 'M12 8.2a2.3 2.3 0 0 0-1.2 4.3L10 17h4l-.8-4.5A2.3 2.3 0 0 0 12 8.2z', 1.15, INK, 0, INK);
  },
  multisig(p) { [[-0.86, mint, 1], [0, mint, 1], [0.86, core, 0]].forEach(([d, c, ok]) => { const [x, z] = row(d * 0.8); p.shade(x, z - 0.1, 0.8, 0.3).sheet(x, z, 0.86, 1.4, c, 0.22, 0, 0.18); if (ok) p.sign(x, 0.74, z, CHECK, 0.66, INK, 2.6); else p.add(path(rounded(0.4, 0.4, 0.2).map(([a, b]) => at(x + a, 0.74 + b, z))), 'none', { stroke: EDGE, w: 1.4 }); }); },
  multisend(p) { // a list, a coin for everybody on it
    p.shade(0, 0, 2.05, 2.05, 0.12).box(0, 0, 0, 2.05, 2.05, 0.12, plate, 0.12);
    for (const z of [-0.62, 0, 0.62]) p.add(path([at(-0.12, 0.12, z), at(0.76, 0.12, z)], false), 'none', { stroke: mix(INK, plate, 0.45), w: 4, own: true }).coin(-0.58, 0.12, z, 0.25, 0.16, z ? mint : sand);
  },
  portfolio(p) { // a round chart, one part pulled out
    const y = 0.36, R = 0.98, part = (from, to, x = 0, z = 0) => [[x, z], ...Array.from({ length: 13 }, (_, i) => { const w = from + ((to - from) * i) / 12; return [x + R * Math.cos(w), z + R * Math.sin(w)]; })];
    p.shade(0, 0, 1.96, 1.96, 0.98).coin(0, 0, 0, R, y, plate).add(path(part(2.2, 3.5).map(([a, b]) => at(a, y, b))), mint).add(path(part(3.5, 4.4).map(([a, b]) => at(a, y, b))), core);
    const cut = part(0.2, 1.37, 0.2, 0.2), up = cut.map(([a, b]) => at(a, y, b)), low = cut.map(([a, b]) => at(a, 0, b)), c = shades(sand), gap = part(0.2, 1.37), all = path(hull([...up, ...low]));
    p.add(path([...gap.map(([a, b]) => at(a, y, b))]), INK).add(all, c.right).add(path([...up.slice(7), ...low.slice(7).reverse()]), c.left).add(path(up), c.top).edge(all).edge(path(up));
  },
  airdrop(p) { // a parcel with a ribbon, a coin on it
    p.shade(0, 0, 1.6, 1.6, 0.16).box(0, 0, 0, 1.44, 1.44, 0.92, core).box(0, 0.92, 0, 1.64, 1.64, 0.3, plate).box(0, 1.22, 0, 0.32, 1.64, 0.03, mint, 0.03).box(0, 1.22, 0, 1.64, 0.32, 0.03, mint, 0.03).coin(0, 1.25, 0, 0.44, 0.2, sand);
  },
  revoke(p) { p.shade(0, 0, 2.1, 1.16, 0.58).box(0, 0, 0, 2.1, 1.16, 0.3, mint, 0.57).coin(0.47, 0.3, 0, 0.44, 0.2, plate); },
  supply(p) { // a calendar, and the coins that come out on its days
    p.shade(-0.35, -0.4, 1.6, 0.4).sheet(-0.35, -0.3, 1.7, 1.75, plate, 0.24, 0, 0.14); const X = -0.35, z = -0.3, q = (x, y, w, h) => path(rounded(w, h, 0.03).map(([a, b]) => at(X + x + a, y + b, z)));
    p.add(q(0, 1.5, 1.7, 0.5), sand).add(q(-0.42, 1.76, 0.12, 0.36), core).add(q(0.42, 1.76, 0.12, 0.36), core);
    for (let i = 0; i < 10; i++) p.add(q(((i % 5) - 2) * 0.29, 0.98 - Math.floor(i / 5) * 0.4, 0.17, 0.2), i === 7 ? core : mix(plate, core, 0.3)); p.sign(X + 0.29, 0.28, z, CHECK, 0.3, core, 4);
    const [a, b] = row(0.1, 0.62, 0.62); p.coins(a, b, 0.42, 0.17, 3, mint);
  },
  private(p) { p.shade(-0.1, -0.2, 1.5, 0.4).coins(0.5, -0.55, 0.5, 0.18, 2, mint).sheet(-0.15, 0.2, 1.5, 1.9, plate).sign(-0.15, 0.96, 0.2, EYE, 1.12, INK, 1.8); },
  faucet(p) { p.shade(-0.55, -0.55, 0.9, 0.9).box(-0.6, 0, -0.6, 0.7, 0.7, 1.75, core).coins(0.5, -0.5, 0.46, 0.17, 3, sand).box(0.5, 1, -0.6, 0.42, 0.42, 0.4, plate, 0.08).box(0.15, 1.35, -0.6, 1.3, 0.56, 0.4, core, 0.08); },
  privacy(p) { const o = [[0, 0], [0.42, 0.24], [0.72, 0.62], [0.76, 1.05], [0.76, 1.55], [0.4, 1.66], [0, 1.85], [-0.4, 1.66], [-0.76, 1.55], [-0.76, 1.05], [-0.72, 0.62], [-0.42, 0.24]]; p.shade(0, 0, 1, 0.4).stand(0, 0, 0.1, o, 0.3, mint).sign(0, 0.98, 0.1, CHECK, 0.92, INK, 2.2); },
};
export const OBJECTS = Object.keys(THING);

const made = {};
/** The object of an app and its pad, once each. */
export const objectOf = (key, wide = false) => make(key + (wide ? '|w' : ''), THING[key] || THING.token, wide);
/** What a drawing puts on its pad, under a name of its own. */
export function make(id, draw, wide = false) {
  if (made[id]) return made[id];
  const w = wide ? PAD + STEP : PAD, d = PAD, p = pen(), hole = pen(), pad = pen(), top = solid({ w, d, h: PAD_H, r: 0.34, k: K });
  hole.add(solid({ w: w + 0.08, d: d + 0.08, h: 0.001, r: 0.36, k: K }).top, INK, { o: 0.75 });
  const slab = (y, h, color) => { const s = solid({ y, w, d, h, r: 0.34, k: K }), c = shades(color); pad.add(s.all, c.right).add(s.left, c.left).add(s.top, c.top); };
  slab(0, 0.2, foot); slab(0.2, 0.08, mix(foot, mint, 0.7)); slab(0.28, PAD_H - 0.28, deep); pad.edge(top.all).edge(top.top);
  draw(p, wide);
  return (made[id] = { hole: hole.out, pad: pad.out, thing: p.out, rim: top.top, up: r2(-PAD_H * C * K) });
}

/** Where the apps of a group stand, for 1 to 8 of them: two rows; when they are odd the first one takes two places. */
export function plan(keys) {
  const odd = keys.length % 2, cols = Math.max(1, (keys.length + odd) / 2), slots = [];
  for (let i = 0; i < 2 * cols; i++) slots.push([i % cols, i < cols ? 0 : 1]);
  const spot = (c, r) => [(c - (cols - 1) / 2) * STEP, (r - 0.5) * STEP], cells = [];
  let n = 0;
  keys.forEach((key, i) => { const wide = !!odd && i === 0 && cols > 1, [c, r] = slots[n], [x, z] = spot(c + (wide ? 0.5 : 0), r); n += wide ? 2 : 1; const [sx, sy] = at(x, 0, z); cells.push({ key, wide, x: r2(sx), y: r2(sy), far: x + z }); });
  cells.sort((a, b) => a.far - b.far);
  const w = cols * STEP + 0.5, d = 2 * STEP + 0.5, b = pen(), H = 0.34;
  b.add(path(rounded(w, d, 0.6).map(([a, c]) => at(a + 0.35, -H, c + 0.35))), '#000', { o: 0.22 });
  const s = solid({ y: -H, w, d, h: H, r: 0.6, k: K }), c = shades(mix(INK, foot, 0.8)); b.add(s.all, c.right).add(s.left, c.left).add(s.top, c.top).edge(s.all, { o: 0.7 }).edge(s.top, { o: 0.7 });
  const half = ((w + d) / 2 - 0.35) * Math.SQRT1_2 * K, high = half * S; // the corners are round
  return { cells, base: b.out, box: [r2(-half - 3), r2(-high - 56), r2(2 * half + 6), r2(2 * high + 56 + H * C * K + 6)], u: [STEP * Math.SQRT1_2 * K, STEP * Math.SQRT1_2 * K * S] };
}
