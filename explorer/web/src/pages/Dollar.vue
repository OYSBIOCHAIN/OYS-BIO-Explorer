<script setup>
// Exchange USDC on Base and OYSD on OysBio, one for one, and see what is under way for the connected wallet.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { PageHead } from '../components/Ui.js';
import { isTestnet } from '../lib/store.js';
import { explorerHref } from '../lib/net.js';
import { wallet, connect, hasWallet, sendOnChain, sendTransaction, waitForReceipt, walletError } from '../lib/wallet.js';
import { BASE, LEAST, RESERVE, giveBack, money, payIn, plainMoney, problem, status, toUnits } from '../lib/dollar.js';

const way = ref('in');
const text = ref('');
const mine = ref(null);
const late = ref('');
const busy = ref('');
const msg = ref(null); // { bad, text, href }
const fresh = ref(null); // a payment just sent that the server has not seen yet
let timer = 0;

const inward = computed(() => way.value === 'in');
const from = computed(() => (inward.value ? 'USDC' : 'OYSD'));
const into = computed(() => (inward.value ? 'OYSD' : 'USDC'));
const amount = computed(() => toUnits(text.value));
const why = computed(() => (text.value && amount.value === null ? 'Write a number, for example 25.' : mine.value ? problem(way.value, amount.value, mine.value) : ''));
const has = computed(() => (mine.value ? BigInt(inward.value ? mine.value.usdc : mine.value.oysd) : null));
const ready = computed(() => !!mine.value && amount.value !== null && !why.value && !busy.value);
const rows = computed(() => {
  if (!mine.value) return [];
  const seen = new Set(mine.value.in.map((x) => x.hash));
  const list = mine.value.in.map((x) => ({ key: x.hash, title: `${money(x.amount)} USDC to OYSD`, href: `${BASE.explorer}/tx/${x.hash}`, at: { seen: 1, final: 2, done: 3 }[x.state], steps: ['Sent', 'Final on Base', 'OYSD in your wallet'] })).reverse();
  if (fresh.value && !seen.has(fresh.value.hash)) list.unshift({ key: fresh.value.hash, title: `${money(fresh.value.amount)} USDC to OYSD`, href: `${BASE.explorer}/tx/${fresh.value.hash}`, at: 1, steps: ['Sent', 'Final on Base', 'OYSD in your wallet'] });
  return [...mine.value.out.map((x) => ({ key: `r${x.id}`, title: `${money(x.amount)} OYSD to USDC`, href: x.hash ? `${BASE.explorer}/tx/${x.hash}` : '', at: x.hash ? 2 : 1, steps: ['OYSD given back', 'USDC sent on Base'] })).reverse(), ...list];
});
// what the step under way is waiting for
const waits = (s) => (s === 'Final on Base' ? 'Waiting for Base, up to 25 minutes after you paid' : 'Waiting for OysBio to confirm it');
const waiting = computed(() => rows.value.some((r) => r.at < r.steps.length));

async function read() {
  const who = wallet.account;
  if (!who || isTestnet()) { mine.value = null; return; }
  try { const x = await status(who); if (who === wallet.account) { mine.value = x; late.value = ''; } } catch (e) { late.value = e.message; }
}
onMounted(() => { read(); timer = setInterval(() => { if (!document.hidden) read(); }, 20000); });
onBeforeUnmount(() => clearInterval(timer));
watch(() => wallet.account, () => { mine.value = null; fresh.value = null; msg.value = null; read(); });
watch(way, () => { text.value = ''; msg.value = null; });

async function go() {
  msg.value = null;
  if (!wallet.account) { try { await connect(); } catch (e) { msg.value = { bad: true, text: walletError(e) }; } return; }
  if (!ready.value) return;
  const n = amount.value, me = wallet.account, isIn = inward.value;
  busy.value = 'Confirm in your wallet…';
  try {
    const hash = isIn ? await sendOnChain(BASE, { ...payIn(n), gas: 'estimate', expect: me }) : await sendTransaction({ ...giveBack(n, me), gas: 'estimate', expect: me });
    const href = isIn ? `${BASE.explorer}/tx/${hash}` : explorerHref(`/tx/${hash}`);
    busy.value = 'Waiting for the network…';
    const r = await waitForReceipt(hash, isIn ? { timeoutMs: 120000, viaWallet: true } : { timeoutMs: 120000 });
    if (r && parseInt(r.status, 16) !== 1) msg.value = { bad: true, text: 'The network refused the transaction. Nothing was exchanged.', href };
    else {
      if (isIn) fresh.value = { hash, amount: n };
      text.value = '';
      msg.value = { text: !r ? 'Sent, but not confirmed yet. Do not send it again; look at the transaction.' : isIn ? `${money(n)} USDC sent. Your OYSD follow; you can close this page.` : `${money(n)} OYSD given back. Your USDC follow; you can close this page.`, href };
      setTimeout(read, 3000);
    }
  } catch (e) { msg.value = { bad: true, text: walletError(e) }; } finally { busy.value = ''; }
}
</script>

