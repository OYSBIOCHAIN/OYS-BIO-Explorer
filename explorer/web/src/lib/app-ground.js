// The ground behind the first screen of app.oys.bio: a wide, quiet isometric floor with four low platforms around the white card.
// The card is the wallet, the platforms are what it is connected to: swap, create, earn and multisig (chat, mail and payments have
// their own pictures right below, iso-cards.js). Small lights go to the card on the left and come from it on the right. One thing is
// live: every new block sends one lime light along one of the lines. Everything else is an illustration; no number is drawn.
//
// The floor and what never moves are drawn once per size on one canvas. Each platform has a small canvas of its own with its line,
// so a picture of the clock paints four small areas and nothing of the page is measured or written. The clock rests off the screen,
// in a hidden tab, with reduced motion and with data saving (then one still picture). The words stay clear: the floor ends before them.
import { S, C, A, INK, EDGE, FLOOR, TONE, mix, shades, px, path, rounded, hull, solid } from './iso.js';

const STEP = 1.5, SLAB = 2.7, SLAB_H = 0.5, TILE = { w: 1.3, h: 2, t: 0.28 }, PIPE = 0.2; // units of the floor
const ICON = {
  swap: 'M4.5 8.5H19l-4-4M19.5 15.5H5l4 4',
  create: 'M12 3.8a8.2 8.2 0 1 0 0 16.4 8.2 8.2 0 0 0 0-16.4zM12 8.4v7.2M8.4 12h7.2',
  earn: 'M6 18 18 6M7.6 5.2a2.4 2.4 0 1 0 0 4.8 2.4 2.4 0 0 0 0-4.8zM16.4 14a2.4 2.4 0 1 0 0 4.8 2.4 2.4 0 0 0 0-4.8z',
  sign: 'M12 3.2l7 2.7v5.4c0 4.5-3 7.7-7 9.5-4-1.8-7-5-7-9.5V5.9zM8.7 11.9l2.4 2.4 4.3-4.6',
};
const SPEED = 46, LONG = 34, EVERY = 104; // the lights: pixels a second, pixels, pixels from one to the next (as on the lines below)
const CALL = 1.9; // seconds for the light of a block
const clamp = (x) => Math.min(1, Math.max(0, x));
const soft = (x) => { const v = clamp(x); return v * v * v * (v * (v * 6 - 15) + 10); };
// the places of the lines of text in an element: around the letters, not across the whole block
function lines(el) {
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), range = document.createRange(), out = [];
  while (walk.nextNode()) if (walk.currentNode.data.trim()) { range.selectNodeContents(walk.currentNode); out.push(...range.getClientRects()); }
  return out.filter((r) => r.width > 1);
}
const ratio = () => Math.min(2, Math.max(1, window.devicePixelRatio || 1));
const alpha = (hex, a) => `rgba(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join()},${a})`;
function sized(cv, w, h) {
  const q = ratio(); cv.width = Math.round(w * q); cv.height = Math.round(h * q);
  const g = cv.getContext('2d'); g.setTransform(q, 0, 0, q, 0, 0); g.lineJoin = g.lineCap = 'round';
  return g;
}

