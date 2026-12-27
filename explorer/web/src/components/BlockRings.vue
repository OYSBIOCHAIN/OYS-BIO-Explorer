<script setup>
// The chain under the search box of the explorer: the two rings of the logo, carried on. Every ring is a block, with its number under it.
// The rings are a film (six seconds, drawn once by following light paths: audit/rings-20261217), so no page has to calculate them. The film
// keeps the pace of the chain: it moves on by one ring with every block, waits when no block comes, and the numbers follow the rings.
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import film from '../assets/rings.mp4';
import picture from '../assets/rings.webp';
import { FILM, at } from '../lib/rings.js';
import { group } from '../lib/format.js';
import { onBlock } from '../lib/store.js';

const props = defineProps({ blocks: { type: Array, default: () => [] }, safe: { type: Number, default: null }, period: { type: Number, default: 3 } });
const host = ref(null), video = ref(null), row = ref(null);
const view = reactive({ scale: 0.75, left: 0, play: false, on: false });
const shown = ref([]); // { n } newest first
const HEAD = 3.6, KEEP = 11; // the place of a new block, and how many rings carry a number

const SAY = { next: 'being sealed', now: 'latest', old: 'sealed', final: 'final' };
const head = computed(() => (shown.value.length ? shown.value[0].n : null));
const labels = computed(() => [...(head.value != null ? [{ n: head.value + 1, kind: 'next' }] : []), ...shown.value.map((b, i) => ({ ...b, kind: i === 0 ? 'now' : props.safe != null && b.n <= props.safe ? 'final' : 'old' }))]);

let loops = 0, last = 0, moved = 0, base = null, arrived = 0, rate = 1, frame = 0, watcher = null, sizer = null, resting = true;
const now = () => performance.now() / 1000;
const place = (n) => base + n - moved; // where the ring of block n stands at the moment

let width = 0, drawn = null; // the width of the strip (kept by size(), so no frame reads the layout) and where the film stood at the last drawing
function draw() {
  if (!row.value || base == null) return;
  drawn = moved; const a = Math.max(0, view.left + 60), z = Math.min(width, view.left + FILM.w * view.scale - 60);
  for (const el of row.value.children) { // a number fades before the edge of the page cuts it; a style is written only when it changes
    const k = place(Number(el.dataset.n)), p = at(k), x = view.left + p.x * view.scale, seen = Math.min(1, Math.max(0, Math.min(x - 36 - a, z - 30 - x) / 46));
    const tr = `translate(${x.toFixed(1)}px, ${(p.y * view.scale).toFixed(1)}px) translate(-50%, 0)`, vis = seen === 0 || k < -5 || k > 8 ? 'hidden' : '', op = (seen * (el.classList.contains('next') ? 0.62 : 1)).toFixed(2);
    if (el._tr !== tr) { el._tr = tr; el.style.transform = tr; } if (el._vis !== vis) { el._vis = vis; el.style.visibility = vis; } if (el._op !== op) { el._op = op; el.style.opacity = op; }
  }
}
function steer() { // the film a little faster or slower, until the newest block is where it belongs
  const v = video.value; if (!v || base == null || head.value == null) return;
  const gone = (now() - arrived) / props.period, want = HEAD - Math.min(1, gone), off = place(head.value) - want;
  const natural = (v.duration || 6) / (FILM.perLoop * props.period); const r = Math.round(Math.min(2, Math.max(0, natural * ((gone < 1 ? 1 : 0) + 0.6 * off))) * 20) / 20;
  if (r < 0.1) { if (!v.paused) v.pause(); } else { if (r !== rate) v.playbackRate = r; if (v.paused && !resting) v.play().catch(() => {}); } rate = r;
}
function tick() {
  const v = video.value; if (!v) return; const t = v.currentTime;
  if (t < last - 1) loops += 1; last = t; moved = (loops + t / (v.duration || 6)) * FILM.perLoop; if (moved !== drawn) draw(); // a waiting film costs nothing
}
function loop() { tick(); frame = requestAnimationFrame(loop); }

