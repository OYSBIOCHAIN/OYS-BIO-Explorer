<script setup>
// Lock-term picker for Stake & earn and validator staking: one row per term with its length, its yearly
// rate and a bar that compares the rate with the highest one. Works as a radio group (arrow keys move).
import { computed } from 'vue';

const props = defineProps({
  // { key, kicker, label, rate, foot, attrs, disabled }; with a part for GHAI also rest (its rate) and note (both rates in words)
  options: { type: Array, required: true },
  modelValue: { type: [Number, String], default: null },
  label: { type: String, default: 'Lock term' },
});
const emit = defineEmits(['update:modelValue']);
const max = computed(() => Math.max(1, ...props.options.map((o) => (Number(o.rate) || 0) + (Number(o.rest) || 0))));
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
  <div class="tp" role="radiogroup" :aria-label="label">
    <button v-for="(o, i) in options" :key="o.key" type="button" role="radio" class="tp-opt"
      :class="{ on: modelValue === o.key, off: o.disabled, two: !!o.note }" :aria-checked="modelValue === o.key ? 'true' : 'false'"
      :tabindex="i === (active >= 0 ? active : 0) ? 0 : -1" :disabled="o.disabled" v-bind="o.attrs || {}"
      @click="pick(o)" @keydown="onKey($event, i)">
      <i class="tp-dot" aria-hidden="true"></i>
      <span class="tp-d"><em v-if="o.kicker">{{ o.kicker }}</em> {{ o.label }}</span>
      <span class="tp-r"><b>{{ o.rate }}</b><em>%</em> <small>a year</small></span>
      <span class="tp-bar" aria-hidden="true"><i :style="{ width: `${Math.max(6, (Number(o.rate) / max) * 100)}%` }"></i><i v-if="o.rest" class="g" :style="{ width: `${(Number(o.rest) / max) * 100}%` }"></i></span>
      <span v-if="o.note" class="tp-n">{{ o.note }}</span>
      <span class="tp-f">{{ o.foot }}</span>
    </button>
  </div>
</template>

<style scoped>
.tp { flex: 1 0 auto; display: grid; grid-auto-rows: 1fr; }
.tp-opt {
  display: grid; grid-template-columns: 18px minmax(0, 1.1fr) minmax(60px, 1fr) 118px; grid-template-areas: "dot d bar r" "dot f bar r"; align-items: center; align-content: center; gap: 3px 22px;
  width: 100%; min-width: 0; min-height: 76px; padding: 13px 26px; border: 0; border-top: 1px solid var(--hair); background: none; color: var(--t1); text-align: left; font: inherit; cursor: pointer; transition: background .2s;
}
.tp-opt:first-child { border-top: 0; }
.tp-opt:hover:not(.on):not(:disabled) { background: rgba(232, 246, 236, .03); }
.tp-opt.on { background: rgba(232, 246, 236, .07); }
.tp-opt:focus-visible { outline-offset: -4px; border-radius: 14px; }
.tp-opt.off { opacity: .45; cursor: not-allowed; }
.tp-dot { grid-area: dot; width: 18px; height: 18px; border-radius: 50%; border: 1.5px solid rgba(232, 246, 236, .3); transition: border .2s; }
.tp-opt.on .tp-dot { border: 5.5px solid #f3f7ee; }
.tp-d { grid-area: d; align-self: end; font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); }
.tp-d em { font-style: normal; color: var(--t3); }
.tp-f { grid-area: f; align-self: start; font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t3); }
.tp-r { grid-area: r; justify-self: end; white-space: nowrap; color: var(--t3); }
.tp-r b { font: 500 var(--fs-h3)/1 var(--display); letter-spacing: var(--ls-h3); color: var(--t1); font-variant-numeric: tabular-nums; }
.tp-r em { margin-left: 1px; font: 500 var(--fs-h3)/1 var(--display); font-style: normal; color: var(--t2); }
.tp-r small { margin-left: 4px; font-size: var(--fs-small); }
.tp-bar { grid-area: bar; display: block; height: 3px; border-radius: 3px; background: rgba(232, 246, 236, .08); overflow: hidden; }
.tp-bar i { display: block; height: 100%; border-radius: 3px; background: rgba(169, 233, 201, .42); transition: width .4s ease, background .2s; }
.tp-opt.on .tp-bar i { background: #d3f5e3; }
/* with a part for GHAI: the bar shows both parts, the words stand under it */
.tp-opt.two { grid-template-columns: 18px minmax(0, 1fr) minmax(0, 1.12fr) 122px; grid-template-areas: "dot d bar r" "dot f n r"; column-gap: 18px; }
.two .tp-bar { display: flex; gap: 3px; align-self: center; background: none; }
.two .tp-bar i.g { opacity: .42; }
.tp-n { grid-area: n; align-self: start; font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t3); font-variant-numeric: tabular-nums; }
@media (max-width: 640px) {
  .tp-opt { grid-template-columns: 18px minmax(0, 1fr) auto; grid-template-areas: "dot d r" "dot f r"; column-gap: 14px; min-height: 68px; padding: 12px 18px; }
  .tp-opt.two { grid-template-columns: 18px minmax(0, 1fr) auto; grid-template-areas: "dot d r" "dot f r" "dot n n"; column-gap: 14px; }
  .tp-bar, .two .tp-bar { display: none; }
  .tp-d { font-size: var(--fs-h3); }
  .tp-r b { font-size: var(--fs-h3); }
  .tp-r em { font-size: var(--fs-body); }
}
@media (prefers-reduced-motion: reduce) { .tp-opt, .tp-dot, .tp-bar i { transition: none; } }
</style>
