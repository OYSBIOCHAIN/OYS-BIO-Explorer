<script setup>
// A pool, drawn as what it is: two piles on one plate. 100 blocks are 100% of a pile, so a block is always 1% of it.
// `a` and `b` are the numbers of blocks; the last `mineA` / `mineB` of them are the visitor's own and stand out in ivory.
// `ghost` keeps the outline of a full pile of 100, to show what has been taken out. No figure here is made up by the drawing.
import { computed } from 'vue';
import { px, path, solid, shades, mix, INK } from '../lib/iso.js';

const props = defineProps({
  a: { type: Number, default: 100 }, b: { type: Number, default: 100 },
  mineA: { type: Number, default: 0 }, mineB: { type: Number, default: 0 },
  ghost: Boolean, label: { type: String, default: '' },
});
const K = 21, SIDE = 5, FLOOR = SIDE * SIDE, HIGH = 0.98, GAP = 3.75, FOOT = 0.42;
const TONES = { a: '#2f9384', b: '#1d5f56', mine: '#eef4e4' };

// The blocks are laid from the back corner forward, layer by layer: nothing in front is ever higher than what is behind it,
// so the sides that can be seen never cover one another and each colour is one path.
function pile(cx, blocks, mine) {
  const n = Math.max(0, blocks), out = { base: { t: '', l: '', r: '' }, mine: { t: '', l: '', r: '' } };
  const order = [];
  for (let s = 0; s <= 2 * (SIDE - 1); s++) for (let i = 0; i < SIDE; i++) { const j = s - i; if (j >= 0 && j < SIDE) order.push([i, j]); }
  const top = {};
  order.forEach(([i, j], q) => { top[`${i},${j}`] = Math.floor(n / FLOOR) + Math.min(1, Math.max(0, (n % FLOOR) - q)); });
  const from = n - Math.min(mine, n); // blocks counted from here on are the visitor's
  const at = (x, y, z) => px(cx + x - SIDE / 2, FOOT + y * HIGH, z - SIDE / 2, K);
  const quad = (...p) => path(p.map((q) => at(...q)));
  order.forEach(([i, j], q) => {
    const h = top[`${i},${j}`];
    if (h <= 0) return;
    const right = top[`${i + 1},${j}`] || 0, left = top[`${i},${j + 1}`] || 0;
    for (let l = Math.floor(Math.min(right, left)); l < h; l++) {
      const end = Math.min(h, l + 1), cut = Math.min(1, Math.max(0, from - (l * FLOOR + q))); // the share of this block that is not the visitor's
      for (const [lo, hi, who] of [[l, Math.min(end, l + cut), 'base'], [Math.max(l, l + cut), end, 'mine']]) {
        if (hi - lo <= 0.0005) continue;
        const r0 = Math.max(lo, right), l0 = Math.max(lo, left);
        if (r0 < hi) out[who].r += quad([i + 1, r0, j + 1], [i + 1, r0, j], [i + 1, hi, j], [i + 1, hi, j + 1]);
        if (l0 < hi) out[who].l += quad([i, l0, j + 1], [i + 1, l0, j + 1], [i + 1, hi, j + 1], [i, hi, j + 1]);
      }
    }
    const who = from - ((Math.ceil(h) - 1) * FLOOR + q) >= h - Math.ceil(h) + 1 - 0.0005 ? 'base' : 'mine';
    out[who].t += quad([i, h, j], [i + 1, h, j], [i + 1, h, j + 1], [i, h, j + 1]);
  });
  return out;
}
const edgeOf = (cx) => {
  const h = 100 / FLOOR, e = SIDE / 2, y = FOOT + h * HIGH, p = (x, yy, z) => px(cx + x, yy, z, K);
  return path([p(-e, y, -e), p(e, y, -e), p(e, y, e), p(-e, y, e)]) + path([p(-e, y, e), p(-e, FOOT, e)], false) + path([p(e, y, e), p(e, FOOT, e)], false) + path([p(e, y, -e), p(e, FOOT, -e)], false);
};
const piles = computed(() => [
  { key: 'a', tone: shades(TONES.a), ...pile(-GAP, props.a, props.mineA) },
  { key: 'b', tone: shades(TONES.b), ...pile(GAP, props.b, props.mineB) },
]);
const mineTone = { top: TONES.mine, left: mix(INK, TONES.mine, 0.82), right: mix(INK, TONES.mine, 0.64) };
const plate = solid({ w: 2 * GAP + SIDE + 2, d: SIDE + 2, h: FOOT, r: 0.9, k: K });
const outline = [edgeOf(-GAP), edgeOf(GAP)];
</script>

<template>
  <svg class="pp" viewBox="-166 -153 332 246" role="img" :aria-label="label">
    <path :d="plate.all" fill="#0a2c28" stroke="#5d8579" stroke-opacity=".5" /><path :d="plate.left" fill="#0d3530" /><path :d="plate.top" fill="#12413a" stroke="#5d8579" stroke-opacity=".5" />
    <g v-for="(p, i) in piles" :key="p.key" stroke="#06231f" stroke-width=".8" stroke-linejoin="round">
      <path v-if="ghost" :d="outline[i]" fill="none" stroke="#a9e8cb" stroke-opacity=".5" stroke-width="1" stroke-dasharray="3 4" />
      <path :d="p.base.l" :fill="p.tone.left" /><path :d="p.base.r" :fill="p.tone.right" /><path :d="p.base.t" :fill="p.tone.top" />
      <path :d="p.mine.l" :fill="mineTone.left" /><path :d="p.mine.r" :fill="mineTone.right" /><path :d="p.mine.t" :fill="mineTone.top" />
    </g>
  </svg>
</template>

<style scoped>
.pp { display: block; width: 100%; height: auto; }
</style>
