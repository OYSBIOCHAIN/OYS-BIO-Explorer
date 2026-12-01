<script setup>
// The OYS BIO CHAIN logo from the brand package (oys-bio-chain-logo/, copied to public/brand/logo/).
// Package rules: clear space of at least half the symbol height, no shadow, glow or effects, and the
// horizontal logo never under 140 px wide (the symbol below that).
// tone "auto" follows the page theme: the on-light logo in light mode, the on-dark one in dark mode.
import { computed } from 'vue';

const props = defineProps({
  variant: { type: String, default: 'horizontal' }, // horizontal | stacked | symbol
  tone: { type: String, default: 'on-dark' }, // on-dark | on-light | mono-white | mono-forest | auto
  height: { type: Number, default: 22 },
});
const RATIO = { horizontal: 427.96 / 52.8, stacked: 268.18 / 102.76, symbol: 392 / 264 };
const file = (tone) => `/brand/logo/oys-bio-chain-${props.variant === 'symbol' ? 'symbol' : `logo-${props.variant}`}-${tone}.svg`;
const width = computed(() => Math.round(props.height * RATIO[props.variant]));
</script>

<template>
  <span v-if="tone === 'auto'" class="brand-logo bl-auto">
    <img class="bl-light" :src="file('on-light')" alt="OYS BIO CHAIN" :width="width" :height="height" decoding="async" draggable="false">
    <img class="bl-dark" :src="file('on-dark')" alt="OYS BIO CHAIN" :width="width" :height="height" decoding="async" draggable="false">
  </span>
  <img v-else class="brand-logo" :src="file(tone)" alt="OYS BIO CHAIN" :width="width" :height="height" decoding="async" draggable="false">
</template>
