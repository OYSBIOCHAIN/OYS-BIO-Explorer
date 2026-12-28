<script setup>
// Price candles with volume underneath, drawn as SVG from /api/swap/candles. Hover (or touch) shows the candle's
// open, high, low, close and volume. Intervals without trades carry the last price as a flat line; a line through the
// closing prices joins them. The chart takes the size of its window.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { num } from '../lib/dex.js';

const props = defineProps({ candles: { type: Array, default: () => [] }, interval: { type: Number, default: 3600 }, unit: { type: String, default: '' } });
const box = ref(null);
const W = ref(800);
const H = ref(360);
const hover = ref(-1);
let ro;
onMounted(() => {
  ro = new ResizeObserver(([e]) => { W.value = Math.max(220, Math.floor(e.contentRect.width)); H.value = Math.max(240, Math.floor(e.contentRect.height)); });
  if (box.value) ro.observe(box.value);
});
onBeforeUnmount(() => ro && ro.disconnect());

const PAD = { l: 0, r: 76, t: 14, b: 28 };
const VOL_H = 58;
const geo = computed(() => {
  const c = props.candles;
  const w = W.value, h = H.value;
  const plotW = w - PAD.l - PAD.r;
  const priceH = h - PAD.t - PAD.b - VOL_H - 10;
  if (!c.length) return null;
  let lo = Math.min(...c.map((x) => x.l)), hi = Math.max(...c.map((x) => x.h));
  // a quiet market stays a quiet line: the scale never shows less than 1.2% of the price
  const mid = (hi + lo) / 2, least = mid * 0.012;
  if (hi - lo < least) { hi = mid + least / 2; lo = mid - least / 2; }
  const pad = (hi - lo) * 0.08;
  lo -= pad; hi += pad;
  const vmax = Math.max(...c.map((x) => x.v), 0) || 1;
  const step = plotW / c.length;
  const bw = Math.max(1, Math.min(14, step * 0.64));
  const y = (p) => PAD.t + (1 - (p - lo) / (hi - lo)) * priceH;
  const vy = (v) => h - PAD.b - (v / vmax) * VOL_H;
  const ticks = Array.from({ length: 5 }, (_, i) => lo + ((hi - lo) * (i + 0.5)) / 5);
  const every = Math.max(1, Math.ceil(c.length / Math.max(2, Math.floor(plotW / 90))));
  const line = c.map((k, i) => `${i ? 'L' : 'M'}${(PAD.l + step * (i + 0.5)).toFixed(1)} ${y(k.c).toFixed(1)}`).join('');
  const base = PAD.t + priceH + 8;
  const area = `${line}L${(PAD.l + step * (c.length - 0.5)).toFixed(1)} ${base}L${(PAD.l + step * 0.5).toFixed(1)} ${base}Z`;
  return { w, h, step, bw, y, vy, ticks, every, line, area };
});
const x = (i) => PAD.l + geo.value.step * (i + 0.5);
const timeLabel = (t) => {
  const d = new Date(t * 1000);
  return props.interval >= 86400 ? d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
};
const active = computed(() => (hover.value >= 0 ? props.candles[hover.value] : props.candles[props.candles.length - 1]) || null);
function onMove(e) {
  if (!geo.value) return;
  const r = box.value.getBoundingClientRect();
  const px = (e.touches ? e.touches[0].clientX : e.clientX) - r.left - PAD.l;
  hover.value = Math.max(0, Math.min(props.candles.length - 1, Math.floor(px / geo.value.step)));
}
</script>

