<script setup>
// The platform of one group on the home page of the app host: every app of the group is an object on it (lib/app-objects.js).
// A picture for the eye: the list beside it says the same and is what the keyboard and a screen reader use. It stands still; the
// object of the app that is pointed at in the list rises, and a line of light goes once around its pad.
import { computed } from 'vue';
import { objectOf, plan } from '../lib/app-objects.js';

const props = defineProps({ keys: { type: Array, required: true }, on: { type: String, default: '' } });
defineEmits(['over', 'open']);
const p = computed(() => plan(props.keys));
const id = computed(() => `pf-${props.keys[0]}`);
const view = computed(() => p.value.box.join(' '));
// the lines of the floor around the platform, on the lines its pads stand on
const floor = computed(() => {
  const [u, v] = p.value.u; let d = '';
  for (let i = -11; i <= 11; i++) d += `M${(i - 12) * u} ${(i + 12) * v}L${(i + 12) * u} ${(i - 12) * v}M${(i - 12) * u} ${(-i - 12) * v}L${(i + 12) * u} ${(-i + 12) * v}`;
  return d;
});
</script>

<template>
  <svg class="pf" :viewBox="view" aria-hidden="true" focusable="false" fill="none" stroke-width="1.15" stroke-linejoin="round" stroke-linecap="round">
    <defs><radialGradient :id="id" gradientUnits="userSpaceOnUse" cx="0" cy="0" :r="-p.box[0] * 1.45" gradientTransform="scale(1 .72)"><stop offset=".45" stop-color="#5d8579" stop-opacity=".34" /><stop offset=".72" stop-color="#5d8579" stop-opacity=".14" /><stop offset="1" stop-color="#5d8579" stop-opacity="0" /></radialGradient></defs>
    <path :d="floor" :stroke="`url(#${id})`" vector-effect="non-scaling-stroke" />
    <path v-for="(s, i) in p.base" :key="i" :d="s.d" :fill="s.fill" :stroke="s.stroke" :opacity="s.o" vector-effect="non-scaling-stroke" />
    <g v-for="c in p.cells" :key="c.key" :transform="`translate(${c.x} ${c.y})`" class="pf-c" :class="{ on: on === c.key }" @mouseenter="$emit('over', c.key)" @mouseleave="$emit('over', '')" @click="$emit('open', c.key)">
      <path v-for="(s, i) in objectOf(c.key, c.wide).hole" :key="i" :d="s.d" :fill="s.fill" :opacity="s.o" />
      <g class="pf-up">
        <path v-for="(s, i) in objectOf(c.key, c.wide).pad" :key="i" :d="s.d" :fill="s.fill" :stroke="s.stroke" vector-effect="non-scaling-stroke" />
        <path class="pf-rim" :d="objectOf(c.key, c.wide).rim" pathLength="1" />
        <g :transform="`translate(0 ${objectOf(c.key, c.wide).up})`">
          <path v-for="(s, i) in objectOf(c.key, c.wide).thing" :key="i" :d="s.d" :fill="s.fill" :stroke="s.stroke" :stroke-width="s.w" :transform="s.t" :opacity="s.o" :stroke-dasharray="s.dash" :vector-effect="s.own ? undefined : 'non-scaling-stroke'" />
        </g>
      </g>
    </g>
  </svg>
</template>

<style scoped>
.pf { display: block; width: 100%; height: 100%; overflow: visible; }
.pf-c { cursor: pointer; }
.pf-up { transition: transform .45s cubic-bezier(.2, .7, .2, 1); }
.pf-c.on .pf-up { transform: translateY(-15px); }
.pf-rim { stroke: #b9f055; stroke-width: 2.4; stroke-dasharray: 1.02; stroke-dashoffset: 1.02; opacity: 0; transition: stroke-dashoffset .3s ease, opacity .3s ease; }
.pf-c.on .pf-rim { stroke-dashoffset: 0; opacity: 1; transition: stroke-dashoffset .8s cubic-bezier(.3, .1, .2, 1), opacity .1s; }
@media (prefers-reduced-motion: reduce) { .pf-up, .pf-rim, .pf-c.on .pf-rim { transition: none; } .pf-c.on .pf-up { transform: none; } }
</style>
