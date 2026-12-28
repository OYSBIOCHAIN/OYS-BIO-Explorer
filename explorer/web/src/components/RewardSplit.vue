<script setup>
// The second line of every reward and rate: the whole of it, and the part that goes to GHAI. The main figure above it is always what
// the person gets. With `share` a quiet bar shows the two parts. Used only where the paying contract has a GHAI pool (lib/ghai-core.js).
import { computed } from 'vue';
import { GHAI_PAGE } from '../lib/ghai-core.js';

const props = defineProps({
  ghai: { type: String, required: true }, // '3%' or '3.2 tOYS'
  total: { type: String, default: '' }, // '12%' or '12.8 tOYS'
  share: { type: Number, default: 0 }, // the part of GHAI, 0 to 1: draws the bar
  plain: { type: Boolean, default: false }, // no link, for rows of a list
});
const goes = computed(() => (props.ghai.endsWith('%') ? 'goes to' : 'to'));
</script>

<template>
  <span class="rs" data-test="reward-split">
    <span v-if="share > 0" class="rs-bar" aria-hidden="true"><i :style="{ flexGrow: 1 - share }"></i><i :style="{ flexGrow: share }"></i></span>
    <span class="rs-t"><template v-if="total">{{ total }} in total, </template>{{ ghai }} {{ goes }} <template v-if="plain">GHAI</template><a v-else :href="GHAI_PAGE" target="_blank" rel="noopener">GHAI</a></span>
  </span>
</template>

<style scoped>
.rs { display: block; min-width: 0; color: var(--t3); font: 400 var(--fs-small)/var(--lh-small) var(--font); letter-spacing: var(--ls-body); text-transform: none; font-variant-numeric: tabular-nums; }
.rs-bar { display: flex; gap: 3px; height: 4px; margin: 4px 0 9px; }
.rs-bar i { flex: 0 1 0; min-width: 4px; border-radius: 4px; background: var(--mint); }
.rs-bar i + i { background: var(--mint); opacity: .38; }
.rs-t { display: block; overflow-wrap: anywhere; }
.rs a { color: var(--t2); text-decoration: underline; text-decoration-color: var(--link); text-underline-offset: 3px; }
.rs a:hover { color: var(--t1); }
</style>
