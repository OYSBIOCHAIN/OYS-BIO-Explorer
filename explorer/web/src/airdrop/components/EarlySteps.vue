<script setup>
// The Early role, for the first 10,000: what has to be done, and what of it is done already. Nobody ticks anything here: our Discord bot
// reads the steps (early.js), and the number comes by itself after the last one.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import Icon from '../../components/Icon.vue';
import { group } from '../../lib/format.js';
import { ICONS } from '../../lib/footer-links.js';
import { EARLY } from '../../lib/airdrop-plan.js';
import { connect, e, follow } from '../early.js';
import { joined, s } from '../state.js';

const at = (name) => ICONS.find((i) => i[0] === name)[1];
const early = computed(() => (s.info && s.info.early) || { given: 0, most: EARLY, open: false });
const r = computed(() => (joined.value && e.r) || null);
const mine = computed(() => (joined.value && (s.row.early || (r.value && r.value.n && !r.value.resting ? { n: r.value.n } : null))) || null);
const left = computed(() => Math.max(0, early.value.most - early.value.given));
const steps = computed(() => {
  const q = r.value || {}, x = !!q.x;
  return [
    { k: 'join', name: 'Join the airdrop with your address', done: joined.value },
    { k: 'discord', name: 'Join our Discord and pass its human check', done: !!q.human, hint: q.here === false ? 'We do not see you there yet.' : q.here && q.human === false ? 'You are in. Now press Verify in the channel “verify”.' : '', go: 'Discord' },
    { k: 'x', name: 'Link your X account in Discord', done: x, hint: r.value && q.x === false ? 'In Discord: User Settings, Connections. Then connect again here.' : '' },
    { k: 'follow', name: 'Follow @OysBioChain on X', done: x && (q.follow === 'yes' || q.follow === 'unchecked'), hint: q.follow === 'no' ? 'We do not see you among the followers yet.' : '', go: 'X' },
  ];
});
const card = ref(null);
let stop = null;
onMounted(() => { stop = follow(); if (e.back) { e.back = false; setTimeout(() => card.value && card.value.scrollIntoView({ block: 'center' }), 300); } });
onBeforeUnmount(() => stop && stop());
</script>

<template>
  <section ref="card" class="card pg-win es" aria-label="Early" data-test="early">
    <div class="es-in">
      <div class="es-say">
        <h2>The Early role <em>for the first {{ group(early.most) }}</em></h2>
        <p v-if="mine" data-test="early-mine">You are Early number {{ group(mine.n) }}. Stay in our Discord and take part in the season, then this part is yours.</p>
        <p v-else-if="r && r.resting">Your number {{ group(r.n) }} is resting, because we do not see you among our followers. Follow again and it comes back.</p>
        <p v-else-if="early.open && !left">All {{ group(early.most) }} places are taken.</p>
        <p v-else-if="early.open && r">We look by ourselves every few seconds. Your number comes when all four steps are done.</p>
        <p v-else-if="early.open">{{ group(left) }} places are free. Connect your Discord once, and the steps are read by themselves.</p>
        <p v-else>The role opens in our Discord soon. Joining the airdrop and the server is possible today.</p>
        <p v-if="e.msg && !mine" class="es-msg" role="status" data-test="early-msg">{{ e.msg }}</p>
        <button v-if="joined && early.open && left && !mine && (!r || !r.x || r.why)" class="btn primary" type="button" :disabled="e.busy" data-test="early-connect" @click="connect">{{ e.busy ? 'One moment…' : r ? 'Connect again' : 'Connect Discord' }}</button>
        <p v-if="joined && early.open && left && !mine && !r" class="es-fine">You allow it on discord.com. We read your Discord number and your linked X account, once.</p>
      </div>
      <p v-if="mine" class="es-no" aria-hidden="true">{{ String(mine.n).padStart(5, '0') }}</p>
      <ol v-else class="es-steps" aria-live="polite">
        <li v-for="t in steps" :key="t.k" :class="{ on: t.done }" :data-test="`early-${t.k}`"><span>{{ t.name }}<small v-if="t.hint && !t.done">{{ t.hint }}</small></span>
          <em v-if="t.done"><Icon name="check" />done</em><RouterLink v-else-if="t.k === 'join'" to="/points">Join</RouterLink><a v-else-if="t.go" :href="at(t.go)" target="_blank" rel="noopener">Open {{ t.go }}</a></li>
      </ol>
    </div>
  </section>
</template>

<style scoped>
.es-in { display: grid; grid-template-columns: minmax(0, 5fr) minmax(0, 7fr); gap: 20px 56px; align-items: center; padding: 34px 36px; }
.es h2 { margin: 0; font: 500 var(--fs-h2)/var(--lh-h2) var(--display); letter-spacing: var(--ls-h2); text-wrap: balance; }
.es h2 em { font-style: normal; color: var(--t3); }
.es p { margin: 12px 0 0; max-width: 44ch; color: var(--t2); line-height: var(--lh-body); text-wrap: pretty; }
.es-steps { margin: 0; padding: 0; list-style: none; counter-reset: s; }
.es-steps li { display: grid; grid-template-columns: 30px minmax(0, 1fr) auto; align-items: center; min-height: 52px; padding: 6px 0; border-top: 1px solid var(--hair); counter-increment: s; }
.es-steps li:first-child { border-top: 0; }
.es-steps li::before { content: counter(s); font: 500 var(--fs-mono) var(--mono); color: var(--t3); }
.es-steps a { display: inline-flex; align-items: center; min-height: 40px; padding-left: 16px; color: var(--t1); font-size: var(--fs-small); font-weight: 500; text-decoration: underline; text-decoration-color: var(--link); text-underline-offset: 4px; }
.es-steps em { display: inline-flex; align-items: center; gap: 6px; font-style: normal; color: var(--ok); font-size: var(--fs-small); }
.es-steps em .icon { width: 15px; height: 15px; }
.es-steps small { display: block; margin-top: 2px; color: var(--t3); line-height: 1.45; }
.es .btn { height: 48px; margin-top: 20px; padding: 0 24px; }
.es .es-msg { color: #ffd9a8; }
.es .es-fine { margin-top: 10px; color: var(--t3); font-size: var(--fs-small); line-height: var(--lh-small); }
.es .es-no { max-width: none; margin: 0; color: #a9e8cb; font: 500 clamp(44px, 5vw, 64px)/1 var(--mono); letter-spacing: -.02em; text-align: right; }
@media (max-width: 900px) { .es .es-no { text-align: left; } .es-in { grid-template-columns: minmax(0, 1fr); } }
@media (max-width: 720px) { .es-in { padding: 24px 18px 14px; } }
</style>
