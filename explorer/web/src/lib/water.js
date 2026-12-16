// Water drawn with thin lines, for the top of the explorer (components/BlockWater.vue). A drop makes rings that run outwards, meet the
// other rings and fade. The canvas is drawn by the processor (willReadFrequently), not by the graphics card: thin waving lines are
// cheap there and dear on a weak or emulated card (measured 17 December 2026: 40 pictures a second instead of 5 to 15).
const LONG = 5.2, FALL = 0.46, SPEED = 0.72, WAVE = 15, LIFE = 7.5;

export function createWater(canvas) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let W = 0, H = 0, slim = false, unit = 240, step = 10, ys = [], ink = null, crest = null, drops = [];
  const depth = (s) => (1 / s - 1) / 2.5, near = (z) => 1 / (1 + 2.5 * z), far = near(1); // s: how large a thing looks at depth z (0 to 1)
  const top = () => H * 0.1, tall = () => H * 0.9;
  const yOf = (z) => top() + tall() * ((near(z) - far) / (1 - far));
  const sOf = (y) => far + ((y - top()) / tall()) * (1 - far);

  function size(w, h) {
    W = w; H = h; slim = w < 640; unit = Math.max(150, Math.min(270, w * 0.19)); step = slim ? 6 : 10;
    const dpr = Math.min(slim ? 1.5 : 1.25, window.devicePixelRatio || 1);
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.lineJoin = 'bevel';
    ys = []; for (let y = top(), gap = 2.6; y < H - 4; gap += slim ? 0.34 : 0.28) { ys.push(y); y += gap; }
    const shade = (rgb, stops) => { const g = ctx.createLinearGradient(0, 0, w, 0); for (const [at, a] of stops) g.addColorStop(at, `rgba(${rgb}, ${a})`); return g; };
    // quieter on the left, where the words stand, and gone at both ends
    ink = shade('150, 214, 186', slim ? [[0, 0.12], [0.5, 0.48], [1, 0.36]] : [[0, 0], [0.14, 0.12], [0.45, 0.4], [0.78, 0.52], [1, 0]]);
    crest = shade('236, 251, 242', slim ? [[0, 0.5], [0.4, 1], [1, 0.7]] : [[0, 0], [0.14, 0.4], [0.42, 1], [0.8, 1], [1, 0]]);
  }
  // x: share of the width; z: depth from 0 (near) to 1
  function drop(x, z, at, big, shown) { drops.push({ x: ((x - 0.5) * W) / (near(z) * unit), z: z * LONG, at, big, shown }); return { x: x * W, y: yOf(z) }; }
  function touch(x, y, at) { const s = sOf(y); if (s > far && s <= 1 && drops.length < 12) drops.push({ x: (x - W / 2) / (s * unit), z: depth(s) * LONG, at, big: 4 }); }

  function draw(sec) {
    drops = drops.filter((d) => sec - d.at < LIFE);
    ctx.globalAlpha = 1; ctx.clearRect(0, 0, W, H);
    const live = drops.filter((d) => sec > d.at).map((d) => { const t = sec - d.at; return { x: d.x, z: d.z, r: SPEED * t, w: 0.34 + 0.15 * t, a: d.big * Math.exp(-t * 0.42) * Math.min(1, 0.35 + t * 2) }; });
    for (let j = 0; j < ys.length; j++) {
      const y0 = ys[j], s = sOf(y0), Z = depth(s) * LONG, side = 1 / (s * unit);
      const close = live.filter((d) => Math.abs(Z - d.z) < d.r + 2.1 * d.w), parts = [[], []];
      let run = null, level = -1, px = 0, py = y0;
      ctx.beginPath();
      for (let x = 0; x <= W + step; x += step) {
        const X = (x - W / 2) * side;
        let h = 1.1 * Math.sin(X * 1.7 + Z * 2.1 + sec * 0.5) * Math.sin(X * 0.6 - Z * 1.1 + sec * 0.31);
        for (const d of close) {
          const dx = X - d.x, dz = Z - d.z, dist = Math.sqrt(dx * dx + dz * dz), off = dist - d.r;
          if (off > 2.1 * d.w || off < -2.8 * d.w) continue;
          h += (d.a / (1 + 0.42 * dist)) * Math.exp(-(off * off) / (d.w * d.w)) * Math.cos(WAVE * off);
        }
        const y = y0 - h * s;
        if (x) ctx.lineTo(x, y); else ctx.moveTo(x, y);
        const l = h * s > 3 ? 1 : h * s > 1.1 ? 0 : -1;
        if (l !== level) { run = l < 0 ? null : [x ? px : x, x ? py : y]; if (run) parts[l].push(run); level = l; }
        if (run) run.push(x, y);
        px = x; py = y;
      }
      const edge = Math.min(1, (j + 1) / 7) * Math.min(1, (ys.length - j) / 5);
      ctx.globalAlpha = edge; ctx.lineWidth = 0.6 + 0.5 * s; ctx.strokeStyle = ink; ctx.stroke();
      ctx.strokeStyle = crest;
      for (let l = 0; l < 2; l++) {
        if (!parts[l].length) continue;
        ctx.globalAlpha = edge * (l ? 0.8 : 0.36); ctx.lineWidth = 0.8 + 0.5 * s; ctx.beginPath();
        for (const p of parts[l]) { ctx.moveTo(p[0], p[1]); for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i], p[i + 1]); }
        ctx.stroke();
      }
    }
    for (const d of drops) {
      if (!d.shown) continue;
      const t = sec - d.at, z = d.z / LONG, x = W / 2 + d.x * near(z) * unit, y = yOf(z);
      if (t < 0) { // on its way down
        const v = Math.max(0, 1 + t / FALL), yy = y - (1 - v * v) * 90;
        ctx.globalAlpha = Math.min(1, v * 2.5); ctx.strokeStyle = '#b9f055'; ctx.lineWidth = 2; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(x, yy - 3 - 15 * v); ctx.lineTo(x, yy); ctx.stroke(); ctx.lineCap = 'butt';
      } else if (t < 1.4) { // where it went in
        ctx.globalAlpha = 1 - t / 1.4; ctx.fillStyle = '#b9f055'; ctx.beginPath(); ctx.ellipse(x, y, 3.2, 1.9, 0, 0, Math.PI * 2); ctx.fill();
      }
    }
  }
  return { size, drop, touch, draw, FALL, coarser() { if (step < 24) step += 5; }, get wide() { return W; } };
}
