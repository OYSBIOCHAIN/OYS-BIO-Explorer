<script setup>
// Lock-term picker for Stake & earn and validator staking: one card per term with its length, its yearly
// rate and a bar that compares the rate with the highest one. Works as a radio group (arrow keys move).
import { computed } from 'vue';

const props = defineProps({
  options: { type: Array, required: true }, // { key, kicker, label, rate, foot, attrs, disabled }
  modelValue: { type: [Number, String], default: null },
  label: { type: String, default: 'Lock term' },
});
const emit = defineEmits(['update:modelValue']);
const max = computed(() => Math.max(1, ...props.options.map((o) => Number(o.rate) || 0)));
const active = computed(() => props.options.findIndex((o) => o.key === props.modelValue));
const pick = (o) => {
  if (!o.disabled) emit('update:modelValue', o.key);
};
function onKey(e, i) {
  const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
  if (!d) return;
  e.preventDefault();
  const n = props.options.length;
  for (let j = 1; j < n; j++) {
    const k = (((i + d * j) % n) + n) % n;
    if (!props.options[k].disabled) {
      pick(props.options[k]);
      const el = e.currentTarget.parentElement.children[k];
      if (el) el.focus();
      return;
    }
  }
}
</script>

<template>
  <div class="tp" role="radiogroup" :aria-label="label" :style="{ '--n': options.length }">
    <button v-for="(o, i) in options" :key="o.key" type="button" role="radio" class="tp-opt"
      :class="{ on: modelValue === o.key, off: o.disabled }" :aria-checked="modelValue === o.key ? 'true' : 'false'"
      :tabindex="i === (active >= 0 ? active : 0) ? 0 : -1" :disabled="o.disabled" v-bind="o.attrs || {}"
      @click="pick(o)" @keydown="onKey($event, i)">
      <i class="tp-dot" aria-hidden="true"></i>
      <span class="tp-k">{{ o.kicker }}</span>
      <span class="tp-d">{{ o.label }}</span>
      <span class="tp-r"><span class="tp-n"><b>{{ o.rate }}</b><em>%</em></span><small>a year</small></span>
      <span class="tp-bar" aria-hidden="true"><i :style="{ width: `${Math.max(6, (Number(o.rate) / max) * 100)}%` }"></i></span>
      <span class="tp-f">{{ o.foot }}</span>
    </button>
  </div>
</template>

<style scoped>
.tp { display: grid; grid-template-columns: repeat(var(--n), minmax(0, 1fr)); gap: 12px; }
.tp-opt {
  position: relative; display: grid; align-content: start; min-width: 0; padding: 20px 22px 20px; border-radius: 22px;
  border: 1px solid var(--border); background: var(--surface); color: var(--text); text-align: left; font: inherit; cursor: pointer;
  transition: transform .22s ease, box-shadow .22s ease, border-color .22s ease, background-color .22s ease;
}
.tp-opt:hover:not(.on):not(:disabled) { border-color: var(--border-strong); transform: translateY(-2px); box-shadow: var(--shadow-sm); }
.tp-opt.on {
  border-color: transparent; color: var(--on-band);
  background: radial-gradient(110% 90% at 0% 0%, rgba(255, 255, 255, .13), transparent 62%), linear-gradient(160deg, var(--band-1), var(--band-2));
  box-shadow: 0 24px 44px -28px rgba(9, 70, 67, .85);
}
.tp-opt.off { opacity: .45; cursor: not-allowed; }
.tp-dot { position: absolute; top: 18px; right: 18px; width: 20px; height: 20px; border-radius: 50%; border: 1.5px solid var(--border-strong); transition: background-color .2s, border-color .2s; }
.tp-opt.on .tp-dot { border-color: var(--lime); background: var(--lime); }
.tp-opt.on .tp-dot::after { content: ""; position: absolute; inset: 5.5px; border-radius: 50%; background: var(--band-2); }
.tp-k { padding-right: 28px; color: var(--text-3); font: 600 12.5px/1.3 var(--font); letter-spacing: -0.005em; }
.tp-d { margin-top: 4px; font: 600 21px/1.15 var(--display); letter-spacing: -0.035em; }
.tp-r { display: flex; flex-wrap: wrap; align-items: baseline; column-gap: 8px; margin-top: 22px; }
.tp-n { white-space: nowrap; }
.tp-r b { font: 600 50px/0.95 var(--display); letter-spacing: -0.055em; }
.tp-r em { margin-left: 2px; font: 600 24px/1 var(--display); font-style: normal; letter-spacing: -0.03em; color: var(--text-2); }
.tp-r small { color: var(--text-3); font-size: 12.5px; }
.tp-bar { display: block; height: 4px; margin-top: 18px; border-radius: 4px; background: var(--surface-2); overflow: hidden; }
.tp-bar i { display: block; height: 100%; border-radius: 4px; background: linear-gradient(90deg, var(--teal), var(--leaf)); transition: width .4s ease; }
.tp-f { margin-top: 12px; color: var(--text-3); font-size: 12.5px; line-height: 1.45; }
.tp-opt.on .tp-k, .tp-opt.on .tp-r small { color: var(--on-band-3); }
.tp-opt.on .tp-d { color: #ffffff; }
.tp-opt.on .tp-r b, .tp-opt.on .tp-r em { color: var(--lime); }
.tp-opt.on .tp-bar { background: rgba(232, 246, 236, .14); }
.tp-opt.on .tp-bar i { background: var(--lime); }
.tp-opt.on .tp-f { color: var(--on-band-2); }
@media (max-width: 1100px) {
  .tp-opt { padding: 18px 16px; border-radius: 20px; }
  .tp-dot { top: 16px; right: 14px; width: 18px; height: 18px; }
  .tp-opt.on .tp-dot::after { inset: 4.5px; }
  .tp-d { font-size: 18px; }
  .tp-r b { font-size: 40px; }
  .tp-r em { font-size: 20px; }
}
/* Phones: a list, one term per row. */
@media (max-width: 640px) {
  .tp { grid-template-columns: minmax(0, 1fr); gap: 8px; }
  .tp-opt { grid-template-columns: auto minmax(0, 1fr) auto; grid-template-areas: "dot d r" "dot f r"; column-gap: 14px; row-gap: 2px; align-items: center; padding: 14px 16px; border-radius: 18px; }
  .tp-opt:hover:not(.on):not(:disabled) { transform: none; }
  .tp-dot { position: relative; top: auto; right: auto; grid-area: dot; }
  .tp-k, .tp-bar { display: none; }
  .tp-d { grid-area: d; margin: 0; font-size: 17px; }
  .tp-f { grid-area: f; margin: 0; }
  .tp-r { grid-area: r; margin: 0; justify-content: flex-end; row-gap: 3px; }
  .tp-r b { font-size: 30px; }
  .tp-r em { font-size: 17px; margin-left: 1px; }
  .tp-r small { flex-basis: 100%; text-align: right; font-size: 11.5px; }
}
@media (prefers-reduced-motion: reduce) {
  .tp-opt, .tp-bar i { transition: none; }
  .tp-opt:hover:not(.on):not(:disabled) { transform: none; }
}
</style>
