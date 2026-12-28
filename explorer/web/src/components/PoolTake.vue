<script setup>
// How a pool sets its price: take blocks from one pile and the rule of the contract, x times y stays the same, says how many must
// be put on the other. An example with 100 of each and without the 0.30% fee; shown while a pair has no pool to read.
import { computed, ref } from 'vue';
import PoolPiles from './PoolPiles.vue';
import { sym } from '../lib/store.js';

defineProps({ other: { type: String, default: '' } });
const share = ref(12);
const left = computed(() => 100 - share.value);
const pay = computed(() => 10000 / left.value - 100);
const dearer = computed(() => Math.round((10000 / (left.value * left.value) - 1) * 100));
</script>

<template>
  <figure class="pt">
    <PoolPiles :a="left" :b="100 + pay" :mine-b="pay" ghost :label="`An example pool: ${left} of 100 ${sym()} are left, ${pay.toFixed(1)} of the other token were put in`" />
    <figcaption>
      <dl>
        <div><dt><i class="pt-a"></i>{{ sym() }} in the pool</dt><dd>{{ left }}<small>of 100</small></dd></div>
        <div><dt><i class="pt-b"></i>{{ other || 'Other token' }}</dt><dd>{{ (100 + pay).toFixed(1) }}<small>+{{ pay.toFixed(1) }} paid</small></dd></div>
      </dl>
      <p>Take <b>{{ share }}%</b> of the {{ sym() }} in a pool, and the next one costs <b>{{ dearer }}%</b> more. In a deep pool the same swap is a small share, so the price hardly moves.</p>
      <input v-model.number="share" type="range" min="1" max="45" step="1" aria-label="Share of the pool you take, in percent" :style="{ '--v': `${((share - 1) / 44) * 100}%` }">
      <small class="pt-n">An example with 100 of each token, before the 0.30% fee.</small>
    </figcaption>
  </figure>
</template>

<style scoped>
.pt { margin: 0; flex: 1; display: grid; grid-template-columns: minmax(0, 1.12fr) minmax(0, 1fr); align-items: center; gap: 10px 30px; padding: 14px 30px 28px 24px; }
.pt dl { margin: 0 0 18px; display: grid; grid-template-columns: 1fr 1fr; gap: 0 18px; }
.pt dt { display: flex; align-items: center; gap: 8px; font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t2); }
.pt dt i { flex: none; width: 10px; height: 10px; border-radius: 3px; }
.pt-a { background: #2f9384; } .pt-b { background: linear-gradient(135deg, #eef4e4 50%, #1d5f56 50%); }
.pt dd { margin: 6px 0 0; font: 500 var(--fs-h2)/var(--lh-h2) var(--display); letter-spacing: var(--ls-h2); font-variant-numeric: tabular-nums; }
.pt dd small { display: block; margin-top: 5px; font: 400 var(--fs-small)/var(--lh-small) var(--font); letter-spacing: 0; color: var(--t3); }
.pt p { margin: 0; min-height: 6.2em; font-size: var(--fs-body); line-height: var(--lh-body); color: var(--t2); text-align: left; text-wrap: pretty; }
.pt p b { font-weight: 600; color: var(--t1); font-variant-numeric: tabular-nums; }
.pt-n { font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t3); }
.pt input { -webkit-appearance: none; appearance: none; display: block; width: 100%; height: 44px; margin: 0; background: linear-gradient(90deg, #eef4e4 var(--v), rgba(232, 246, 236, .18) var(--v)) center / 100% 3px no-repeat; cursor: ew-resize; border-radius: 12px; }
.pt input::-webkit-slider-thumb { -webkit-appearance: none; width: 24px; height: 24px; border: 6px solid #eef4e4; border-radius: 50%; background: #072e2b; }
.pt input::-moz-range-thumb { width: 12px; height: 12px; border: 6px solid #eef4e4; border-radius: 50%; background: #072e2b; }
@media (max-width: 720px) {
  .pt { grid-template-columns: minmax(0, 1fr); padding: 6px 18px 22px; }
  .pt > :first-child { max-width: 380px; margin: 0 auto; }
  .pt p { min-height: 7.8em; }
}
</style>
