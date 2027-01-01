<script setup>
import { computed } from 'vue';
import { group } from '../../lib/format.js';
import { ALL, MAINNET, SEASON, TOTAL } from '../../lib/airdrop-plan.js';
import AirdropPayments from '../../components/AirdropPayments.vue';
import SeasonBoard from '../components/SeasonBoard.vue';
import StartForm from '../components/StartForm.vue';
import EarlySteps from '../components/EarlySteps.vue';
import { tour } from '../gate.js';
import { blocks, counted, joined, needed, num, open, phase, rules, s } from '../state.js';

const now = Date.now() / 1000;
const days = Math.ceil((SEASON.from - now) / 86400);
const when = computed(() => (now < SEASON.from ? (days === 1 ? 'Starts tomorrow' : `Starts in ${days} days`) : now < SEASON.to ? `Week ${Math.min(rules.value.weeks, Math.floor((now - SEASON.from) / 604800) + 1)} of ${rules.value.weeks}` : 'The season is over'));
</script>

<template>
  <div>
    <section class="wrap ah">
      <div class="ah-say">
        <h1>{{ group(ALL) }} OYS <em>for people who use OysBio.</em></h1>
        <p class="ah-lead">{{ group(TOTAL) }} for tasks on the Testnet, from 1 February to 31 May 2027. Then {{ group(MAINNET) }} for tasks on Mainnet. Your points decide your part.</p>
        <div v-if="joined" class="ah-me" data-test="ad-me">
          <p><b>{{ phase === 'before' ? 'You have joined.' : `${num(s.row.testing)} points for testing` }}</b> {{ phase === 'before' ? 'Points start on 1 February 2027 at 00:00 UTC.' : needed ? 'This month needs a human check.' : `${counted} ${counted === 1 ? 'week' : 'weeks'} counted.` }}</p>
          <RouterLink class="btn primary" to="/points">See your points</RouterLink>
        </div>
        <p v-else-if="!s.loading && !s.down && !open" class="ah-soon" data-test="ad-off">Joining opens soon. What you do before 1 February does not count, so you miss nothing.</p>
        <StartForm v-else />
        <button class="ah-tour" type="button" data-test="ah-tour" @click="tour = true">New here? Take the tour</button>
        <p v-if="s.down" class="ah-down" role="alert" data-test="ad-down">{{ s.down }} Points are safe: they are counted from the chain.</p>
      </div>
      <figure class="ah-board">
        <SeasonBoard :blocks="blocks" :now="now" />
        <figcaption><b>{{ when }}</b><span>17 weeks, then the listing</span></figcaption>
      </figure>
    </section>

    <div class="wrap desk pg-wrap">
      <section class="card pg-win" aria-label="Two parts" data-test="ah-parts">
        <div class="card-h"><h2>Two parts</h2><span class="tag-r">{{ group(ALL) }} OYS</span></div>
        <ol class="ah-parts">
          <li :style="{ '--n': TOTAL / MAINNET }"><i aria-hidden="true" /><span>Testnet tasks</span><b>{{ group(TOTAL) }} OYS</b><small>Test the products with free test coins from 1 February to 31 May 2027. Paid in six payments, the first at the listing.</small></li>
          <li style="--n: 1"><i aria-hidden="true" /><span>Mainnet tasks</span><b>{{ group(MAINNET) }} OYS</b><small>Use the products on the real network. Not open yet: the rules and the date are published before they start.</small></li>
        </ol>
      </section>
      <section class="card pg-win" aria-label="In short">
        <div class="pg-stats ah-facts">
          <div class="pg-stat"><span>A week counts</span><b>2 days of use</b><small>with one OysBio product in it</small></div>
          <div class="pg-stat"><span>Or mine</span><b>2 days of mining</b><small><RouterLink to="/mining" data-test="ah-mine">How to mine</RouterLink>, a faster device gives nothing more</small></div>
          <div class="pg-stat"><span>At the listing</span><b>300,000 OYS</b><small>planned for 1 July 2027, the rest until March 2029</small></div>
        </div>
      </section>
      <EarlySteps />
      <AirdropPayments wide />
    </div>
  </div>
</template>

<style scoped>
.ah { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.12fr); align-items: center; gap: 24px 40px; padding-block: 64px 56px; }
.ah h1 { max-width: 11em; margin: 0; font: 500 clamp(42px, 5.4vw, 72px)/1.02 var(--display); letter-spacing: -.045em; text-wrap: balance; }
.ah h1 em { display: block; font-style: normal; color: var(--t3); }
.ah-lead { max-width: 46ch; margin: 24px 0 30px; color: var(--t2); font-size: var(--fs-lead); line-height: var(--lh-lead); text-wrap: pretty; }
.ah-soon, .ah-down { max-width: 46ch; margin: 14px 0 0; color: var(--t2); }
.ah-me { display: grid; justify-items: start; gap: 18px; }
.ah-me p { margin: 0; color: var(--t2); }
.ah-me b { display: block; color: var(--t1); font: 500 var(--fs-h3)/1.3 var(--display); }
.ah-me .btn { height: 52px; padding: 0 26px; }
.ah-tour { min-height: 40px; margin-top: 14px; padding: 0; border: 0; background: none; color: var(--t2); font: inherit; text-decoration: underline; text-decoration-color: var(--link); text-underline-offset: 5px; cursor: pointer; }
.ah-tour:hover { color: var(--t1); }
.ah-board { margin: 0; }
.ah-board figcaption { display: flex; justify-content: center; gap: 6px 16px; flex-wrap: wrap; margin-top: 4px; color: var(--t3); font-size: var(--fs-small); }
.ah-board b { color: var(--t1); font-weight: 500; }
.ah-parts { display: flex; gap: 9px; margin: 0; padding: 24px 26px 28px; list-style: none; }
.ah-parts li { flex: var(--n) 1 0; min-width: 0; }
.ah-parts i { display: block; height: 10px; margin-bottom: 20px; border-radius: 5px; background: #a9e8cb; }
.ah-parts li + li i { background: none; box-shadow: inset 0 0 0 1.5px #a9e8cb; }
.ah-parts span, .ah-parts small { color: var(--t3); }
.ah-parts b { display: block; margin: 4px 0 8px; color: var(--t1); font: 500 var(--fs-h3)/1.2 var(--display); letter-spacing: -.02em; font-variant-numeric: tabular-nums; }
.ah-parts small { display: block; max-width: 48ch; line-height: 1.5; text-wrap: pretty; }
.ah-facts { --cols: 3; }
.ah-facts a { color: inherit; text-decoration: underline; text-decoration-color: var(--link); text-underline-offset: 4px; }
@media (max-width: 1000px) { .ah { grid-template-columns: minmax(0, 1fr); padding-block: 48px 36px; } .ah-board { max-width: 620px; margin-inline: auto; width: 100%; } }
@media (max-width: 720px) { .ah-parts { flex-direction: column; gap: 26px; padding: 20px 18px 24px; } .ah-parts li { flex: none; } .ah-parts li + li i { width: 50%; } .ah-facts { --cols: 1; } }
@media (max-width: 480px) { .ah { padding-block: 36px 28px; } .ah-facts { --cols: 1; } }
</style>
