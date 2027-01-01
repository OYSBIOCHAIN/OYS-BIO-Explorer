<script setup>
import { onMounted, ref } from 'vue';
import { api } from '../../lib/api.js';
import Icon from '../../components/Icon.vue';
import AppSign from '../../components/AppSign.vue';
import { PageHead } from '../../components/Ui.js';
import { group } from '../../lib/format.js';
import { tasksApi, testnetHref } from '../../lib/net.js';
import { MAINNET, ONCE, WEEKLY } from '../../lib/airdrop-plan.js';
import EarlySteps from '../components/EarlySteps.vue';
import { ICONS } from '../../lib/footer-links.js';
import { doneOnce, rules, usedNow } from '../state.js';

const DISCORD = ICONS.find((i) => i[0] === 'Discord')[1];

const least = ref(''); // the smallest stake, as the contract has it now
onMounted(async () => { try { const r = await api('/earn', tasksApi()); if (r.enabled) least.value = Number(r.minStake).toLocaleString('en-US', { maximumFractionDigits: 2 }); } catch { /* the page of the product says it too */ } });
</script>

<template>
  <div>
    <PageHead :crumbs="false" title="Two days a week" quiet="are enough." sub="Use any of these products on two days of a week and the week counts. A thousand transactions give no more than two calm days." />
    <div class="wrap desk pg-wrap">
      <section class="card pg-win" aria-label="What counts">
        <div class="pg-stats at-how">
          <div class="pg-stat"><span>A week gives</span><b>{{ rules.base }} points</b><small>with transactions on two days and one product</small></div>
          <div class="pg-stat"><span>Each product</span><b>+{{ rules.perProduct }} points</b><small>at most {{ rules.maxProducts }} products a week</small></div>
          <div class="pg-stat"><span>Weeks in a row</span><b>+10% each</b><small>for the weeks before it, up to double</small></div>
          <div class="pg-stat"><span>Before you start</span><b><a :href="testnetHref('app', '/faucet')">Free test coins</a></b><small>one visit to the faucet is enough for most tasks</small></div>
        </div>
      </section>
      <div class="at">
        <section class="card pg-win" aria-label="Every week">
          <div class="card-h"><h2>Every week</h2><span class="tag-r">{{ rules.perProduct }} points each</span></div>
          <ul class="at-list">
            <li v-for="t in WEEKLY" :key="t.key">
              <AppSign :name="t.key" /><div><b>{{ t.title }}</b><small>{{ t.text }}<template v-if="t.key === 'earn' && least">. At least {{ least }} tOYS</template></small></div>
              <span class="at-state"><template v-if="usedNow(t)"><Icon name="check" />This week</template></span>
              <a class="btn" :href="testnetHref(t.on, t.path)" :aria-label="`Open ${t.title} on the Testnet`" :data-test="`ad-open-${t.key}`">Open</a>
            </li>
          </ul>
        </section>
        <div class="pg-col">
          <section class="card pg-win" aria-label="Once">
            <div class="card-h"><h2>Once</h2></div>
            <ul class="at-list">
              <li v-for="t in ONCE" :key="t.key">
                <AppSign :name="t.key" /><div><b>{{ t.title }}</b><small>{{ t.text }}</small></div>
                <span class="at-state"><template v-if="doneOnce(t)"><Icon name="check" />Done</template><template v-else>+{{ rules.once[t.task] }}</template></span>
                <a class="btn" :href="testnetHref(t.on, t.path)" :aria-label="`${t.title}: open ${t.on === 'mail' ? 'OysBio Mail' : 'on the Testnet'}`" :data-test="`ad-open-${t.key}`">Open</a>
              </li>
            </ul>
          </section>
          <section class="card pg-win" aria-label="Mining">
            <div class="card-h"><h2>Mining</h2><span class="tag-r">browser, Linux, Windows</span></div>
            <ul class="at-list"><li><AppSign name="mining" /><div><b>Mine on the Testnet</b><small>A day with an accepted solution counts, at most {{ rules.miningDays }} a week. Mining has coins of its own.</small></div><span class="at-state" /><RouterLink class="btn" to="/mining" aria-label="How to mine on the Testnet" data-test="ad-open-mining">Open</RouterLink></li></ul>
          </section>
        </div>
      </div>
      <section class="card pg-win" aria-label="Create" data-test="at-create">
        <div class="card-h"><h2>Create</h2><span class="tag-r">#OysBioAirdrop</span></div>
        <div class="pg-stats at-how">
          <div class="pg-stat"><span>A meme on X</span><b>+3 points</b><small>or a picture of your own</small></div>
          <div class="pg-stat"><span>A post on X</span><b>+2 points</b><small>in your own words</small></div>
          <div class="pg-stat"><span>An article on Medium</span><b>+10 points</b><small>with your invitation link in it</small></div>
          <div class="pg-stat"><span>Then</span><b><a :href="DISCORD" target="_blank" rel="noopener">Send the link in Discord</a></b><small>channel “create”, our bot checks it by itself</small></div>
        </div>
        <p class="pg-cap">In seven days 2 posts, 2 memes and 1 article count. We look again after a day, and then the points are yours.</p>
      </section>
      <section class="card pg-win" aria-label="Mainnet tasks" data-test="at-mainnet">
        <div class="card-h"><h2>Mainnet tasks</h2><span class="tag-r">not open yet</span></div>
        <div class="pg-stats at-three">
          <div class="pg-stat"><span>Set aside</span><b>{{ group(MAINNET) }} OYS</b><small>on top of the 2,000,000 for the tasks above</small></div>
          <div class="pg-stat"><span>What they are</span><b>Use of the real network</b><small>OysBio products on Mainnet instead of the Testnet</small></div>
          <div class="pg-stat"><span>When</span><b>After the Testnet tasks</b><small>the rules and the date are published before they start</small></div>
        </div>
      </section>
      <EarlySteps />
    </div>
  </div>