// ---------- the things, drawn with the pen at the middle of their place on the floor ----------
function block(g, o, color, edge = EDGE) {
  const s = solid(o), c = shades(color);
  g.fillStyle = c.right; g.fill(new Path2D(s.all)); g.fillStyle = c.left; g.fill(new Path2D(s.left)); g.fillStyle = c.top; g.fill(new Path2D(s.top));
  if (edge) { g.strokeStyle = edge; g.lineWidth = 1; g.stroke(new Path2D(s.all)); g.stroke(new Path2D(s.top)); }
}
function shade(g, x, y, z, w, d, r, k, by, dark) {
  g.fillStyle = `rgba(0,0,0,${dark})`; g.fill(new Path2D(path(rounded(w, d, r).map(([a, b]) => px(x + a + by, y, z + b + by, k)))));
}
const coin = (g, k, x, y, z, r, color, h = 0.17) => { if (y === SLAB_H) shade(g, x, y, z, r * 2, r * 2, r, k, 0.09, 0.24); block(g, { x, y, z, w: r * 2, h, r, k }, color); };
const across = (d, x = 0.5) => [x + d, x - d]; // places in front of the tile, from left to right for the reader
const THING = {
  swap(g, k) { for (const [d, c] of [[-0.44, TONE.sand], [0.44, TONE.mint]]) { const [x, z] = across(d); coin(g, k, x, SLAB_H, z, 0.42, c); } },
  create(g, k) { const [x, z] = across(0); for (let i = 0; i < 3; i++) coin(g, k, x, SLAB_H + i * 0.17, z, 0.5, TONE.plate); },
  earn(g, k) { [-0.62, 0, 0.62].forEach((d, n) => { const [x, z] = across(d); for (let i = 0; i <= n; i++) coin(g, k, x, SLAB_H + i * 0.17, z, 0.33, TONE.plate); }); },
  sign(g, k) { [-0.62, 0, 0.62].forEach((d, n) => { const [x, z] = across(d); coin(g, k, x, SLAB_H, z, 0.29, n < 2 ? TONE.mint : TONE.core, 0.3); }); }, // two of three have signed
};
function tile(g, k, name, color) {
  const o = rounded(TILE.w, TILE.h, 0.24), at = (d) => o.map(([a, b]) => px(a - 0.62, SLAB_H + TILE.h / 2 + b, d - 0.4, k)), front = at(0);
  g.fillStyle = mix(INK, color, 0.62); g.strokeStyle = EDGE; g.lineWidth = 1;
  const all = new Path2D(path(hull([...front, ...at(-TILE.t)]))), face = new Path2D(path(front));
  g.fill(all); g.stroke(all); g.fillStyle = color; g.fill(face); g.stroke(face);
  g.save(); g.translate(...px(-0.62, SLAB_H + TILE.h / 2, -0.4, k)); const q = (k * 0.8 * TILE.w) / 24;
  g.transform(A * q, A * S * q, 0, C * q, 0, 0); g.translate(-12, -12); g.strokeStyle = INK; g.lineWidth = 1.9; g.stroke(new Path2D(ICON[name])); g.restore();
}

// ---------- where everything stands ----------
// side: -1 left, 1 right; up: above the card or below it; out: beside the card when there is room, its line goes round a corner
const PLACES = [
  { name: 'swap', side: -1, up: true, tone: TONE.sand }, { name: 'create', side: 1, up: true, out: true, tone: TONE.mint },
  { name: 'earn', side: -1, up: false, out: true, tone: TONE.mint }, { name: 'sign', side: 1, up: false, tone: TONE.sand },
];
function plan(W, card, words) {
  const phone = W < 700, mid = W / 2, room = card.left, beside = room >= 110, out = [];
  let k = W < 380 ? 14.5 : phone ? 17 : W < 1000 ? 23 : W < 1240 ? 26 : 30, wireX = 0;
  if (phone) { // room beside the second heading only, between the edge of the screen and the letters; the grid is fitted to that place
    wireX = Math.min(room + 20, Math.min(...words.filter((q) => q.top > card.top).map((q) => q.left), mid) - SLAB * A * k - 5);
    k = (mid - wireX) / (Math.ceil((mid - wireX) / (STEP * A * k)) * STEP * A);
  }
  const u = STEP * A * k, v = u * S, r = SLAB * A * k;
  for (const p of PLACES) {
    if (phone && (p.up || wireX < room + 8)) continue; // on the smallest screens the floor alone
    const side = p.out && beside, from = side ? Math.max(r + 11, room - 170) : phone ? wireX : room + Math.min(74, card.w * 0.08) + (p.up || W < 1000 ? 0 : 2 * u);
    const n = Math.max(1, (side ? Math.floor : Math.round)((mid - from) / u)), x = mid + p.side * n * u; // on a crossing of the grid, whole on the screen
    // not at one height, or they look like the legs of the card
    const y = p.up ? card.top - (side ? 62 : p.out ? 70 : 88) : card.top + card.h + (side ? 96 : phone ? 82 : p.out ? 150 : 122);
    out.push({ ...p, beside: side, n: n * p.side, x, y });
  }
  // the floor goes through the first platform; the others move to the closest crossing of its lines
  const oy = out.length ? out[0].y - (Math.abs(out[0].n) % 2 ? v : 0) : card.top;
  for (const p of out) {
    const odd = Math.abs(p.n) % 2; p.m = Math.round((p.y - oy - odd * v) / (2 * v)) * 2 + odd; p.y = oy + p.m * v;
    const edge = p.side < 0 ? card.left : card.left + card.w, y = card.top + card.h * (p.up ? 0.34 : 0.66);
    p.way = p.beside ? [[p.x, p.y], [p.x, y], [edge - p.side * 6, y]] : [[p.x, p.y], [p.x, p.up ? card.top + 6 : card.top + card.h - 26]];
  }
  const low = Math.max(card.top + card.h, ...out.map((p) => p.y)) + 90;
  return { k, u, v, mid, oy, out, H: Math.ceil(low), phone, words, card };
}

