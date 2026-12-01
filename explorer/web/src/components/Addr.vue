<script setup>
import { computed } from 'vue';
import CopyBtn from './CopyBtn.vue';
import { avatarStyle, short } from '../lib/format.js';
import { labelOf } from '../lib/store.js';

const props = defineProps({
  address: { type: String, default: null },
  full: Boolean,
  copy: Boolean,
  noLabel: Boolean,
  showHex: Boolean,
});
const label = computed(() => (props.noLabel ? null : labelOf(props.address)));
const asLabel = computed(() => label.value && !props.full && !props.showHex);
const text = computed(() => (props.full ? props.address : asLabel.value ? label.value : short(props.address, 8, 6)));
</script>

<template>
  <span v-if="!address" class="faint">—</span>
  <span v-else class="addr">
    <span class="av" aria-hidden="true" :style="avatarStyle(address)" />
    <RouterLink :to="`/address/${address}`" :title="address" :class="{ 'as-label': asLabel }">{{ text }}</RouterLink>
    <CopyBtn v-if="copy" :text="address" label="Copy address" />
    <span v-if="label && full" class="lbl">{{ label }}</span>
  </span>
</template>
