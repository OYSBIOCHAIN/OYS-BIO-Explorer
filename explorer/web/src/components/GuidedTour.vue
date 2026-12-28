<script setup>
// The spotlight of a guided tour (lib/tour.js): dims the page except the current part, with a small card
// that says what it is. Keyboard: Enter or → next, ← back, Esc closes.
import { focusBack } from '../lib/keep-focus.js';
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import Icon from './Icon.vue';
import { tour, TOURS, endTour } from '../lib/tour.js';

const box = ref(null);
const card = ref(null);
const pos = ref({ top: 0, left: 0, place: 'below' });
const steps = computed(() => (TOURS[tour.name] ? TOURS[tour.name].steps : []));
const current = computed(() => steps.value[tour.step] || null);
let raf = 0;
let el = null;

const find = (at) => [...document.querySelectorAll(`[data-tour="${at}"]`)].find((x) => x.offsetParent !== null || x.getClientRects().length);
function measure() {
  cancelAnimationFrame(raf);
  if (!tour.active || !el) return;
  const r = el.getBoundingClientRect();
  const pad = 8;
  box.value = { top: r.top - pad, left: r.left - pad, width: r.width + pad * 2, height: r.height + pad * 2 };
  const cw = Math.min(360, window.innerWidth - 32);
  const ch = card.value ? card.value.offsetHeight : 200;
  const below = r.bottom + pad + 14 + ch < window.innerHeight;
  const above = r.top - pad - 14 - ch > 0;
  let top = below || !above ? r.bottom + pad + 14 : r.top - pad - 14 - ch;
  if (!below && !above) top = Math.max(16, window.innerHeight - ch - 16);
  const left = Math.min(Math.max(16, r.left + r.width / 2 - cw / 2), window.innerWidth - cw - 16);
  pos.value = { top: Math.max(16, top), left, width: cw, place: below || !above ? 'below' : 'above' };
  raf = requestAnimationFrame(measure);
}
async function show() {
  if (!tour.active) return;
  // Skip steps whose element is not on the page (for example the network switch on a single network).
  for (let i = tour.step; i < steps.value.length; i++) {
    const found = find(steps.value[i].at);
    if (found) {
      tour.step = i;
      el = found;
      el.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' });
      await nextTick();
      measure();
      card.value && card.value.focus({ preventScroll: true });
      return;
    }
  }
  endTour();
}
const next = () => {
  if (tour.step >= steps.value.length - 1) return endTour();
  tour.step++;
  show();
};
const back = () => {
  if (tour.step === 0) return;
  // Walk back to the previous step that exists on the page.
  for (let i = tour.step - 1; i >= 0; i--) {
    if (find(steps.value[i].at)) {
      tour.step = i;
      return show();
    }
  }
};
function onKey(e) {
  if (!tour.active) return;
  if (e.key === 'Escape') endTour();
  // Enter on Back, Close or Next presses that button; it does not always mean "next"
  else if (e.key === 'Enter' && card.value && card.value.contains(e.target) && e.target.closest('button')) return;
  else if (e.key === 'Tab' && card.value) {
    // the page behind is covered, so the keyboard stays in the window (aria-modal)
    const b = [...card.value.querySelectorAll('button')];
    const at = b.indexOf(document.activeElement);
    if (e.shiftKey ? at <= 0 : at < 0 || at === b.length - 1) {
      e.preventDefault();
      b[e.shiftKey ? b.length - 1 : 0].focus();
    }
  }
  else if (e.key === 'ArrowRight' || e.key === 'Enter') {
    e.preventDefault();
    next();
  } else if (e.key === 'ArrowLeft') back();
}
let from = null; // the button that started the tour gets the focus back
watch(() => tour.active && tour.name, (on) => {
  if (on) {
    from = document.activeElement;
    window.addEventListener('keydown', onKey);
    setTimeout(show, 60);
  } else {
    window.removeEventListener('keydown', onKey);
    cancelAnimationFrame(raf);
    el = null;
    if (from && from !== document.body) focusBack(from);
    from = null;
  }
});
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey);
  cancelAnimationFrame(raf);
});
</script>

