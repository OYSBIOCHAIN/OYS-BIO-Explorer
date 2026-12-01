<script setup>
// A token's picture (ERC-7572 on-chain logo, or the OYS coin) or, without one, its first letters on a plain disc.
import { computed } from 'vue';

const props = defineProps({ token: { type: Object, default: null }, size: { type: Number, default: 24 } });
const letters = computed(() => String((props.token && props.token.symbol) || '?').replace(/^t(?=[A-Z])/, '').slice(0, 3).toUpperCase());
</script>

<template>
  <span class="ti" :style="{ width: size + 'px', height: size + 'px', fontSize: Math.max(8, Math.round(size * 0.34)) + 'px' }" aria-hidden="true">
    <img v-if="token && token.logo" :src="token.logo" alt="" :width="size" :height="size" loading="lazy" decoding="async">
    <b v-else>{{ letters }}</b>
  </span>
</template>

<style scoped>
.ti { display: inline-grid; place-items: center; flex: none; border-radius: 50%; overflow: hidden; background: var(--surface-2); box-shadow: inset 0 0 0 1px var(--border); }
.ti img { width: 100%; height: 100%; object-fit: cover; }
.ti b { font: 700 1em/1 var(--font); letter-spacing: -0.02em; color: var(--text-2); }
</style>
