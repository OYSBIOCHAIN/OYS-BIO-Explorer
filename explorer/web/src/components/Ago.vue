<script setup>
import { computed } from 'vue';
import { now } from '../lib/store.js';
import { ago, utc } from '../lib/format.js';

const props = defineProps({ ts: { type: Number, default: null } });
const text = computed(() => ago(props.ts, now.value));
</script>

<template>
  <time :datetime="ts ? new Date(ts * 1000).toISOString() : undefined" :title="utc(ts)">{{ text }}</time>
</template>