<template>
  <div v-if="tour.active && current" class="gt" data-test="tour">
    <div class="gt-catch"></div>
    <div v-if="box" class="gt-spot" :style="{ top: box.top + 'px', left: box.left + 'px', width: box.width + 'px', height: box.height + 'px' }" aria-hidden="true"></div>
    <div ref="card" class="gt-card" :class="pos.place" role="dialog" aria-modal="true" aria-labelledby="gt-title" tabindex="-1" :style="{ top: pos.top + 'px', left: pos.left + 'px', width: pos.width + 'px' }">
      <div class="gt-top">
        <span class="gt-count">{{ tour.step + 1 }} of {{ steps.length }}</span>
        <button type="button" class="gt-x" aria-label="Close the tour" data-test="tour-close" @click="endTour"><Icon name="x" /></button>
      </div>
      <h3 id="gt-title">{{ current.title }}</h3>
      <p>{{ current.text }}</p>
      <div class="gt-dots" aria-hidden="true"><i v-for="(s, i) in steps" :key="i" :class="{ on: i === tour.step, done: i < tour.step }"></i></div>
      <div class="gt-b">
        <button v-if="tour.step > 0" type="button" class="gt-back" @click="back">Back</button>
        <button type="button" class="gt-next" data-test="tour-next" @click="next">{{ tour.step >= steps.length - 1 ? 'Done' : 'Next' }}<Icon :name="tour.step >= steps.length - 1 ? 'check' : 'arrowRight'" /></button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.gt { position: fixed; inset: 0; z-index: 200; }
.gt-catch { position: absolute; inset: 0; }
.gt-spot { position: fixed; border-radius: 22px; box-shadow: 0 0 0 9999px rgba(3, 18, 16, .62), 0 0 0 2px var(--lime); pointer-events: none; transition: top .35s cubic-bezier(.2, .7, .2, 1), left .35s cubic-bezier(.2, .7, .2, 1), width .35s cubic-bezier(.2, .7, .2, 1), height .35s cubic-bezier(.2, .7, .2, 1); }
.gt-card { position: fixed; padding: 18px 18px 16px; border-radius: 22px; background: var(--surface); color: var(--text); box-shadow: 0 30px 70px -28px rgba(0, 0, 0, .6); outline: none; transition: top .35s cubic-bezier(.2, .7, .2, 1), left .35s cubic-bezier(.2, .7, .2, 1); }
.gt-top { display: flex; justify-content: space-between; align-items: center; }
.gt-count { color: var(--text-3); font: 600 var(--fs-small) var(--font); }
.gt-x { display: grid; place-items: center; width: 30px; height: 30px; border: 0; border-radius: 10px; background: none; color: var(--text-3); cursor: pointer; }
.gt-x:hover { background: var(--surface-2); color: var(--text); }
.gt-x :deep(.icon) { width: 16px; height: 16px; }
.gt-card h3 { margin: 4px 0 6px; font: 600 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); }
.gt-card p { margin: 0; color: var(--text-2); font-size: var(--fs-small); line-height: var(--lh-small); }
.gt-dots { display: flex; gap: 5px; margin: 14px 0 12px; }
.gt-dots i { width: 6px; height: 6px; border-radius: 6px; background: var(--border-strong); transition: width .25s, background-color .25s; }
.gt-dots i.done { background: var(--teal); }
.gt-dots i.on { width: 20px; background: var(--chip-on); }
.gt-b { display: flex; justify-content: flex-end; gap: 8px; }
.gt-back, .gt-next { display: inline-flex; align-items: center; gap: 7px; height: 40px; padding: 0 16px; border-radius: 999px; font: 600 var(--fs-small) var(--font); cursor: pointer; }
.gt-back { border: 1px solid var(--border); background: none; color: var(--text); }
.gt-next { border: 0; background: var(--ink-btn, var(--deep)); color: var(--ink-btn-fg, #fff); }
.gt-next:hover { background: var(--lime); color: var(--lime-ink); }
.gt-next :deep(.icon) { width: 16px; height: 16px; }
@media (prefers-reduced-motion: reduce) {
  .gt-spot, .gt-card, .gt-dots i { transition: none; }
}
</style>
