<script setup>
// The season as a board: seventeen weeks in a winding path, and the listing with its pile of coins as the eighteenth field. A piece stands
// on the week of today. For somebody who joined, every week that counted stands up in mint, the better the higher.
import { computed } from 'vue';
import { EDGE, INK, TONE, mix, onTop, px, shades, solid } from '../../lib/iso.js';
import { LISTING, PAYMENTS, SEASON } from '../../lib/airdrop-plan.js';

const props = defineProps({ blocks: { type: Array, default: () => [] }, now: { type: Number, required: true } });
const K = 84, COLS = 6, WEEK = 7 * 86400, WEEKS = 17;
const cell = (i) => { const r = Math.floor(i / COLS), c = i % COLS; return { x: (r % 2 ? COLS - 1 - c : c) - 2.5, z: r - 1 }; };
const MONTH = { 0: 'Feb', 4: 'Mar', 8: 'Apr', 12: 'May' }; // the week in which a month begins
const week = computed(() => (props.now < SEASON.from ? -1 : props.now >= SEASON.to ? WEEKS : Math.min(WEEKS - 1, Math.floor((props.now - SEASON.from) / WEEK))));
const stand = computed(() => Math.max(0, week.value));

const fields = computed(() => Array.from({ length: WEEKS + 1 }, (_, i) => {
  const { x, z } = cell(i), b = props.blocks[i], last = i === WEEKS, on = !!b && b.points > 0;
  const h = last ? 0.12 : on ? 0.16 + 0.3 * b.share : i === week.value ? 0.2 : 0.12;
  const base = last ? mix(INK, TONE.sand, 0.32) : on ? mix(TONE.old, TONE.mint, 0.35 + 0.65 * b.share) : i === stand.value ? TONE.old : i < week.value ? mix(INK, TONE.top, 0.55) : TONE.top;
  return { i, x, z, h, on, last, c: shades(base), s: solid({ x, z, w: 0.88, h, r: 0.16, k: K }), at: onTop(x, h, z, K), ink: on ? '#062420' : last ? TONE.sand : '#a8c9bd' };
}).sort((a, b) => a.x + a.z - b.x - b.z));

const disc = (x, y, z, r, h) => { const [cx, cy] = px(x, y + h, z, K), a = r * K, b = a * 0.53, d = h * K * 0.847, arc = `a${a} ${b} 0 0 `; return { side: `M${cx - a} ${cy}${arc}0 ${2 * a} 0v${d}${arc}1 ${-2 * a} 0Z`, left: `M${cx - a} ${cy}${arc}0 ${a} ${b}v${d}${arc}1 ${-a} ${-b}Z`, top: `M${cx - a} ${cy}${arc}1 ${2 * a} 0${arc}1 ${-2 * a} 0Z` }; };
const end = cell(WEEKS), sand = shades(TONE.sand);
const coins = Array.from({ length: PAYMENTS[0].coins }, (_, i) => disc(end.x, 0.12 + i * 0.06, end.z, 0.3, 0.06));
const piece = computed(() => {
  if (week.value >= WEEKS) return null; // the season is over: the board belongs to the coins
  const f = fields.value.find((q) => q.i === stand.value), [x, y] = px(f.x, f.h, f.z, K);
  return { x, y };
});
const say = computed(() => {
  const counted = props.blocks.filter((b) => b.points).length;
  return `The season on a board of ${WEEKS} weeks, from 1 February to 31 May 2027, and the listing planned for ${new Date(LISTING * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}. ${week.value < 0 ? 'It has not begun.' : week.value >= WEEKS ? 'It is over.' : `Now: week ${week.value + 1}.`}${props.blocks.length ? ` Weeks that counted: ${counted}.` : ''}`;
});
</script>

<template>
  <svg class="sb" viewBox="-272 -182 544 336" role="img" :aria-label="say" data-test="board">
    <g v-for="f in fields" :key="f.i" class="sb-f" :style="{ '--i': f.i }" stroke-linejoin="round">
      <path :d="f.s.all" :fill="f.c.right" :stroke="EDGE" stroke-width="1" :stroke-opacity="f.i <= stand || f.on ? 0.9 : 0.45" />
      <path :d="f.s.left" :fill="f.c.left" />
      <path :d="f.s.top" :fill="f.c.top" :stroke="EDGE" stroke-width="1" :stroke-opacity="f.i <= stand || f.on ? 0.9 : 0.45" />
      <g v-if="!f.last && f.i !== (piece ? stand : -1)" :transform="f.at" :fill="f.ink"><text class="sb-n" text-anchor="middle" y=".11">{{ MONTH[f.i] || f.i + 1 }}</text></g>
      <template v-if="f.last">
        <g v-for="(c, j) in coins" :key="j"><path :d="c.side" :fill="sand.right" :stroke="INK" stroke-width=".8" stroke-opacity=".5" /><path :d="c.left" :fill="sand.left" /><path :d="c.top" :fill="sand.top" :stroke="INK" stroke-width=".8" stroke-opacity=".5" /></g>
      </template>
      <g v-if="piece && f.i === stand" :transform="`translate(${piece.x} ${piece.y})`"><g class="sb-p">
        <ellipse rx="19" ry="10" :fill="INK" opacity=".45" cy="1" />
        <path d="M-15-4a15 8 0 0 0 30 0C15-9 7.500-12 5.500-34h-11C-7.500-12-15-9-15-4Z" fill="#93c43c" />
        <path d="M-15-4a15 8 0 0 0 11 7.700C-5-10-4-20-3-34h-2.500C-7.500-12-15-9-15-4Z" :fill="TONE.lime" />
        <circle cy="-41" r="11.500" fill="#a5d948" /><circle cx="-2.500" cy="-43.500" r="8" :fill="TONE.lime" />
      </g></g>
    </g>
  </svg>
</template>

<style scoped>
.sb { display: block; width: 100%; height: auto; overflow: visible; }
.sb-n { font: 500 .3px var(--display); letter-spacing: -.01em; }
.sb-p { animation: sb-drop .7s cubic-bezier(.2, .9, .3, 1.15) .9s both; }
.sb-f { animation: sb-in .5s ease-out calc(var(--i) * 35ms) both; }
@keyframes sb-in { from { opacity: 0; transform: translateY(14px); } }
@keyframes sb-drop { from { opacity: 0; transform: translateY(-46px); } }
@media (prefers-reduced-motion: reduce) { .sb-p, .sb-f { animation: none; } }
</style>
