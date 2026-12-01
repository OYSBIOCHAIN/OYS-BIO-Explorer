<script setup>
// Liquidity: put two tokens into a pool and earn its 0.30% fee in proportion to your share; take them out at any time.
// A pool that does not exist yet is created by its first deposit, which also sets its starting price.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import TokenIcon from '../components/TokenIcon.vue';
import TokenPicker from '../components/TokenPicker.vue';
import DexClosed from '../components/DexClosed.vue';
import Icon from '../components/Icon.vue';
import { PageHead, Loading, ErrorState } from '../components/Ui.js';
import {
  dex, NATIVE, loadDex, loadAccount, showToken, symbolOf, decimalsOf, balanceOf, pairLabel, toUnits, fromUnits, num, money, percent,
  poolFor, reservesFrom, addLiquidity, removeLiquidity, prefs, lpFee, feeText,
} from '../lib/dex.js';
import { quote as poolQuote } from '../lib/swap-core.js';
import { wallet, hasWallet, connect, restoreAccount, walletError } from '../lib/wallet.js';
import { isTestnet } from '../lib/store.js';
import { short } from '../lib/format.js';
import { explorerHref } from '../lib/net.js';

const route = useRoute();
const a = ref(NATIVE);
const b = ref('');
const amtA = ref('');
const amtB = ref('');
const last = ref('a');
const picking = ref('');
const busy = ref('');
const msg = ref('');
const txHash = ref('');
const removing = ref('');
const removePct = ref(100);

