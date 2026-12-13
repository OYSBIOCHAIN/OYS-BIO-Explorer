<script setup>
// An NFT's or a collection's picture, lazily loaded. When there is none (or it fails), a quiet plate with the number in
// one of a few forest tones taken from the collection's address, so a collection keeps one colour.
import { computed, ref, watch } from 'vue';

const props = defineProps({ src: { type: String, default: '' }, label: { type: String, default: '' }, seed: { type: String, default: '' }, alt: { type: String, default: '' }, eager: Boolean });
const failed = ref(false);
const loaded = ref(false);
watch(() => props.src, () => { failed.value = loaded.value = false; });
const TONES = [['#17483f', '#0c2a26'], ['#234436', '#122820'], ['#24464c', '#12282d'], ['#3d3a26', '#242216'], ['#1d3f4a', '#0f252d'], ['#34413a', '#1c2620']];
const tint = computed(() => {
  let h = 7;
  for (const ch of (props.seed || props.label || 'nft').toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const [a, b] = TONES[h % TONES.length];
  return { background: `linear-gradient(165deg, ${a}, ${b})` };
});
</script>

<template>
  <span class="n-img" :class="{ loaded, failed: failed || !src }">
    <span v-if="failed || !src || !loaded" class="n-img-ph" :style="tint" aria-hidden="true"><b v-if="label && (failed || !src)">{{ label }}</b></span>
    <img v-if="src && !failed" :src="src" :alt="alt" :loading="eager ? 'eager' : 'lazy'" decoding="async" @load="loaded = true" @error="failed = true">
  </span>
</template>
