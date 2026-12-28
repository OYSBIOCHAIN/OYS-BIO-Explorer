<script setup>
// A transfer, drawn as what it is: two stations and one bridge. The coin stands where the transfer is: on the first station
// before it is sent, on the way while it runs, on the other station when it has arrived. Each lane is one route that answered
// and the lit one is the route chosen; a roof stands for the private bridge, a barrier for a way that is not open.
import { computed, onMounted, ref } from 'vue';
import { px, path, solid, shades, mix, onLeft, onTop, hull, INK } from '../lib/iso.js';

const props = defineProps({
  from: { type: String, default: '' }, to: { type: String, default: '' },
  fromOys: Boolean, toOys: Boolean,
  state: { type: String, default: 'idle' }, // idle | run | done | shut
  lanes: { type: Number, default: 1 }, lit: { type: Number, default: -1 }, covered: Boolean,
});
const still = ref(true);
onMounted(() => { still.value = matchMedia('(prefers-reduced-motion: reduce)').matches; });

const K = 26, T = 0.62, E = 3.1, W = 1.12, RISE = 1.62, N = 24, R = 0.68;
const P = (x, y, z) => px(x, y, z, K);
const deck = (x) => (Math.abs(x) >= E ? T : T + 0.1 + RISE * Math.cos((x / E) * (Math.PI / 2)));
const xs = Array.from({ length: N + 1 }, (_, i) => -E + (i * 2 * E) / N), back = [...xs].reverse();
const C = { ivory: '#e9f0df', sand: '#d9c08f', mint: '#8fd0b4', deep: '#12413a', foot: '#0a2c28', roof: '#1f6a60', lime: '#b9f055' };

// the light comes from the upper left: a piece of the deck that climbs towards it is brighter
function tone(c, x) {
  const s = (deck(x + 0.05) - deck(x - 0.05)) / 0.1, l = Math.hypot(1, s), side = s > 0 ? 0.84 : 0.65;
  return mix(INK, c, side + (1 - side) / l);
}
const strip = (z0, z1, up, color) => xs.slice(1).map((x, i) => ({ d: path([P(xs[i], deck(xs[i]) + up, z0), P(x, deck(x) + up, z0), P(x, deck(x) + up, z1), P(xs[i], deck(xs[i]) + up, z1)]), fill: tone(color, (x + xs[i]) / 2) }));
const side = (z, lo, hi) => path([...xs.map((x) => P(x, deck(x) + lo, z)), ...back.map((x) => P(x, deck(x) + hi, z))]);
const under = Array.from({ length: 25 }, (_, i) => { const a = Math.PI * (1 - i / 24); return [2.35 * Math.cos(a), T + 1.2 * Math.sin(a)]; });
const arch = {
  inner: path([...under.map(([x, y]) => P(x, y, W)), ...[...under].reverse().map(([x, y]) => P(x, y, -W))]),
  front: path([P(-E, T, W), ...under.map(([x, y]) => P(x, y, W)), P(E, T, W), ...back.map((x) => P(x, deck(x), W))]),
  end: path([P(E, T, W), P(E, T, -W), P(E, deck(E - 0.001), -W), P(E, deck(E - 0.001), W)]),
  top: strip(-W, W, 0, C.ivory),
};
const RAIL = 0.26, TH = 0.16;
const rail = (z) => ({ front: side(z + TH, 0, RAIL), top: strip(z, z + TH, RAIL, C.sand) });
const rails = [rail(-W), rail(W - TH)];
const ROOF = 1.72;
const roof = { front: side(W, 0, ROOF), top: strip(-W, W, ROOF, C.roof), end: path([P(E, T, W), P(E, T, -W), P(E, T + ROOF, -W), P(E, T + ROOF, W)]), hole: path([P(E, T + 0.1, W - 0.3), P(E, T + 0.1, -W + 0.3), P(E, T + ROOF - 0.42, -W + 0.3), P(E, T + ROOF - 0.42, W - 0.3)]) };
const shadow = path(hull([[-E, W], [E, W], [E, -W], [-E, -W]].map(([x, z]) => P(x + 0.5, 0, z + 0.7))));

const lane = (z) => path([[-4.9, T], ...xs.map((x) => [x, deck(x)]), [4.9, T]].map(([x, y]) => P(x, y + 0.02, z)), false);
const ways = computed(() => { const n = Math.min(4, Math.max(1, props.lanes)); return Array.from({ length: n }, (_, i) => ({ d: lane(n === 1 ? 0 : -0.66 + (i * 1.32) / (n - 1)), on: i === props.lit })); });