<template>
<div class="pc">
    <div v-if="active" class="pc-ohlc mono" aria-live="off">
      <span>O <b>{{ num(active.o) }}</b></span><span>H <b>{{ num(active.h) }}</b></span><span>L <b>{{ num(active.l) }}</b></span><span>C <b :class="active.c >= active.o ? 'up' : 'down'">{{ num(active.c) }}</b></span><span>Vol <b>{{ num(active.v, 2) }}</b> {{ unit }}</span>
    </div>
    <div ref="box" class="pc-plot" @mousemove="onMove" @mouseleave="hover = -1" @touchmove.passive="onMove" @touchend="hover = -1">
    <svg v-if="geo" :width="geo.w" :height="geo.h" :viewBox="`0 0 ${geo.w} ${geo.h}`" role="img" aria-label="Price chart">
      <defs><linearGradient id="pc-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#a9e9c9" stop-opacity=".13" /><stop offset="1" stop-color="#a9e9c9" stop-opacity="0" /></linearGradient></defs>
      <g class="pc-grid">
        <line v-for="t in geo.ticks" :key="'g' + t" :x1="PAD.l" :x2="geo.w - PAD.r" :y1="geo.y(t)" :y2="geo.y(t)" />
      </g>
      <g class="pc-axis">
        <template v-for="t in geo.ticks" :key="'t' + t"><text v-if="Math.abs(geo.y(t) - geo.y(candles[candles.length - 1].c)) > 17" :x="geo.w - PAD.r + 12" :y="geo.y(t) + 4">{{ num(t) }}</text></template>
        <template v-for="(c, i) in candles" :key="'x' + c.t"><text v-if="i % geo.every === 0 && x(i) > 18 && x(i) < geo.w - PAD.r - 16" :x="x(i)" :y="geo.h - 8" text-anchor="middle">{{ timeLabel(c.t) }}</text></template>
      </g>
      <path :d="geo.area" fill="url(#pc-fill)" />
      <path class="pc-line" :d="geo.line" />
      <g>
        <rect v-for="(c, i) in candles" :key="'v' + c.t" class="pc-vol" :class="c.c >= c.o ? 'up' : 'down'" :x="x(i) - geo.bw / 2" :y="geo.vy(c.v)" :width="geo.bw" :height="Math.max(0, geo.h - PAD.b - geo.vy(c.v))" rx="1" />
      </g>
      <g>
        <g v-for="(c, i) in candles" :key="'c' + c.t" :class="['pc-c', c.c >= c.o ? 'up' : 'down', { flat: !c.n }]">
          <line :x1="x(i)" :x2="x(i)" :y1="geo.y(c.h)" :y2="geo.y(c.l)" />
          <rect :x="x(i) - geo.bw / 2" :y="geo.y(Math.max(c.o, c.c))" :width="geo.bw" :height="Math.max(1, Math.abs(geo.y(c.o) - geo.y(c.c)))" rx="1" />
        </g>
      </g>
      <g v-if="hover >= 0" class="pc-cross">
        <line :x1="x(hover)" :x2="x(hover)" :y1="PAD.t" :y2="geo.h - PAD.b" />
        <line :x1="PAD.l" :x2="geo.w - PAD.r" :y1="geo.y(candles[hover].c)" :y2="geo.y(candles[hover].c)" />
      </g>
      <g v-if="candles.length" class="pc-last">
        <rect :x="geo.w - PAD.r + 4" :y="geo.y(candles[candles.length - 1].c) - 11" width="72" height="22" rx="11" />
        <text :x="geo.w - PAD.r + 12" :y="geo.y(candles[candles.length - 1].c) + 4">{{ num(candles[candles.length - 1].c) }}</text>
      </g>
    </svg>
    <p v-else class="pc-empty">No trades in this pool yet. The chart starts with the first swap.</p>
    </div>
  </div>
</template>

<style scoped>
.pc { display: flex; flex-direction: column; flex: 1; width: 100%; min-width: 0; user-select: none; }
.pc-plot { position: relative; flex: 1; min-height: 360px; min-width: 0; }
.pc-plot svg { position: absolute; inset: 0; display: block; }
.pc-ohlc { display: flex; flex-wrap: wrap; gap: 4px 16px; padding: 0 0 12px; font-size: var(--fs-small); color: var(--t3); }
.pc-ohlc b { color: var(--t1); font-weight: 500; }
.pc-ohlc b.up { color: var(--ok); }
.pc-ohlc b.down { color: var(--bad); }
.pc-grid line { stroke: var(--hair); stroke-width: 1; }
.pc-axis text { fill: var(--t3); font: 500 12px var(--mono); }
.pc-line { fill: none; stroke: #a9e9c9; stroke-opacity: .55; stroke-width: 1.25; stroke-linejoin: round; }
.pc-c line { stroke-width: 1; }
.pc-c.up line, .pc-c.up rect { stroke: var(--ok); fill: var(--ok); }
.pc-c.down line, .pc-c.down rect { stroke: var(--bad); fill: var(--bad); }
.pc-c.flat { display: none; }
.pc-vol { opacity: .28; }
.pc-vol.up { fill: var(--ok); }
.pc-vol.down { fill: var(--bad); }
.pc-cross line { stroke: var(--t3); stroke-dasharray: 3 4; stroke-width: 1; }
.pc-last rect { fill: var(--t1); }
.pc-last text { fill: #072e2b; font: 600 12px var(--mono); }
.pc-empty { position: absolute; inset: 0; display: grid; place-items: center; margin: 0; padding: 20px; text-align: center; color: var(--t3); font-size: var(--fs-body); }
@media (max-width: 720px) { .pc-plot { min-height: 280px; } }
</style>
