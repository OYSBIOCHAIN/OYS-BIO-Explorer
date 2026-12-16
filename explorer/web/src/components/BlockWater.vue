<script setup>
// The water at the top of the explorer (17 December 2026). Every new block is a drop: it falls where its validator stands, and its
// rings run over the surface and meet those of the blocks before it. The pointer leaves a small wake.
// It has to stay light: thin lines on a 2D canvas (lib/water.js), at most 25 pictures a second, nothing at all while the page is hidden
// or scrolled away, fewer points on a slow machine, and one still picture for people who asked for less motion.
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { createWater } from '../lib/water.js';
import { group } from '../lib/format.js';
import { labelOf, onBlock } from '../lib/store.js';

const host = ref(null), cv = ref(null), tag = ref(null);
const still = window.matchMedia('(prefers-reduced-motion: reduce)');
// where the drops fall: a share of the width, and the depth. Each validator keeps its place.
const WIDE = [[0.66, 0.13], [0.6, 0.24], [0.75, 0.15], [0.83, 0.26]], SLIM = [[0.5, 0.12], [0.26, 0.2], [0.55, 0.14], [0.78, 0.22]], BIG = 12;
let water = null, raf = 0, last = 0, cost = 0, seen = true, gone = false, stops = [], first = null, one = true, lastMove = 0, px = 0, py = 0;

const spots = () => (water.wide < 640 ? SLIM : WIDE);
function loop(now) {
  raf = 0;
  if (gone || !seen || document.hidden) return;
  if (now - last > 36) {
    last = now;
    const t = performance.now();
    water.draw(t / 1000);
    cost += (performance.now() - t - cost) * 0.1;
    if (cost > 7) { water.coarser(); cost = 3; }
  }
  raf = requestAnimationFrame(loop);
}
const go = () => { if (!raf && !gone) raf = requestAnimationFrame(loop); };

const off = onBlock((b) => {
  if (!water || !b.signer || still.matches || document.hidden || !seen) return;
  if (first && first !== b.signer) one = false;
  first = first || b.signer;
  const by = labelOf(b.signer.toLowerCase()) || '', n = parseInt((by.match(/\d+/) || [0])[0], 10), all = spots();
  // one validator (the Testnet) would always hit the same point: there the drops take turns over the surface
  const p = all[(one ? b.number : n) % all.length], at = water.drop(p[0], p[1], performance.now() / 1000 + water.FALL, BIG, true);
  tag.value = { n: b.number, by, x: Math.round(at.x), y: Math.round(at.y), left: p[0] > (water.wide < 640 ? 0.5 : 0.8) };
});
function touch(e) {
  const r = host.value.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, now = performance.now();
  if (now - lastMove < 130 || Math.hypot(x - px, y - py) < 26) return;
  lastMove = now; px = x; py = y;
  water.touch(x, y, now / 1000);
}
onMounted(() => {
  const fit = () => { const r = host.value.getBoundingClientRect(); if (r.width && (Math.abs(r.width - w) > 1 || Math.abs(r.height - h) > 1)) { w = r.width; h = r.height; water.size(w, h); if (still.matches) water.draw(8); } };
  let w = 0, h = 0;
  water = createWater(cv.value);
  if (still.matches) { fit(); spots().slice(1).forEach((p, i) => water.drop(p[0], p[1], 1 + i * 3, BIG, false)); water.draw(8); }
  else fit();
  const size = new ResizeObserver(fit);
  size.observe(host.value); stops.push(() => size.disconnect());
  if (still.matches) return;
  const view = new IntersectionObserver(([e]) => { seen = e.isIntersecting; if (seen) go(); }), top = host.value.parentElement;
  view.observe(host.value); top.addEventListener('pointermove', touch, { passive: true }); document.addEventListener('visibilitychange', go);
  stops.push(() => view.disconnect(), () => top.removeEventListener('pointermove', touch), () => document.removeEventListener('visibilitychange', go));
  go();
});
onBeforeUnmount(() => { gone = true; off(); cancelAnimationFrame(raf); stops.forEach((f) => f()); });
</script>

<template>
  <div ref="host" class="bw" aria-hidden="true">
    <canvas ref="cv" />
    <span v-if="tag" :key="tag.n" class="bw-t" :class="{ left: tag.left }" :style="{ left: tag.x + 'px', top: tag.y + 'px' }"><b>{{ group(tag.n) }}</b>{{ tag.by }}</span>
  </div>
</template>

<style scoped>
.bw { position: absolute; inset: 0; pointer-events: none; }
.bw canvas { display: block; width: 100%; height: 100%; }
:global(html.night:has(.hb) .sky-dots) { display: none; }
.bw-t { position: absolute; display: flex; gap: 9px; padding: 0 16px; transform: translateY(-160%); white-space: nowrap; font-size: 13.5px; line-height: 1.2; color: var(--t2); text-shadow: 0 0 3px #062420, 0 0 6px #062420, 0 0 10px #062420, 0 0 14px #062420; animation: bw-t 2.9s ease .5s both; }
.bw-t.left { transform: translate(-100%, -160%); }
.bw-t b { font-weight: 500; color: var(--t1); font-variant-numeric: tabular-nums; }
@keyframes bw-t { 0% { opacity: 0; } 12%, 62% { opacity: 1; } 100% { opacity: 0; } }
</style>
