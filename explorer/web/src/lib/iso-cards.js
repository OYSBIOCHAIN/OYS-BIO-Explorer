// The pictures of "One name for chat, mail and payments" on the home page of app.oys.bio: three small isometric scenes of one
// family and the lines that lead to them from the name. Same eye, slabs, pipes and light as the map on oys.bio and the scene on
// the front door of OysBio Mail. They are illustrations, not live data, and no text is drawn here.
//
// Every scene has the same three stations: the other person (sand, left), the chain in front (the newest plate is lime) and you
// (mint, right). Chat: a message closes, passes the chain and opens at yours. Mail: a sheet goes into its envelope, gets the
// seal and lies down in your mailbox. Payments: the payer approves and the coin plate passes the request to your wallet.
//
// All that moves is a function of one clock (messageAt, mailAt, coinAt), so the end of a round is the picture its beginning
// starts from: something always stands on the slabs. What stands still is drawn once per size on a canvas below. The clock rests
// in a hidden tab and while nothing of the section is on the screen; reduced motion and data saving get one still picture.

const TILT = 0.56; // how far the eye stands above the ground, in radians
const S = Math.sin(TILT), C = Math.cos(TILT), A = Math.SQRT1_2;
const D = 4.5; // from station to station, along the lines of the floor
const FROM = [0, 0], CORE = [D, 0], TO = [D, -D];
const SLAB = 2.7, SLAB_H = 0.5, BLOCK = 3.2, BLOCK_H = 0.55, PLATE = 2.3, STEP = 0.36, GAP = 0.06, PIPE = 0.25;
const TILE = { w: 1.3, h: 2 }, BUBBLE = { w: 1.55, h: 1.08 }, SHEET = { w: 1.4, d: 0.96 }, ENV = { w: 1.86, d: 1.24, h: 0.2 }, COIN = { r: 0.64, h: 0.2 };
const SPOT = [0.42, 0.42]; // where a thing lies on a slab, in front of the tile
const P = { // the night look of the maps
  edge: '#7fa79a', top: '#123f39', foot: '#10362f', core: '#17524a', plate: '#eef4e4', old: '#1f7a70', lime: '#b9f055', sand: '#e6cd9c', mint: '#a9e8cb', ink: '#062420', flow: '#ffffff', floor: '#5d8579',
};
const ICON = {
  wallet: 'M19 7V5.5A1.5 1.5 0 0 0 17.5 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-9a2 2 0 0 0-2-2H5M16.4 13.5h.2',
  mail: 'M4.5 5.5h15A1.5 1.5 0 0 1 21 7v10a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17V7a1.5 1.5 0 0 1 1.5-1.5zM3.6 7l8.4 6 8.4-6',
  pen: 'M4 20l1-4.2L15.8 5a2.2 2.2 0 0 1 3.2 3.2L8.2 19zM13.6 7.2l3.2 3.2',
  check: 'M19.5 6.5 9.5 17.5l-5-5',
  body: 'M7 11h10a2 2 0 0 1 2 2v5.5a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V13a2 2 0 0 1 2-2z',
};

const clamp = (x) => Math.min(1, Math.max(0, x));
const soft = (x) => x * x * x * (x * (x * 6 - 15) + 10); // starts and stops without a jerk
const ease = (t, a, b) => soft(clamp((t - a) / (b - a)));
const lerp = (a, b, k) => a + (b - a) * k;
const spot = ([x, z], more = 0) => [x + SPOT[0] + more, z + SPOT[1]];

// ---------- the clock: one round takes ROUND seconds, and the three scenes start a third of a round apart ----------
export const ROUND = 12;
export const START = 3; // the page opens in the middle of the work
export const PHASE = { chat: 0, mail: 11.7, pay: 8 };
const TOP = BLOCK_H + 3 * STEP - GAP; // the upper side of the newest plate in the chat
const DESK = BLOCK_H + 2 * STEP - GAP; // and of the two plates under the letter and the request

// from one place to another in a low, even curve
function way(k, [x0, z0], y0, [x1, z1], y1, up) {
  return { x: lerp(x0, x1, k), z: lerp(z0, z1, k), y: lerp(y0, y1, k) + 4 * up * k * (1 - k) };
}

