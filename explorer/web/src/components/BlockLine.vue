<script setup>
// The line of blocks under the search box: a path of stone plates, drawn with the eye and the light of the map on oys.bio. Every
// solid is a real block and moves one plate on when the next one is sealed. At the right the next block, still open, fills up in
// the time a block takes; then its two seals are pressed on, one on each side. The tiles on top are its transactions.
// The browser moves the blocks (CSS): there is no script between two blocks, and nothing is changed while nobody can see it.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { A, C, S, TONE, mix, onLeft, onRight, path, px, rounded, shades, solid } from '../lib/iso.js';
import { SAY, filled, fromList, label, seals, stateOf, tiles, travel, withBlocks } from '../lib/block-line.js';
import { api } from '../lib/api.js';
import { group } from '../lib/format.js';
import { isTestnet, onBlock } from '../lib/store.js';

const props = defineProps({ blocks: { type: Array, default: () => [] }, safe: { type: Number, default: null }, period: { type: Number, default: 3 } });

// the drawing: one unit of the floor is 100 here; the middle of a plate is 0, 0
const K = 100, STEP = [1.8, -3], BLOCK = 2.15, TALL = 1.15, SEAL = 0.33;
const [DX, DY] = px(STEP[0], 0, STEP[1], K); // from one plate to the next: right, and a little up
const VIEW = `0 0 ${DX.toFixed(2)} 100`;
const PLATE = { foot: solid({ w: 2.9, h: 0.5, y: -0.5, r: 0.32, k: K }), band: solid({ w: 2.9, h: 0.1, y: -0.28, r: 0.32, k: K }), top: solid({ w: 2.9, h: 0.18, y: -0.18, r: 0.32, k: K }) };
const shadow = (w, r, y, by) => path(rounded(w, w, r).map(([a, b]) => px(a + by, y, b + by, K)));
const BODY = { ...solid({ w: BLOCK, h: TALL, r: 0.3, k: K }), low: path(rounded(BLOCK, BLOCK, 0.3).map(([a, b]) => px(a, 0, b, K))), tray: path(rounded(1.72, 1.72, 0.16).map(([a, b]) => px(a, TALL, b, K))) };
const deep = solid({ w: BLOCK, h: TALL * 2, y: -TALL, r: 0.3, k: K }), RISE = `${(TALL * C * K).toFixed(1)}px`;
const FACE = [onLeft(0, TALL / 2, BLOCK / 2, K), onRight(BLOCK / 2, TALL / 2, 0, K)];
const TILE = solid({ w: 0.46, h: 0.17, r: 0.07, k: K });
const stack = (n) => tiles(n).map((t) => `translate(${px(t.c * 0.55, TALL + t.y * 0.2, t.r * 0.55, K).map((v) => v.toFixed(1)).join(' ')})`);
const PLACES = [-5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 6, 7, 8]; // back to front
const DIM = { '-5': 0.05, '-4': 0.12, '-3': 0.24, '-2': 0.45 };
const SKIN = Object.fromEntries([['now', TONE.lime], ['old', TONE.plate], ['final', TONE.old]].map(([k, c]) => [k, shades(c)]));
const [slab, tone] = [shades(TONE.top), shades('#0d3631')];
const band = shades(mix(TONE.foot, TONE.mint, 0.55)), foot = shades(TONE.foot);
// the floor: the same crossed lines as on the map, a third of a station apart
const TW = 2 * 1.5 * A * K, TH = TW * S;

// which blocks stand there
const host = ref(null), shown = ref([]), run = ref(0), going = ref(false), rest = ref(true), safe = ref(props.safe), fit = ref(1); // fit: the oldest block that stands wholly in the page
let line = [], wait = 0, moved = 0, asked = null, eye = null, sizer = null, seen = false;
const PACE = 1000; // one move at a time: what arrives during a move joins the next one
const head = computed(() => (shown.value.length ? shown.value[0].n : null));
const row = computed(() => (head.value == null ? [] : [{ n: head.value + 1, txs: null }, ...shown.value].map((b, i) => {
  const state = stateOf(b.n, head.value, safe.value);
  return { ...b, i: i - 1, state, skin: SKIN[state] || SKIN.now, seals: seals(b.n, isTestnet()), stack: state === 'next' ? [] : stack(b.txs), say: label(b, state, group) };
})));

