<script setup>
// Before the site opens: the airdrop coming down, then the terms, then the button that approves them. Shown once in a browser.
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import BrandLogo from '../../components/BrandLogo.vue';
import { group } from '../../lib/format.js';
import { ALL, MAINNET, TOTAL } from '../../lib/airdrop-plan.js';
import { TERMS, approve, firstTour, gate } from '../gate.js';

const route = useRoute(), first = gate.value === 'first', step = ref(first ? 'hello' : 'terms'), yes = ref(false), leaving = ref(false), flat = ref(false), stage = ref(null), head = ref(null), room = document.documentElement;
let drop = null, gone = false;
const before = document.activeElement;
onMounted(async () => {
  document.addEventListener('keydown', onEsc);
  room.style.overflow = 'hidden'; head.value?.focus({ preventScroll: true });
  try { const { createDrop } = await import('../drop3d.js'); if (gone) return; drop = createDrop(stage.value); drop?.terms(step.value === 'terms'); } catch { /* the drawing below stands in for it */ }
  flat.value = !drop;
});
onBeforeUnmount(() => { document.removeEventListener('keydown', onEsc); gone = true; room.style.overflow = ''; drop?.dispose(); if (!first) before?.focus?.(); });
async function read() { step.value = 'terms'; drop?.terms(true); await nextTick(); head.value?.focus({ preventScroll: true }); }
async function enter() {
  if (leaving.value || !yes.value) return;
  approve(); leaving.value = true; drop?.terms(false); await drop?.open(); gate.value = '';
  if (route.name === 'a-home') setTimeout(firstTour, 700);
}
const onEsc = (e) => { if (e.key === 'Escape') close(); };
const close = () => { if (!first) gate.value = ''; };
</script>

