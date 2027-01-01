<script setup>
// The miner of the page Mining, in the browser. It works for the address given by the page and sends to the Testnet server.
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { cores, bigText, rateText } from '../../lib/miner.js';
import { useMiningSession } from '../../lib/mining-session.js';
import { tasksApi } from '../../lib/net.js';
import { day, mining, phase, season } from '../state.js';

const props = defineProps({ address: { type: String, default: '' } });
const { info, goal, error, S, address, threads, valid, found, dayDone, endWait, session, ms, hasCard, useCard, start, stop, account, loadAccount } = useMiningSession({ server: tasksApi });
watch(() => props.address, (a) => { address.value = a.trim(); }, { immediate: true });
watch([() => ms.running, dayDone], ([on, waits]) => { mining.value = on ? 'on' : waits ? 'waits' : ''; });

const ready = computed(() => !!(info.value && info.value.enabled && info.value.relayer && !info.value.paused));
const free = computed(() => { // solutions of today: used and allowed
  const i = info.value, a = account.value; if (!i || !i.enabled || !a || a.freeLeftToday == null || a.boost) return null;
  const one = Number(i.work.reward), cap = Number(i.params.freeDailyCap); return one && cap ? { used: Math.round((cap - Number(a.freeLeftToday)) / one), all: Math.round(cap / one) } : null;
});
// Days are counted in UTC, and for one address: what was found yesterday or for another address is not today's
const utc = () => Math.floor(Date.now() / 86400e3), now = ref(utc()), read = ref(-1), lastDay = ref('');
const clock = setInterval(() => { if (now.value !== utc()) { now.value = utc(); loadAccount(); } }, 15000);
onBeforeUnmount(() => clearInterval(clock));
watch(account, () => { read.value = utc(); });
watch(() => session.solutions + session.points, () => { lastDay.value = `${address.value.toLowerCase()}|${utc()}`; });
const today = computed(() => (read.value === now.value && free.value && free.value.used > 0) || lastDay.value === `${address.value.toLowerCase()}|${now.value}`);
const counts = computed(() => (phase.value === 'before' ? `From ${day(season.value.from)}` : phase.value === 'over' ? 'Ended' : today.value ? 'Done' : 'Not yet')); // what is mined before the start pays test coins and no points
const wait = computed(() => { // the usual time for one solution at the speed of this device
  if (!ms.rate || !info.value || !goal.value) return ''; const sec = goal.value.hashesPerSolution / ms.rate;
  return sec < 90 ? `about ${Math.max(1, Math.round(sec))} seconds` : sec < 5400 ? `about ${Math.round(sec / 60)} minutes` : `about ${(sec / 3600).toFixed(1)} hours`;
});
const fill = computed(() => (cores() > 1 ? ((threads.value - 1) / (cores() - 1)) * 100 : 100));
const last = computed(() => found[0] || null);
const coin = (v) => Number(v).toLocaleString('en-US', { maximumFractionDigits: 4 });
</script>