function show() {
  clearTimeout(wait); wait = 0;
  if (rest.value && shown.value.length) return; // nobody looks: wake() shows it
  const from = head.value, to = line.length ? line[0].n : null;
  if (to == null) return;
  if (from !== to) { going.value = travel(from, to) === 'move'; if (going.value) moved = performance.now(); else run.value += 1; } // a line that is simply there has no entrance to wait for
  const at = document.activeElement, n = host.value && host.value.contains(at) ? Number(at.dataset.n) : null;
  shown.value = line; safe.value = props.safe;
  // the block with the focus has left the page: the oldest one still in it takes the focus
  if (n != null && to - n > fit.value) nextTick(() => host.value && host.value.querySelector(`a[data-n="${to - fit.value}"]`)?.focus({ preventScroll: true }));
  if (line.some((b) => b.txs == null) && asked !== to) { asked = to; api('/blocks?limit=12').then((r) => { line = filled(line, r.blocks); show(); }).catch(() => {}); }
}
const later = () => { if (!wait) wait = setTimeout(show, Math.max(60, moved + PACE - performance.now())); };
function wake() {
  const r = !seen || document.hidden;
  if (r === rest.value) return;
  rest.value = r;
  if (!r) show();
}
const off = onBlock((b) => { if (!line.length) return; line = withBlocks(line, [b]); if (!rest.value) later(); });
watch(() => props.blocks, (list) => { const l = fromList(list); if (l.length) { line = l; show(); } }, { immediate: true });
watch(() => props.safe, (n) => { if (!rest.value) safe.value = n; });
onMounted(() => {
  eye = new IntersectionObserver((e) => { seen = e[e.length - 1].isIntersecting; wake(); }, { rootMargin: '80px 0px' });
  sizer = new ResizeObserver(([e]) => { const w = e.contentRect.width, p = 96 + w * 0.051; fit.value = Math.max(0, Math.floor((Math.min(w / 2 + 600, w - 6) - 2.03 * p) / p)); }); // as in the styles below
  sizer.observe(host.value); eye.observe(host.value); document.addEventListener('visibilitychange', wake);
});
onBeforeUnmount(() => { off(); clearTimeout(wait); if (eye) eye.disconnect(); if (sizer) sizer.disconnect(); document.removeEventListener('visibilitychange', wake); });
</script>

