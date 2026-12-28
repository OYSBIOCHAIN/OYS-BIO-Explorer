// The objects of the page heads and of the quiet states (components/AppSpot.vue): the apps' own objects of app-objects.js, and the ones
// below for pages that are no app and for "nothing here yet", "connect a wallet", "done". Same pen, light and colours; no word, no figure.
import { INK, EDGE, TONE, mix, shades, path, rounded, C, S, A } from './iso.js';
import { K, OBJECTS, at, make, objectOf } from './app-objects.js';

const { sand, mint, plate, core, top: deep } = TONE;
const CHECK = 'M19 6.8 9.8 17l-4.8-4.8';
/** A flat shape on the front of an upright plate: its middle, its size, round corners. */
const face = (p, x, y, z, w, h, color, r = 0.04) => p.add(path(rounded(w, h, Math.min(r, w / 2, h / 2)).map(([a, b]) => at(x + a, y + b, z))), color);
const line = mix(INK, plate, 0.3);

const THING = {
  // the wallet: closed, with its flap and its clasp
  wallet(p) {
    p.shade(0, 0, 2, 0.8, 0.16).sheet(0.05, -0.3, 1.86, 1.62, mint, 0.1, 0, 0.12).sheet(0, 0.36, 2.06, 1.42, core, 0.6, 0, 0.2);
    p.add(path(rounded(1.84, 1.2, 0.12).map(([a, b]) => at(a, 0.71 + b, 0.36))), 'none', { stroke: EDGE, dash: '3 4', o: 0.8 });
    p.sheet(0.72, 0.5, 0.74, 0.5, plate, 0.14, 0.46, 0.16); face(p, 0.6, 0.71, 0.5, 0.2, 0.2, deep, 0.1);
  },
  // an open box with nothing in it
  empty(p) {
    const w = 1.7, h = 0.86, t = 0.13, i = w / 2 - t; p.shade(0, 0, w, w, 0.1).box(0, 0, 0, w, w, h, core, 0.06);
    const q = (...v) => path(v.map((a) => at(...a)));
    p.add(q([-i, h, -i], [i, h, -i], [i, h, i], [-i, h, i]), mix(INK, core, 0.3))
      .add(q([-i, h, -i], [i, h, -i], [i, h - 0.52, -i], [i - 0.52 * 2 * C / S * 0.5, h - 0.52, -i], [-i, h - 0.52, -i]), mix(INK, core, 0.62))
      .add(q([-i, h, -i], [-i, h, i], [-i, h - 0.52, i], [-i, h - 0.52, -i]), mix(INK, core, 0.46));
    p.add(q([-i, h, -i], [i, h, -i], [i, h, i], [-i, h, i]), 'none', { stroke: EDGE });
  },
  // it went through
  done(p) { p.shade(0, 0, 1.7, 0.7, 0.2).box(0, 0, -0.02, 1.2, 0.84, 0.14, plate, 0.14).sheet(0, 0.16, 1.62, 1.62, mint, 0.36, 0.14, 0.42).sign(0, 0.95, 0.16, CHECK, 1.24, INK, 2.3); },
  // a post with two boards: which way?
  lost(p) {
    p.shade(0, 0, 0.7, 0.7, 0.2).box(0, 0, 0, 0.62, 0.62, 0.16, plate, 0.12).box(0, 0.16, 0, 0.2, 0.2, 2.02, core, 0.05);
    p.stand(0, 1.28, 0.18, [[-0.92, -0.26], [0.62, -0.26], [1.02, 0], [0.62, 0.26], [-0.92, 0.26]], 0.14, sand).stand(0, 0.66, 0.18, [[0.86, -0.24], [-0.5, -0.24], [-0.9, 0], [-0.5, 0.24], [0.86, 0.24]], 0.14, mint);
    for (const [x, y, w] of [[-0.1, 1.28, 1.1], [0.18, 0.66, 0.86]]) face(p, x, y, 0.18, w, 0.09, line, 0.04);
  },
  // a name tag
  names(p) {
    p.shade(0, 0, 2, 0.6, 0.16).box(0, 0, -0.02, 1.5, 0.66, 0.14, core, 0.12).sheet(0, 0.12, 2.2, 1.42, plate, 0.24, 0.14, 0.2);
    face(p, 0, 1.36, 0.12, 0.5, 0.11, mix(INK, plate, 0.4), 0.05); face(p, -0.62, 0.74, 0.12, 0.56, 0.56, mint, 0.18); face(p, 0.38, 0.86, 0.12, 1.02, 0.17, INK, 0.05); face(p, 0.22, 0.58, 0.12, 0.7, 0.11, line, 0.05);
  },
  // a chest with a slot, and what has come out of it, a little more each time
  release(p) {
    p.shade(-0.42, -0.42, 1.4, 1.4, 0.14).box(-0.45, 0, -0.45, 1.36, 1.36, 1.06, core, 0.14).box(-0.45, 1.06, -0.45, 1.44, 1.44, 0.2, mint, 0.14);
    face(p, -0.45, 0.62, 0.23, 0.8, 0.13, INK, 0.06);
    [[-0.72, 1], [0, 2], [0.72, 3]].forEach(([d, n]) => p.coins(0.42 + d * 0.92, 0.56 - d * 0.92, 0.34, 0.17, n, sand));
  },
  // a code to scan, and the coins it brings
  pay(p) {
    p.shade(-0.4, -0.35, 1.5, 0.4).sheet(-0.3, -0.3, 1.76, 1.98, plate, 0.24, 0, 0.18); const X = -0.3, Y = 1.05, z = -0.3, u = 0.2;
    for (const [a, b] of [[-2.5, 2.5], [2.5, 2.5], [-2.5, -2.5]]) { face(p, X + a * u, Y + b * u, z, 0.42, 0.42, INK, 0.07); face(p, X + a * u, Y + b * u, z, 0.24, 0.24, plate, 0.03); face(p, X + a * u, Y + b * u, z, 0.12, 0.12, INK, 0.02); }
    for (const [a, b] of [[0, 3], [0, 1.6], [-1, 0], [1, 0.4], [2.2, 0], [3.2, -0.8], [0.2, -1.2], [1.4, -1.8], [2.6, -2.2], [0, -2.8], [1.2, -3.2], [3.2, -3.2], [-2.6, 0]]) face(p, X + a * u, Y + b * u, z, 0.18, 0.18, INK, 0.02);
    p.coins(0.74, 0.74, 0.44, 0.17, 3, sand);
  },
  // two messages
  chat(p) {
    const say = (s) => [...rounded(1.66, 0.96, 0.22).map(([a, b]) => [a * s, b + 0.74])], tail = [[-0.5, 0.3], [-0.62, 0], [-0.12, 0.3]];
    p.shade(0.2, -0.5, 1.5, 0.3).sheet(0.24, -0.5, 1.6, 0.92, core, 0.2, 0.9, 0.24); for (const [x, y, w] of [[0.24, 1.5, 1.1], [0.02, 1.24, 0.66]]) face(p, x, y, -0.5, w, 0.1, EDGE, 0.05);
    p.shade(-0.1, 0.35, 1.5, 0.3).stand(-0.14, 0.02, 0.5, tail, 0.2, mint).stand(-0.14, 0, 0.5, say(1), 0.2, mint);
    for (const [x, y, w] of [[-0.14, 0.9, 1.16], [-0.34, 0.62, 0.76]]) face(p, x, y, 0.5, w, 0.11, INK, 0.05);
  },
  // the papers, one on the other, the top one read and marked
  team(p) {
    p.shade(0, 0, 2, 1.6, 0.12); [[core, 0.05, 0], [mint, -0.05, 0.05], [plate, 0.04, -0.03]].forEach(([c, x, z], i) => p.box(x, i * 0.24, z, 1.96, 1.5, 0.2, c, 0.1));
    const y = 0.68, l = (x, z, w, c = line, o = 4) => p.add(path([at(x, y, z), at(x + w, y, z)], false), 'none', { stroke: c, w: o, own: true }); l(-0.66, -0.42, 0.86, INK, 5); l(-0.66, -0.14, 1.3); l(-0.66, 0.1, 1.12);
    p.coin(0.58, y, 0.34, 0.27, 0.12, sand);
  },
  // the source of a contract, compared and marked
  verify(p) {
    p.shade(-0.2, -0.3, 1.8, 0.4).sheet(-0.2, -0.28, 1.86, 2, plate, 0.22, 0, 0.14);
    [[0, 1.66, 1.02], [0.18, 1.4, 0.9], [0.18, 1.14, 0.62], [0.36, 0.88, 0.72], [0.18, 0.62, 0.5], [0, 0.36, 0.3]].forEach(([d, y, w], i) => { const l = -0.92 + d; face(p, l + w / 2, y, -0.28, w, 0.11, i % 3 === 1 ? '#3f9b83' : line, 0.05); });
    p.shade(0.56, 0.5, 0.9, 0.3).sheet(0.56, 0.62, 0.96, 0.96, mint, 0.26, 0, 0.28).sign(0.56, 0.48, 0.62, CHECK, 0.72, INK, 2.6);
  },
  // what is decided waits: a clock, on the box that holds the decisions
  governance(p) {
    p.shade(0, 0, 1.96, 1.5, 0.14).box(0, 0, 0, 1.96, 1.44, 0.62, core, 0.14); face(p, 0, 0.32, 0.72, 0.8, 0.1, deep, 0.04);
    p.box(0, 0.62, -0.1, 0.8, 0.5, 0.12, plate, 0.1).stand(0, 1.46, 0.06, rounded(1.5, 1.5, 0.75, 9), 0.26, sand); p.add(path(rounded(1.2, 1.2, 0.6, 9).map(([a, b]) => at(a, 1.46 + b, 0.06))), plate);
    p.sign(0, 1.46, 0.06, 'M12 6.2V12l4 2.6', 1.42, INK, 1.7);
  },
  // a screen with the first line of a program
  developers(p) {
    p.shade(0, 0, 2.2, 1, 0.14).box(0, 0, -0.1, 0.96, 0.8, 0.1, plate, 0.16).box(0, 0.1, -0.16, 0.42, 0.16, 0.34, plate, 0.05).sheet(0, -0.08, 2.3, 1.62, plate, 0.16, 0.36, 0.13); const z = -0.08;
    face(p, 0, 1.17, z, 2.08, 1.4, INK, 0.07); for (const [x, c] of [[-0.88, sand], [-0.74, mint], [-0.6, plate]]) face(p, x, 1.73, z, 0.08, 0.08, c, 0.04);
    p.sign(-0.6, 1.2, z, 'M6 6l6 6-6 6', 0.7, mint, 2.6); face(p, 0.22, 1.32, z, 0.92, 0.1, plate, 0.05); face(p, 0.04, 1.06, z, 0.56, 0.1, EDGE, 0.05); face(p, 0.3, 0.8, z, 0.76, 0.1, EDGE, 0.05);
  },
  // the guides, on a stand
  docs(p) {
    p.shade(0, 0, 2.1, 1.2, 0.14); [[0, 1.9, 0.26, core], [0.26, 1.7, 0.22, sand]].forEach(([y, w, h, c]) => p.box(0, y, 0, w, 1.3, h, c, 0.08));
    const y = 0.48, z = 0.1, pg = (s) => p.add(path([at(0, y + 0.04, 0.62), at(s * 0.92, y + 0.2, 0.62), at(s * 0.92, y + 0.2, -0.62), at(0, y + 0.04, -0.62)]), s < 0 ? plate : mix(INK, plate, 0.88), { stroke: EDGE }); pg(-1); pg(1);
    for (const s of [-1, 1]) for (const l of [-0.34, -0.1, 0.14]) p.add(path([at(s * 0.18, y + 0.07, l + z), at(s * (l > 0 ? 0.58 : 0.76), y + 0.17, l + z)], false), 'none', { stroke: line, w: 3, own: true });
  },
};
export const SPOTS = [...OBJECTS, ...Object.keys(THING)];
/** The object of a page or of a state, on its pad: { hole, pad, thing, rim, up }. */
export const spotOf = (key) => (THING[key] ? make('s|' + key, THING[key]) : objectOf(key));
/** The lines of the floor under it. */
export const FLOOR_LINES = (() => { const u = 1.36 * A * K, v = u * S; let d = ''; for (let i = -7; i <= 7; i++) d += `M${(i - 8) * u} ${(i + 8) * v}L${(i + 8) * u} ${(i - 8) * v}M${(i - 8) * u} ${(-i - 8) * v}L${(i + 8) * u} ${(-i + 8) * v}`; return d; })();
/** The three lines of the floor a light goes along: beside the pad, on the lines above. */
export const RUNS = (() => { const u = 1.36 * A * K, v = u * S, L = (a, b, c, d) => `M${a * u} ${b * v}L${c * u} ${d * v}`; return [L(-4, 0, 0, 4), L(4, 0, 0, -4), L(-4, 0, 0, -4)]; })();
