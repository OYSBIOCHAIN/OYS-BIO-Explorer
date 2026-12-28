<script setup>
// How a pool sets its price (17 December 2026), shown on Swap while no pool exists. The curve is the rule of the contract itself,
// x times y stays the same, without the 0.30% fee. The point moves by itself until a visitor takes the slider.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { sym } from '../lib/store.js';

const W = 560, H = 300, share = ref(12), held = ref(false);
const still = window.matchMedia('(prefers-reduced-motion: reduce)');
// the pool starts with 100 of each token; somebody takes `share` of the 100 coins out
const get = computed(() => share.value), left = computed(() => 100 - get.value);
const pay = computed(() => 10000 / left.value - 100);
const dearer = computed(() => Math.round((10000 / (left.value * left.value) - 1) * 100));
const X = (v) => 54 + ((v - 40) / 210) * (W - 80), Y = (v) => H - 34 - ((v - 40) / 130) * (H - 60);
const curve = (() => { const p = []; for (let x = 60; x <= 250; x += 3) p.push(`${X(x).toFixed(1)},${Y(10000 / x).toFixed(1)}`); return 'M' + p.join('L'); })();
let raf = 0, seen = false, spent = 0, since = 0, watcher = null, busy = false, calm = 0;
const fig = ref(null);
// while the page scrolls the point waits (27 December 2026): redrawing the picture each frame is what made scrolling past it stutter
const onScroll = () => { if (!busy) { busy = true; rest(); } clearTimeout(calm); calm = setTimeout(() => { busy = false; rest(); }, 200); };
function move(now) {
  if (held.value) return;
  if (!since) since = now;
  share.value = 26 - 22 * Math.cos((spent + now - since) / 2900);
  raf = requestAnimationFrame(move);
}
// the point moves only while the curve is on the screen and the tab is open; it goes on from where it stopped
function rest() {
  const go = seen && !busy && !document.hidden && !held.value && !still.matches;
  if (go && !raf) { since = 0; raf = requestAnimationFrame(move); }
  if (!go && raf) { cancelAnimationFrame(raf); raf = 0; if (since) spent += performance.now() - since; since = 0; }
}
const take = (e) => { held.value = true; rest(); share.value = Number(e.target.value); };
onMounted(() => {
  if (still.matches) return;
  watcher = new IntersectionObserver(([e]) => { seen = e.isIntersecting; rest(); }); watcher.observe(fig.value);
  document.addEventListener('visibilitychange', rest);
  window.addEventListener('scroll', onScroll, { passive: true });
});
onBeforeUnmount(() => {
  cancelAnimationFrame(raf); clearTimeout(calm); if (watcher) watcher.disconnect();
  document.removeEventListener('visibilitychange', rest); window.removeEventListener('scroll', onScroll);
});
</script>

<template>
  <figure ref="fig" class="pc">
    <svg :viewBox="`0 0 ${W} ${H}`" role="img" aria-label="The price curve of a pool: the more you take out, the more each coin costs">
      <line class="ax" :x1="X(40)" :x2="W - 12" :y1="Y(40)" :y2="Y(40)" /><line class="ax" :x1="X(40)" :x2="X(40)" :y1="12" :y2="Y(40)" />
      <rect class="out" :x="X(40)" :y="Y(100)" :width="X(100) - X(40)" :height="Math.max(0, Y(left) - Y(100))" />
      <rect class="in" :x="X(100)" :y="Y(left)" :width="Math.max(0, X(100 + pay) - X(100))" :height="Math.max(0, Y(40) - Y(left))" />
      <path class="cv" :d="curve" />
      <circle class="p0" :cx="X(100)" :cy="Y(100)" r="4" /><circle class="p1" :cx="X(100 + pay)" :cy="Y(left)" r="7" />
      <text :x="W - 12" :y="H - 10" text-anchor="end">other token in the pool</text><text :x="X(40) + 10" y="22">{{ sym() }} in the pool</text>
    </svg>
    <div class="pc-t">
      <p>Take <b>{{ get.toFixed(0) }}%</b> of the {{ sym() }} in a pool, and the next one costs <b>{{ dearer }}%</b> more. In a deep pool the same swap is a small share, so the price hardly moves.</p>
      <input :value="share" type="range" min="1" max="48" step="1" aria-label="Share of the pool you take, in percent" @input="take" />
    </div>
  </figure>
</template>

<style scoped>
.pc { margin: 0; padding: 8px 24px 24px; }
.pc svg { display: block; width: 100%; height: auto; }
.ax { stroke: var(--hair-2); }
.cv { fill: none; stroke: #a9e9c9; stroke-width: 2; }
.out { fill: rgba(243, 247, 238, .13); } .in { fill: rgba(127, 220, 174, .13); }
.p0 { fill: none; stroke: rgba(232, 246, 236, .6); stroke-width: 1.5; } .p1 { fill: #f3f7ee; }
text { font: 400 13px var(--font); fill: var(--t3); }
.pc-t { display: grid; grid-template-columns: minmax(0, 1fr) 180px; align-items: center; gap: 14px 30px; margin-top: 12px; }
.pc-t p { margin: 0; min-height: 4.6em; font-size: var(--fs-body); line-height: var(--lh-body); color: var(--t2); text-align: left; }
.pc-t b { font-weight: 600; color: var(--t1); font-variant-numeric: tabular-nums; }
.pc-t input { width: 100%; height: 32px; accent-color: #f3f7ee; cursor: ew-resize; }
@media (max-width: 720px) { .pc { padding: 4px 18px 20px; } .pc-t { grid-template-columns: minmax(0, 1fr); } .pc-t p { min-height: 6.2em; } text { font-size: 17px; } }
</style>
