<script setup>
// A QR code on its white card, with the symbol of the chain in the middle (lib/qr-mark.js).
import { computed } from 'vue';
import { qrDrawing } from '../lib/qr-mark.js';

const props = defineProps({ text: { type: String, required: true }, label: { type: String, default: '' } });
const q = computed(() => qrDrawing(props.text));
</script>

<template>
  <span class="pc">
    <svg :viewBox="`0 0 ${q.size} ${q.size}`" :role="label ? 'img' : undefined" :aria-label="label || undefined" :aria-hidden="label ? undefined : 'true'">
      <path :d="q.path" :fill="q.ink" />
      <g v-if="q.mark" :transform="q.mark.at"><path :d="q.mark.rings" :fill="q.mark.forest" /><path :d="q.mark.diamond" :fill="q.mark.teal" /></g>
    </svg>
  </span>
</template>

<style scoped>
.pc { display: block; overflow: hidden; border-radius: 22px; background: #fff; }
.pc svg { display: block; width: 100%; height: auto; }
</style>