<template>
  <section ref="host" class="bl" :class="{ rest }" aria-label="The newest blocks" data-test="block-line">
    <div class="bl-w">
    <svg class="bl-floor" aria-hidden="true"><defs><pattern id="bl-grid" :width="TW" :height="TH" patternUnits="userSpaceOnUse"><path :d="`M0 0L${TW} ${TH}M${TW} 0L0 ${TH}`" /></pattern></defs><rect width="100%" height="100%" fill="url(#bl-grid)" /></svg>
    <div class="bl-t">
      <svg class="bl-svg" :viewBox="VIEW" aria-hidden="true">
        <g v-for="i in PLACES" :key="i" :transform="`translate(${(-i * DX).toFixed(1)} ${(-i * DY).toFixed(1)})`" :opacity="DIM[i]">
          <path v-for="q in [0.34, 0.62]" :key="q" class="bl-dark" :d="shadow(2.9, 0.34, -0.5, q)" />
          <path :d="PLATE.foot.all" :fill="foot.right" class="e" /><path :d="PLATE.foot.left" :fill="foot.left" />
          <path :d="PLATE.band.all" :fill="band.right" /><path :d="PLATE.band.left" :fill="band.left" />
          <path :d="PLATE.top.all" :fill="slab.right" class="e" /><path :d="PLATE.top.left" :fill="slab.left" /><path :d="PLATE.top.top" :fill="slab.top" class="e" />
          <path class="bl-seat" :d="BODY.low" />
        </g>
      </svg>
      <ol :key="run" :class="{ go: going }">
        <li v-for="b in row" :key="b.n" :class="b.state" :style="{ '--i': b.i }">
          <component :is="b.state === 'next' ? 'span' : 'RouterLink'" class="bl-b" v-bind="b.state === 'next' ? {} : { to: `/block/${b.n}`, 'aria-label': b.say, ...(b.i > fit ? { tabindex: -1, 'aria-hidden': 'true' } : {}) }" :data-n="b.n">
            <svg class="bl-svg" :viewBox="VIEW" aria-hidden="true">
              <g v-if="b.i < 1" class="bl-open">
                <path :d="BODY.low" class="thin" /><path :d="BODY.all" class="glass" />
                <clipPath :id="`bl-${b.n}`"><path :d="BODY.all" /></clipPath>
                <g :clip-path="`url(#bl-${b.n})`"><g class="bl-level" :style="{ '--rise': RISE, animationDuration: `${Math.max(1, period - 0.6)}s` }"><path :d="deep.all" class="side" /><path :d="deep.left" class="side" /><path :d="BODY.top" class="lid" /></g></g>
                <path :d="BODY.all" class="rim" /><path :d="BODY.top" class="rim" />
                <g v-for="f in b.seals" :key="f" :transform="FACE[f - 1]"><circle :r="SEAL" class="socket" /></g>
              </g>
              <g class="bl-solid" :style="{ '--a': b.skin.top, '--b': b.skin.left, '--c': b.skin.right }">
                <path v-for="q in [0.1, 0.2]" :key="q" class="bl-dark" :d="shadow(BLOCK, 0.3, 0, q)" />
                <path :d="BODY.all" class="r e" /><path :d="BODY.left" class="l" /><path :d="BODY.top" class="t e" /><path :d="BODY.tray" class="tray" />
                <g v-for="f in b.seals" :key="f" :transform="FACE[f - 1]">
                  <g class="mk"><circle :r="SEAL" /><path v-if="f === 1" d="M.16-.2C.09-.09 0-.1-.05-.1S-.17-.07-.17 0S-.1.1-.05.1S.09.09.16.2" /><g v-else class="dots"><circle v-for="d in 7" :key="d" r=".052" :cx="d < 7 ? 0.17 * Math.cos(d * Math.PI / 3) : 0" :cy="d < 7 ? 0.17 * Math.sin(d * Math.PI / 3) : 0" /></g></g>
                </g>
                <g v-if="b.stack.length" class="bl-tiles"><g v-for="(t, j) in b.stack" :key="j" :transform="t"><path :d="TILE.all" :fill="tone.right" /><path :d="TILE.left" :fill="tone.left" /><path :d="TILE.top" :fill="tone.top" class="e" /></g></g>
              </g>
            </svg>
            <span class="bl-l"><b>{{ b.state === 'next' ? 'Next' : group(b.n) }}</b><small>{{ SAY[b.state] }}<template v-if="b.txs">, {{ group(b.txs) }} tx{{ b.txs === 1 ? '' : 's' }}</template></small></span>
          </component>
        </li>
      </ol>
    </div>
    </div>
    <ul class="bl-key" aria-label="What the marks mean">
      <li><svg viewBox="-.4 -.4 .8 .8" aria-hidden="true" class="mk"><circle :r="SEAL + 0.04" /><path d="M.16-.2C.09-.09 0-.1-.05-.1S-.17-.07-.17 0S-.1.1-.05.1S.09.09.16.2" /></svg><span>secp256k1<i> seal</i></span></li>
      <li><svg viewBox="-.4 -.4 .8 .8" aria-hidden="true" class="mk"><circle :r="SEAL + 0.04" /><g class="dots"><circle v-for="d in 7" :key="d" r=".052" :cx="d < 7 ? 0.17 * Math.cos(d * Math.PI / 3) : 0" :cy="d < 7 ? 0.17 * Math.sin(d * Math.PI / 3) : 0" /></g></svg><span>ML-DSA-44<i> seal</i></span></li>
      <li><svg viewBox="-36 -36 72 56" aria-hidden="true"><path :d="TILE.all" :fill="tone.right" class="e" /><path :d="TILE.left" :fill="tone.left" /><path :d="TILE.top" :fill="tone.top" class="e" /></svg>One transaction</li>
    </ul>
  </section>
</template>