</template>

<style scoped>
.at-how { --cols: 4; }
.at-three { --cols: 3; }
.at-how a { color: inherit; text-decoration: underline; text-decoration-color: var(--link); text-underline-offset: 5px; }
.at { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 9px; }
.at .pg-col > :first-child { flex: 1 1 auto; }
.at-list { display: flex; flex-direction: column; flex: 1; margin: 0; padding: 4px 26px; list-style: none; }
.at-list li { display: grid; grid-template-columns: 24px minmax(0, 1fr) auto auto; flex: 1 1 auto; align-items: center; gap: 4px 16px; padding: 15px 0; border-top: 1px solid var(--hair); }
.at-list li:first-child { border-top: 0; }
.at-list :deep(.sign) { color: #a9e8cb; }
.at-list b { display: block; font: 500 17px/1.3 var(--display); letter-spacing: -.02em; }
.at-list small { display: block; margin-top: 2px; color: var(--t3); line-height: 1.45; text-wrap: pretty; }
.at-list .btn { height: 42px; padding: 0 18px; font-size: var(--fs-small); }
.at-state { display: inline-flex; align-items: center; gap: 6px; color: var(--t2); font-size: var(--fs-small); font-variant-numeric: tabular-nums; white-space: nowrap; }
.at-state .icon { width: 15px; height: 15px; color: var(--ok); }
@media (max-width: 1000px) { .at { grid-template-columns: minmax(0, 1fr); } .at-how { --cols: 2; } }
@media (max-width: 720px) {
  .at { gap: 6px; }
  .at-list { padding: 2px 18px; }
  .at-list li { grid-template-columns: 24px minmax(0, 1fr) auto; gap: 4px 14px; }
  .at-list li > .btn { grid-column: 3; grid-row: 1 / span 2; }
  .at-list li > .at-state { grid-column: 2; grid-row: 2; }
  .at-list li > .at-state:empty { display: none; }
}
@media (max-width: 720px) { .at-three { --cols: 1; } }
@media (max-width: 480px) { .at-how { --cols: 1; } }
</style>