const box = (x, z, w, h, color, d = w) => ({ s: solid({ x, y: T, z, w, d, h, r: 0.2, k: K }), c: shades(color), top: [x, T + h, z] });
const slab = (x) => [solid({ x, z: 0, w: 3.7, d: 4.7, h: 0.3, r: 0.55, k: K }), solid({ x, y: 0.3, z: 0, w: 3.7, d: 4.7, h: 0.09, r: 0.55, k: K }), solid({ x, y: 0.39, z: 0, w: 3.7, d: 4.7, h: T - 0.39, r: 0.55, k: K })];
const station = (x, oys, far) => ({ slab: slab(x), oys, blocks: oys ? [box(x + 0.35, -1.42, 1.35, 1.5, C.ivory)] : far ? [box(x + 0.75, -1.5, 1, 1.75, C.mint), box(x - 0.6, -1.55, 0.95, 0.85, C.mint)] : [box(x - 0.75, -1.5, 0.95, 0.85, C.mint), box(x + 0.55, -1.5, 1.05, 1.75, C.mint)] });
const stations = computed(() => [station(-3.95, props.fromOys, false), station(3.95, props.toOys, true)]);

// the coin rolls: its face looks to the left
const coin = (() => {
  const ring = (z) => Array.from({ length: 48 }, (_, i) => { const a = (i / 48) * 2 * Math.PI; return P(R * Math.cos(a), R * Math.sin(a), z); });
  return { edge: path(hull([...ring(-0.11), ...ring(0.11)])), face: path(ring(0.11)), m: onLeft(0, 0, 0.11, K) };
})();
const stops = [[-4.75, T], ...xs.map((x) => [x, deck(x)]), [4.75, T]].map(([x, y]) => P(x, y + R, 0.25));
const road = path(stops, false);
const at = computed(() => { const p = props.state === 'done' ? stops[stops.length - 1] : props.state === 'run' && !props.covered ? stops[Math.round(stops.length / 2) - 1] : stops[0]; return `translate(${p[0].toFixed(1)} ${p[1].toFixed(1)})`; });
const moving = computed(() => props.state === 'run' && !still.value);
const post = solid({ x: 3.5, y: T, z: 1.75, w: 0.3, h: 1.25, r: 0.13, k: K }), bar = solid({ x: 3.5, y: T + 0.92, z: 0.05, w: 0.2, d: 3.5, h: 0.26, r: 0.06, k: K });
const marks = [-1.2, -0.45, 0.3, 1.05].map((z) => path([P(3.6, T + 0.92, z + 0.3), P(3.6, T + 0.92, z + 0.05), P(3.6, T + 1.18, z - 0.13), P(3.6, T + 1.18, z + 0.12)]));
const words = computed(() => (props.state === 'shut' ? `The bridge from ${props.from} to ${props.to} is not open` : props.state === 'done' ? `Arrived on ${props.to}` : props.state === 'run' ? `On the way from ${props.from} to ${props.to}` : `A bridge from ${props.from} to ${props.to}`));
</script>

