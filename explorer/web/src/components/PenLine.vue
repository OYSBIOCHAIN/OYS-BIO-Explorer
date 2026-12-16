<script setup>
// "You sign every action" (app home, 17 December 2026): the signature of a real transaction, written as a line. The 64 bytes of the
// signature (r and s, read from the transaction itself) set the strokes, so every transaction has its own hand and nobody else's.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { api } from '../lib/api.js';
import { chainName } from '../lib/store.js';
import { explorerHref } from '../lib/net.js';
import { short } from '../lib/format.js';

const list = ref([]), at = ref(0);
let timer = 0;
const cur = computed(() => list.value[at.value] || null);
// 24 strokes: up and down in turn, large at the start and the end as people sign, with the loops the bytes ask for
const line = computed(() => {
  if (!cur.value) return '';
  const b = (cur.value.r + cur.value.s.slice(2)).slice(2).padEnd(128, '0').match(/../g).map((x) => parseInt(x, 16) / 255), N = 24, pts = [[10, 66]];
  for (let i = 0; i < N; i++) {
    const g = i / (N - 1), tall = i < 3 ? 1 : i > N - 4 ? 0.5 : 0.28 + b[i * 2] * 0.5, up = i % 2 === 0;
    pts.push([26 + g * 276 + (b[i * 2 + 1] - 0.5) * 34, 58 + (up ? -1 : 0.62) * tall * 46]);
  }
  pts.push([330, 70 - b[60] * 26]);
  let d = `M${pts[0]}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)], k = 0.23;
    d += `C${(p1[0] + (p2[0] - p0[0]) * k).toFixed(1)} ${(p1[1] + (p2[1] - p0[1]) * k).toFixed(1)} ${(p2[0] - (p3[0] - p1[0]) * k).toFixed(1)} ${(p2[1] - (p3[1] - p1[1]) * k).toFixed(1)} ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`;
  }
  return d;
});
onMounted(async () => {
  try {
    const { txs } = await api('/txs?limit=4');
    const full = await Promise.all(txs.map((t) => api(`/tx/${t.hash}`).catch(() => null)));
    list.value = full.filter((t) => t && t.r && t.s).map((t) => ({ hash: t.hash, r: t.r, s: t.s }));
  } catch {
    return;
  }
  if (list.value.length > 1 && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) timer = setInterval(() => { if (!document.hidden) at.value = (at.value + 1) % list.value.length; }, 9000);
});
onBeforeUnmount(() => clearInterval(timer));
</script>

<template>
  <figure v-if="cur" class="pen">
    <svg viewBox="0 0 340 112" aria-hidden="true"><path :key="cur.hash" :d="line" pathLength="1" /></svg>
    <figcaption>The signature of <a :href="explorerHref(`/tx/${cur.hash}`)">{{ short(cur.hash, 6, 4) }}</a> on {{ chainName() }}, drawn from its 64 bytes.</figcaption>
  </figure>
</template>

<style scoped>
.pen { margin: auto 0 0; padding-top: 20px; }
.pen svg { display: block; width: 100%; height: auto; }
.pen path { fill: none; stroke: #0c3f3a; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; stroke-dasharray: 1; animation: pen 3.6s cubic-bezier(.45, .1, .35, 1) both; }
.pen figcaption { padding-top: 10px; border-top: 1px solid var(--hair); font-size: 13px; line-height: 1.5; color: var(--t3); }
.pen a { color: var(--t1); border-bottom: 1px solid var(--link); }
@keyframes pen { from { stroke-dashoffset: 1; } to { stroke-dashoffset: 0; } }
@media (prefers-reduced-motion: reduce) { .pen path { animation: none; } }
</style>