<template>
  <div class="wm">
    <div class="wm-see">
      <div class="wm-rate"><span>{{ ms.running ? 'Mining now' : dayDone ? 'Waiting for the next day' : 'Your speed' }}</span><b data-test="wm-rate">{{ ms.running ? rateText(ms.rate) : '0 H/s' }}</b><small>{{ ms.running ? (wait ? `One solution takes ${wait} on average` : 'Measuring your device') : dayDone ? `Goes on by itself at ${dayDone}` : 'Press start and your device is measured' }}</small></div>
      <dl>
        <div><dt>Today for the airdrop</dt><dd :class="{ 'wm-ok': counts === 'Done' }">{{ counts }}</dd></div>
        <div><dt>Solutions today</dt><dd>{{ free ? `${free.used} of ${free.all}` : session.solutions }}</dd></div>
        <div><dt>Paid in this session</dt><dd>{{ coin(session.earned) }} {{ S }}</dd></div>
        <div v-if="session.points"><dt>Mining points in this session</dt><dd>{{ session.points }}</dd></div>
        <div><dt>Numbers tried</dt><dd>{{ bigText(ms.hashes) }}</dd></div>
      </dl>
    </div>
    <div class="wm-do">
      <p v-if="error" class="wm-note" role="alert">The Testnet server did not answer. It is asked again in a moment.</p>
      <p v-else-if="info && !ready" class="wm-note" role="status">Mining is paused on the Testnet at the moment.</p>
      <p v-if="dayDone" class="wm-note" role="status" data-test="wm-done"><b>All free solutions of today are found.</b> Leave this page open: mining goes on by itself at {{ dayDone }} your time.</p>
      <label class="wm-th"><span>Threads of your processor<b>{{ threads }} of {{ cores() }}</b></span><input v-model.number="threads" type="range" min="1" :max="cores()" step="1" :style="{ '--fill': `${fill}%` }"></label>
      <label v-if="hasCard" class="wm-card"><input v-model="useCard" type="checkbox" data-test="wm-gpu"><span><b>Use the graphics card too</b><small>{{ ms.card ? `Works on ${ms.card}` : ms.cardNote || 'Much faster than the processor' }}</small></span></label>
      <p v-else class="wm-note">This browser offers no graphics card to a page. Chrome and Edge do on most computers.</p>
      <button v-if="ms.running" class="btn wm-go" type="button" data-test="wm-stop" @click="stop">Stop mining</button>
      <button v-else-if="dayDone" class="btn wm-go" type="button" @click="endWait">Do not go on tomorrow</button>
      <button v-else class="btn primary wm-go" type="button" data-test="wm-start" :disabled="!valid || !ready" @click="start">{{ valid ? 'Start mining' : 'Enter your address first' }}</button>
      <p v-if="last && last.note" class="wm-note" role="status">Last solution: {{ last.status === 'paid' ? `paid ${last.note}` : last.note }}</p>
      <small>It goes on while you read the other pages of this site. The human check, a reload or a sleeping device stops it. Your device gets warm and uses more power.</small>
    </div>
  </div>
</template>

<style scoped>
.wm { display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr); margin-top: 22px; border-top: 1px solid var(--hair); }
.wm-see { display: flex; flex-direction: column; justify-content: space-between; gap: 30px; padding: 34px 26px 24px; border-right: 1px solid var(--hair); }
.wm-rate { display: grid; gap: 8px; }
.wm-rate span, .wm-rate small { color: var(--t3); font-size: var(--fs-small); }
.wm-rate b { font: 500 clamp(44px, 6vw, 76px)/1 var(--display); letter-spacing: -.045em; font-variant-numeric: tabular-nums; }
.wm dl { margin: 0; }
.wm dl div { display: flex; justify-content: space-between; gap: 16px; padding: 12px 0; border-top: 1px solid var(--hair); }
.wm dt { color: var(--t2); }
.wm dd { margin: 0; color: var(--t1); font-weight: 500; font-variant-numeric: tabular-nums; }
.wm .wm-ok { color: var(--ok); }
.wm-do { display: grid; align-content: center; gap: 18px; padding: 34px 26px; }
.wm-do > small { color: var(--t3); line-height: 1.5; }
.wm-note { margin: 0; color: var(--t2); line-height: 1.5; }
.wm-note b { color: var(--t1); font-weight: 500; }
.wm-th span { display: flex; justify-content: space-between; color: var(--t2); }
.wm-th b { color: var(--t1); font-weight: 500; }
.wm-th input { width: 100%; height: 40px; margin: 4px 0 0; accent-color: var(--ok); }
.wm-card { display: flex; align-items: center; gap: 12px; min-height: 44px; cursor: pointer; }
.wm-card input { flex: none; width: 20px; height: 20px; margin: 0; accent-color: var(--ok); }
.wm-card b { display: block; color: var(--t1); font-weight: 500; }
.wm-card small { color: var(--t3); }
.wm-go { height: 54px; justify-content: center; font-size: 16px; }
@media (max-width: 900px) { .wm { grid-template-columns: minmax(0, 1fr); } .wm-see { border-right: 0; border-bottom: 1px solid var(--hair); } }
@media (max-width: 720px) { .wm-see, .wm-do { padding: 24px 18px; } }
</style>
