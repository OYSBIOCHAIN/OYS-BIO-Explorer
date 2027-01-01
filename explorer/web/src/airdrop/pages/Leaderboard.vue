<script setup>
// The leaderboard: the points of the airdrop and the work of the miners. The first three stand on blocks, the others are in the table.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { PageHead } from '../../components/Ui.js';
import { api } from '../../lib/api.js';
import { bigText } from '../../lib/miner.js';
import { tasksApi } from '../../lib/net.js';
import { wallet } from '../../lib/wallet.js';
import { day, miner, num, phase, s, season, words } from '../state.js';

const BOARDS = [['points', 'Airdrop points'], ['today', 'Mining today'], ['all', 'All-time mining']];
const on = ref(''), data = ref(null), down = ref('');
const which = computed(() => on.value || (s.loading ? '' : phase.value === 'on' || phase.value === 'over' ? 'points' : 'all'));
const mines = computed(() => which.value !== 'points');
const address = computed(() => (s.row && s.row.address) || (mines.value && miner.value) || wallet.account || '');
const many = computed(() => (data.value ? data.value[mines.value ? 'miners' : 'people'] || 0 : 0));
const score = (x) => (mines.value ? bigText(x.hashes) : num(x.points));
const unit = computed(() => (mines.value ? 'hashes' : 'points'));
const more = (x) => (mines.value ? `${num(x.solutions)} ${x.solutions === 1 ? 'solution' : 'solutions'}` : `${x.weeks} ${x.weeks === 1 ? 'week' : 'weeks'} counted`);
const items = computed(() => (data.value && data.value.items) || []);
const top = computed(() => [1, 0, 2].map((i) => ({ i, x: items.value[i] || null, h: [132, 92, 62][i] })));
const mine = (x) => !!data.value && !!data.value.me && data.value.me.address === x.address && data.value.me.rank === x.rank;
let asked = 0;
async function look() {
  const k = which.value, n = ++asked, a = address.value; if (!k) return;
  try { const r = await api(k === 'points' ? `/tasks/board${a ? `?address=${a}` : ''}` : `/mining/board?period=${k}${a ? `&address=${a}` : ''}`, tasksApi()); if (n === asked) { data.value = r; down.value = ''; } } catch (e) { if (n === asked) down.value = words(e); }
}
watch(which, () => { data.value = null; look(); });
watch(address, look);
let timer = 0;
onMounted(() => { look(); timer = setInterval(() => { if (!document.hidden) look(); }, 30000); });
onBeforeUnmount(() => clearInterval(timer));
</script>

<template>
  <div>
    <PageHead :crumbs="false" title="Leaderboard" quiet="who tests, who mines." sub="The 50 addresses in front. A place here gives nothing extra: the share of the airdrop follows the points." />
    <div class="wrap desk pg-wrap">
      <section class="card pg-win lb" aria-label="The first three">
        <div class="lb-bar"><div class="seg" role="group" aria-label="Board"><button v-for="[k, t] in BOARDS" :key="k" type="button" :class="{ on: which === k }" :aria-pressed="which === k" :data-test="`lb-${k}`" @click="on = k">{{ t }}</button></div></div>
        <ol class="lb-top" data-test="lb-top">
          <li v-for="{ i, x, h } in top" :key="i" :class="[`p${i + 1}`, { free: !x }]">
            <b class="mono">{{ x ? x.address : data ? 'Open place' : '…' }}</b><small v-if="x">{{ score(x) }} {{ unit }}</small><small v-if="x">{{ more(x) }}<template v-if="mine(x)">, you</template></small>
            <svg :viewBox="`0 0 200 ${76 + h}`" aria-hidden="true"><path class="l" :d="`M4 38 100 74V${74 + h}L4 ${38 + h}Z`" /><path class="r" :d="`M196 38 100 74V${74 + h}L196 ${38 + h}Z`" /><path class="t" d="M100 2 196 38 100 74 4 38Z" /><path class="e" d="M4 38 100 74 196 38M100 74V76" /><text transform="matrix(1 .375 0 1 52 0)" x="0" :y="56 + h / 2 + 15" text-anchor="middle">{{ i + 1 }}</text></svg>
          </li>
        </ol>
        <p v-if="down" class="lb-say" role="status">{{ down }}</p>
        <p v-else-if="data && !items.length" class="lb-say">{{ mines ? (which === 'today' ? 'No solution yet today. The first one takes the first place.' : 'The first solution takes the first place.') : phase === 'before' ? `Points are counted from ${day(season.from)}. Until then the three places are open.` : 'Points are on the board after the first two days of testing.' }} <RouterLink :to="mines ? '/mining' : '/tasks'">{{ mines ? 'Start mining' : 'See the tasks' }}</RouterLink></p>
      </section>

      <section v-if="data && items.length" class="card pg-win lb-me" aria-label="Your place">
        <template v-if="data.me"><span>Your place</span><b data-test="lb-me">{{ num(data.me.rank) }}</b><small>of {{ num(many) }}</small><small class="lb-end">{{ score(data.me) }} {{ unit }}, {{ more(data.me) }}</small></template>
        <template v-else><span>{{ num(many) }} {{ many === 1 ? 'address is' : 'addresses are' }} on this board.</span><RouterLink class="lb-end" :to="mines ? '/mining' : '/points'">{{ address ? (mines ? 'Mine to get your place' : 'See your points') : 'Enter your address to see your place' }}</RouterLink></template>
      </section>

      <section v-if="items.length > 3" class="card pg-win lb-list" aria-label="From the fourth place">
        <div class="table-wrap"><table data-test="lb-table">
          <thead><tr><th>Place</th><th>Address</th><th class="num lb-wide">{{ mines ? 'Solutions' : 'Testing' }}</th><th v-if="!mines" class="num lb-wide">Mining</th><th class="num">{{ mines ? 'Proven work' : 'Points' }}</th></tr></thead>
          <tbody><tr v-for="(x, i) in items.slice(3)" :key="i" :class="{ me: mine(x) }"><td>{{ x.rank }}</td><td class="mono">{{ x.address }}<span v-if="mine(x)" class="lb-you">you</span></td><td class="num lb-wide">{{ num(mines ? x.solutions : x.testing) }}</td><td v-if="!mines" class="num lb-wide">{{ num(x.mining) }}</td><td class="num">{{ score(x) }}</td></tr></tbody>
        </table></div>
      </section>

      <section class="card pg-help">
        <div><h3>How is it counted?</h3><p>{{ mines ? 'By the work in accepted solutions, paid ones and mining points together. What a miner says about itself does not count.' : 'Points for testing and days of mining together, for the months with a human check. The board is counted again every ten minutes.' }}</p></div>
        <div><h3>Does the first place win more?</h3><p>{{ mines ? 'No. For the airdrop a day of mining is one day, however fast the device is.' : 'There is no extra prize. At the end several addresses of one person count as one, so the board can still change.' }}</p></div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.lb-bar { display: flex; padding: 18px 26px; border-bottom: 1px solid var(--hair); }
