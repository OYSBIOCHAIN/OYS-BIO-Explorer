<script setup>
// One object on its pad: beside the title of a page, and where a page has nothing to show yet (lib/spot-objects.js). A picture for the
// eye only: what it means stands in words next to it. In a head a light goes slowly along the lines of the floor and around the pad
// (styles only); a small one stands still, and so does everything for a visitor who asked for less motion.
import { computed } from 'vue';
import { FLOOR_LINES, RUNS, spotOf } from '../lib/spot-objects.js';

const props = defineProps({ k: { type: String, required: true }, floor: Boolean });
const o = computed(() => spotOf(props.k));
</script>

<template>
  <svg class="as" :class="{ wide: floor }" :viewBox="floor ? '-150 -116 300 196' : '-82 -112 164 162'" aria-hidden="true" focusable="false" fill="none" stroke-width="1.15" stroke-linejoin="round" stroke-linecap="round">
    <template v-if="floor">
      <defs><radialGradient id="as-floor" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="150" gradientTransform="scale(1 .52)"><stop offset=".3" stop-color="#5d8579" stop-opacity=".5" /><stop offset="1" stop-color="#5d8579" stop-opacity="0" /></radialGradient></defs>
      <path :d="FLOOR_LINES" stroke="url(#as-floor)" vector-effect="non-scaling-stroke" />
      <path v-for="(d, i) in RUNS" :key="d" class="as-run" :d="d" pathLength="1" :style="{ animationDelay: `${i * -2.6}s` }" />
    </template>
    <path v-for="(s, i) in o.hole" :key="i" :d="s.d" :fill="s.fill" :opacity="s.o" />
    <g class="as-up">
      <path v-for="(s, i) in o.pad" :key="i" :d="s.d" :fill="s.fill" :stroke="s.stroke" vector-effect="non-scaling-stroke" />
      <path v-if="floor" class="as-rim" :d="o.rim" pathLength="1" />
      <g :transform="`translate(0 ${o.up})`">
        <path v-for="(s, i) in o.thing" :key="i" :d="s.d" :fill="s.fill" :stroke="s.stroke" :stroke-width="s.w" :transform="s.t" :opacity="s.o" :stroke-dasharray="s.dash" :vector-effect="s.own ? undefined : 'non-scaling-stroke'" />
      </g>
    </g>
  </svg>
</template>

<style scoped>
.as { display: block; width: 100%; height: 100%; overflow: visible; }
.as.wide { overflow: hidden; }
/* the moving lines: hidden unless they may move */
.as-run, .as-rim { stroke: #a9e8cb; stroke-width: 1.8; opacity: 0; }
.as-run { stroke-dasharray: .09 .91; }
.as-rim { stroke-dasharray: .16 .84; }
@media (prefers-reduced-motion: no-preference) { .as { animation: as-in .3s ease-out; } .as-up { animation: as-set .6s cubic-bezier(.2, .7, .2, 1); }
  .as-run { animation: as-go 7.8s linear infinite; } .as-rim { opacity: .9; animation: as-round 7.8s linear infinite; } }
@keyframes as-go { 0% { stroke-dashoffset: 1; opacity: 0; } 18%, 72% { opacity: .75; } 95%, 100% { stroke-dashoffset: .1; opacity: 0; } }
@keyframes as-round { from { stroke-dashoffset: 1; } to { stroke-dashoffset: 0; } }
@keyframes as-in { from { opacity: 0; } }
@keyframes as-set { from { transform: translateY(-12px); } }
</style>
