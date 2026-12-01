<script setup>
// Price candles with volume underneath, drawn as SVG from /api/swap/candles. Hover (or touch) shows the candle's
// open, high, low, close and volume. Intervals without trades carry the last price as a flat line.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { num } from '../lib/dex.js';

const props = defineProps({ candles: { type: Array, default: () => [] }, interval: { type: Number, default: 3600 }, unit: { type: String, default: '' }, height: { type: Number, default: 340 } });
const box = ref(null);
const W = ref(800);
const hover = ref(-1);
let ro;
onMounted(() => {
  ro = new ResizeObserver(([e]) => { W.value = Math.max(280, Math.floor(e.contentRect.width)); });
  if (box.value) ro.observe(box.value);
});
onBeforeUnmount(() => ro && ro.disconnect());

const PAD = { l: 8, r: 72, t: 14, b: 26 };
const VOL_H = 56;
const geo = computed(() => {
  const c = props.candles;
  const w = W.value, h = props.height;
  const plotW = w - PAD.l - PAD.r;
  const priceH = h - PAD.t - PAD.b - VOL_H - 10;
  if (!c.length) return null;
  let lo = Math.min(...c.map((x) => x.l)), hi = Math.max(...c.map((x) => x.h));
  if (hi === lo) { hi *= 1.01; lo *= 0.99; }
  const pad = (hi - lo) * 0.08;
  lo -= pad; hi += pad;
  const vmax = Math.max(...c.map((x) => x.v), 0) || 1;
  const step = plotW / c.length;
  const bw = Math.max(1, Math.min(14, step * 0.64));
  const y = (p) => PAD.t + (1 - (p - lo) / (hi - lo)) * priceH;
  const vy = (v) => h - PAD.b - (v / vmax) * VOL_H;
  const ticks = Array.from({ length: 5 }, (_, i) => lo + ((hi - lo) * (i + 0.5)) / 5);
  const every = Math.max(1, Math.ceil(c.length / Math.max(2, Math.floor(plotW / 90))));
  return { w, h, step, bw, y, vy, ticks, every, priceBottom: PAD.t + priceH };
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
  <div ref="box" class="pc" @mousemove="onMove" @mouseleave="hover = -1" @touchmove.passive="onMove" @touchend="hover = -1">
    <div v-if="active" class="pc-ohlc mono" aria-live="off">
      <span>O <b>{{ num(active.o) }}</b></span><span>H <b>{{ num(active.h) }}</b></span><span>L <b>{{ num(active.l) }}</b></span><span>C <b :class="active.c >= active.o ? 'up' : 'down'">{{ num(active.c) }}</b></span><span>Vol <b>{{ num(active.v, 2) }}</b> {{ unit }}</span>
    </div>
    <svg v-if="geo" :width="geo.w" :height="geo.h" :viewBox="`0 0 ${geo.w} ${geo.h}`" role="img" aria-label="Price chart">
      <g class="pc-grid">
        <line v-for="t in geo.ticks" :key="'g' + t" :x1="PAD.l" :x2="geo.w - PAD.r" :y1="geo.y(t)" :y2="geo.y(t)" />
      </g>
      <g class="pc-axis">
        <text v-for="t in geo.ticks" :key="'t' + t" :x="geo.w - PAD.r + 8" :y="geo.y(t) + 4">{{ num(t) }}</text>
        <template v-for="(c, i) in candles" :key="'x' + c.t"><text v-if="i % geo.every === 0" :x="x(i)" :y="geo.h - 8" text-anchor="middle">{{ timeLabel(c.t) }}</text></template>
      </g>
      <g>
        <rect v-for="(c, i) in candles" :key="'v' + c.t" class="pc-vol" :class="c.c >= c.o ? 'up' : 'down'" :x="x(i) - geo.bw / 2" :y="geo.vy(c.v)" :width="geo.bw" :height="Math.max(0, geo.h - PAD.b - geo.vy(c.v))" />
      </g>
      <g>
        <g v-for="(c, i) in candles" :key="'c' + c.t" :class="['pc-c', c.c >= c.o ? 'up' : 'down', { flat: !c.n }]">
          <line :x1="x(i)" :x2="x(i)" :y1="geo.y(c.h)" :y2="geo.y(c.l)" />
          <rect :x="x(i) - geo.bw / 2" :y="geo.y(Math.max(c.o, c.c))" :width="geo.bw" :height="Math.max(1, Math.abs(geo.y(c.o) - geo.y(c.c)))" />
        </g>
      </g>
      <g v-if="hover >= 0" class="pc-cross">
        <line :x1="x(hover)" :x2="x(hover)" :y1="PAD.t" :y2="geo.h - PAD.b" />
        <line :x1="PAD.l" :x2="geo.w - PAD.r" :y1="geo.y(candles[hover].c)" :y2="geo.y(candles[hover].c)" />
      </g>
      <g v-if="candles.length" class="pc-last">
        <rect :x="geo.w - PAD.r + 2" :y="geo.y(candles[candles.length - 1].c) - 10" width="68" height="20" rx="4" />
        <text :x="geo.w - PAD.r + 8" :y="geo.y(candles[candles.length - 1].c) + 4">{{ num(candles[candles.length - 1].c) }}</text>
      </g>
    </svg>
    <p v-else class="pc-empty">No trades in this pool yet. The chart starts with the first swap.</p>
  </div>
</template>

<style scoped>
.pc { position: relative; width: 100%; min-width: 0; user-select: none; }
.pc svg { display: block; }
.pc-ohlc { display: flex; flex-wrap: wrap; gap: 4px 14px; padding: 0 2px 8px; font-size: 11.5px; color: var(--text-3); }
.pc-ohlc b { color: var(--text); font-weight: 500; }
.pc-ohlc b.up { color: var(--ok); }
.pc-ohlc b.down { color: var(--bad); }
.pc-grid line { stroke: var(--border); stroke-width: 1; }
.pc-axis text { fill: var(--text-3); font: 500 10.5px var(--mono); }
.pc-c line { stroke-width: 1; }
.pc-c.up line, .pc-c.up rect { stroke: var(--ok); fill: var(--ok); }
.pc-c.down line, .pc-c.down rect { stroke: var(--bad); fill: var(--bad); }
.pc-c.flat line, .pc-c.flat rect { stroke: var(--text-3); fill: var(--text-3); opacity: .55; }
.pc-vol { opacity: .22; }
.pc-vol.up { fill: var(--ok); }
.pc-vol.down { fill: var(--bad); }
.pc-cross line { stroke: var(--text-3); stroke-dasharray: 3 3; stroke-width: 1; }
.pc-last rect { fill: var(--text); }
.pc-last text { fill: var(--surface); font: 600 10.5px var(--mono); }
.pc-empty { margin: 0; padding: 80px 12px; text-align: center; color: var(--text-3); font-size: 14px; }
</style>