const T = (x) => showToken(x) || { symbol: '???', decimals: 18 };
const valueUnit = computed(() => (isTestnet() ? 'tUSD' : '$'));
const pools = computed(() => (dex.info && dex.info.enabled ? dex.info.pairs.filter((p) => !p.empty).sort((x, y) => (y.liquidityUsd || 0) - (x.liquidityUsd || 0)) : []));
const pool = computed(() => (a.value && b.value ? poolFor(a.value, b.value) : null));
const isNew = computed(() => !!(a.value && b.value && !pool.value));
const weiA = computed(() => toUnits(amtA.value, decimalsOf(a.value)));
const weiB = computed(() => toUnits(amtB.value, decimalsOf(b.value)));
// in an existing pool the second amount follows the pool's ratio
watch([amtA, amtB, pool], () => {
  if (!pool.value) return;
  const [rA, rB] = reservesFrom(pool.value, a.value);
  if (last.value === 'a') {
    const v = weiA.value > 0n ? poolQuote(weiA.value, rA, rB) : 0n;
    const s = v > 0n ? trim(fromUnits(v, decimalsOf(b.value))) : '';
    if (s !== amtB.value) amtB.value = s;
  } else {
    const v = weiB.value > 0n ? poolQuote(weiB.value, rB, rA) : 0n;
    const s = v > 0n ? trim(fromUnits(v, decimalsOf(a.value))) : '';
    if (s !== amtA.value) amtA.value = s;
  }
});
function trim(s) {
  if (!s.includes('.')) return s;
  const [i, f] = s.split('.');
  const t = f.slice(0, 8).replace(/0+$/, '');
  return t ? `${i}.${t}` : i;
}
const share = computed(() => {
  if (!pool.value || weiA.value === 0n) return isNew.value && weiA.value > 0n && weiB.value > 0n ? 1 : 0;
  const [rA] = reservesFrom(pool.value, a.value);
  return Number(weiA.value) / (Number(rA) + Number(weiA.value));
});
const startPrice = computed(() => {
  const x = Number(amtA.value), y = Number(amtB.value);
  return x > 0 && y > 0 ? `1 ${T(a.value).symbol} = ${num(y / x)} ${T(b.value).symbol}` : '';
});
const action = computed(() => {
  if (!wallet.account) return { label: 'Connect wallet', ok: hasWallet() };
  if (!a.value || !b.value) return { label: 'Choose two tokens', ok: false };
  if (weiA.value === 0n || weiB.value === 0n) return { label: 'Enter the amounts', ok: false };
  if (weiA.value > balanceOf(a.value)) return { label: `Not enough ${T(a.value).symbol}`, ok: false };
  if (weiB.value > balanceOf(b.value)) return { label: `Not enough ${T(b.value).symbol}`, ok: false };
  return { label: isNew.value ? 'Create the pool and add' : 'Add liquidity', ok: true };
});
async function add() {
  msg.value = '';
  txHash.value = '';
  if (!wallet.account) {
    try { await connect(); await loadAccount(); } catch (e) { msg.value = walletError(e); }
    return;
  }
  if (!action.value.ok) return;
  try {
    txHash.value = await addLiquidity({
      a: a.value, b: b.value, amountA: weiA.value, amountB: weiB.value, slippageBps: prefs.slippageBps, isNew: isNew.value,
      onStep: (s) => { busy.value = s === 'approve' ? 'Approving…' : 'Confirm the deposit in your wallet…'; },
    });
    busy.value = '';
    msg.value = `Added ${num(amtA.value)} ${T(a.value).symbol} and ${num(amtB.value)} ${T(b.value).symbol}.`;
    amtA.value = '';
    amtB.value = '';
    await loadDex();
    await loadAccount();
  } catch (e) {
    msg.value = walletError(e);
  } finally {
    busy.value = '';
  }
}
function pick(x) {
  if (picking.value === 'a') { if (x === b.value) b.value = a.value; a.value = x; }
  else { if (x === a.value) a.value = b.value; b.value = x; }
  picking.value = '';
  amtA.value = '';
  amtB.value = '';
}
const side = (addr) => (addr === dex.info.woys ? NATIVE : addr);
function prefill(p) {
  a.value = side(p.base);
  b.value = side(p.quote);
  amtA.value = '';
  amtB.value = '';
  document.getElementById('add-h')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// positions
const positions = computed(() => (dex.info && dex.info.enabled ? dex.positions.map((x) => ({ ...x, p: dex.info.pairs.find((p) => p.address === x.pair) })).filter((x) => x.p) : []));
const posAmount = (x, which) => fromUnits(x.p[which] === x.p.token0 ? x.amount0 : x.amount1, decimalsOf(x.p[which]));
const posValue = (x) => (x.p.liquidityUsd == null ? null : x.p.liquidityUsd * x.share);
async function remove(x) {
  msg.value = '';
  txHash.value = '';
  const lp = (BigInt(x.lp) * BigInt(removePct.value)) / 100n;
  if (lp === 0n) return;
  try {
    txHash.value = await removeLiquidity({ p: x.p, lp, slippageBps: prefs.slippageBps, onStep: (s) => { busy.value = s === 'approve' ? 'Approving the pool token…' : 'Confirm the withdrawal in your wallet…'; } });
    busy.value = '';
    msg.value = `Took out ${removePct.value}% of your ${pairLabel(x.p)} position.`;
    removing.value = '';
    await loadDex();
    await loadAccount();
  } catch (e) {
    msg.value = walletError(e);
  } finally {
    busy.value = '';
  }
}

let t;
onMounted(async () => {
  await restoreAccount().catch(() => {});
  await loadDex();
  const q = String(route.query.pool || '').toLowerCase();
  const hit = pools.value.find((p) => p.address === q) || pools.value[0];
  if (hit) { a.value = side(hit.base); b.value = side(hit.quote); }
  await loadAccount().catch(() => {});
  t = setInterval(loadDex, 15000);
});
onBeforeUnmount(() => clearInterval(t));
watch(() => wallet.account, () => loadAccount().catch(() => {}));
</script>

<template>
  <div>
    <PageHead :crumbs="[{ to: '/trade', label: 'OysBio DeFi' }, 'Liquidity']" title="Liquidity" :sub="`Deposit two tokens into a pool and earn ${lpFee()} of every swap through it, in proportion to your share. Withdraw whenever you like.`" />
    <div class="wrap pg-wrap">
      <Loading v-if="!dex.info && !dex.error" />
      <ErrorState v-else-if="dex.error" :message="dex.error" />
      <DexClosed v-else-if="!dex.info.enabled" what="Liquidity" page="liquidity" />
      <template v-else>
        <p v-if="isTestnet()" class="dx-test"><b>Testnet.</b> Test assets with no value. Fees earned here are test coins too.</p>

        <section v-if="wallet.account" class="lq-pos">
          <div class="dx-sec-h"><h2 class="dx-h2">Your positions</h2><span class="mono">{{ short(wallet.account, 6, 4) }}</span></div>
          <p v-if="!positions.length" class="dx-empty">You have no liquidity yet. Add some below; your share of each pool shows up here.</p>
          <table v-else class="dx-table" data-test="positions">
            <thead><tr><th>Pool</th><th class="r hide-s">Your share</th><th class="r">You hold</th><th class="r hide-s">Value</th><th class="r"></th></tr></thead>
            <tbody>
              <template v-for="x in positions" :key="x.pair">
                <tr>
                  <td><span class="dx-pair"><span class="dx-icons"><TokenIcon :token="showToken(x.p.base)" :size="22" /><TokenIcon :token="showToken(x.p.quote)" :size="22" /></span><b>{{ pairLabel(x.p) }}</b></span></td>
                  <td class="r mono hide-s">{{ x.share < 0.0001 ? '< 0.01%' : percent(x.share) }}</td>
                  <td class="r mono">{{ num(posAmount(x, 'base')) }} {{ symbolOf(x.p.base) }}<br>{{ num(posAmount(x, 'quote')) }} {{ symbolOf(x.p.quote) }}</td>
                  <td class="r mono hide-s">{{ money(posValue(x), valueUnit) }}</td>
                  <td class="r"><button class="btn sm" type="button" :data-remove="pairLabel(x.p)" @click="removing = removing === x.pair ? '' : x.pair">{{ removing === x.pair ? 'Close' : 'Remove' }}</button></td>
                </tr>
                <tr v-if="removing === x.pair" class="lq-rm">
                  <td colspan="5">
                    <div class="lq-rm-in">
                      <span>Take out</span>
                      <button v-for="v in [25, 50, 75, 100]" :key="v" type="button" class="btn sm" :class="{ primary: removePct === v }" @click="removePct = v">{{ v }}%</button>
                      <span class="lq-rm-get">You get about {{ num(Number(posAmount(x, 'base')) * removePct / 100) }} {{ symbolOf(x.p.base) }} and {{ num(Number(posAmount(x, 'quote')) * removePct / 100) }} {{ symbolOf(x.p.quote) }}</span>
                      <button class="btn primary sm" type="button" :disabled="!!busy" data-test="remove-go" @click="remove(x)">{{ busy || `Withdraw ${removePct}%` }}</button>
                    </div>
                  </td>
                </tr>
              </template>
            </tbody>
          </table>
        </section>

        <div class="lq">
          <section class="card lq-add" aria-labelledby="add-h">
            <h2 id="add-h" class="dx-h2">Add liquidity</h2>
            <div class="lq-leg">
              <div class="lq-row"><span>First token</span><span v-if="wallet.account">Balance <b class="mono">{{ num(fromUnits(balanceOf(a), decimalsOf(a))) }}</b></span></div>
              <div class="lq-in">
                <input v-model="amtA" type="text" inputmode="decimal" placeholder="0" aria-label="Amount of the first token" data-test="amount-a" @input="last = 'a'">
                <button type="button" class="lq-tok" data-test="pick-a" @click="picking = 'a'"><TokenIcon :token="T(a)" :size="24" /><b>{{ T(a).symbol }}</b><Icon name="chevD" /></button>
              </div>
            </div>
            <div class="lq-plus" aria-hidden="true">+</div>
            <div class="lq-leg">
              <div class="lq-row"><span>Second token</span><span v-if="wallet.account && b">Balance <b class="mono">{{ num(fromUnits(balanceOf(b), decimalsOf(b))) }}</b></span></div>
              <div class="lq-in">
                <input v-model="amtB" type="text" inputmode="decimal" placeholder="0" aria-label="Amount of the second token" data-test="amount-b" @input="last = 'b'">
                <button type="button" class="lq-tok" data-test="pick-b" @click="picking = 'b'"><template v-if="b"><TokenIcon :token="T(b)" :size="24" /><b>{{ T(b).symbol }}</b></template><b v-else>Choose</b><Icon name="chevD" /></button>
              </div>
            </div>
            <p v-if="isNew" class="lq-new"><b>New pool.</b> No pool exists for {{ T(a).symbol }} and {{ T(b).symbol }}. Your two amounts set its starting price<template v-if="startPrice"> ({{ startPrice }})</template>; if that is far from the price elsewhere, others can buy from you at that price.</p>
            <dl v-else-if="pool && weiA > 0n" class="lq-facts">
              <div><dt>Pool price</dt><dd class="mono">1 {{ symbolOf(pool.base) }} = {{ num(pool.price) }} {{ symbolOf(pool.quote) }}</dd></div>
              <div><dt>Your share after this</dt><dd class="mono">{{ percent(share) }}</dd></div>
              <div><dt>Fee you earn</dt><dd>{{ lpFee() }} of every swap, by share</dd></div>
            </dl>
            <button class="btn primary lq-go" type="button" :disabled="!!busy || !action.ok" data-test="add-go" @click="add">{{ busy || action.label }}</button>
            <p v-if="msg" class="lq-msg" data-test="lq-msg">{{ msg }} <a v-if="txHash" :href="explorerHref(`/tx/${txHash}`)" target="_blank" rel="noopener">View transaction ↗</a></p>
            <p class="lq-risk">The two tokens you deposit move with the price: when one rises against the other, the pool holds less of it than you put in. Your share of the pool, and of its fees, stays the same.</p>
          </section>

          <section class="lq-pools" aria-labelledby="pools-h">
            <div class="dx-sec-h"><h2 id="pools-h" class="dx-h2">Pools</h2><span>{{ pools.length }} pools</span></div>
            <p v-if="!pools.length" class="dx-empty" data-test="no-pools">No pools yet. Choose two tokens in the form: your deposit creates the first pool and sets its starting price.</p>
            <table v-else class="dx-table">
              <thead><tr><th>Pool</th><th class="r">Liquidity</th><th class="r hide-s">24h volume</th><th class="r hide-s">24h fees to LPs</th><th class="r"></th></tr></thead>
              <tbody>
                <tr v-for="p in pools" :key="p.address" :data-pool="pairLabel(p)">
                  <td><span class="dx-pair"><span class="dx-icons"><TokenIcon :token="showToken(p.base)" :size="22" /><TokenIcon :token="showToken(p.quote)" :size="22" /></span><b>{{ pairLabel(p) }}</b></span></td>
                  <td class="r mono">{{ money(p.liquidityUsd, valueUnit) }}</td>
                  <td class="r mono hide-s">{{ money(p.volume24hUsd, valueUnit) }}</td>
                  <td class="r mono hide-s">{{ money(p.volume24hUsd == null ? null : p.volume24hUsd * (dex.info.protocolFee === 'on' ? 0.0025 : 0.003), valueUnit) }}</td>
                  <td class="r"><button class="btn sm" type="button" @click="prefill(p)">Add</button></td>
                </tr>
              </tbody>
            </table>
            <p class="dx-foot">Fee: {{ feeText() }}. Pool tokens are called {{ dex.info.lp ? `${dex.info.lp.name} (${dex.info.lp.symbol})` : 'LP tokens' }}: they are your claim on the pool and can be moved like any token.</p>
          </section>
        </div>
        <TokenPicker v-if="picking" :exclude="picking === 'a' ? b : a" @pick="pick" @close="picking = ''" />
      </template>
    </div>
  </div>
</template>

<style scoped>
.lq-pos { margin-bottom: 40px; }
.lq { display: grid; grid-template-columns: minmax(0, 460px) minmax(0, 1fr); gap: 28px 40px; align-items: start; }
.lq-add { display: grid; grid-template-columns: minmax(0, 1fr); gap: 0; padding: 22px; border-radius: 22px; }
.lq-add > .dx-h2 { margin-bottom: 16px; }
.lq-leg { padding: 14px 16px 16px; border: 1px solid var(--border); border-radius: 16px; background: var(--bg); }
.lq-row { display: flex; justify-content: space-between; gap: 12px; font-size: 12.5px; color: var(--text-3); font-weight: 600; }
.lq-row b { color: var(--text-2); font-weight: 500; }
.lq-in { display: flex; align-items: center; gap: 12px; margin-top: 8px; }
.lq-in input { flex: 1; min-width: 0; border: 0; background: none; outline: none; padding: 0; color: var(--text); font: 600 28px/1.15 var(--display); letter-spacing: -0.04em; font-variant-numeric: tabular-nums; }
.lq-in input::placeholder { color: var(--text-3); opacity: .5; }
.lq-tok { display: inline-flex; align-items: center; gap: 8px; height: 40px; padding: 0 12px 0 8px; border-radius: 20px; border: 1px solid var(--border); background: var(--surface); color: var(--text); cursor: pointer; }
.lq-tok b { font: 600 14.5px var(--font); }
.lq-plus { text-align: center; color: var(--text-3); font: 500 18px/1 var(--font); padding: 6px 0; }
.lq-new { margin: 14px 0 0; padding: 12px 14px; border-radius: 12px; background: var(--warn-soft); color: var(--text-2); font-size: 13px; line-height: 1.55; }
.lq-new b { color: var(--warn); }
.lq-facts { margin: 14px 2px 0; display: grid; gap: 8px; font-size: 13px; }
.lq-facts div { display: flex; justify-content: space-between; gap: 16px; }
.lq-facts dt { color: var(--text-3); }
.lq-facts dd { margin: 0; text-align: right; }
.lq-go { width: 100%; height: 50px; margin-top: 16px; border-radius: 14px; justify-content: center; font-size: 15px; }
.lq-go[disabled] { cursor: not-allowed; }
.lq-msg { margin: 12px 2px 0; font-size: 13px; color: var(--text-2); }
.lq-msg a { color: var(--brand); font-weight: 600; }
.lq-risk { margin: 14px 2px 0; font-size: 12.5px; line-height: 1.55; color: var(--text-3); }
.lq-rm td { background: var(--surface-2); }
.lq-rm-in { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 10px; font-size: 13px; }
.lq-rm-get { flex: 1; min-width: 200px; color: var(--text-2); }
@media (max-width: 960px) {
  .lq { grid-template-columns: minmax(0, 1fr); }
  .lq-add { max-width: 560px; }
}
@media (max-width: 520px) {
  .lq-add { padding: 14px; border-radius: 18px; }
}
</style>