function set(list) {
  shown.value = list.slice(0, KEEP).map((b) => ({ n: b.number }));
  if (!shown.value.length) return; const n = head.value;
  if (base == null || Math.abs(place(n) - HEAD) > 1.3) base = Math.round(moved + HEAD - (view.play ? 0 : 0.6)) - n;
  nextTick(draw);
}
function size() {
  const w = host.value ? host.value.clientWidth : 0; if (!w) return; width = w;
  view.scale = Math.min(430, Math.max(250, (w / FILM.w) * FILM.h)) / FILM.h; const f = FILM.w * view.scale, x = at(HEAD - 0.5).x * view.scale;
  view.left = f <= w ? (w - f) / 2 : Math.min(0, Math.max(w - f, w * (w < 700 ? 0.66 : 0.72) - x)); nextTick(draw);
}
function rest(yes) { resting = yes; const v = video.value; if (!v || !view.play) return; cancelAnimationFrame(frame); if (yes) v.pause(); else { v.play().catch(() => {}); loop(); } }

let timer = 0;
onMounted(() => {
  size(); sizer = new ResizeObserver(size); sizer.observe(host.value); arrived = now(); set(props.blocks);
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches || (navigator.connection && navigator.connection.saveData); setTimeout(() => { view.on = true; }, 60); if (still) return;
  const v = video.value; v.src = film; v.load();
  v.addEventListener('playing', () => { view.play = true; if (!timer) { timer = setInterval(steer, 250); } }, { once: true });
  watcher = new IntersectionObserver(([e]) => rest(!e.isIntersecting || document.hidden)); watcher.observe(host.value); document.addEventListener('visibilitychange', onSeen);
  resting = false; v.play().catch(() => {}); loop();
});
const onSeen = () => rest(document.hidden);
watch(() => props.blocks, (b) => set(b));
watch(labels, () => nextTick(draw));
const off = onBlock((b) => { if (!shown.value.length) return; arrived = now(); set([b, ...shown.value.filter((x) => x.n < b.number).map((x) => ({ number: x.n }))]); });
onBeforeUnmount(() => { off(); clearInterval(timer); cancelAnimationFrame(frame); if (watcher) watcher.disconnect(); if (sizer) sizer.disconnect(); document.removeEventListener('visibilitychange', onSeen); });
</script>

<template>
  <section ref="host" class="br" :class="{ on: view.on }" :style="{ height: `${Math.round(FILM.h * view.scale) + 44}px` }" aria-hidden="true" data-test="block-rings">
    <div class="br-f" :style="{ width: `${FILM.w * view.scale}px`, height: `${FILM.h * view.scale}px`, left: `${view.left}px` }">
      <img :src="picture" alt="" width="1920" height="480" decoding="async">
      <video ref="video" :class="{ on: view.play }" muted loop playsinline disablepictureinpicture preload="auto" tabindex="-1" />
    </div>
    <div ref="row" class="br-n">
      <RouterLink v-for="b in labels" :key="b.n" :data-n="b.n" :to="b.kind === 'next' ? '/blocks' : `/block/${b.n}`" :class="b.kind" tabindex="-1"><b>{{ b.kind === 'next' ? 'Next' : group(b.n) }}</b><small>{{ SAY[b.kind] }}</small></RouterLink>
    </div>
  </section>
</template>

<style scoped>
.br { position: relative; margin: 18px 0 14px; overflow: hidden; }
.br-f { position: absolute; top: 0; mix-blend-mode: screen; -webkit-mask-image: linear-gradient(90deg, transparent, #000 13%, #000 84%, transparent); mask-image: linear-gradient(90deg, transparent, #000 13%, #000 84%, transparent); pointer-events: none; opacity: 0; transition: opacity 1s ease; }
.on .br-f { opacity: 1; }
.br-f > * { position: absolute; inset: 0; display: block; width: 100%; height: 100%; }
.br-f video { visibility: hidden; }
.br-f video.on { visibility: visible; }
.br-n a { position: absolute; left: 0; top: 0; display: grid; gap: 1px; padding: 10px; text-align: center; white-space: nowrap; color: var(--t3); text-decoration: none; will-change: transform; transition: color .5s; }
.br-n b { font: 500 14px/1.3 var(--mono); letter-spacing: -.01em; font-variant-numeric: tabular-nums; }
.br-n small { font-size: 12.5px; line-height: 1.3; opacity: .86; }
.br-n a:hover, .br-n .now { color: var(--t1); }
.br-n .old { color: var(--t2); }
.br-n .now b::before { content: ""; display: inline-block; width: 7px; height: 7px; margin: 0 7px 1px 0; border-radius: 50%; background: var(--lime, #b9f055); }
@media (max-width: 700px) { .br { margin: 10px 0 6px; } .br-n .next { display: none; } .br-n a { padding: 6px; } .br-n b { font-size: 12.5px; } .br-n small { font-size: 11.5px; } }
@media (prefers-reduced-motion: reduce) { .br-f, .br-n a { transition: none; } }
</style>
