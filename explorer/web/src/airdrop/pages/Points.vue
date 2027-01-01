<script setup>
// What one address has collected, and the thing to do now: the check of the month, or the week. Without an address: the form.
import { computed, onBeforeUnmount, onMounted } from 'vue';
import Icon from '../../components/Icon.vue';
import { PageHead } from '../../components/Ui.js';
import { copy } from '../../lib/store.js';
import { dateText, short } from '../../lib/format.js';
import { testnetHref } from '../../lib/net.js';
import { LIMITS, ONCE, joinHash } from '../../lib/airdrop-plan.js';
import SeasonBoard from '../components/SeasonBoard.vue';
import StartForm from '../components/StartForm.vue';
import EarlySteps from '../components/EarlySteps.vue';
import { blocks, canJoin, checks, counted, day, forget, joined, load, look, needed, num, open, phase, rules, s, season, thisWeek } from '../state.js';

const now = Date.now() / 1000;
let timer = 0;
onMounted(() => { timer = setInterval(() => { if (!document.hidden && joined.value && !s.busy) look(s.row.address).catch(() => {}); }, 60000); });
onBeforeUnmount(() => clearInterval(timer));
const missing = computed(() => checks.value.find((c) => c.state === 'open') || null);
const weekText = computed(() => (phase.value === 'before' ? `Starts ${day(season.value.from)}` : phase.value === 'over' ? 'The season is over' : `Week ${s.row.week + 1} of ${rules.value.weeks}`));
const todo = computed(() => {
  const w = thisWeek.value, r = rules.value;
  return [
    { k: 'days', done: w.days >= r.daysPerWeek, name: `Transactions on ${r.daysPerWeek} days`, now: `${Math.min(w.days, r.daysPerWeek)} of ${r.daysPerWeek}` },
    { k: 'products', done: w.products.length > 0, name: 'Products used', now: w.products.length ? w.products.join(', ') : 'none yet' },
    { k: 'mined', done: w.mined >= r.miningDays, name: 'Days of mining', now: `${Math.min(w.mined, r.miningDays)} of ${r.miningDays}` },
    { k: 'points', done: false, name: 'Points of this week', now: num(w.points) },
  ];
});
const link = computed(() => (joined.value ? `${location.origin}/?i=${s.row.code}` : ''));
const CHECK = { done: 'done', open: 'to do', later: 'later', missed: 'missed', none: 'not needed' };
</script>