/** Draws the ground in root; card is the white panel, top the headline's section, words() the lines of text the floor keeps clear of. */
export function mountGround(root, { card, top, words }) {
  const floor = root.appendChild(document.createElement('canvas')), calm = matchMedia('(prefers-reduced-motion: reduce)');
  const saves = () => !!(navigator.connection && navigator.connection.saveData), still = () => calm.matches || saves();
  let key = '', parts = [], raf = 0, last = 0, t = 3, seen = false, dead = false, power = 0.6, want = 0.6, turn = 0;

  function ground(p, W) {
    const g = sized(floor, W, p.H), { k, u, v, mid, oy } = p, spot = (n, m) => [mid + n * u, oy + m * v];
    floor.style.width = `${W}px`; floor.style.height = root.style.height = `${p.H}px`;
    g.beginPath();
    for (let c = -Math.ceil((W / 2 + p.H * 2) / u / 2) * 2, e = -c; c <= e; c += p.phone ? 4 : 2) for (const s of [1, -1]) {
      const a = -Math.ceil(oy / v) - 2, b = Math.ceil((p.H - oy) / v) + 2; g.moveTo(...spot(c + s * a, a)); g.lineTo(...spot(c + s * b, b));
    }
    g.strokeStyle = alpha(FLOOR, p.phone ? 0.24 : 0.3); g.lineWidth = 1; g.stroke();
    // it fades to the middle, to the top and to the bottom, and ends before every line of text
    g.globalCompositeOperation = 'destination-in';
    let f = g.createLinearGradient(0, 0, W, 0); for (const [at, a] of [[0, 0.55], [0.1, 1], [0.24, 0.7], [0.5, 0.3], [0.76, 0.7], [0.9, 1], [1, 0.55]]) f.addColorStop(at, `rgba(0,0,0,${a})`);
    g.fillStyle = f; g.fillRect(0, 0, W, p.H);
    f = g.createLinearGradient(0, 0, 0, p.H); for (const [at, a] of [[0, 0], [0.16, 0.9], [0.7, 1], [1, 0]]) f.addColorStop(at, `rgba(0,0,0,${a})`);
    g.fillStyle = f; g.fillRect(0, 0, W, p.H);
    g.globalCompositeOperation = 'destination-out';
    for (const r of p.words) {
      f = g.createRadialGradient(0, 0, 0, 0, 0, 1); f.addColorStop(0, '#000'); f.addColorStop(0.72, 'rgba(0,0,0,.96)'); f.addColorStop(1, 'rgba(0,0,0,0)');
      g.save(); g.translate(r.left + r.w / 2, r.top + r.h / 2); g.scale(r.w * 0.62 + (p.phone ? 10 : 50), r.h * 0.75 + 34); g.fillStyle = f; g.fillRect(-1, -1, 2, 2); g.restore();
    }
    g.globalCompositeOperation = 'source-over';
    for (const o of p.out) { g.save(); g.translate(o.x, o.y); for (const by of [0.26, 0.46]) shade(g, 0, 0, 0, SLAB, SLAB, 0.36, k, by, 0.22); g.restore(); }
  }

  // one platform with its line: a canvas just as large as the two
  function part(o, k, old) {
    const cv = old || root.appendChild(document.createElement('canvas')), r = SLAB * A * k + 6, xs = o.way.map((q) => q[0]), ys = o.way.map((q) => q[1]);
    const x0 = Math.floor(Math.min(o.x - r, ...xs) - 6), y0 = Math.floor(Math.min(o.y - (SLAB_H + TILE.h + 0.9) * C * k, ...ys) - 6), x1 = Math.max(o.x + r, ...xs) + 6, y1 = Math.max(o.y + r * S + 8, ...ys) + 6;
    const W = Math.ceil(x1 - x0), H = Math.ceil(y1 - y0), g = sized(cv, W, H), lift = PIPE * C * k;
    Object.assign(cv.style, { left: `${x0}px`, top: `${y0}px`, width: `${W}px`, height: `${H}px` });
    // the line, from the platform to the card, with a round corner; and points along it for the lights
    const line = new Path2D(), q = o.way.map(([x, y]) => [x - x0, y - y0 - lift]), R = q.length > 2 ? Math.min(26, Math.abs(q[2][0] - q[1][0]) - 8) : 0, pts = [];
    line.moveTo(...q[0]); if (q.length > 2) line.arcTo(...q[1], ...q[2], R); line.lineTo(...q[q.length - 1]);
    const go = (a, b) => { const n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 2)); for (let i = 0; i < n; i++) pts.push([a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n]); };
    if (q.length > 2) {
      const [a, b, c] = q, up = Math.sign(b[1] - a[1]), to = Math.sign(c[0] - b[0]); go(a, [b[0], b[1] - up * R]);
      const n = Math.round((R * Math.PI) / 4); for (let i = 0; i < n; i++) { const w = ((i / n) * Math.PI) / 2; pts.push([b[0] + to * R * (1 - Math.cos(w)), b[1] - up * R * (1 - Math.sin(w))]); }
      go([b[0] + to * R, b[1]], c);
    } else go(q[0], q[1]);
    pts.push(q[q.length - 1]);
    const way = [0]; for (let i = 1; i < pts.length; i++) way.push(way[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    const sprite = (f) => { const c = document.createElement('canvas'), h = sized(c, W, H); h.translate(o.x - x0, o.y - y0); f(h); return c; };
    const slab = sprite((h) => {
      block(h, { w: SLAB, h: 0.27, r: 0.34, k }, TONE.foot); block(h, { y: 0.27, w: SLAB, h: 0.1, r: 0.34, k }, mix(TONE.foot, o.tone, 0.85), null); block(h, { y: 0.37, w: SLAB, h: SLAB_H - 0.37, r: 0.34, k }, TONE.top);
      shade(h, -0.62, SLAB_H, -0.4, TILE.w, 0.5, 0.2, k, 0.14, 0.24);
    });
    const upright = sprite((h) => tile(h, k, o.name, mix(o.tone, TONE.top, 0.1))), thing = sprite((h) => THING[o.name](h, k));
    return { cv, g, W, H, k, line, pts, way, all: way[way.length - 1], slab, upright, thing, tone: o.tone, home: o.side < 0, call: 9 };
  }

  function light(p, head, long, color, strength) { // head: how far from the platform; its tail fades
    const { g, pts, way } = p, tail = p.home ? -1 : 1, N = 9; g.lineCap = 'butt';
    for (let i = 0; i < pts.length - 1; i++) {
      const s = ((head - (way[i] + way[i + 1]) / 2) * -tail) / long; if (s < 0 || s > 1) continue;
      g.strokeStyle = alpha(color, Math.round(strength * Math.min(1, s * N) * (1 - s) * 50) / 50); g.beginPath(); g.moveTo(...pts[i]); g.lineTo(...pts[i + 1]); g.stroke();
    }
    g.lineCap = 'round';
  }
  function draw(p) {
    const { g, k } = p, wide = Math.max(3.4, k * 0.14), q = p.call / CALL, on = q < 1;
    g.clearRect(0, 0, p.W, p.H);
    g.strokeStyle = mix(INK, EDGE, 0.74); g.lineWidth = wide + 2; g.stroke(p.line);
    g.strokeStyle = mix(INK, p.tone, 0.2 + 0.42 * power); g.lineWidth = wide; g.stroke(p.line);
    g.lineWidth = wide * 0.52;
    const pass = p.all + LONG; for (let s = (t * SPEED) % EVERY; s < pass; s += EVERY) light(p, p.home ? s : p.all - s, LONG, '#ffffff', 0.2 + 0.75 * power);
    if (on) { g.lineWidth = wide; const s = soft((q - (p.home ? 0.18 : 0)) / 0.7) * (p.all + 56); light(p, p.home ? s : p.all - s, 56, TONE.lime, 1); }
    // the platform answers when the light of a block leaves it or reaches it
    const at = p.home ? 0.14 : 0.72, hop = on ? soft((q - at + 0.14) / 0.14) * (1 - soft((q - at) / 0.28)) : 0;
    g.drawImage(p.slab, 0, 0, p.W, p.H); g.drawImage(p.upright, 0, -hop * k * 0.2, p.W, p.H); g.drawImage(p.thing, 0, 0, p.W, p.H);
  }
  const paint = () => parts.forEach(draw);

  function measure() {
    const b = root.getBoundingClientRect(), rect = (r) => ({ left: Math.round(r.left - b.left), top: Math.round(r.top - b.top), w: Math.round(r.width), h: Math.round(r.height) });
    if (b.width < 2 || !card.isConnected) return false;
    const text = words().flatMap(lines).map(rect), c = rect(card.getBoundingClientRect());
    const id = JSON.stringify([b.width, c, text, ratio()]); if (id === key) return false;
    key = id; const p = plan(b.width, c, text), old = parts;
    ground(p, b.width);
    parts = p.out.map((o, i) => part(o, p.k, old[i] && old[i].cv)); for (const o of old.slice(parts.length)) o.cv.remove();
    paint(); return true;
  }

  const may = () => !dead && seen && !document.hidden && !still();
  function tick(now) {
    raf = 0; if (!may()) { last = 0; return; }
    const dt = last ? Math.min(0.064, (now - last) / 1000) : 0; last = now; t += dt;
    power += (want - power) * (1 - Math.exp(-dt * 3.2)); for (const p of parts) p.call += dt;
    paint(); raf = requestAnimationFrame(tick);
  }
  const go = () => { if (!raf && may()) raf = requestAnimationFrame(tick); };
  const eye = new IntersectionObserver((l) => { seen = l[l.length - 1].isIntersecting; go(); }), ruler = new ResizeObserver(() => { measure(); go(); }), off = new AbortController();
  measure(); eye.observe(root); for (const el of [root, card, top]) ruler.observe(el);
  document.addEventListener('visibilitychange', go, { signal: off.signal });
  calm.addEventListener('change', () => { if (still()) power = want; paint(); go(); }, { signal: off.signal });
  return {
    /** How strongly the lines glow: 0.6 without a wallet, 1 with one, 0.1 while the wallet is on another network. */
    glow(v) { want = v; if (still()) { power = v; paint(); } },
    /** A new block: one light, on one line after the other. */
    block() { if (!parts.length || !may() || parts.some((p) => p.call < CALL * 0.7)) return; parts[(turn++ * 3) % parts.length].call = 0; },
    remove() { dead = true; cancelAnimationFrame(raf); eye.disconnect(); ruler.disconnect(); off.abort(); root.replaceChildren(); },
  };
}
