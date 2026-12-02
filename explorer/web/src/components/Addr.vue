<script setup>
import { computed, watchEffect } from 'vue';
import CopyBtn from './CopyBtn.vue';
import { avatarStyle, short } from '../lib/format.js';
import { labelOf } from '../lib/store.js';
import { ensNames, wantEns } from '../lib/ens.js';

const props = defineProps({
  address: { type: String, default: null },
  full: Boolean,
  copy: Boolean,
  noLabel: Boolean,
  showHex: Boolean,
});
const label = computed(() => (props.noLabel ? null : labelOf(props.address)));
// an official OysBio label first; else the address's primary ENS name (2 December 2026), asked for in batches
watchEffect(() => { if (props.address && !props.noLabel && !label.value) wantEns(props.address); });
const ens = computed(() => (props.address && !props.noLabel && !label.value ? ensNames[props.address.toLowerCase()] || null : null));
const asLabel = computed(() => label.value && !props.full && !props.showHex);
const asEns = computed(() => !!ens.value && !props.full && !props.showHex);
const text = computed(() => (props.full ? props.address : asLabel.value ? label.value : asEns.value ? ens.value : short(props.address, 8, 6)));
const title = computed(() => (asEns.value ? `${props.address} · ENS name ${ens.value}, chosen by the owner of this address on Ethereum` : props.address));
</script>

<template>
  <span v-if="!address" class="faint">—</span>
  <span v-else class="addr">
    <span class="av" aria-hidden="true" :style="avatarStyle(address)" />
    <RouterLink :to="`/address/${address}`" :title="title" :class="{ 'as-label': asLabel, 'as-ens': asEns }">{{ text }}</RouterLink>
    <CopyBtn v-if="copy" :text="address" label="Copy address" />
    <span v-if="label && full" class="lbl">{{ label }}</span>
    <span v-else-if="ens && full" class="lbl ens" :title="`ENS name chosen by the owner of this address on Ethereum`">{{ ens }}</span>
  </span>
</template>

<style scoped>
.as-ens { font-family: var(--font); font-size: 13px; font-weight: 500; display: inline-block; max-width: 22ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; vertical-align: bottom; }
.lbl.ens { max-width: 28ch; overflow: hidden; text-overflow: ellipsis; display: inline-block; vertical-align: middle; }
</style>