<template>
  <div>
    <PageHead :crumbs="['Payments', 'OysBio Dollar']" title="One dollar." quiet="On Base or on OysBio."
      sub="Exchange USDC on Base for OYSD on OysBio, and back. One for one, without an exchange fee." />
    <div class="wrap desk pg-wrap">
      <p v-if="isTestnet()" class="card pg-small od-test">The OysBio Dollar is on Mainnet. Change the network at the top of the page.</p>
      <div v-else class="pg-deal od" :class="{ long: rows.length > 1 }">
        <form class="card iv pg-act" aria-label="Exchange" @submit.prevent="go">
          <div class="od-way" role="group" aria-label="Direction">
            <button type="button" :aria-pressed="inward" :disabled="!!busy" data-test="way-in" @click="way = 'in'">USDC to OYSD</button>
            <button type="button" :aria-pressed="!inward" :disabled="!!busy" data-test="way-out" @click="way = 'out'">OYSD to USDC</button>
          </div>
          <label class="field od-sum"><span>You give, in <i class="sy">{{ from }}</i></span>
            <input v-model="text" inputmode="decimal" autocomplete="off" spellcheck="false" maxlength="20" placeholder="0" :aria-invalid="!!why" aria-describedby="od-e" data-test="amount"></label>
          <p v-if="has !== null" class="pg-small od-has">You have {{ money(has) }} {{ from }}<template v-if="inward"> on Base</template>.
            <button v-if="has >= LEAST" type="button" class="od-tl" data-test="all" @click="text = plainMoney(has)">Use all</button></p>
          <p v-if="why" id="od-e" class="pg-small t-bad" role="status" data-test="why">{{ why }}</p>
          <dl class="od-facts">
            <div><dt>You get</dt><dd data-test="get">{{ amount ? money(amount) : '0' }} {{ into }}, in the same wallet</dd></div>
            <div><dt>Network</dt><dd>{{ inward ? 'You pay on Base and receive on OysBio' : 'You pay on OysBio and receive on Base' }}</dd></div>
            <div><dt>Time</dt><dd>{{ inward ? 'Base needs up to 25 minutes to make a payment final. Then OysBio confirms it by hand' : 'OysBio confirms every payout by hand, so it is not instant' }}</dd></div>
          </dl>
          <button type="submit" class="btn primary od-go" :disabled="!!busy || (!!wallet.account && !ready) || (!wallet.account && !hasWallet())" data-test="go">{{ busy || (!wallet.account ? 'Connect wallet' : `Exchange for ${into}`) }}</button>
          <p v-if="!wallet.account && !hasWallet()" class="pg-small">No wallet found in this browser. Open this page in the browser inside your wallet app.</p>
          <p v-if="late && !mine" class="pg-small" role="status">{{ late }}</p>
          <p v-if="msg" class="pg-small" :class="{ 't-bad': msg.bad }" role="status" data-test="msg">{{ msg.text }} <a v-if="msg.href" :href="msg.href" target="_blank" rel="noopener">See the transaction</a></p>
        </form>

        <section class="card od-out" aria-label="Your exchanges" aria-live="polite">
          <template v-if="rows.length">
            <h2>Your exchanges</h2>
            <article v-for="r in rows" :key="r.key" data-test="row">
              <h3>{{ r.title }}</h3>
              <p v-if="r.at === r.steps.length" class="od-done">Done</p>
              <ol v-else><li v-for="(s, i) in r.steps" :key="s" :class="{ done: i < r.at, now: i === r.at }">{{ s }}<small v-if="i === r.at">{{ waits(s) }}</small></li></ol>
              <a v-if="r.href" class="od-tl" :href="r.href" target="_blank" rel="noopener">See it on Basescan</a>
            </article>
            <p v-if="waiting" class="pg-small">You can close this page. What is under way goes on without it.</p>
          </template>
          <template v-else>
            <h2>How it works</h2>
            <dl class="od-how">
              <div><dt>Every OYSD has a dollar behind it</dt><dd>New OYSD are only made for USDC that reached the reserve on Base.<template v-if="mine"> It now holds {{ money(mine.reserve) }} USDC for {{ money(mine.coins) }} OYSD.</template></dd></div>
              <div><dt>You can always give OYSD back</dt><dd>No pause stops it. The USDC is then paid from the reserve, after three of four signatures.</dd></div>
              <div><dt>You depend on OysBio for the payout</dt><dd>The reserve is held by OysBio, not by a contract on this chain. That is a risk you take when you hold OYSD.</dd></div>
            </dl>
            <a class="od-tl" :href="`${BASE.explorer}/address/${RESERVE}`" target="_blank" rel="noopener">See the reserve on Basescan</a>
          </template>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.od { align-items: stretch; }
