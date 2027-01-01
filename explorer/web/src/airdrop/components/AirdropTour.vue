<script setup>
// The tour of the overview: five stops, each a light on one part of the page with a few words beside it. It starts once by itself after
// the terms and again with the button on the overview.
import { nextTick, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { tour } from '../gate.js';

const STOPS = [
  ['.ah :is(.sf, .ah-me, .ah-soon)', 'Start with your address', 'Type the address you want to test with, or take it from your wallet. A short human check follows, and you have joined.'],
  ['[data-test="ah-parts"]', 'Two parts', 'The tasks on the Testnet come first. The tasks on Mainnet follow later, with rules of their own.'],
  ['.ah-facts', 'Two days a week', 'Use one OysBio product on two days and the week counts. Mining counts too, in your browser or on a server. All tasks stand on the page Tasks.'],
  ['.desk .es, .desk [aria-label="The Early role"]', 'Be one of the first 10,000', 'Connect your Discord account once. The steps tick themselves, and your number comes by itself.'],
  ['[aria-label="How it is paid"]', 'When it is paid', 'The first payment comes at the listing, five more follow. What you have collected stands on the page Your points.'],
];
const at = ref(0), box = reactive({ x: 0, y: 0, w: 0, h: 0, seen: false }), card = ref(null), style = ref({}), calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const stops = STOPS.filter(([q]) => document.querySelector(q));
let raf = 0; const before = document.activeElement;
function follow() {
  const el = document.querySelector(stops[at.value]?.[0]), c = card.value;
  if (el && c) {
    const r = el.getBoundingClientRect(), pad = innerWidth < 720 ? 6 : 10, x = Math.max(6, r.left - pad), w = Math.min(innerWidth - 12, r.width + 2 * pad);
    Object.assign(box, { x, y: r.top - pad, w, h: r.height + 2 * pad, seen: true });
    if (innerWidth >= 720) {
      const below = box.y + box.h + 14, fits = below + c.offsetHeight < innerHeight - 16, above = box.y - c.offsetHeight - 14;
      style.value = { left: `${Math.min(innerWidth - c.offsetWidth - 20, Math.max(20, x))}px`, top: `${fits ? below : above > 80 ? above : innerHeight - c.offsetHeight - 20}px` };
    } else style.value = {};
  }
  raf = requestAnimationFrame(follow);
}
async function go(n) {
  if (n >= stops.length || n < 0) { end(); return; }
  at.value = n; await nextTick();
  const el = document.querySelector(stops[n][0]), r = el.getBoundingClientRect(), phone = innerWidth < 720, room = innerHeight - (phone ? card.value.offsetHeight + 20 : card.value.offsetHeight + 40);
  scrollTo({ top: Math.max(0, scrollY + r.top - Math.max(84, (room - r.height) / 2)), behavior: calm ? 'auto' : 'smooth' });
  card.value?.focus({ preventScroll: true });
}
function end() { tour.value = false; }
const key = (e) => { if (e.key === 'Escape') end(); else if (e.key === 'ArrowRight') go(Math.min(stops.length - 1, at.value + 1)); else if (e.key === 'ArrowLeft') go(Math.max(0, at.value - 1)); };
onMounted(() => { if (!stops.length) { end(); return; } document.addEventListener('keydown', key); go(0); follow(); });
onBeforeUnmount(() => { cancelAnimationFrame(raf); document.removeEventListener('keydown', key); scrollTo({ top: 0, behavior: calm ? 'auto' : 'smooth' }); nextTick(() => before?.focus?.({ preventScroll: true })); });
</script>

<template>
  <div v-if="stops.length" class="at-tour" data-test="tour">
    <i class="tr-light" :class="{ seen: box.seen }" aria-hidden="true" :style="{ transform: `translate(${box.x}px, ${box.y}px)`, width: `${box.w}px`, height: `${box.h}px` }" />
    <section ref="card" class="tr-card" role="dialog" aria-modal="true" aria-labelledby="tr-title" tabindex="-1" :style="style">
      <small>{{ at + 1 }} of {{ stops.length }}</small>
      <h2 id="tr-title">{{ stops[at][1] }}</h2>
      <p>{{ stops[at][2] }}</p>
      <div><button v-if="at < stops.length - 1" class="tr-skip" type="button" data-test="tour-skip" @click="end">Skip the tour</button><button v-if="at" class="btn" type="button" data-test="tour-back" @click="go(at - 1)">Back</button><button class="btn primary" type="button" data-test="tour-next" @click="go(at + 1)">{{ at < stops.length - 1 ? 'Next' : 'Done' }}</button></div>
    </section>
  </div>
</template>

<style scoped>
.at-tour { position: fixed; inset: 0; z-index: 350; overflow: hidden; }
.tr-light { position: absolute; top: 0; left: 0; border-radius: 28px; box-shadow: 0 0 0 1.5px #a9e8cb, 0 0 0 200vmax rgba(1, 12, 11, .74); opacity: 0; transition: opacity .25s; pointer-events: none; }
.tr-light.seen { opacity: 1; }
.tr-card { position: absolute; width: 380px; padding: 22px 24px 20px; border: 1px solid rgba(232, 246, 236, .16); border-radius: 22px; outline: 0; background: #0b3833; color: #f3f7ee; box-shadow: 0 24px 60px rgba(0, 10, 9, .5); }
.tr-card:focus-visible { outline: 0; }
.tr-card small { color: rgba(232, 246, 236, .62); font-size: var(--fs-small); font-variant-numeric: tabular-nums; }
.tr-card h2 { margin: 6px 0 6px; font: 500 22px/1.2 var(--display); letter-spacing: -.025em; }
.tr-card p { margin: 0 0 18px; color: rgba(232, 246, 236, .78); line-height: 1.5; text-wrap: pretty; }
.tr-card div { display: flex; align-items: center; justify-content: flex-end; gap: 8px; }
.tr-card .btn { height: 42px; padding: 0 20px; }
.tr-skip { height: 42px; margin-right: auto; padding: 0; border: 0; background: none; color: rgba(232, 246, 236, .74); font: inherit; font-size: var(--fs-small); cursor: pointer; }
.tr-skip:hover { color: #f3f7ee; }
@media (max-width: 719px) { .tr-card { inset: auto 10px max(10px, env(safe-area-inset-bottom)); width: auto; padding: 18px 20px; } }
</style>