/** A message at the age of a seconds; null while it is a plate of the chain. It is replaced one round later. */
export function messageAt(a) {
  const low = SLAB_H + 0.22, high = TOP + 0.14, deep = BUBBLE.h + 0.5;
  if (a <= 0 || a >= ROUND + 6.4 || (a >= 4.8 && a <= 5.4)) return null;
  if (a < 4.8) {
    const o = way(ease(a, 2, 3.9), spot(FROM, 0.2), low, CORE, high, 0.35), born = ease(a, 0, 0.8);
    return { ...o, y: o.y - (1 - born) * 0.4 - ease(a, 3.9, 4.8) * deep, alpha: born, shut: ease(a, 1, 1.8), slot: a > 3.9 };
  }
  const o = way(ease(a, 6.3, 8.2), CORE, high, spot(TO, 0.2), low, 0.35), end = ease(a, ROUND + 5.5, ROUND + 6.4);
  return { ...o, y: o.y - (1 - ease(a, 5.4, 6.3)) * deep + end * 0.4, alpha: 1 - end, shut: 1 - ease(a, 8.4, 9.2), slot: a < 6.3 };
}
/** How far the plates of the chat have sunk for the next one, 0 to 1. */
export const sinkAt = (a) => ease(a, 4.5, 5.4);

/** The letter of the round: the envelope and the sheet, both at the age of a seconds; null after it has joined the pile. */
export function mailAt(a) {
  if (a >= 11.8) return null;
  const born = ease(a, 0, 0.9), ride = ease(a, 9.9, 11.8), back = [CORE[0], -ENV.d * 0.86];
  const env = { ...way(ride, CORE, DESK, spot(TO), SLAB_H + ENV.h, 0.55), alpha: born, flap: ease(a, 8, 8.9), seal: ease(a, 8.8, 9.5) };
  env.y -= (1 - born) * 0.25;
  const go = ease(a, 5, 6.9), into = ease(a, 6.9, 7.9), here = ease(a, 1, 1.9);
  const sheet = into > 0 ? { x: back[0], z: lerp(back[1], 0.02, into), y: DESK + ENV.h + 0.1 * (1 - into) } : way(go, spot(FROM), SLAB_H + 0.24, back, DESK + ENV.h + 0.1, 0.5);
  sheet.y -= (1 - here) * 0.3;
  return { env, sheet: { ...sheet, alpha: here } };
}
export const pileAt = (a) => ease(a, 10.8, 11.8);

/** The coin plate of the round; it passes behind the request. Null after it has joined the others. */
export function coinAt(a) {
  if (a >= 11.4) return null;
  const k = ease(a, 7.2, 11.4), born = ease(a, 0, 0.9), [x0, z0] = spot(FROM), [x1, z1] = spot(TO);
  // along the first pipe, round the corner behind the code, along the second
  return { x: lerp(x0, x1, 1 - (1 - k) ** 3), z: lerp(z0, z1, k ** 3), y: SLAB_H + 2 * COIN.h * k + 0.8 * Math.sin(Math.PI * k) ** 2 - (1 - born) * 0.3, alpha: born };
}
export const coinsAt = (a) => ease(a, 10.5, 11.4);
export const approvedAt = (a) => Math.max(ease(a, 6, 6.7), 1 - ease(a, 1, 1.7));
const bump = (a, from, to) => ease(a, from - 0.5, from) * (1 - ease(a, to, to + 0.5)) * 0.18;

// ---------- drawing helpers ----------
const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
for (const n in P) P[n] = rgb(P[n]);
const css = (c) => `rgb(${c.map(Math.round).join()})`;
const mix = (a, b, k) => a.map((v, i) => v + (b[i] - v) * k);

function round(w, d, r, n = r > 0.5 ? 9 : 5) {
  const p = [];
  [[1, 1], [-1, 1], [-1, -1], [1, -1]].forEach(([sx, sy], q) => {
    for (let i = 0; i <= n; i++) { const a = ((q + i / n) * Math.PI) / 2; p.push([sx * (w / 2 - r) + r * Math.cos(a), sy * (d / 2 - r) + r * Math.sin(a)]); }
  });
  return p;
}
function hull(pts) {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (q) => { const s = []; for (const t of q) { while (s.length > 1 && cr(s[s.length - 2], s[s.length - 1], t) <= 0) s.pop(); s.push(t); } s.pop(); return s; };
  return [...half(p), ...half(p.reverse())];
}
function trace(p, pts, close = true) {
  pts.forEach(([x, y], i) => (i ? p.lineTo(x, y) : p.moveTo(x, y)));
  if (close) p.closePath();
  return p;
}
const shape = (pts) => trace(new Path2D(), pts);