<style scoped>
/* --p is the way from one block to the next, --k one unit of the floor; everything hangs on them, so no script moves them */
.bl { --p: calc(96px + 5.1vw); --k: calc(var(--p) / 3.394); --older: 6; position: relative; height: calc(76px + var(--k) * (3.81 + .451 * var(--older))); margin: 18px 0 14px; overflow: clip; }
.bl-w { position: absolute; inset: 0; -webkit-mask-image: linear-gradient(90deg, rgba(0, 0, 0, 0), rgba(0, 0, 0, .146) calc(max(70px, 8%) * .25), rgba(0, 0, 0, .5) calc(max(70px, 8%) * .5), rgba(0, 0, 0, .854) calc(max(70px, 8%) * .75), #000 max(70px, 8%)); mask-image: linear-gradient(90deg, rgba(0, 0, 0, 0), rgba(0, 0, 0, .146) calc(max(70px, 8%) * .25), rgba(0, 0, 0, .5) calc(max(70px, 8%) * .5), rgba(0, 0, 0, .854) calc(max(70px, 8%) * .75), #000 max(70px, 8%)); }
.bl-floor { position: absolute; inset: 0; width: 100%; height: 100%; -webkit-mask-image: radial-gradient(58% 60% at 60% 50%, rgba(0, 0, 0, 1) 10%, rgba(0, 0, 0, .962) 21.3%, rgba(0, 0, 0, .854) 32.5%, rgba(0, 0, 0, .691) 43.8%, rgba(0, 0, 0, .5) 55%, rgba(0, 0, 0, .309) 66.3%, rgba(0, 0, 0, .146) 77.5%, rgba(0, 0, 0, .038) 88.8%, rgba(0, 0, 0, 0) 100%); mask-image: radial-gradient(58% 60% at 60% 50%, rgba(0, 0, 0, 1) 10%, rgba(0, 0, 0, .962) 21.3%, rgba(0, 0, 0, .854) 32.5%, rgba(0, 0, 0, .691) 43.8%, rgba(0, 0, 0, .5) 55%, rgba(0, 0, 0, .309) 66.3%, rgba(0, 0, 0, .146) 77.5%, rgba(0, 0, 0, .038) 88.8%, rgba(0, 0, 0, 0) 100%); }
.bl-floor path { fill: none; stroke: #5d8579; stroke-opacity: .24; }
.bl-t { position: absolute; left: calc(min(50% + 600px, 100% - 6px) - 1.625 * var(--p)); top: calc(14px + 2.3 * var(--k)); width: var(--p); height: var(--p); }
.bl-svg { position: absolute; left: 0; top: 0; width: var(--p); overflow: visible; pointer-events: none; }
.bl-svg path { stroke-linejoin: round; }
.bl-svg .e { stroke: #7fa79a; stroke-width: 1px; vector-effect: non-scaling-stroke; }
.bl-dark { fill: #000; opacity: .2; }
.bl-seat { fill: #062420; opacity: .3; }

.bl ol, .bl-key { list-style: none; margin: 0; padding: 0; }
.bl ol li { position: absolute; left: 0; top: 0; width: var(--p); height: var(--p); pointer-events: none; transform: translate3d(calc(var(--i) * -100%), calc(var(--i) * 13.28%), 0); transition: transform .9s cubic-bezier(.45, 0, .15, 1); }
.bl-b { position: absolute; left: calc(var(--p) * -.47); top: calc(var(--k) * -1.95); width: calc(var(--p) * .94); height: calc(var(--k) * 3.46 + 52px); border-radius: 14px; color: var(--t2); text-decoration: none; animation: bl-in .4s ease both; }
.bl-b .bl-svg { left: calc(var(--p) * .47); top: calc(var(--k) * 1.95); transition: transform .25s var(--ease, ease); }
a.bl-b { pointer-events: auto; }
a.bl-b:hover .bl-svg { transform: translateY(-4px); }
.bl-l { position: absolute; left: -20px; right: -20px; bottom: 4px; display: grid; gap: 1px; text-align: center; white-space: nowrap; }
.bl-l b { font: 500 var(--fs-small)/var(--lh-small) var(--mono); letter-spacing: var(--ls-body); font-variant-numeric: tabular-nums; }
.bl-l small { font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t3); }
a.bl-b:hover, .now .bl-b { color: var(--t1); }
.now small { color: var(--t2); }
.next .bl-b { color: var(--t3); }
.go .next .bl-b { animation: bl-in .5s .55s ease both; }

/* the block */
.bl-solid { transition: opacity .45s ease .1s; }
.bl-solid .t { fill: var(--a); } .bl-solid .l { fill: var(--b); } .bl-solid .r { fill: var(--c); }
.bl-solid :is(.t, .l, .r) { transition: fill .8s ease; }
.tray { fill: none; stroke: #062420; stroke-opacity: .22; stroke-width: 1px; vector-effect: non-scaling-stroke; }
.next .bl-solid { opacity: 0; }
.mk > circle { fill: #062420; }
.mk > path { fill: none; stroke: #eef4e4; stroke-width: .06; stroke-linecap: round; }
.mk .dots { fill: #eef4e4; }
.bl-b .mk { opacity: 1; transition: opacity .25s ease .55s, transform .4s cubic-bezier(.3, 0, .2, 1) .55s; }
.bl-b g:nth-of-type(2) > .mk { transition-delay: .8s; }
.next .mk { opacity: 0; transform: scale(1.7); }
.go .now .bl-tiles { animation: bl-drop .45s .5s cubic-bezier(.2, .7, .2, 1) both; }
/* the block that is still open */
.bl-open { opacity: 0; transition: opacity .45s ease .2s; }
.next .bl-open { opacity: 1; }
.bl-open path { vector-effect: non-scaling-stroke; }
.glass { fill: #a9e8cb; fill-opacity: .05; }
.thin { fill: none; stroke: #a9e8cb; stroke-opacity: .3; }
.rim { fill: none; stroke: #a9e8cb; stroke-opacity: .7; }
.side { fill: #a9e8cb; fill-opacity: .13; }
.lid { fill: #a9e8cb; fill-opacity: .2; stroke: #a9e8cb; stroke-opacity: .55; }
.socket { fill: none; stroke: #a9e8cb; stroke-opacity: .6; stroke-width: 1px; stroke-dasharray: 2.5 2.5; vector-effect: non-scaling-stroke; }
.bl-level { animation: bl-rise 3s .6s linear both; }
@keyframes bl-rise { from { transform: translateY(var(--rise)); } }
@keyframes bl-in { from { opacity: 0; } }
@keyframes bl-drop { from { opacity: 0; transform: translateY(-34px); } }
.rest * { animation-play-state: paused !important; }

.bl-key { position: absolute; left: max(var(--g, 20px), calc(50% - 600px)); top: 12px; display: grid; gap: 7px; font-size: var(--fs-small); line-height: 20px; color: var(--t3); }
.bl-key li { display: flex; align-items: center; gap: 9px; }
.bl-key i { font-style: normal; }
.bl-key svg { flex: none; width: 20px; height: 20px; }
.bl-key .e { stroke: #a9e8cb; stroke-width: 1.2px; stroke-linejoin: round; vector-effect: non-scaling-stroke; }
.bl-key .mk > circle { fill: none; stroke: #7fa79a; stroke-width: .045; }

@media (max-width: 1239px) { .bl { --older: 5; } }
@media (max-width: 1000px) { .bl { --older: 4; } }
@media (max-width: 640px) {
  .bl-w { -webkit-mask-image: linear-gradient(90deg, rgba(0, 0, 0, 0), rgba(0, 0, 0, .146) calc(22px * .25), rgba(0, 0, 0, .5) calc(22px * .5), rgba(0, 0, 0, .854) calc(22px * .75), #000 22px); mask-image: linear-gradient(90deg, rgba(0, 0, 0, 0), rgba(0, 0, 0, .146) calc(22px * .25), rgba(0, 0, 0, .5) calc(22px * .5), rgba(0, 0, 0, .854) calc(22px * .75), #000 22px); }
  .bl { --older: 1.6; height: calc(118px + var(--k) * (3.81 + .451 * var(--older))); margin: 10px 0 6px; }
  .bl-l b { font-size: var(--fs-small); }
  .bl-l small { font-size: var(--fs-small); }
  .bl-key { left: 0; right: 0; top: auto; bottom: 8px; display: flex; justify-content: center; gap: 16px; font-size: var(--fs-small); }
  .bl-key li { gap: 7px; }
  .bl-key svg { width: 18px; height: 18px; }
  .bl-key i { display: none; }
}
@media (max-width: 370px) { .bl-key { flex-wrap: wrap; gap: 0 16px; } .bl-key li { white-space: nowrap; } }
@media (prefers-reduced-motion: reduce) {
  .bl *, .bl ol li { animation: none !important; transition: none !important; }
  .bl-level { transform: translateY(calc(var(--rise) * .45)); }
}
</style>
