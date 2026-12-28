<script setup>
import { computed, watchEffect } from 'vue';
import CopyBtn from './CopyBtn.vue';
import { avatarStyle, short } from '../lib/format.js';
import { labelOf } from '../lib/store.js';
import { ensNames, wantEns } from '../lib/ens.js';
import { oysNames, oysGrace, wantName } from '../lib/oys-names.js';

const props = defineProps({
  address: { type: String, default: null },
  full: Boolean,
  copy: Boolean,
  noLabel: Boolean,
  showHex: Boolean,
});
const label = computed(() => (props.noLabel ? null : labelOf(props.address)));
// an official OysBio label first; else the address's OysBio name (23 December 2026, held on this chain); else its primary
// ENS name (2 December 2026); both asked for in batches
watchEffect(() => { if (props.address && !props.noLabel && !label.value) { wantName(props.address); wantEns(props.address); } });
const oys = computed(() => (props.address && !props.noLabel && !label.value ? oysNames[props.address.toLowerCase()] || null : null));
const ens = computed(() => (props.address && !props.noLabel && !label.value && !oys.value ? ensNames[props.address.toLowerCase()] || null : null));
const asLabel = computed(() => label.value && !props.full && !props.showHex);
const asName = computed(() => !!oys.value && !props.full && !props.showHex);
const asEns = computed(() => !!ens.value && !props.full && !props.showHex);
const text = computed(() => (props.full ? props.address : asLabel.value ? label.value : asName.value ? oys.value : asEns.value ? ens.value : short(props.address, 8, 6)));
const grace = computed(() => !!oys.value && !!oysGrace[props.address.toLowerCase()]);
const title = computed(() => (oys.value ? `${props.address} · OysBio name ${oys.value}, chosen by the owner of this address${grace.value ? ' (ran out: in its grace period, it no longer works for sending and may soon belong to someone else)' : ''}` : asEns.value ? `${props.address} · ENS name ${ens.value}, chosen by the owner of this address on Ethereum` : props.address));
</script>

<template>
  <span v-if="!address" class="faint">—</span>
  <span v-else class="addr">
    <span class="av" aria-hidden="true" :style="avatarStyle(address)" />
    <RouterLink :to="`/address/${address}`" :title="title" :class="{ 'as-label': asLabel, 'as-ens': asEns || asName, 'oys-grace': grace && asName }">{{ text }}</RouterLink>
    <CopyBtn v-if="copy" :text="address" label="Copy address" />
    <span v-if="label && full" class="lbl">{{ label }}</span>
    <span v-else-if="oys && full" class="lbl oys" title="OysBio name chosen by the owner of this address" data-test="oys-name">{{ oys }}<template v-if="grace"> · ran out</template></span>
    <span v-else-if="ens && full" class="lbl ens" :title="`ENS name chosen by the owner of this address on Ethereum`">{{ ens }}</span>
  </span>
</template>

<style scoped>
.as-ens { font-family: var(--font); font-size: var(--fs-small); font-weight: 500; display: inline-block; max-width: 22ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; vertical-align: bottom; }
.oys-grace { text-decoration: line-through; text-decoration-thickness: 1px; opacity: .75; }
.lbl.ens { max-width: 28ch; overflow: hidden; text-overflow: ellipsis; display: inline-block; vertical-align: middle; }
</style>