@media (min-width: 981px) { .od.long { align-items: start; } }
.od-test { padding: 22px 24px; }
.od-way { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; padding: 4px; border-radius: 18px; background: rgba(6, 46, 43, .07); }
.od-way button { min-height: 46px; border: 0; border-radius: 14px; background: none; color: var(--t2); font: 500 var(--fs-small) var(--font); cursor: pointer; }
.od-way button[aria-pressed="true"] { background: #fff; color: var(--t1); box-shadow: 0 1px 2px rgba(6, 46, 43, .16); }
.od-way button:focus-visible { outline: 2px solid var(--link); outline-offset: 2px; }
.od-sum input { height: 78px !important; font: 500 var(--fs-h2)/1 var(--display) !important; letter-spacing: var(--ls-h2); font-variant-numeric: tabular-nums; }
.od-has { display: flex; flex-wrap: wrap; gap: 2px 14px; }
.od-tl { justify-self: start; align-self: flex-start; min-height: 28px; padding: 0 0 2px; border: 0; border-bottom: 1px solid var(--link); background: none; color: var(--t1); font: 500 var(--fs-small)/var(--lh-small) var(--font); text-decoration: none; cursor: pointer; }
.od-tl:hover { border-bottom-color: var(--t1); }
.od-facts { margin: auto 0 0; }
.od-facts > div { display: grid; grid-template-columns: 76px minmax(0, 1fr); gap: 16px; padding: 13px 0; border-top: 1px solid var(--hair); font-size: var(--fs-small); line-height: var(--lh-small); }
.od-facts dt { color: var(--t3); }
.od-facts dd { margin: 0; color: var(--t1); }
.od-go { width: 100%; min-height: 54px; justify-content: center; }
.od-out { padding: 32px 30px; }
.od-out h2 { margin: 0 0 20px; font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); color: var(--t1); }
.od-out article { padding: 18px 0 20px; border-top: 1px solid var(--hair); }
.od-out h3 { margin: 0 0 12px; font: 500 var(--fs-body)/var(--lh-body) var(--font); color: var(--t1); font-variant-numeric: tabular-nums; }
.od-out ol { list-style: none; margin: 0 0 12px; padding: 0; display: grid; gap: 9px; font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t3); }
.od-out .od-done { margin: -6px 0 10px; font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t2); }
.od-out li { position: relative; padding-left: 26px; }
.od-out li::before { content: ''; position: absolute; left: 0; top: .28em; width: 12px; height: 12px; border-radius: 50%; box-shadow: inset 0 0 0 1.5px var(--t3); }
.od-out li.done { color: var(--t1); } .od-out li.done::before { background: var(--mint); box-shadow: none; }
.od-out li.now { color: var(--t1); } .od-out li.now::before { box-shadow: inset 0 0 0 3px var(--mint); }

.od-out li small { display: block; margin-top: 2px; font-size: var(--fs-small); color: var(--t2); }
.od-how { margin: 0 0 20px; }
.od-how > div { padding: 16px 0; border-top: 1px solid var(--hair); }
.od-how dt { font-weight: 500; color: var(--t1); }
.od-how dd { margin: 4px 0 0; font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t2); text-wrap: pretty; }
.pg-small:is(.t-bad, .t-bad.t-bad) { color: var(--bad); }
@media (max-width: 640px) { .od-out { padding: 26px 20px; } }
@media (prefers-reduced-motion: no-preference) { .od-way button { transition: background-color .18s, color .18s; } }
</style>