function sized(cv, w, h, q) {
  cv.width = Math.round(w * q); cv.height = Math.round(h * q);
  const g = cv.getContext('2d'); g.setTransform(q, 0, 0, q, 0, 0); g.lineJoin = g.lineCap = 'round';
  return g;
}
const ratio = () => Math.min(2, Math.max(1, window.devicePixelRatio || 1));

// ---------- one scene ----------
function scene(cv, name) {
  const under = cv.cloneNode(), host = cv.parentElement, sign = host.querySelector('.qr'), icons = {};
  for (const n in ICON) icons[n] = new Path2D(ICON[n]);
  host.insertBefore(under, cv);
  let g, k = 30, ox = 0, oy = 0, W = 0, H = 0, key = '', shapes = {}, code = [], extra = null;

  const px = (x, y, z) => [ox + (x - z) * A * k, oy + ((x + z) * A * S - y * C) * k];
  const rel = (x, y, z) => [(x - z) * A * k, ((x + z) * A * S - y * C) * k];
  const kept = (id, make) => (shapes[id] ||= make());
  // draws f with the pen at a place, alpha on top of the present one
  function at(x, y, z, f, alpha = 1) { g.save(); g.globalAlpha *= alpha; g.translate(...px(x, y, z)); f(); g.restore(); }
  // draws f as one thing and then lays it on the picture at that strength, so nothing shines through while it fades
  function group(alpha, f) {
    if (alpha < 0.004) return;
    if (alpha > 0.996) { f(); return; }
    const main = g;
    if (!extra) { extra = document.createElement('canvas'); sized(extra, W, H, ratio()); }
    g = extra.getContext('2d'); g.clearRect(0, 0, W, H); f(); g = main;
    g.save(); g.globalAlpha = alpha; g.drawImage(extra, 0, 0, W, H); g.restore();
  }
  const face = (q) => g.transform(A * k * q, A * S * k * q, 0, C * k * q, 0, 0); // on the front of a tile
  const flat = (q) => g.transform(A * k * q, A * S * k * q, -A * k * q, A * S * k * q, 0, 0); // on a plate
  const pen = (color, width) => { g.strokeStyle = css(color); g.lineWidth = width; };

  function box(x, y, z, w, d, h, r, color, edge = true) {
    const s = kept(`${w}|${d}|${h.toFixed(3)}`, () => {
      const o = round(w, d, r), top = o.map(([a, b]) => rel(a, h, b)), low = o.map(([a, b]) => rel(a, 0, b));
      const [mx, my] = rel(w / 2 - r * 0.29, 0, d / 2 - r * 0.29);
      return { all: shape(hull([...top, ...low])), top: shape(top), left: shape(hull([...top, ...low].filter((p) => p[0] <= mx + 0.1).concat([[mx, my], [mx, my - h * C * k]]))) };
    });
    at(x, y, z, () => {
      g.fillStyle = css(mix(P.ink, color, 0.58)); g.fill(s.all);
      g.fillStyle = css(mix(P.ink, color, 0.8)); g.fill(s.left);
      g.fillStyle = css(color); g.fill(s.top);
      if (edge) { pen(P.edge, 1); g.stroke(s.all); g.stroke(s.top); }
    });
  }
  // an upright plate: the front of a tile or of a message, with its thickness behind it
  function upright(x, y, z, id, pts, deep, color, draw) {
    const s = kept(id, () => {
      const back = pts.map(([a, b]) => rel(a, b, -deep)), front = pts.map(([a, b]) => rel(a, b, 0)), side = new Path2D();
      front.forEach((p, i) => {
        const j = (i + 1) % front.length, q = [p, front[j], back[j], back[i]];
        const area = q.reduce((n, [u, v], m) => { const [c, d] = q[(m + 1) % 4]; return n + u * d - c * v; }, 0);
        trace(side, area < 0 ? q.reverse() : q); // all the same way round, so none cuts a hole in another
      });
      return { side, front: shape(front) };
    });
    at(x, y, z, () => {
      pen(P.edge, 2); g.stroke(s.side);
      g.fillStyle = css(mix(P.ink, color, 0.62)); g.fill(s.side);
      g.fillStyle = css(color); g.fill(s.front); pen(P.edge, 1); g.stroke(s.front);
      draw();
    });
  }
  const shade = (pts, alpha) => { g.save(); g.globalAlpha *= alpha; g.fillStyle = '#000'; g.fill(shape(pts)); g.restore(); };
  // the shadow of a thing that lies or hangs over a slab or the plates; it fades on the way between them
  function under3(o, y, w, d, r, at0) {
    const over = 1 - ease(Math.hypot(o.x - at0[0], o.z - at0[1]), 0.1, 1.5);
    if (over > 0) shade(round(w, d, r).map(([a, b]) => px(o.x + a + 0.1, y, o.z + b + 0.1)), 0.26 * over * o.alpha);
  }
  function lock(shut) { // in a field of 24 x 24; shut runs from 0 (open) to 1
    const up = (1 - shut) * 2.6;
    g.stroke(icons.body); g.beginPath(); g.moveTo(8, 11); g.lineTo(8, 7.5 - up); g.arc(12, 7.5 - up, 4, Math.PI, 0); g.lineTo(16, 11 - up * 1.35); g.stroke();
  }
  function rings(x, y, z, size, alpha = 1) {
    at(x, y, z, () => {
      flat(size / 588); pen(P.ink, 26); g.fillStyle = css(P.ink);
      for (const c of [-54, 54]) { g.beginPath(); g.arc(c, 0, 90, 0, 7); g.stroke(); }
      g.fill(shape([[0, -26], [26, 0], [0, 26], [-26, 0]]));
    }, alpha);
  }
  const bar = (x, y, w, h, color) => { g.fillStyle = css(color); g.beginPath(); g.roundRect(x, y, w, h, h * 0.45); g.fill(); };

  // ---------- the things ----------
  function tile([x, z], lift, color, draw) {
    upright(x - 0.6, SLAB_H + lift, z - 0.38, 'tile', round(TILE.w, TILE.h, 0.24).map(([a, b]) => [a, b + TILE.h / 2]), 0.28, color, () => { g.translate(0, -TILE.h / 2 * C * k); draw(); });
  }
  const glyph = (n, alpha = 1) => () => { if (alpha <= 0) return; g.save(); g.globalAlpha *= alpha; face((0.84 * TILE.w) / 24); g.translate(-12, -12); pen(P.ink, 1.9); g.stroke(icons[n]); g.restore(); };
  const phone = () => { // a phone with a talk on it: theirs at the left, yours at the right
    face(1); const pale = [255, 255, 255];
    bar(-0.16, -0.86, 0.32, 0.07, P.ink); bar(-0.5, -0.6, 0.72, 0.28, pale); bar(-0.22, -0.2, 0.72, 0.28, P.ink); bar(-0.5, 0.2, 0.52, 0.28, pale); bar(-0.02, 0.6, 0.52, 0.2, P.ink);
  };
  function message(o) {
    g.save();
    if (o.slot) { const [u, v] = px(D - 4, TOP, 0), [p, q] = px(D + 4, TOP, 0); g.clip(shape([[u, v], [p, q], [p, q - 999], [u, v - 999]])); } // into the newest plate and out of it, as through a slot
    const { w, h } = BUBBLE, pts = round(w, h, 0.3).map(([a, b]) => [a, b + h / 2 + 0.2]);
    pts.splice(18, 0, [-0.46, 0.2], [-0.52, -0.1], [-0.08, 0.2]);
    upright(o.x, o.y, o.z, 'talk', pts, 0.2, P.plate, () => {
      g.translate(0, -(h / 2 + 0.2) * C * k);
      if (o.shut < 1) { g.save(); g.globalAlpha *= 1 - o.shut; face(1); bar(-0.5, -0.26, 1, 0.15, P.ink); bar(-0.5, 0.1, 0.62, 0.15, P.ink); g.restore(); }
      if (o.shut > 0) { g.globalAlpha *= clamp(o.shut * 1.6); face(0.86 / 24); g.translate(-12, -12.5); pen(P.ink, 2.2); lock(o.shut); }
    });
    g.restore();
  }
  const line = (pts, width, color, close) => { pen(color, width); g.beginPath(); trace(g, pts, close); g.stroke(); };
  function sheet(o) {
    box(o.x, o.y, o.z, SHEET.w, SHEET.d, 0.05, 0.08, [255, 255, 255]);
    for (const [b, c, w] of [[-0.26, 0.05, 1.9], [-0.04, 0.46, 1], [0.13, 0.46, 1], [0.3, 0.2, 1]]) line([px(o.x - 0.48, o.y + 0.05, o.z + b), px(o.x + c, o.y + 0.05, o.z + b)], Math.max(1, k * 0.04) * w, mix(P.plate, P.ink, w > 1 ? 0.85 : 0.5));
  }
  // an envelope that lies on its back; page is drawn between the flap and the pocket
  function envelope(o, page) {
    const { w, d, h } = ENV, iw = w / 2 - 0.04, id = d / 2 - 0.04, p = (a, b, up = 0) => px(o.x + a, o.y + h + up, o.z + b), ink = mix(P.plate, P.ink, 0.6), thin = Math.max(1, k * 0.032);
    const turn = Math.PI * (1 - o.flap);
    const flap = () => {
      const pts = [p(-iw, -id), p(-0.1, -id + Math.cos(turn) * d * 0.6, Math.sin(turn) * d * 0.6), p(0.1, -id + Math.cos(turn) * d * 0.6, Math.sin(turn) * d * 0.6), p(iw, -id)];
      g.fillStyle = css(mix(P.plate, P.ink, 0.06 + 0.14 * Math.sin(turn) + 0.08 * (1 - o.flap))); g.fill(shape(pts)); line(pts, thin, ink, true);
    };
    box(o.x, o.y, o.z, w, d, h, 0.1, mix(P.plate, P.ink, 0.2 * (1 - o.flap)));
    if (o.flap < 0.5) flap();
    if (page) group(page.alpha, () => sheet(page));
    const pocket = [p(-iw, -id), p(0, 0.12), p(iw, -id), p(iw, id), p(-iw, id)];
    g.fillStyle = css(P.plate); g.fill(shape(pocket)); line(pocket, thin, ink, true);
    line([p(-iw, id), p(-0.2, 0)], thin, ink); line([p(iw, id), p(0.2, 0)], thin, ink);
    if (o.flap >= 0.5) flap();
    if (o.seal > 0) at(o.x, o.y + h, o.z + 0.06, () => {
      flat(0.33 * (1.6 - 0.6 * o.seal)); g.beginPath(); g.arc(0, 0, 1, 0, 7); g.fillStyle = css(P.core); g.fill(); pen(P.plate, 0.07); g.beginPath(); g.arc(0, 0, 0.84, 0, 7); g.stroke();
      g.scale(0.052, 0.052); g.translate(-12, -13); pen(P.plate, 2.8); lock(1);
    }, clamp(o.seal * 2));
  }
  function coin(o) {
    box(o.x, o.y, o.z, COIN.r * 2, COIN.r * 2, COIN.h, COIN.r, P.plate);
    rings(o.x, o.y + COIN.h, o.z, COIN.r * 3.1);
  }
  // the plates of the chain, the newest on top; s: how far they have sunk for a new one that comes down on them
  function plates(n, s) {
    const col = [P.lime, P.plate, P.old, P.old].slice(0, n).concat([P.old]), top = BLOCK_H + (n - 1) * STEP, [x, z] = CORE;
    for (let j = n - 1; j >= -1; j--) {
      let y = top - (j + s) * STEP, h = STEP - GAP, alpha = 1;
      if (j < 0) { if (!s) break; y = top + (1 - s) * 0.8; alpha = clamp(s * 1.6); }
      if (y < BLOCK_H) { h -= BLOCK_H - y; y = BLOCK_H; }
      if (h < 0.02) continue;
      group(alpha, () => {
        box(x, y, z, PLATE, PLATE, h, 0.3, j < 0 ? P.lime : mix(col[j], col[j + 1], s));
        if (j < 1) rings(x, y + h, z, PLATE, j < 0 ? 1 : 1 - s);
      });
    }
  }

  const PIPES = [[[SLAB / 2, 0], [D - BLOCK / 2, 0]], [[D, -BLOCK / 2], [D, -D + SLAB / 2]]];
  function light(t) { // slim light in the pipes, always, slow and even
    const every = 2.6, len = 1.1;
    g.lineCap = 'butt';
    for (const [a, b] of PIPES) {
      const all = Math.hypot(b[0] - a[0], b[1] - a[1]), p = (s) => px(lerp(a[0], b[0], s / all), PIPE + 0.04, lerp(a[1], b[1], s / all));
      for (let s = (t * 0.8) % every; s < all + len; s += every) {
        const u = p(s - len), v = p(s), f = g.createLinearGradient(...u, ...v), c = P.flow.join();
        f.addColorStop(0, `rgba(${c},0)`); f.addColorStop(0.75, `rgba(${c},.9)`); f.addColorStop(1, `rgba(${c},0)`);
        g.strokeStyle = f; g.lineWidth = k * 0.08; g.beginPath(); trace(g, [p(Math.max(0, s - len)), p(Math.min(all, s))], false); g.stroke();
      }
    }
    g.lineCap = 'round';
  }

  const DRAW = {
    chat(a) {
      tile(FROM, bump(a, 1.1, 1.7), P.sand, phone); tile(TO, bump(a, 8.4, 9.1), P.mint, phone);
      const all = [a + ROUND, a].map(messageAt);
      for (const o of all) if (o) { under3(o, SLAB_H, 1.3, 0.34, 0.1, spot(FROM, 0.2)); under3(o, SLAB_H, 1.3, 0.34, 0.1, spot(TO, 0.2)); }
      plates(3, sinkAt(a) % 1);
      for (const o of all) if (o) group(o.alpha, () => message(o));
    },
    mail(a) {
      const o = mailAt(a), s = pileAt(a) % 1, [x, z] = spot(TO);
      tile(FROM, bump(a, 1.2, 2), P.sand, glyph('pen')); tile(TO, bump(a, 11.2, 11.4), P.mint, glyph('mail'));
      for (const [y, h] of [[SLAB_H, ENV.h * (1 - s)], [SLAB_H + ENV.h * (1 - s), 0]]) if (h > 0.01) box(x, y, z, ENV.w, ENV.d, h, 0.1, P.plate); else if (!h) envelope({ x, y, z, flap: 1, seal: 1 });
      if (o) under3(o.sheet, SLAB_H, SHEET.w, SHEET.d, 0.08, spot(FROM));
      plates(2, 0);
      if (o) { under3(o.env, DESK, ENV.w, ENV.d, 0.1, CORE); group(o.env.alpha, () => envelope(o.env, a < 9 ? o.sheet : null)); }
    },
    pay(a) {
      const o = coinAt(a), s = coinsAt(a) % 1, [x, z] = spot(TO), ok = approvedAt(a);
      tile(FROM, bump(a, 6.1, 6.8), P.sand, () => { glyph('wallet', 1 - ok * 2)(); glyph('check', ok * 2 - 1)(); }); tile(TO, bump(a, 11, 11.3), P.mint, glyph('wallet'));
      // three lie in the wallet; the lowest sinks into the slab for the next one
      for (const [y, h] of [[0, 1 - s], [1 - s, 1]]) if (h > 0.05) box(x, SLAB_H + y * COIN.h, z, COIN.r * 2, COIN.r * 2, h * COIN.h, COIN.r, P.plate);
      coin({ x, y: SLAB_H + COIN.h * (2 - s), z });
      if (o) under3(o, SLAB_H, COIN.r * 2, COIN.r * 2, COIN.r, spot(FROM));
      plates(2, 0);
      if (o) group(o.alpha, () => coin(o));
      if (sign) { // the thickness of the request: its white front is a real code in the page (PayCode)
        const [u, v, w] = code, d = 0.28 * k * A; g.beginPath();
        for (let q = 0; q <= 1; q += 0.125) g.roundRect(u + d * q, v - d * S * q, w, w, 11);
        pen(P.edge, 2); g.stroke(); g.fillStyle = css(mix(P.ink, P.plate, 0.62)); g.fill();
      }
    },
  };

  // ---------- what stands still ----------
  function ground() {
    const main = g; g = sized(under, W, H, 2); // twice the size of a plain screen, so its edges stay soft there too
    const step = D / 3, n = Math.ceil(W / k / step) + 4;
    g.beginPath();
    for (let i = -n; i <= n; i++) { trace(g, [px(i * step, 0, -n * step), px(i * step, 0, n * step)], false); trace(g, [px(-n * step, 0, i * step), px(n * step, 0, i * step)], false); }
    pen(P.floor, 1); g.globalAlpha = 0.24; g.stroke(); g.globalAlpha = 1;
    g.globalCompositeOperation = 'destination-in';
    const f = g.createRadialGradient(0, 0, 0.35, 0, 0, 1); f.addColorStop(0, '#000'); f.addColorStop(1, 'rgba(0,0,0,0)');
    g.save(); g.translate(W / 2, H * 0.48); g.scale(W * 0.56, H * 0.62); g.fillStyle = f; g.fillRect(-2, -2, 4, 4); g.restore();
    g.globalCompositeOperation = 'source-over';
    for (const [w, tone] of [[0.36, 0], [0.27, 1]]) PIPES.forEach(([a, b], i) => line([px(a[0] - 0.2, PIPE, a[1]), px(b[0], PIPE, b[1] - 0.2 * i)], w * k, tone ? mix(P.ink, i ? P.mint : P.sand, 0.72) : P.edge));
    for (const [[x, z], w] of [[FROM, SLAB], [TO, SLAB], [CORE, BLOCK]]) for (const q of [0.24, 0.42]) shade(round(w, w, 0.36).map(([a, b]) => px(x + a + q, 0, z + b + q)), 0.2);
    for (const [[x, z], tone] of [[FROM, P.sand], [TO, P.mint]]) {
      box(x, 0, z, SLAB, SLAB, 0.27, 0.34, P.foot); box(x, 0.27, z, SLAB, SLAB, 0.1, 0.34, tone, false); box(x, 0.37, z, SLAB, SLAB, SLAB_H - 0.37, 0.34, P.top);
      shade(round(TILE.w, 0.6, 0.2).map(([c, d]) => px(x - 0.6 + c + 0.12, SLAB_H, z - 0.38 + d + 0.14)), 0.24);
    }
    box(CORE[0], 0, CORE[1], BLOCK, BLOCK, BLOCK_H, 0.4, P.core);
    g = main;
  }

  function measure() {
    const id = [W = host.clientWidth, H = host.clientHeight, ratio()].join();
    if (id === key || W < 2) return false;
    key = id; shapes = {}; extra = null;
    // the frame of the scene in units of the floor, then the scale that fits it above the caption
    const half = D * A + (SLAB * A * 2 - 0.2) / 2, up = D * A * S + (SLAB_H + TILE.h + 0.3) * C, down = (BLOCK * A - 0.1) * S;
    k = Math.min((W - 22) / (2 * half), (H - 58) / (up + down), 36);
    ox = W / 2 - D * A * k; oy = 16 + up * k + (H - 58 - (up + down) * k) / 2 - D * A * S * k;
    g = sized(cv, W, H, ratio());
    if (sign) { // the request stands upright on the newest plate, turned to the reader
      // whole pixels for every module of the code (n of them with its white edge), so a camera reads it on a plain screen too
      const n = sign.querySelector('svg').viewBox.baseVal.width, most = k * 3.8, w = most < 3 * n ? Math.round(most) : n * Math.floor(most / n), [x, y] = px(CORE[0], DESK, CORE[1]);
      code = [Math.round(x - w / 2), Math.round(y + k * 0.4 - w), w];
      Object.assign(sign.style, { width: `${w}px`, left: `${code[0]}px`, top: `${code[1]}px` });
    }
    ground();
    return true;
  }
  return {
    el: host, on: false, measure, still: { chat: 2.75, mail: 7.35, pay: 8.35 }[name],
    draw(t, a = (((t + PHASE[name]) % ROUND) + ROUND) % ROUND) { g.clearRect(0, 0, W, H); light(t); DRAW[name](a); },
    remove() { under.remove(); },
  };
}