.lb-top { display: grid; grid-template-columns: repeat(3, minmax(0, 220px)); gap: 0 28px; align-items: end; justify-content: center; margin: 0; padding: 44px 26px 0; list-style: none; }
.lb-top li { display: grid; justify-items: center; text-align: center; }
.lb-top b { font-weight: 500; font-size: 16px; }
.lb-top small { margin-top: 4px; color: var(--t3); font-size: var(--fs-small); line-height: 1.4; }
.lb-top b + small { color: var(--t1); }
.lb-top svg { display: block; width: 100%; margin-top: 18px; }
.lb-top .free b { color: var(--t3); font-family: var(--sans, inherit); font-weight: 400; }
.lb-top .t { fill: #2c8573; } .lb-top .l { fill: #115048; } .lb-top .r { fill: #0a3733; }
.lb-top .p1 .t { fill: #f3f1e4; } .lb-top .p1 .l { fill: #1d6c60; } .lb-top .p1 .r { fill: #114a43; }
.lb-top .free .t { fill: #17564d; }
.lb-top .e { fill: none; stroke: rgba(222, 255, 240, .28); stroke-width: 1.2; }
.lb-top text { fill: #f3f1e4; font: 500 46px/1 var(--display); letter-spacing: -.03em; }
.lb-top .free text { fill: rgba(243, 241, 228, .45); }
.lb-say { margin: 0; padding: 22px 26px 26px; border-top: 1px solid var(--hair); color: var(--t2); text-align: center; text-wrap: balance; }
.lb-say a, .lb-me a { display: inline-block; padding: 9px 0 9px 6px; }
.card.pg-win.lb-me { display: flex; flex-flow: row wrap; gap: 4px 14px; align-items: baseline; padding: 20px 26px; }
.lb-me span { color: var(--t2); }
.lb-me b { font: 500 32px/1 var(--display); letter-spacing: -.03em; font-variant-numeric: tabular-nums; }
.lb-me small { color: var(--t3); font-size: var(--fs-small); }
.lb-me .lb-end { margin-left: auto; }
.lb-list { padding: 10px 26px 14px; }
.lb-list table { width: 100%; }
.lb-list .num { text-align: right; font-variant-numeric: tabular-nums; }
.lb-list td:first-child { width: 90px; color: var(--t3); }
.lb-list th:first-child, .lb-list td:first-child { padding-left: 0; }
.lb-list th:last-child, .lb-list td:last-child { padding-right: 0; }
.lb-list .me td { color: var(--t1); background: rgba(222, 255, 240, .05); }
.lb-you { margin-left: 10px; color: var(--t3); font-family: var(--sans, inherit); }
@media (max-width: 720px) { .lb-wide { display: none; } .lb-bar { padding: 14px 12px; } .lb-top { gap: 0 8px; padding: 30px 12px 0; } .lb-top b { font-size: 12px; } .lb-list { padding: 8px 18px 12px; } .lb-list td:first-child { width: 58px; } .card.pg-win.lb-me { padding: 18px; } .lb-me .lb-end { margin-left: 0; } .lb-bar .seg { width: 100%; } .lb-bar .seg button { flex: 1; padding-inline: 6px; white-space: nowrap; } }
</style>
