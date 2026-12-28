<script setup>
// The price of a pair over a day, a week or a month, as one line. It is read from /api/swap/candles of the pools the route goes
// through: with one pool it is that pool's price, with more the pools' prices multiplied, before fees. Pointing at the line
// (or moving a finger along it) reads one moment.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { api } from '../lib/api.js';
import { dex, num, percent, symbolOf } from '../lib/dex.js';

const props = defineProps({ path: { type: Array, default: () => [] } });
const RANGES = [['Day', 900, 97, 'day'], ['Week', 3600, 169, 'week'], ['Month', 14400, 181, 'month']];
const range = ref(1);
const raw = ref(null);
const failed = ref(false);
const at = ref(-1);
const box = ref(null);
const W = ref(640), H = ref(280);
let ro, timer, seq = 0;

const hops = computed(() => props.path.slice(1).map((b, i) => {
  const a = props.path[i];
  return dex.info.pairs.find((p) => [p.token0, p.token1].includes(a) && [p.token0, p.token1].includes(b));
}));
// one pool keeps the way its market is quoted (base in quote); a longer route says what one of the token you get costs
const way = computed(() => {
  const p = props.path, one = hops.value.length === 1 && hops.value[0];
  return one ? [one.base, one.quote] : [p[p.length - 1], p[0]];
});
const key = computed(() => `${[...way.value].join()}|${hops.value.map((p) => (p ? p.address : '')).join()}|${range.value}`);
async function load() {
  const me = ++seq, list = hops.value, [, every, limit] = RANGES[range.value];
  if (!list.length || list.some((p) => !p)) return;
  try {
    const got = await Promise.all(list.map((p) => api(`/swap/candles?pair=${p.address}&interval=${every}&limit=${limit}`)));
    if (me !== seq) return;
    // walk from the token being priced to the token it is priced in
    const steps = way.value[0] === props.path[0] ? props.path : [...props.path].reverse();
    const series = steps.slice(1).map((next, i) => {
      const k = list.findIndex((p) => [p.token0, p.token1].includes(next) && [p.token0, p.token1].includes(steps[i]));
      return new Map(got[k].candles.map((c) => [c.t, list[k].base === steps[i] ? c.c : 1 / c.c]));
    });
    raw.value = [...series[0].keys()].filter((t) => series.every((m) => m.get(t) > 0)).map((t) => ({ t, v: series.reduce((v, m) => v * m.get(t), 1) }));
    failed.value = false;
  } catch {
    if (me === seq) failed.value = true;
  }
}
watch(key, () => { raw.value = null; at.value = -1; load(); });
onMounted(() => {
  load();
  timer = setInterval(() => { if (!document.hidden) load(); }, 60000);
  ro = new ResizeObserver(([e]) => { W.value = Math.max(220, Math.floor(e.contentRect.width)); H.value = Math.max(190, Math.floor(e.contentRect.height)); });
  if (box.value) ro.observe(box.value);
});
onBeforeUnmount(() => { clearInterval(timer); if (ro) ro.disconnect(); seq = -1; });

