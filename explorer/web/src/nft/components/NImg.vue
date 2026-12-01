<script setup>
// An NFT's or a collection's picture, lazily loaded; when there is none (or it fails), a quiet tile with the number,
// tinted from the collection's address so a collection keeps one colour.
import { computed, ref, watch } from 'vue';
import { avatarStyle } from '../../lib/format.js';

const props = defineProps({ src: { type: String, default: '' }, label: { type: String, default: '' }, seed: { type: String, default: '' }, alt: { type: String, default: '' }, eager: Boolean });
const failed = ref(false);
const loaded = ref(false);
watch(() => props.src, () => { failed.value = false; loaded.value = false; });
const tint = computed(() => avatarStyle(props.seed || props.label || 'nft'));
</script>

<template>
  <span class="n-img" :class="{ loaded, failed: failed || !src }">
    <span v-if="failed || !src || !loaded" class="n-img-ph" :style="tint" aria-hidden="true"><b v-if="label">{{ label }}</b></span>
    <img v-if="src && !failed" :src="src" :alt="alt" :loading="eager ? 'eager' : 'lazy'" decoding="async" @load="loaded = true" @error="failed = true">
  </span>
</template>
