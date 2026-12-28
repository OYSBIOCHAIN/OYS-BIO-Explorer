<script setup>
// The empty frames of the market (17 December 2026): while no collection exists, each frame holds a shell that is drawn from the hash
// of a block, line after line from the hinge outwards, as an oyster grows. The hash decides everything: where the hinge is, the waves
// of the lines, the bands and the colours. The same block always gives the same shell. They are pictures, not NFTs, and the page says so.
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { api } from '../../lib/api.js';
import { group } from '../../lib/format.js';

const frames = ref([null, null, null]);
const els = [];
const still = window.matchMedia('(prefers-reduced-motion: reduce)');
const LINES = 46;
const INKS = [
  ['#f3f7ee', '#7fd3b2'], ['#d9c48c', '#f3f7ee'], ['#8fe0c0', '#2f8f7a'], ['#f3f7ee', '#d9a98c'], ['#b7d7e6', '#5fb39b'], ['#e9ddc0', '#4fb397'],
];
const runs = [0, 0, 0];
let turn = 0, timer = 0, gone = false, seen = true, watcher = null;
const box = ref(null);

const hex = (s) => [parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16)];
const mix = (a, b, v) => a.map((x, i) => Math.round(x + (b[i] - x) * v));

function shell(canvas, hash, id) {
  const b = hash.slice(2).match(/../g).map((x) => parseInt(x, 16)), r = canvas.getBoundingClientRect();
  if (!r.width) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1), W = r.width, H = r.height, ctx = canvas.getContext('2d');
  canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  const [from, to] = INKS[b[0] % INKS.length].map(hex), size = Math.min(W, H) * 0.43, tilt = (b[1] / 255) * Math.PI * 2;
  const waves = [2, 3, 5, 7, 11].map((n, i) => ({ n, a: ((b[2 + i] / 255) * 0.5 + 0.14) / (n * 0.95), p: (b[8 + i] / 255) * Math.PI * 2 }));
  const squash = 0.76 + (b[14] / 255) * 0.2, hinge = 0.6 + (b[15] / 255) * 0.24;
  let cx = 0, cy = 0, fit = 1, low = 0; // where the shell lies before it is moved to the middle of the frame, and how far it may grow
  const at = (k, v) => {
    const g = k / LINES, spread = Math.pow(g, 0.82) * size;
    let w = 1;
    for (const x of waves) w += x.a * Math.sin(x.n * v + x.p) * Math.pow(g, 0.55 + x.n * 0.09);
    const off = size * hinge * (1 - g), x = Math.cos(v) * spread * w + off, y = Math.sin(v) * spread * squash * w;
    return [W / 2 + (x * Math.cos(tilt) - y * Math.sin(tilt) - cx) * fit, H / 2 + (x * Math.sin(tilt) + y * Math.cos(tilt) - cy) * fit - low];
  };
  const xs = [], ys = [];
  for (let k = 1; k <= LINES; k += 5) for (let s = 0; s < 60; s++) { const p = at(k, (s / 60) * Math.PI * 2); xs.push(p[0]); ys.push(p[1]); }
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const room = H - 30; // the name of the block stands below
  cx = (x0 + x1 - W) / 2; cy = (y0 + y1 - H) / 2; fit = Math.min((W * 0.8) / (x1 - x0), (room * 0.84) / (y1 - y0)); low = (H - room) / 2;
  const line = (k, share) => {
    const steps = 150, upTo = Math.max(2, Math.round(steps * share)), band = b[16 + (k % 16)];
    ctx.beginPath();
    for (let s = 0; s <= upTo; s++) { const [x, y] = at(k, (s / steps) * Math.PI * 2 + k * 0.05); if (s) ctx.lineTo(x, y); else ctx.moveTo(x, y); }
    const c = mix(from, to, k / LINES);
    ctx.strokeStyle = `rgba(${c.join()}, ${0.3 + (band / 255) * 0.66})`; ctx.lineWidth = (band > 205 ? 2.1 : 0.95) * Math.max(0.8, Math.min(1.5, size / 150)); ctx.stroke();
  };
  const run = ++runs[id], t0 = performance.now(), LONG = 2600;
  let done = 0;
  if (still.matches) { for (let k = 1; k <= LINES; k++) line(k, 1); return; }
  const step = (now) => {
    if (gone || run !== runs[id]) return;
    const v = Math.min(1, (now - t0) / LONG), want = (1 - Math.pow(1 - v, 2.2)) * LINES;
    while (done + 1 <= want) line(++done, 1);
    if (v < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

async function put(i, block) {
  frames.value[i] = { number: block.number, hash: block.hash };
  await nextTick();
  if (els[i]) shell(els[i], block.hash, i);
}
async function next() {
  if (document.hidden || !seen) return; // no new shell is drawn while the frames are off the screen
  try {
    const { blocks } = await api('/blocks?limit=1');
    if (gone || !blocks.length) return;
    put(turn++ % 3, blocks[0]);
  } catch {
    // the frames keep what they show
  }
}
onMounted(async () => {
  try {
    const { blocks } = await api('/blocks?limit=3');
    blocks.forEach((b, i) => setTimeout(() => { if (!gone) put(i, b); }, i * 420));
  } catch {
    return;
  }
  if (!still.matches && !gone && box.value) { timer = setInterval(next, 9000); watcher = new IntersectionObserver(([e]) => { seen = e.isIntersecting; }); watcher.observe(box.value); }
});
onBeforeUnmount(() => { gone = true; clearInterval(timer); if (watcher) watcher.disconnect(); });
</script>

<template>
  <span ref="box" class="n-hang c3 n-shells">
    <i v-for="(x, i) in frames" :key="i" :class="`t${i}`"><canvas :ref="(el) => { els[i] = el; }" /><span v-if="x">Block {{ group(x.number) }}</span></i>
  </span>
</template>

<style>
.n-shells > i { position: relative; overflow: hidden; padding: 0 !important; background: rgba(2, 18, 16, .5) !important; }
.n-shells canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
.n-shells > i > span { position: relative; padding: 12px 14px; font: 500 12.5px/1 var(--font); color: rgba(232, 246, 236, .62); font-variant-numeric: tabular-nums; white-space: nowrap; }
@media (max-width: 640px) { .n-shells > i > span { padding: 8px 10px; font-size:var(--fs-label); } }
</style>
