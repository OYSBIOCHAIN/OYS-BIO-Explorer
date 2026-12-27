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
import { nativeShort } from '../lib/dex-guard.js';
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
// A pool somebody created and left empty (anyone can) has no price yet: the first deposit sets it, as in a pool that does not exist.
const found = computed(() => (a.value && b.value ? poolFor(a.value, b.value) : null));
const pool = computed(() => (found.value && reservesFrom(found.value, a.value).every((r) => r > 0n) ? found.value : null));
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
const held = (t) => Number(fromUnits(reservesFrom(pool.value, t)[0], decimalsOf(t)));
const startPrice = computed(() => {
  const x = Number(amtA.value), y = Number(amtB.value);
  return x > 0 && y > 0 ? `1 ${T(a.value).symbol} = ${num(y / x)} ${T(b.value).symbol}` : '';
});
const action = computed(() => {
  if (!wallet.account) return { label: 'Connect wallet', ok: hasWallet() };
  if (!a.value || !b.value) return { label: 'Choose two tokens', ok: false };
  if (weiA.value === 0n || weiB.value === 0n) return { label: 'Enter the amounts', ok: false };
  // the native coin keeps 0.05 for the network fee (DN10)
  const lacks = (t, w) => (t === NATIVE ? nativeShort(w, balanceOf(t)) : w > balanceOf(t));
  const notEnough = (t) => `Not enough ${T(t).symbol}${t === NATIVE ? ' (keep 0.05 for fees)' : ''}`;
  if (lacks(a.value, weiA.value)) return { label: notEnough(a.value), ok: false };
  if (lacks(b.value, weiB.value)) return { label: notEnough(b.value), ok: false };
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
  document.getElementById('add-h')?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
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
<div class="dx">
    <PageHead :crumbs="[{ to: '/trade', label: 'OysBio DeFi' }, 'Liquidity']" title="Liquidity" quiet="and a share of every swap." :sub="`Put two tokens into a pool and earn ${lpFee()} of every swap through it, in proportion to your share.`" />
    <div class="wrap desk pg-wrap">
      <Loading v-if="!dex.info && !dex.error" />
      <ErrorState v-else-if="dex.error" :message="dex.error" />
      <DexClosed v-else-if="!dex.info.enabled" what="Liquidity" page="liquidity" />
      <template v-else>
        <div v-if="isTestnet()" class="notice warn"><b>Testnet.</b> Test assets with no value. Fees earned here are test coins too.</div>

        <div class="dx-deal lq-deal">
          <section class="card iv pg-act dx-ticket" aria-labelledby="add-h">
            <h2 id="add-h" class="lq-h">Add liquidity</h2>
            <div class="st-leg">
              <div class="st-row lq-row"><span>First token</span><span v-if="wallet.account" class="st-bal">Balance <b class="mono">{{ num(fromUnits(balanceOf(a), decimalsOf(a))) }}</b></span></div>
              <div class="st-in">
                <input v-model="amtA" type="text" inputmode="decimal" autocomplete="off" placeholder="0" aria-label="Amount of the first token" :style="{ '--n': amtA.length || 1 }" data-test="amount-a" @input="last = 'a'">
                <button type="button" class="st-tok" data-test="pick-a" @click="picking = 'a'"><TokenIcon :token="T(a)" :size="26" /><b>{{ T(a).symbol }}</b><Icon name="chevD" /></button>
              </div>
            </div>
            <div class="st-mid" aria-hidden="true"><span class="st-flip">+</span></div>
            <div class="st-leg">
              <div class="st-row lq-row"><span>Second token</span><span v-if="wallet.account && b" class="st-bal">Balance <b class="mono">{{ num(fromUnits(balanceOf(b), decimalsOf(b))) }}</b></span></div>
              <div class="st-in">
                <input v-model="amtB" type="text" inputmode="decimal" autocomplete="off" placeholder="0" aria-label="Amount of the second token" :style="{ '--n': amtB.length || 1 }" data-test="amount-b" @input="last = 'b'">
                <button type="button" class="st-tok" :class="{ blank: !b }" data-test="pick-b" @click="picking = 'b'"><template v-if="b"><TokenIcon :token="T(b)" :size="26" /><b>{{ T(b).symbol }}</b></template><b v-else>Choose</b><Icon name="chevD" /></button>
              </div>
            </div>
            <p v-if="isNew" class="lq-new"><b>New pool.</b> No pool exists for {{ T(a).symbol }} and {{ T(b).symbol }}. Your two amounts set its starting price<template v-if="startPrice"> ({{ startPrice }})</template>; if that is far from the price elsewhere, others can buy from you at that price.</p>
            <dl v-else-if="pool" class="st-facts">
              <div><dt>Pool price</dt><dd>1 {{ symbolOf(pool.base) }} = {{ num(pool.price) }} {{ symbolOf(pool.quote) }}</dd></div>
              <div><dt>In the pool</dt><dd>{{ num(held(pool.base)) }} {{ symbolOf(pool.base) }}<small>{{ num(held(pool.quote)) }} {{ symbolOf(pool.quote) }}</small></dd></div>
              <div><dt>Your share after this</dt><dd :class="{ none: weiA === 0n }">{{ weiA > 0n ? percent(share) : '—' }}</dd></div>
              <div><dt>Fee you earn</dt><dd>{{ lpFee() }} of every swap, by share</dd></div>
              <div><dt>Taking it out</dt><dd>any time, both tokens</dd></div>
            </dl>
            <div class="st-end">
              <p class="st-note lq-risk">The two tokens you deposit move with the price: when one rises against the other, the pool holds less of it than you put in. Your share of the pool, and of its fees, stays the same.</p>
              <button class="btn primary st-go" type="button" :disabled="!!busy || !action.ok" data-test="add-go" @click="add">{{ busy || action.label }}</button>
              <p v-if="msg" class="st-msg" data-test="lq-msg">{{ msg }} <a v-if="txHash" :href="explorerHref(`/tx/${txHash}`)" target="_blank" rel="noopener">View transaction ↗</a></p>
            </div>
          </section>

            <section v-if="wallet.account" class="card pg-win dx-win lq-pos">
              <div class="card-h"><h2>Your positions</h2><span class="sub mono">{{ short(wallet.account, 6, 4) }}</span></div>
              <p v-if="!positions.length" class="pg-empty"><b>Nothing in a pool yet</b>Your share of each pool shows here once you have added some.</p>
              <div v-else class="table-wrap"><table data-test="positions">
                <thead><tr><th>Pool</th><th class="r hide-s">Your share</th><th class="r hide-s">You hold</th><th class="r hide-s">Value</th><th class="r"></th></tr></thead>
                <tbody>
                  <template v-for="x in positions" :key="x.pair">
                    <tr>
                      <td><span class="dx-pair"><span class="dx-icons"><TokenIcon :token="showToken(x.p.base)" :size="24" /><TokenIcon :token="showToken(x.p.quote)" :size="24" /></span><b>{{ pairLabel(x.p) }}</b></span><span class="only-s lq-held">{{ num(posAmount(x, 'base')) }} {{ symbolOf(x.p.base) }}<br>{{ num(posAmount(x, 'quote')) }} {{ symbolOf(x.p.quote) }}</span></td>
                      <td class="r mono hide-s">{{ x.share < 0.0001 ? '< 0.01%' : percent(x.share) }}</td>
                      <td class="r mono hide-s">{{ num(posAmount(x, 'base')) }} {{ symbolOf(x.p.base) }}<br>{{ num(posAmount(x, 'quote')) }} {{ symbolOf(x.p.quote) }}</td>
                      <td class="r mono hide-s">{{ money(posValue(x), valueUnit) }}</td>
                      <td class="r"><button class="btn sm" type="button" :data-remove="pairLabel(x.p)" @click="removing = removing === x.pair ? '' : x.pair">{{ removing === x.pair ? 'Close' : 'Remove' }}</button></td>
                    </tr>
                    <tr v-if="removing === x.pair" class="lq-rm">
                      <td colspan="5">
                        <div class="lq-rm-in">
                          <span class="pg-chips"><button v-for="v in [25, 50, 75, 100]" :key="v" type="button" :class="{ on: removePct === v }" @click="removePct = v">{{ v }}%</button></span>
                          <span class="lq-rm-get">You get about {{ num(Number(posAmount(x, 'base')) * removePct / 100) }} {{ symbolOf(x.p.base) }} and {{ num(Number(posAmount(x, 'quote')) * removePct / 100) }} {{ symbolOf(x.p.quote) }}</span>
                          <button class="btn primary" type="button" :disabled="!!busy" data-test="remove-go" @click="remove(x)">{{ busy || `Withdraw ${removePct}%` }}</button>
                        </div>
                      </td>
                    </tr>
                  </template>
                </tbody>
              </table></div>
            </section>

            <section class="card pg-win dx-win lq-pools" aria-labelledby="pools-h">
              <div class="card-h"><h2 id="pools-h">Pools</h2><span class="sub">{{ pools.length }} {{ pools.length === 1 ? 'pool' : 'pools' }}<template v-if="pools.length">, deepest first</template></span></div>
              <p v-if="!pools.length" class="pg-empty" data-test="no-pools"><b>No pools yet</b>Choose two tokens in the form: your deposit creates the first pool and sets its starting price.</p>
              <div v-else class="table-wrap"><table>
                <thead><tr><th>Pool</th><th class="r">Liquidity</th><th class="r hide-s hide-m">24h volume</th><th class="r hide-s">24h fees to LPs</th><th class="r"></th></tr></thead>
                <tbody>
                  <tr v-for="p in pools" :key="p.address" :data-pool="pairLabel(p)">
                    <td><span class="dx-pair"><span class="dx-icons"><TokenIcon :token="showToken(p.base)" :size="24" /><TokenIcon :token="showToken(p.quote)" :size="24" /></span><b>{{ pairLabel(p) }}</b></span></td>
                    <td class="r mono">{{ money(p.liquidityUsd, valueUnit) }}</td>
                    <td class="r mono hide-s hide-m">{{ money(p.volume24hUsd, valueUnit) }}</td>
                    <td class="r mono hide-s">{{ money(p.volume24hUsd == null ? null : p.volume24hUsd * (dex.info.protocolFee === 'on' ? 0.0025 : 0.003), valueUnit) }}</td>
                    <td class="r"><button class="btn sm" type="button" @click="prefill(p)">Add</button></td>
                  </tr>
                </tbody>
              </table></div>
              <p class="pg-cap">Fee: {{ feeText() }}. Pool tokens are called {{ dex.info.lp ? `${dex.info.lp.name} (${dex.info.lp.symbol})` : 'LP tokens' }}: they are your claim on the pool and can be moved like any token.</p>
            </section>
        </div>
        <TokenPicker v-if="picking" :exclude="picking === 'a' ? b : a" @pick="pick" @close="picking = ''" />
      </template>
    </div>
  </div>
</template>

<style scoped>
.lq-h { margin-bottom: 18px !important; scroll-margin-top: 110px; }
/* the form beside the pools, your positions under both; on one column your positions come before the pools */
.lq-deal > :nth-child(1) { grid-area: 1 / 1; }
.lq-pools { grid-area: 1 / 2; }
.lq-pos { grid-area: 2 / 1 / 3 / 3; }
.lq-held { padding-left: 54px; }
@media (max-width: 1020px) { .lq-deal > *, .lq-deal > :nth-child(1) { grid-area: auto; } }
.lq-risk { margin: 0 0 18px !important; }
.lq-rm td { padding: 16px 24px 18px !important; background: rgba(232, 246, 236, .04); }
.lq-rm-in { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 16px; }
.lq-rm-in .pg-chips { gap: 6px; }
.lq-rm-get { flex: 1; min-width: 190px; white-space: normal; color: var(--t2); font-size: 13.5px; line-height: 1.5; text-align: left; }
.lq-rm-in .btn { height: 42px; padding: 0 20px; border-radius: 999px; }
@media (max-width: 720px) {
  .lq-rm td { padding: 14px 18px 16px !important; }
  .lq-rm-in .btn { width: 100%; justify-content: center; }
}
</style>