<template>
  <div class="ag" :class="[step, { leaving }]" role="dialog" aria-modal="true" aria-labelledby="ag-title" data-test="ag">
    <div ref="stage" class="ag-stage" aria-hidden="true">
      <svg v-if="flat" viewBox="0 0 240 300" fill="none" stroke="#a9e8cb" stroke-width="2" stroke-linejoin="round"><path d="M30 110a90 76 0 0 1 180 0q-15-12-30 0-15-12-30 0-15-12-30 0-15-12-30 0-15-12-30 0-15-12-30 0ZM30 110l62 100M90 110l8 100M150 110l-8 100M210 110l-62 100" /><path d="M86 210h68v56H86zM86 226h68" fill="#0c5f5a" /></svg>
    </div>
    <BrandLogo class="ag-logo" tone="on-dark" :height="20" />
    <div class="ag-side">
      <section v-if="step === 'hello'" class="ag-hello">
        <h1 id="ag-title" ref="head" tabindex="-1">The OysBio airdrop <em>{{ group(ALL) }} OYS in two parts.</em></h1>
        <p>{{ group(TOTAL) }} for tasks on the Testnet, {{ group(MAINNET) }} for tasks on Mainnet. Read the terms first, then come in.</p>
        <button class="ag-go" type="button" data-test="ag-read" @click="read">Read the terms</button>
      </section>
      <section v-else class="ag-terms">
        <h1 id="ag-title" ref="head" tabindex="-1">Terms and conditions</h1>
        <ol tabindex="0" aria-label="Terms and conditions" data-test="ag-terms"><li v-for="[title, text] in TERMS" :key="title"><b>{{ title }}</b><p>{{ text }}</p></li><li class="ag-all"><p>All figures and rules are in the <a href="https://oys.bio/tokenomics#the-airdrop" target="_blank" rel="noopener">tokenomics</a>.</p></li></ol>
        <form v-if="first" @submit.prevent="enter">
          <label><input v-model="yes" type="checkbox" :disabled="leaving" data-test="ag-yes"><span>I have read the terms and I agree to them.</span></label>
          <button class="ag-go" type="submit" :disabled="!yes || leaving" data-test="ag-enter">{{ leaving ? 'Opening…' : 'Approve and enter' }}</button>
        </form>
        <div v-else class="ag-close"><button class="ag-go" type="button" data-test="ag-close" @click="close">Close</button></div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.ag { position: fixed; inset: 0; z-index: 400; overflow: hidden; color: #f3f7ee; background: radial-gradient(60% 70% at 72% 46%, #0d4a44 0%, #06302c 42%, #031513 100%); transition: opacity .45s ease; }
.ag-stage, .ag-stage :deep(canvas) { position: absolute; inset: 0; width: 100%; height: 100%; }
.ag-stage svg { position: absolute; right: 14%; top: 20%; height: 56%; }
.ag-logo { position: absolute; top: 34px; left: max(40px, calc(50vw - 640px)); }
.ag-side { position: absolute; inset: 0 auto 0 max(40px, calc(50vw - 640px)); display: grid; align-items: center; width: min(46vw, 560px); padding: 92px 0 40px; pointer-events: none; }
.ag-side > section { pointer-events: auto; min-width: 0; animation: ag-in .5s cubic-bezier(.2, .7, .2, 1) both; transition: opacity .3s, transform .3s; }
.ag h1 { margin: 0; outline: 0; font: 500 clamp(40px, 5vw, 68px)/1.04 var(--display); letter-spacing: -.045em; text-wrap: balance; }
.ag h1 em { display: block; font-style: normal; color: rgba(232, 246, 236, .62); }
.ag-hello p { max-width: 40ch; margin: 24px 0 32px; color: rgba(232, 246, 236, .78); font-size: 18px; line-height: 1.55; text-wrap: pretty; }
.ag-go { height: 54px; padding: 0 28px; border: 0; border-radius: 27px; background: #b9f055; color: #072e2b; font: 500 16px/1 var(--display); cursor: pointer; transition: background .2s, opacity .2s; }
.ag-go:hover:not(:disabled) { background: #c9f57a; }
.ag-go:disabled { opacity: .4; cursor: default; }
.ag :is(.ag-go, input, a, ol):focus-visible { outline: 2px solid #f3f7ee; outline-offset: 3px; }
.ag-terms { display: grid; grid-template-rows: auto minmax(0, 1fr) auto; max-height: calc(100dvh - 132px); border: 1px solid rgba(232, 246, 236, .12); border-radius: 26px; background: rgba(4, 30, 27, .86); overflow: hidden; }
.ag-terms h1 { padding: 28px 30px 20px; font-size: 30px; letter-spacing: -.03em; }
.ag-terms ol { margin: 0; padding: 0 30px; overflow-y: auto; overscroll-behavior: contain; list-style: none; border-block: 1px solid rgba(232, 246, 236, .1); scrollbar-width: thin; scrollbar-color: rgba(232, 246, 236, .3) transparent; }
.ag-terms li { padding: 16px 0; border-top: 1px solid rgba(232, 246, 236, .08); }
.ag-terms li:first-child { border-top: 0; }
.ag-terms b { font: 500 17px/1.35 var(--display); letter-spacing: -.01em; }
.ag-terms p { margin: 4px 0 0; color: rgba(232, 246, 236, .74); font-size: 15px; line-height: 1.55; text-wrap: pretty; }
.ag-terms a { color: #f3f7ee; text-underline-offset: 4px; }
.ag-terms form, .ag-close { display: grid; gap: 16px; padding: 20px 30px 26px; }
.ag-terms label { display: flex; align-items: center; gap: 12px; min-height: 40px; font-size: 16px; cursor: pointer; }
.ag-terms input { flex: none; width: 22px; height: 22px; margin: 0; appearance: none; border: 1.5px solid #a9e8cb; border-radius: 6px; background: transparent; cursor: pointer; }
.ag-terms input:checked { border-color: #b9f055; background: #b9f055; }
.ag-terms input:checked::before { content: ''; display: block; width: 6px; height: 11px; margin: 1.5px auto 0; border: solid #072e2b; border-width: 0 2.2px 2.2px 0; transform: rotate(42deg); }
.ag-logo { transition: opacity .25s; }
.ag.leaving .ag-logo { opacity: 0; }
.ag.leaving .ag-side > section { opacity: 0; transform: translateY(12px); }
.ag-leave-active { transition: opacity .45s ease; }
.ag-leave-to { opacity: 0; }
@keyframes ag-in { from { opacity: 0; transform: translateY(14px); } }
@media (max-width: 899px) {
  .ag { background: radial-gradient(90% 46% at 50% 28%, #0d4a44 0%, #06302c 46%, #031513 100%); }
  .ag-stage svg { right: auto; left: 50%; top: 9%; height: 42%; transform: translateX(-50%); }
  .ag-logo { top: 22px; left: 20px; }
  .ag-side { inset: auto 0 0; width: auto; padding: 0 20px max(28px, env(safe-area-inset-bottom)); }
  .ag.terms .ag-side { padding: 0; }
  .ag.terms:not(.leaving) .ag-logo { display: none; }
  .ag h1 { font-size: clamp(34px, 9.4vw, 52px); }
  .ag-hello p { margin: 16px 0 24px; font-size: 16.5px; }
  .ag-go { width: 100%; }
  .ag-terms { max-height: 72dvh; border-width: 1px 0 0; border-radius: 26px 26px 0 0; background: rgba(4, 30, 27, .95); }
  .ag-terms h1 { padding: 22px 20px 16px; font-size: 26px; }
  .ag-terms ol { padding: 0 20px; }
  .ag-terms form, .ag-close { gap: 12px; padding: 14px 20px max(20px, env(safe-area-inset-bottom)); }
}
@media (max-height: 560px) and (max-width: 899px) { .ag-stage { opacity: .35; } .ag-terms { max-height: 88dvh; } }
@media (prefers-reduced-motion: reduce) { .ag-side > section { animation: none; } .ag, .ag-leave-active, .ag-side > section { transition: none; } }
</style>