<template>
  <figure class="bs" :class="[state, { covered }]">
    <svg viewBox="-172 -118 344 218" role="img" :aria-label="from && to ? words : 'A bridge between two chains'">
      <path :d="shadow" fill="#01100e" opacity=".34" />
      <g v-for="(t, i) in stations" :key="i" stroke-linejoin="round">
        <template v-for="(s, k) in t.slab" :key="k"><path :d="s.all" :fill="k === 1 ? '#7fc4aa' : '#0a2c28'" stroke="#5d8579" stroke-opacity=".5" stroke-width=".8" /><path :d="s.left" :fill="k === 1 ? '#a9e8cb' : '#0d3530'" /></template>
        <path :d="t.slab[2].top" fill="#12413a" stroke="#5d8579" stroke-opacity=".6" stroke-width=".8" />
        <g v-for="(b, k) in t.blocks" :key="`b${k}`"><path :d="b.s.all" :fill="b.c.right" stroke="#06231f" stroke-width=".8" /><path :d="b.s.left" :fill="b.c.left" /><path :d="b.s.top" :fill="b.c.top" /><rect v-if="t.oys" :transform="onTop(...b.top, K)" x="-.24" y="-.24" width=".48" height=".48" fill="#062420" /></g>
      </g>
      <path :d="arch.inner" fill="#3d5a50" /><path :d="arch.end" fill="#a9b7a8" /><path :d="arch.front" :fill="shades(C.ivory).left" stroke="#06231f" stroke-width=".8" stroke-linejoin="round" />
      <path v-for="(q, i) in arch.top" :key="`t${i}`" :d="q.d" :fill="q.fill" :stroke="q.fill" stroke-width=".6" />
      <path :d="rails[0].front" :fill="shades(C.sand).left" /><path v-for="(q, i) in rails[0].top" :key="`r${i}`" :d="q.d" :fill="q.fill" :stroke="q.fill" stroke-width=".5" />
      <path v-for="(w, i) in ways" :key="`w${i}`" class="way" :class="{ on: w.on }" :d="w.d" />
      <g v-if="covered" stroke-linejoin="round">
        <path :d="roof.end" fill="#0f3d37" /><path :d="roof.hole" fill="#041a17" /><path :d="roof.front" :fill="shades(C.roof).left" stroke="#06231f" stroke-width=".8" />
        <path v-for="(q, i) in roof.top" :key="`o${i}`" :d="q.d" :fill="q.fill" :stroke="q.fill" stroke-width=".6" />
      </g>
      <g v-if="state !== 'shut'" class="coin" :transform="moving ? undefined : at">
        <path :d="coin.edge" fill="#7fae34" stroke="#06231f" stroke-width=".8" /><path :d="coin.face" fill="#b9f055" />
        <g :transform="coin.m"><circle :r="R * 0.76" fill="none" stroke="#6d9427" stroke-width=".045" /><path d="M0 -.34L.2 0 0 .34-.2 0Z" fill="#2c4a1c" /></g>
        <template v-if="moving"><animateMotion :path="road" dur="4.2s" repeatCount="indefinite" calcMode="linear" /><animate attributeName="opacity" :values="covered ? '0;1;1;0;0;1;1;0' : '0;1;1;0'" :keyTimes="covered ? '0;.06;.14;.2;.82;.88;.95;1' : '0;.07;.93;1'" dur="4.2s" repeatCount="indefinite" /></template>
      </g>
      <template v-if="!covered"><path :d="rails[1].front" :fill="shades(C.sand).left" stroke="#06231f" stroke-width=".6" /><path v-for="(q, i) in rails[1].top" :key="`s${i}`" :d="q.d" :fill="q.fill" :stroke="q.fill" stroke-width=".5" /></template>
      <g v-if="state === 'shut'" stroke="#06231f" stroke-width=".7" stroke-linejoin="round"><path :d="post.all" fill="#0c2f2a" stroke="#5d8579" /><path :d="bar.all" fill="#aab8a7" /><path :d="bar.left" fill="#c9d4c4" /><path :d="bar.top" fill="#eef4e4" /><path v-for="m in marks" :key="m" :d="m" fill="#062420" stroke="none" /></g>
    </svg>
    <figcaption aria-hidden="true"><span class="a"><small>From</small><b>{{ from || '…' }}</b></span><span class="b"><small>To</small><b>{{ to || '…' }}</b></span></figcaption>
  </figure>
</template>

<style scoped>
.bs { position: relative; margin: 0; width: 100%; height: 100%; display: grid; place-items: center; }
/* in a box of a known size the drawing takes all the room there is; the names stay in the corners */
.bs svg { display: block; width: min(112cqw, 158cqh); height: auto; }
.way { fill: none; stroke: #2b7a6d; stroke-opacity: .55; stroke-width: 1.7; stroke-linecap: round; stroke-dasharray: 5 6; }
.way.on { stroke: #0c5f5a; stroke-opacity: 1; stroke-width: 2.6; }
.idle .way, .run .way { animation: bs-go 1.1s linear infinite; }
@keyframes bs-go { to { stroke-dashoffset: -11; } }
.bs span { position: absolute; display: grid; gap: 1px; max-width: 46%; }
.bs .a { left: 0; bottom: 4px; } .bs .b { right: 0; top: 4px; text-align: right; }
.bs small { font-size: 13px; color: var(--t3); }
.bs b { font: 500 23px/1.15 var(--display); letter-spacing: -.03em; color: var(--t1); text-wrap: balance; }
@media (max-width: 720px) { .bs b { font-size: 18px; } }
@media (max-width: 480px) { .bs svg { margin-top: 44px; } } /* the name of the chain on the right stands above the bridge, not on it */
@media (prefers-reduced-motion: reduce) { .bs .way { animation: none; } }
</style>