<template>
  <div>
    <PageHead :crumbs="false" title="Your points," :quiet="joined ? 'read from the chain.' : 'from your address.'" :sub="joined ? 'Counted again every few minutes. A day is shown once its blocks have been read.' : 'Paste the address you test with. It is all we need.'" />
    <div class="wrap desk pg-wrap">
      <div class="ad-top">
        <div class="ad-side">
          <section v-if="s.loading" class="card iv pg-act ad-wait" role="status" aria-label="Loading"><div class="skeleton" /><div class="skeleton" /><div class="skeleton" /></section>

          <section v-else-if="s.down" class="card iv pg-act" role="alert" data-test="ad-down">
            <h2>The points do not answer</h2>
            <p>{{ s.down }} Your points are safe: they are counted from the chain.</p>
            <div class="pg-do"><button class="btn primary pg-cta" type="button" @click="load(true)">Try again</button></div>
          </section>

          <section v-else-if="!open" class="card iv pg-act" data-test="ad-off">
            <h2>Joining opens soon</h2>
            <p>Points start on 1 February 2027. Use of the Testnet before that day does not count.</p>
          </section>

          <template v-else-if="joined">
            <section v-if="needed" class="card iv pg-act" data-test="ad-check">
              <h2>This month needs a check</h2>
              <p>Once in {{ rules.checkDays }} days we ask whether a person is here. Your days since {{ day((missing || checks[0]).from) }} count as soon as it is done.</p>
              <div class="pg-do">
                <a class="btn primary pg-cta" :href="`/join${joinHash(s.row.address)}`" data-test="ad-check-go">Do the check</a>
                <p class="pg-small">Possible until {{ day((missing || checks[0]).until - 1) }}. It takes a few seconds.</p>
              </div>
            </section>
            <section class="card pg-act ad-week" :class="{ iv: !needed }" data-test="ad-week">
              <template v-if="phase === 'before'">
                <h2>You have joined</h2>
                <p>Points start on 1 February 2027 at 00:00 UTC. Until then there is nothing you have to do.</p>
                <p>People who join with your link count already now.</p>
                <div class="pg-do"><a class="btn primary pg-cta" :href="testnetHref('app', '/faucet')">Get free test coins</a><p class="pg-small">A good first step: every transaction on the Testnet needs some.</p></div>
              </template>
              <template v-else-if="phase === 'over'">
                <h2>Thank you for testing</h2>
                <dl class="pg-rows"><div><dt>Weeks counted</dt><dd>{{ counted }} of {{ rules.weeks }}</dd></div><div><dt>Single tasks</dt><dd>{{ s.row.once.length }} of {{ ONCE.length }}</dd></div><div><dt>Human checks</dt><dd>{{ s.row.checks.done.length }} of {{ rules.checks }}</dd></div></dl>
                <p class="ad-calm"><b>What comes next.</b> The list of all addresses and their parts is published and stands open for at least 14 days, so that mistakes can be reported. Then the payments follow.</p>
              </template>
              <template v-else>
                <h2>{{ thisWeek.points ? 'This week counts' : 'This week' }}</h2>
                <dl class="pg-rows"><div v-for="t in todo" :key="t.k"><dt><Icon v-if="t.done" name="check" />{{ t.name }}<span v-if="t.done" class="ad-sr"> done</span></dt><dd>{{ t.now }}</dd></div></dl>
                <p v-if="needed" class="ad-calm"><b>Not all days are shown.</b> The days of this month appear here once its check is done.</p>
                <p v-else class="ad-calm"><b>{{ s.row.active ? 'You take part.' : 'Not active yet.' }}</b> {{ s.row.active ? 'You had a week with two days of use or mining, and every further week adds points.' : 'One week with two days of use, or two days of mining, is needed to get a share.' }}</p>
                <RouterLink v-if="!needed && !thisWeek.points" class="btn primary pg-cta" to="/tasks">Choose a task</RouterLink>
              </template>
            </section>
          </template>

          <section v-else class="card pg-act" data-test="ad-start">
            <h2>{{ phase === 'over' ? 'The season is over' : !canJoin ? 'Joining is closed for the moment' : phase === 'before' ? 'Join now, start on 1 February' : 'Join with your address' }}</h2>
            <p>{{ phase === 'over' ? 'Points were counted until 31 May 2027. Look up an address to see what it collected.' : !canJoin ? 'If you have joined already, you can look up your points.' : phase === 'before' ? 'Joining is possible today. What you do before 1 February 2027 does not count.' : 'What you do on the Testnet counts from the moment you join, until 31 May 2027.' }}</p>
            <div class="pg-do"><StartForm /></div>
          </section>
        </div>

        <section v-if="joined && !s.down && !s.loading" class="card pg-win ad-main" aria-label="Your progress" data-test="ad-progress">
          <div class="card-h"><h2>Your progress</h2><span class="ad-who"><span class="mono" :title="s.row.address">{{ short(s.row.address, 8, 6) }}</span><button class="pg-link ad-tap" type="button" data-test="ad-another" @click="forget">Another address</button></span></div>
          <div class="ad-left">
            <div class="ad-sum">
                <div class="big"><b data-test="ad-points">{{ num(s.row.testing) }}</b><span>points for testing</span></div>
                <div><b>{{ num(s.row.mining) }}</b><span>{{ s.row.mining === 1 ? 'day' : 'days' }} of mining</span></div>
                <div v-if="s.row.given"><b>{{ num(s.row.given) }}</b><span>for posts and memes</span></div>
                <div><b>{{ s.row.invites.active }}</b><span>invited, taking part</span></div>
              </div>
              <div class="ad-season">
                <div class="ad-cap"><span>{{ weekText }}</span><span>{{ counted }} {{ counted === 1 ? 'week' : 'weeks' }} of use counted</span></div>
                <ol class="ad-weeks" role="img" :aria-label="`${counted} of ${rules.weeks} weeks counted. ${weekText}.`"><li v-for="b in blocks" :key="b.i" :class="{ on: b.points, half: b.begun, now: b.now, past: b.past }" :style="b.points ? { '--s': (0.45 + 0.55 * b.share).toFixed(2) } : null" :title="`Week ${b.i + 1}: ${num(b.points)} points`" /></ol>
                <ol class="ad-checks" aria-label="Human checks"><li v-for="c in checks" :key="c.i" :class="c.state"><Icon v-if="c.state === 'done'" name="check" /><i v-else /><span>{{ dateText(c.from).slice(0, -5) }}<em><span v-if="!c.i" class="ad-hu">human </span>check {{ CHECK[c.state] }}</em></span></li></ol>
              </div>
          </div>
          <div v-if="phase !== 'over'" class="ad-inv" data-test="ad-invite">
            <div><b>Your invitation link</b><small>Up to {{ LIMITS.perInvite }} OYS for each new person who takes part, the quarter for GHAI included. {{ s.row.invites.joined }} joined so far.</small></div>
            <div class="ad-link"><span class="mono" data-test="ad-link">{{ link.replace(/^https?:\/\//, '') }}</span><button class="btn" type="button" aria-label="Copy your invitation link" @click="copy(link)">Copy</button></div>
          </div>
        </section>
        <section v-else class="card pg-win ad-main ad-empty"><SeasonBoard :now="now" /><p class="pg-cap">Every week that counts stands up on this board. The piece shows where the season is.</p></section>
      </div>
      <EarlySteps v-if="joined && phase !== 'over'" />
    </div>
  </div>
</template>

<style scoped>
.ad-top { display: grid; grid-template-columns: minmax(0, 7fr) minmax(0, 5fr); gap: 9px; }
.ad-top > * { min-width: 0; }
.ad-side { grid-column: 2; grid-row: 1; display: flex; flex-direction: column; gap: 9px; }
.ad-side > :last-child { flex: 1 1 auto; }
.ad-main { grid-column: 1; grid-row: 1; }
.ad-wait { min-height: 360px; }
.ad-wait .skeleton { height: 46px; border-radius: 14px; }

.ad-link { display: flex; align-items: center; gap: 8px; padding: 6px 6px 6px 18px; border: 1px solid var(--border-strong); border-radius: 999px; }
.ad-link > span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fs-mono); }
.ad-link .btn { flex: none; height: 44px; }

.ad-week .pg-cta { margin-top: auto; }
.pg-act > .pg-small:last-child { margin-top: auto; }
.ad-week .pg-do .pg-cta { margin-top: 0; }
.ad-who { display: flex; align-items: center; gap: 14px; color: var(--t2); font-size: var(--fs-mono); }
.ad-left { display: flex; flex-direction: column; flex: 1; justify-content: space-between; gap: 30px; padding: 26px; }
.ad-inv { display: flex; align-items: center; justify-content: space-between; gap: 12px 24px; padding: 16px 16px 16px 26px; border-top: 1px solid var(--hair); }
.ad-inv > :first-child { flex: 1 1 210px; min-width: 0; }
.ad-inv b { font-weight: 500; }
.ad-inv small { display: block; margin-top: 2px; color: var(--t3); line-height: 1.45; }
.ad-inv .ad-link { flex: 0 1 330px; min-width: 0; }
.ad-week dt .icon { width: 16px; height: 16px; margin-right: 8px; vertical-align: -3px; color: var(--ok); }
.ad-side .ad-calm { margin: 0; color: var(--t2); font-size: var(--fs-small); line-height: var(--lh-small); }
.ad-calm b { color: var(--t1); font-weight: 500; }
.ad-sum { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 14px 34px; }
.ad-sum b { display: block; font: 500 var(--fs-h2)/1 var(--display); letter-spacing: var(--ls-h2); font-variant-numeric: tabular-nums; }
.ad-sum .big { margin-right: auto; }
.ad-sum .big b { font-size: clamp(44px, 5vw, 64px); letter-spacing: -.05em; font-variant-numeric: normal; }
.ad-season { display: flex; flex-direction: column; flex: 1; }
.ad-sum span { display: block; margin-top: 8px; color: var(--t3); font-size: var(--fs-small); }
.ad-cap { display: flex; justify-content: space-between; gap: 12px; margin-bottom: 10px; color: var(--t2); font-size: var(--fs-small); }
.ad-tap { min-height: 40px; }
.ad-weeks { display: grid; grid-template-columns: repeat(17, minmax(0, 1fr)); gap: 4px; flex: 1; min-height: 42px; max-height: 120px; margin: 0; padding: 0; list-style: none; }
.ad-weeks li { border-radius: 6px; background: var(--cell); box-shadow: inset 0 0 0 1px var(--hair); }
.ad-weeks li.past:not(.on) { background: rgba(0, 0, 0, .22); }
.ad-weeks li.half { background: linear-gradient(0deg, rgba(169, 232, 203, .34) 50%, var(--cell) 50%); }
.ad-weeks li.on { background: linear-gradient(180deg, #d3f5e3 0 7px, #a9e8cb 7px); opacity: var(--s); box-shadow: none; }
.ad-weeks li.now { outline: 1.5px solid var(--t1); outline-offset: 2px; opacity: 1; }
.ad-checks { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 4px; margin: 14px 0 0; padding: 0; list-style: none; }
.ad-checks li { display: flex; gap: 8px; padding-top: 10px; border-top: 2px solid var(--hair-2); color: var(--t3); font-size: var(--fs-small); line-height: 1.35; }
.ad-checks li.done { border-color: #a9e8cb; }
.ad-checks li.open { border-color: var(--warn); color: var(--t1); }
.ad-checks .icon { flex: none; width: 15px; height: 15px; margin-top: 2px; color: var(--ok); }
.ad-checks i { flex: none; width: 7px; height: 7px; margin: 6px 4px 0; border-radius: 50%; border: 1px solid var(--t3); }
.ad-checks .open i { border-color: var(--warn); background: var(--warn); }
.ad-checks em { display: block; font-style: normal; color: var(--t3); }
.ad-checks .open em { color: var(--warn); }
.ad-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
.ad-empty { justify-content: space-between; }
.ad-empty :deep(.sb) { max-width: 560px; margin: 8px auto 0; }
@media (max-width: 1000px) {
  .ad-top { grid-template-columns: minmax(0, 1fr); }
  .ad-side, .ad-main { grid-column: 1; grid-row: auto; }
}
@media (max-width: 720px) {
  .ad-top, .ad-side { gap: 6px; }
  .ad-left { gap: 26px; padding: 20px 18px; }
  .ad-inv { display: grid; grid-template-columns: minmax(0, 1fr); padding: 16px 18px 18px; }
  .ad-sum { gap: 16px 28px; }
  .ad-sum .big { width: 100%; }
  .ad-weeks { gap: 3px; min-height: 32px; }
  .ad-weeks li { border-radius: 4px; }
  .ad-hu { display: none; }
  .card-h:has(.ad-who) { padding-block: 15px 12px; }
  .ad-who { width: 100%; justify-content: space-between; }
  .ad-checks li { display: block; }
  .ad-checks .icon, .ad-checks i { display: none; }
}
</style>