// the line ends at the price the pools hold right now, the same one the ticket and the markets use
const live = computed(() => {
  if (!hops.value.length || hops.value.some((p) => !p || !(p.price > 0))) return 0;
  const steps = way.value[0] === props.path[0] ? props.path : [...props.path].reverse();
  return steps.slice(1).reduce((v, next, i) => { const p = hops.value.find((x) => [x.token0, x.token1].includes(next) && [x.token0, x.token1].includes(steps[i])); return v * (p.base === steps[i] ? p.price : 1 / p.price); }, 1);
});
const pts = computed(() => (raw.value && raw.value.length && live.value ? [...raw.value, { t: Math.floor(dex.readAt / 1000), v: live.value }] : raw.value || []));
const now = computed(() => pts.value[pts.value.length - 1] || null);
const picked = computed(() => (at.value >= 0 && pts.value[at.value]) || null);
const change = computed(() => (pts.value.length > 1 ? now.value.v / pts.value[0].v - 1 : null));
const PAD = { l: 2, r: 74, t: 16, b: 30 };
const geo = computed(() => {
  const p = pts.value;
  if (p.length < 3) return null;
  let lo = Math.min(...p.map((x) => x.v)), hi = Math.max(...p.map((x) => x.v));
  // a quiet market stays a quiet line: the scale never shows less than 1.2% of the price
  const mid = (hi + lo) / 2, least = mid * 0.012;
  if (hi - lo < least) { hi = mid + least / 2; lo = mid - least / 2; }
  const w = W.value - PAD.l - PAD.r, h = H.value - PAD.t - PAD.b, room = (hi - lo) * 0.12;
  lo -= room; hi += room;
  const x = (i) => PAD.l + (i / (p.length - 1)) * w, y = (v) => PAD.t + (1 - (v - lo) / (hi - lo)) * h;
  const line = p.map((k, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(k.v).toFixed(1)}`).join('');
  const ticks = [0.12, 0.5, 0.88].map((q) => lo + (hi - lo) * q);
  const n = W.value < 460 ? 3 : 5;
  const days = Array.from({ length: n }, (_, i) => Math.round(((i + 0.5) / n) * (p.length - 1)));
  return { x, y, line, area: `${line}L${x(p.length - 1).toFixed(1)} ${PAD.t + h}L${PAD.l} ${PAD.t + h}Z`, ticks, days, foot: PAD.t + h };
});
const day = (t) => { const d = new Date(t * 1000); return range.value === 0 ? d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }); };
const moment = (t) => new Date(t * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
function move(e) {
  if (!geo.value) return;
  const r = box.value.getBoundingClientRect(), x = (e.touches ? e.touches[0].clientX : e.clientX) - r.left;
  at.value = Math.max(0, Math.min(pts.value.length - 1, Math.round(((x - PAD.l) / (W.value - PAD.l - PAD.r)) * (pts.value.length - 1))));
}
const through = computed(() => props.path.slice(1, -1).map((a) => symbolOf(a)));
const [B, Q] = [computed(() => symbolOf(way.value[0])), computed(() => symbolOf(way.value[1]))];
</script>

<template>
  <div class="pl" data-test="pair-line">
    <div class="pl-h">
      <div class="pl-v">
        <span>1 {{ B }}</span>
        <p><b>{{ picked ? num(picked.v) : live ? num(live) : '—' }}</b> <i>{{ Q }}</i></p>
        <small v-if="picked">{{ moment(picked.t) }}</small>
        <small v-else-if="change != null"><em :class="change > 0.00005 ? 'up' : change < -0.00005 ? 'down' : ''">{{ Math.abs(change) < 0.00005 ? 'No change' : (change > 0 ? '+' : '') + percent(change) }}</em> in the past {{ RANGES[range][3] }}<template v-if="through.length">, through {{ through.join(' and ') }}</template></small>
        <small v-else>&nbsp;</small>
      </div>
      <div class="pl-r" role="group" aria-label="Time shown"><button v-for="(r, i) in RANGES" :key="r[0]" type="button" :aria-pressed="range === i" :class="{ on: range === i }" @click="range = i">{{ r[0] }}</button></div>
    </div>
    <div ref="box" class="pl-p" @mousemove="move" @mouseleave="at = -1" @touchstart.passive="move" @touchmove.passive="move" @touchend="at = -1">
      <svg v-if="geo" :width="W" :height="H" role="img" :aria-label="`Price of ${B} in ${Q}, the past ${RANGES[range][3]}: from ${num(pts[0].v)} to ${num(now.v)}`">
        <defs><linearGradient id="pl-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#a9e9c9" stop-opacity=".16" /><stop offset="1" stop-color="#a9e9c9" stop-opacity="0" /></linearGradient></defs>
        <g v-for="t in geo.ticks" :key="t"><line class="g" :x1="PAD.l" :x2="W - PAD.r" :y1="geo.y(t)" :y2="geo.y(t)" /><text v-if="Math.abs(geo.y(t) - geo.y(now.v)) > 18" :x="W - PAD.r + 12" :y="geo.y(t) + 4">{{ num(t) }}</text></g>
        <text v-for="i in geo.days" :key="'d' + i" :x="geo.x(i)" :y="H - 8" text-anchor="middle">{{ day(pts[i].t) }}</text>
        <path :d="geo.area" fill="url(#pl-fill)" /><path class="l" :d="geo.line" />
        <text class="n" :x="W - PAD.r + 12" :y="geo.y(now.v) + 4">{{ num(now.v) }}</text>
        <template v-if="picked"><line class="c" :x1="geo.x(at)" :x2="geo.x(at)" :y1="PAD.t - 6" :y2="geo.foot" /><circle class="p" :cx="geo.x(at)" :cy="geo.y(picked.v)" r="5" /></template>
        <circle v-else class="p" :cx="geo.x(pts.length - 1)" :cy="geo.y(now.v)" r="4.5" />
      </svg>
      <p v-else-if="raw || failed" class="pl-none">{{ failed ? 'The price history could not be read. The swap itself does not need it.' : 'No price history yet. The line starts with the first swap.' }}</p>
      <div v-else class="pl-wait" aria-hidden="true"></div>
    </div>
  </div>
</template>

<style scoped>
.pl { flex: 1; display: flex; flex-direction: column; min-width: 0; padding: 22px 24px 14px; }
.pl-h { display: flex; align-items: flex-start; justify-content: space-between; gap: 14px 20px; flex-wrap: wrap; }
.pl-v > span { font-size: var(--fs-small); color: var(--t3); }
.pl-v p { margin: 2px 0 0; white-space: nowrap; }
.pl-v b { font: 500 var(--fs-h2)/var(--lh-h2) var(--display); letter-spacing: var(--ls-h2); font-variant-numeric: tabular-nums; }
.pl-v i { font: 500 var(--fs-mono) var(--mono); color: var(--t3); }
.pl-v small { display: block; min-height: 20px; margin-top: 6px; font-size: var(--fs-small); line-height: 20px; color: var(--t3); }
.pl-v em { font-style: normal; font-weight: 500; color: var(--t2); } .pl-v em.up { color: var(--ok); } .pl-v em.down { color: var(--bad); }
.pl-r { display: flex; gap: 2px; padding: 3px; border-radius: 999px; background: var(--fill); }
.pl-r button { height: 36px; padding: 0 15px; border: 0; border-radius: 999px; background: none; color: var(--t2); font: 500 var(--fs-small) var(--font); cursor: pointer; transition: color .2s, background-color .2s; }
.pl-r button:hover { color: var(--t1); } .pl-r button.on { background: rgba(232, 246, 236, .14); color: var(--t1); }
.pl-p { position: relative; flex: 1; min-height: 230px; margin-top: 10px; user-select: none; touch-action: pan-y; }
.pl-p svg { position: absolute; inset: 0; display: block; }
text { fill: var(--t3); font: 500 12px var(--mono); } text.n { fill: var(--t1); font-weight: 600; }
.g { stroke: var(--hair); } .c { stroke: rgba(232, 246, 236, .4); }
.l { fill: none; stroke: #a9e9c9; stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; }
.p { fill: #f3f7ee; stroke: #0a2925; stroke-width: 2; }
.pl-none { position: absolute; inset: 0; display: grid; place-items: center; margin: 0; padding: 20px; text-align: center; font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t3); text-wrap: balance; }
.pl-wait { position: absolute; inset: 40% 74px auto 0; height: 2px; border-radius: 2px; background: var(--fill-2); }
@media (max-width: 720px) {
  .pl { padding: 18px 18px 12px; } .pl-v b { font-size: var(--fs-h2); } .pl-r { width: 100%; } .pl-r button { flex: 1; height: 44px; }
}
</style>