// ---------- the lines from the name to the cards ----------
function wires(cv, cards, root) {
  const host = cv.parentElement, heat = [0, 0, 0], want = [0, 0, 0];
  let g, paths = [], W = 0, H = 0, key = '';
  function measure() {
    const b = host.getBoundingClientRect(), r = cards.map((c) => { const q = c.getBoundingClientRect(); return [q.left - b.left + q.width / 2, c.offsetTop - host.offsetTop, c.offsetHeight]; });
    const side = r[2][1] - r[0][1] < 2, id = [b.width, r.join(), ratio()].join();
    if (id === key || b.width < 2) return false;
    key = id;
    W = side ? b.width : 14; H = side ? b.height : r[2][1];
    Object.assign(cv.style, { width: `${W}px`, height: `${H}px`, left: `${(b.width - W) / 2}px` });
    g = sized(cv, W, H, ratio());
    const m = W / 2, y = 26, q = 14;
    paths = side ? r.map(([x], i) => {
      const p = new Path2D(), x0 = m + (i - 1) * 34, s = i - 1;
      p.moveTo(x0, 0);
      if (s) { p.arcTo(x0, y, x, y, q); p.arcTo(x, y, x, H, q); }
      p.lineTo(x, H);
      return p;
    }) : r.map(([, top], i) => trace(new Path2D(), [[m, i ? r[i - 1][1] + r[i - 1][2] : 0], [m, top]], false)); // on a phone: one line from card to card
    return true;
  }
  const LEN = 58, EVERY = 132, SPEED = 46, LAYERS = 16;
  return {
    el: root, on: false, measure, want,
    draw(t, dt = 9) {
      g.clearRect(0, 0, W, H); g.lineCap = 'butt';
      paths.forEach((p, i) => {
        heat[i] += (want[i] - heat[i]) * (1 - Math.exp(-dt * 9));
        g.setLineDash([]); g.strokeStyle = css(mix(P.ink, P.edge, 0.62 + heat[i] * 0.38)); g.lineWidth = 5; g.stroke(p);
        g.strokeStyle = css(mix(P.top, P.mint, 0.16 + heat[i] * 0.5)); g.lineWidth = 3; g.stroke(p);
        // a slim streak: strokes of growing length with one head, so its tail fades
        g.strokeStyle = `rgba(${mix(P.mint, P.flow, 0.6).map(Math.round).join()},${0.11 + heat[i] * 0.06})`; g.lineWidth = 2;
        for (let j = 1; j <= LAYERS; j++) { const l = (LEN * j) / LAYERS; g.setLineDash([l, EVERY - l]); g.lineDashOffset = l - ((t * SPEED + 20 - (LAYERS - j) * 0.7) % EVERY); g.stroke(p); }
      });
    },
    remove() {},
  };
}

