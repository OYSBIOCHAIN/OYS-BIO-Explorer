<script setup>
// Mining points of an address and the button that turns them into test coins. The server pays the address itself, so nothing is signed.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { api, post } from '../../lib/api.js';
import { isAddress } from '../../lib/airdrop-plan.js';
import { tasksApi, testnetHref } from '../../lib/net.js';

const props = defineProps({ address: { type: String, default: '' }, rules: { type: Object, required: true } });
const p = ref(null), busy = ref(false), said = ref(''), bad = ref(false), tx = ref('');
const a = computed(() => (isAddress(props.address) ? props.address.trim() : ''));
const num = (v) => Number(v).toLocaleString('en-US', { maximumFractionDigits: 2 });
async function look() { const who = a.value; if (!who) { p.value = null; return; } try { const r = await api(`/mining/address/${who}`, tasksApi()); if (who === a.value) p.value = r.points || null; } catch { /* asked again in a moment */ } }
async function turn() {
  const who = a.value; busy.value = true; said.value = ''; tx.value = '';
  try { const r = await post('/mining/convert', { address: who }, tasksApi()); if (who !== a.value) { busy.value = false; return; } p.value = r.rest; tx.value = r.txHash; bad.value = false; said.value = `${num(r.amount)} tOYS for ${num(r.points)} points are on the way.`; } catch (e) { if (who === a.value) { bad.value = true; said.value = e.message; } look(); }
  busy.value = false;
}
let timer = 0;
onMounted(() => { look(); timer = setInterval(() => { if (!document.hidden && !busy.value) look(); }, 10000); });
onBeforeUnmount(() => clearInterval(timer));
watch(a, () => { p.value = null; said.value = ''; tx.value = ''; look(); });
</script>

<template>
  <section class="card pg-win mp" aria-label="Mining points">
    <div class="mp-have"><span>Mining points</span><b data-test="mp-have">{{ p ? num(p.have) : '0' }}</b><small>worth {{ p ? num(p.worth) : '0' }} tOYS</small></div>
    <div class="mp-how"><p>After the 20 paid solutions of a day your miner does not stop: each further solution is one mining point. {{ num(1 / Number(rules.value)) }} points are 1 tOYS, up to {{ num(rules.perDay) }} tOYS a day for one address, as long as the coins for everybody last that day.</p><small>Mining points turn into test coins only. They are not points of the airdrop.</small></div>
    <div class="mp-do">
      <button class="btn primary" type="button" data-test="mp-turn" :disabled="busy || !p || !p.now" @click="turn">{{ busy ? 'Sending…' : p && p.now ? `Turn into ${num(p.nowWorth)} tOYS` : p && p.have >= rules.min ? (p.leftToday < rules.min ? 'More from 00:00 UTC' : 'Not possible right now') : `From ${num(rules.min)} points` }}</button>
      <p v-if="said" role="status" :class="{ bad }">{{ said }} <a v-if="tx" :href="testnetHref('app', `/tx/${tx}`)">See it</a></p>
    </div>
  </section>
</template>

<style scoped>
.card.pg-win.mp { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 20px 44px; align-items: center; padding: 28px 26px; }
.mp-have { display: grid; gap: 4px; min-width: 130px; }
.mp-have span, .mp small { color: var(--t3); font-size: var(--fs-small); }
.mp-have b { font: 500 46px/1 var(--display); letter-spacing: -.04em; font-variant-numeric: tabular-nums; }
.mp-how p { max-width: 62ch; margin: 0 0 6px; color: var(--t2); line-height: 1.55; text-wrap: pretty; }
.mp-do { display: grid; gap: 8px; justify-items: stretch; max-width: 280px; }
.mp-do .btn { height: 52px; padding: 0 26px; justify-content: center; }
.mp-do p { margin: 0; color: var(--t2); font-size: var(--fs-small); line-height: 1.45; }
.mp-do p.bad { color: var(--t1); }
@media (max-width: 1000px) { .card.pg-win.mp { grid-template-columns: minmax(0, 1fr); } .mp-do { max-width: none; } }
@media (max-width: 720px) { .card.pg-win.mp { padding: 24px 18px; } }
</style>