/** Starts the pictures in the section root: canvas.rc-s with data-scene in every card, and canvas.rc-l for the lines. */
export function mountCards(root) {
  const cards = [...root.querySelectorAll('.rc-c')], lines = wires(root.querySelector('.rc-l'), cards, root);
  const views = [...[...root.querySelectorAll('.rc-s')].map((c) => scene(c, c.dataset.scene)), lines];
  const calm = matchMedia('(prefers-reduced-motion: reduce)'), saves = () => !!(navigator.connection && navigator.connection.saveData);
  let t = START, raf = 0, last = 0, dead = false;
  const still = () => calm.matches || saves();
  const paint = () => { for (const v of views) v.draw(still() && v.still ? START : t, still() && v.still ? v.still : undefined); };
  const may = () => !dead && !still() && !document.hidden && views.some((v) => v.on);
  function tick(now) {
    raf = 0;
    if (!may()) { last = 0; return; }
    const dt = last ? Math.min(0.064, (now - last) / 1000) : 0;
    last = now; t += dt;
    for (const v of views) if (v.on) { if (v === lines) v.draw(t, dt); else v.draw(t); }
    raf = requestAnimationFrame(tick);
  }
  const go = () => { if (!raf && may()) raf = requestAnimationFrame(tick); };
  const size = () => { if (views.map((v) => v.measure()).some(Boolean)) { paint(); go(); } };
  const change = () => { paint(); go(); };
  const eye = new IntersectionObserver((list) => { for (const e of list) for (const v of views) if (v.el === e.target) v.on = e.isIntersecting; go(); });
  const ruler = new ResizeObserver(size);
  const off = new AbortController(), on = (el, type, f) => el.addEventListener(type, f, { signal: off.signal });
  size(); paint();
  for (const v of views) { eye.observe(v.el); ruler.observe(v.el); }
  on(window, 'resize', size); on(document, 'visibilitychange', go); on(calm, 'change', change);
  cards.forEach((c, i) => {
    let over = false, focus = false;
    const set = () => { lines.want[i] = over || focus ? 1 : 0; if (still()) lines.draw(t); };
    on(c, 'pointerenter', () => { over = true; set(); }); on(c, 'pointerleave', () => { over = false; set(); });
    on(c, 'focus', () => { focus = c.matches(':focus-visible'); set(); }); on(c, 'blur', () => { focus = false; set(); });
  });
  return () => { dead = true; cancelAnimationFrame(raf); eye.disconnect(); ruler.disconnect(); off.abort(); for (const v of views) v.remove(); };
}
