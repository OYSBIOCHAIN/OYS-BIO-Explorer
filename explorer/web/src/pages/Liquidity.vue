<script setup>
// Liquidity: put two tokens into a pool and earn its 0.30% fee in proportion to your share; take them out at any time.
// A pool that does not exist yet is created by its first deposit, which also sets its starting price.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import TokenIcon from '../components/TokenIcon.vue';
import TokenPicker from '../components/TokenPicker.vue';
import DexClosed from '../components/DexClosed.vue';
import DexFault from '../components/DexFault.vue';
import PoolTake from '../components/PoolTake.vue';
import Icon from '../components/Icon.vue';
import PoolPiles from '../components/PoolPiles.vue';
import WalletNet from '../components/WalletNet.vue';
import '../styles/dexdesk.css';
import { PageHead, Loading } from '../components/Ui.js';
import {
  dex, NATIVE, loadDex, loadAccount, showToken, symbolOf, decimalsOf, balanceOf, pairLabel, toUnits, fromUnits, num, money, percent,
  poolFor, reservesFrom, addLiquidity, removeLiquidity, prefs, lpFee, feeText, tokenOf, isListed, isTrustedPool,
} from '../lib/dex.js';
import { nativeShort, pickDeposit, depositCheck } from '../lib/dex-guard.js';
import { api } from '../lib/api.js';
import { quote as poolQuote } from '../lib/swap-core.js';
import { wallet, hasWallet, connect, restoreAccount, walletError } from '../lib/wallet.js';
import { once } from '../lib/once.js';
import { isTestnet } from '../lib/store.js';
import { everySeen, clearSeen } from '../lib/seen.js';
import { short } from '../lib/format.js';
import { explorerHref } from '../lib/net.js';
import { useBalanceState } from '../lib/dex-wait.js';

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
const taking = ref(false); // the message belongs to a withdrawal: it is shown beside the positions, not in the deposit ticket
const { known, late, again } = useBalanceState();
const removePct = ref(100);

const T = (x) => showToken(x) || { symbol: '???', decimals: 18 };
const valueUnit = computed(() => (isTestnet() ? 'tUSD' : '$'));
const pools = computed(() => (dex.info && dex.info.enabled ? dex.info.pairs.filter((p) => !p.empty).sort((x, y) => (y.liquidityUsd || 0) - (x.liquidityUsd || 0)) : []));
// A pool somebody created and left empty (anyone can) has no price yet: the first deposit sets it, as in a pool that does not exist.
const found = computed(() => (a.value && b.value ? poolFor(a.value, b.value) : null));
const pool = computed(() => (found.value && reservesFrom(found.value, a.value).every((r) => r > 0n) ? found.value : null));
const reserves = computed(() => (found.value ? reservesFrom(found.value, a.value) : [0n, 0n]));
const isNew = computed(() => !!(a.value && b.value) && reserves.value.every((r) => r === 0n));
const weiA = computed(() => toUnits(amtA.value, decimalsOf(a.value)));
const weiB = computed(() => toUnits(amtB.value, decimalsOf(b.value)));
// The price of this pool (or of the typed amounts of a new one) against the known price of OYS, where the other token is a dollar
// coin of the OysBio list. The known price is the exchange's own average, else the reference price.
const refUsd = ref(null);
const knownUsd = computed(() => (dex.info && (dex.info.oysUsd || refUsd.value)) || null);
const rateBA = computed(() => (pool.value ? held(b.value) / held(a.value) : Number(amtB.value) / Number(amtA.value)));
const oysPrice = computed(() => {
  const oys = (x) => x === NATIVE || x === dex.info.woys;
  const dollar = (x) => !!(tokenOf(x) || {}).dollar;
  const v = !a.value || !b.value ? 0 : oys(a.value) && dollar(b.value) ? rateBA.value : oys(b.value) && dollar(a.value) ? 1 / rateBA.value : 0;
  return Number.isFinite(v) && v > 0 ? v : null;
});
const check = computed(() => (a.value && b.value ? depositCheck({ rA: reserves.value[0], rB: reserves.value[1], empty: !!(found.value && found.value.empty), price: oysPrice.value, known: knownUsd.value, share: share.value }) : { state: 'ok', why: '' }));
const blocked = computed(() => check.value.state === 'blocked');
// the tick holds for this pair and this price; when the price moves by more than 1% it is asked again
const agreed = ref(null);
const askKey = computed(() => [a.value, b.value, check.value.why].join());
const ticked = computed({
  get: () => !!agreed.value && agreed.value.key === askKey.value && Math.abs(rateBA.value / agreed.value.rate - 1) <= 0.01,
  set: (v) => { agreed.value = v ? { key: askKey.value, rate: rateBA.value } : null; },
});
const mayGo = computed(() => !blocked.value && (check.value.state !== 'ask' || ticked.value));
// the second amount follows a pool only when its price may be followed
const follows = computed(() => !!pool.value && (mayGo.value || check.value.why === 'tiny'));
const rateText = computed(() => (found.value && pool.value ? `1 ${symbolOf(found.value.base)} = ${num(found.value.price)} ${symbolOf(found.value.quote)}` : ''));
const usd = (v) => (v >= 0.01 ? `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}` : `$${num(v)}`);
const sideOf = (x) => (x === NATIVE ? dex.info.woys : x);
const contractSymbol = (x) => (tokenOf(sideOf(x)) || { symbol: '???' }).symbol;
const onlySide = computed(() => contractSymbol(reserves.value[0] > 0n ? a.value : b.value));
const unlisted = computed(() => [a.value, b.value].filter((x) => x && !isListed(x)).map((x) => ({ address: x, symbol: T(x).symbol })));
// in an existing pool the second amount follows the pool's ratio
watch([amtA, amtB, pool, follows], () => {
  if (!follows.value) return;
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
  if (blocked.value) return { label: 'This pool cannot take a deposit yet', ok: false };
  if (!mayGo.value) return { label: 'Check the price and tick the box', ok: false };
  if (weiA.value === 0n || weiB.value === 0n) return { label: 'Enter the amounts', ok: false };
  // the native coin keeps 0.05 for the network fee
  const lacks = (t, w) => (t === NATIVE ? nativeShort(w, balanceOf(t)) : w > balanceOf(t));
  const notEnough = (t) => `Not enough ${T(t).symbol}${t === NATIVE ? ' (keep 0.05 for fees)' : ''}`;
  if (!known.value && (lacks(a.value, weiA.value) || lacks(b.value, weiB.value))) return { label: late.value ? 'Your balances could not be read' : 'Reading your balances…', ok: false };
  if (lacks(a.value, weiA.value)) return { label: notEnough(a.value), ok: false };
  if (lacks(b.value, weiB.value)) return { label: notEnough(b.value), ok: false };
  return { label: isNew.value ? 'Create the pool and add' : 'Add liquidity', ok: true };
});
const add = once(addNow);
async function addNow() {
  taking.value = false;
  msg.value = '';
  txHash.value = '';
  if (!wallet.account) {
    try { await connect(); await loadAccount(); } catch (e) { msg.value = walletError(e); }
    return;
  }
  if (!action.value.ok) return;
  const gave = `${num(amtA.value)} ${T(a.value).symbol} and ${num(amtB.value)} ${T(b.value).symbol}`;
  try {
    txHash.value = await addLiquidity({
      a: a.value, b: b.value, amountA: weiA.value, amountB: weiB.value, slippageBps: prefs.slippageBps, isNew: isNew.value,
      onStep: (s) => { busy.value = s === 'approve' ? 'Approving…' : 'Confirm the deposit in your wallet…'; },
    });
    busy.value = '';
    msg.value = `Added ${gave}.`;
    amtA.value = '';
    amtB.value = '';
    await loadDex();
    await loadAccount();
  } catch (e) {
    if (e.unsure) amtA.value = amtB.value = '';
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
const remove = once(removeNow);
async function removeNow(x) {
  taking.value = true;
  msg.value = '';
  txHash.value = '';
  const lp = (BigInt(x.lp) * BigInt(removePct.value)) / 100n;
  if (lp === 0n) return;
  const part = removePct.value;
  try {
    txHash.value = await removeLiquidity({ p: x.p, lp, slippageBps: prefs.slippageBps, onStep: (s) => { busy.value = s === 'approve' ? 'Approving the pool token…' : 'Confirm the withdrawal in your wallet…'; } });
    busy.value = '';
    msg.value = `Took out ${part}% of your ${pairLabel(x.p)} position.`;
    removing.value = '';
    await loadDex();
    await loadAccount();
  } catch (e) {
    if (e.unsure) removing.value = '';
    msg.value = walletError(e);
  } finally {
    busy.value = '';
  }
}

// the picture: 100 blocks are the pool, after the deposit that is being typed; the visitor's own share stands out
const adding = computed(() => !!busy.value && !removing.value);
const pile = 100;
const held0 = computed(() => { const x = pool.value && positions.value.find((p) => p.pair === pool.value.address); return x ? x.share : 0; });
const drawn = computed(() => {
  const s = isNew.value ? (weiA.value > 0n && weiB.value > 0n ? 1 : 0) : weiA.value > 0n ? held0.value * (1 - share.value) + share.value : held0.value;
  const what = pool.value ? `The pool holds ${num(held(a.value), 2)} ${T(a.value).symbol} and ${num(held(b.value), 2)} ${T(b.value).symbol}` : 'A pool is two piles of the same worth';
  return { share: s, mine: s * 100, label: s ? `${what}; ${percent(s)} of it is yours` : what };
});
const reserveOf = (p, x) => num(fromUnits(x === p.token0 ? p.reserve0 : p.reserve1, x === p.token0 ? p.token0Decimals : p.token1Decimals), 2);

let t;
let placed = false; // the pair is chosen once, when the exchange first answers
async function read() {
  await loadDex();
  if (placed || !dex.info) return;
  placed = true;
  const hit = pickDeposit(pools.value, String(route.query.pool || ''), tokenOf, dex.info.woys);
  if (hit) { a.value = side(hit.base); b.value = side(hit.quote); }
  await loadAccount().catch(() => {});
}
onMounted(async () => {
  await restoreAccount().catch(() => {});
  api('/prices').then((p) => { refUsd.value = Number(p.assets && p.assets.oys && p.assets.oys.referenceUsd) || null; }).catch(() => {});
  await read();
  t = everySeen(read, 15000);
});
onBeforeUnmount(() => clearSeen(t));
watch(() => wallet.account, () => loadAccount().catch(() => {}));
</script>

<template>
<div class="dx dq">
    <div class="wrap desk pg-wrap dq-desk">
      <div class="dq-bench">
        <PageHead :crumbs="[{ to: '/trade', label: 'OysBio DeFi' }, 'Liquidity']" title="Liquidity" quiet="and a share of every swap." :sub="dex.info ? `Put two tokens into a pool and earn ${lpFee()} of every swap through it, in proportion to your share.` : 'Put two tokens into a pool and earn a fee from every swap through it, in proportion to your share.'">
          <template #after><p v-if="isTestnet()" class="dq-test"><b>Testnet.</b> Test assets with no value. Fees earned here are test coins too.</p></template>
        </PageHead>
        <template v-if="!dex.info && !dex.error">
          <section class="card iv pg-act dx-ticket dq-wait" aria-hidden="true"><i></i><i></i><i></i><i></i></section>
          <section class="card dq-pic"><Loading /></section>
        </template>
        <template v-else-if="dex.info && dex.info.enabled && !dex.error">
        <section class="card iv pg-act dx-ticket" aria-labelledby="add-h">
          <div class="st-top"><h2 id="add-h" class="lq-h">Add liquidity</h2></div>
          <WalletNet />
          <div class="st-leg">
            <div class="st-row lq-row"><span>First token</span><span v-if="wallet.account" class="st-bal">Balance <b class="mono">{{ known ? num(fromUnits(balanceOf(a), decimalsOf(a))) : late ? 'not read' : '…' }}</b><button v-if="late" type="button" class="st-link" data-test="bal-again" @click="again">Read again</button></span></div>
            <div class="st-in">
              <input v-model="amtA" type="text" inputmode="decimal" autocomplete="off" placeholder="0" aria-label="Amount of the first token" :style="{ '--n': amtA.length || 1 }" data-test="amount-a" @input="last = 'a'">
              <button type="button" class="st-tok" data-test="pick-a" @click="picking = 'a'"><TokenIcon :token="T(a)" :size="26" /><b>{{ T(a).symbol }}</b><Icon name="chevD" /></button>
            </div>
          </div>
          <div class="st-mid" aria-hidden="true"><span class="st-flip">+</span></div>
          <div class="st-leg">
            <div class="st-row lq-row"><span>Second token</span><span v-if="wallet.account && b" class="st-bal">Balance <b class="mono">{{ known ? num(fromUnits(balanceOf(b), decimalsOf(b))) : late ? 'not read' : '…' }}</b></span></div>
            <div class="st-in">
              <input v-model="amtB" type="text" inputmode="decimal" autocomplete="off" placeholder="0" aria-label="Amount of the second token" :style="{ '--n': amtB.length || 1 }" data-test="amount-b" @input="last = 'b'">
              <button type="button" class="st-tok" :class="{ blank: !b }" data-test="pick-b" @click="picking = 'b'"><template v-if="b"><TokenIcon :token="T(b)" :size="26" /><b>{{ T(b).symbol }}</b></template><b v-else>Choose</b><Icon name="chevD" /></button>
            </div>
          </div>
          <p v-if="isNew" class="lq-new"><b>New pool.</b> No pool exists for {{ T(a).symbol }} and {{ T(b).symbol }}. Your two amounts set its starting price<template v-if="startPrice"> ({{ startPrice }})</template>; if that is far from the price elsewhere, others can buy from you at that price.</p>
          <dl v-else-if="pool && !blocked" class="st-facts">
            <div><dt>Pool price</dt><dd>1 {{ symbolOf(pool.base) }} = {{ num(pool.price) }} {{ symbolOf(pool.quote) }}</dd></div>
            <div class="st-min"><dt>Share of this deposit</dt><dd>{{ weiA > 0n ? percent(share) : '—' }}</dd></div>
            <div><dt>Fee you earn</dt><dd>{{ lpFee() }} of every swap, by share</dd></div>
            <div><dt>Taking it out</dt><dd>any time, both tokens</dd></div>
          </dl>
          <div v-if="blocked" class="st-warn" data-test="lq-blocked">
            <p v-if="check.why === 'one-sided'"><b>This pool cannot take a deposit yet.</b> It holds only {{ onlySide }}, so its contract refuses every deposit.</p>
            <p v-else><b>This pool is almost empty.</b> The little that is left gives a wrong price ({{ rateText }}), and a deposit would have to follow it. Nothing is sent from here.</p>
            <p>To open it, somebody sends about one dollar's worth of {{ contractSymbol(a) }} and of {{ contractSymbol(b) }}, in the right proportion, to the <a :href="explorerHref(`/address/${found.address}`)" target="_blank" rel="noopener">pool contract</a> and then calls sync() on it. Those tokens stay in the pool.</p>
          </div>
          <div v-else-if="check.state === 'ask'" class="st-warn" data-test="lq-ask">
            <p v-if="check.why === 'far'"><b>Check the price.</b> {{ pool ? 'This pool says' : 'Your two amounts say' }} 1 {{ T(NATIVE).symbol }} = {{ usd(oysPrice) }}. The known price is {{ usd(knownUsd) }}{{ dex.info.oysUsd ? '' : ' (a reference, not a market price)' }}. At a wrong price others can take a part of your deposit.</p>
            <p v-else-if="check.why === 'leftover'"><b>Almost nothing is left in this pool.</b> Its price is what earlier deposits left behind: {{ rateText }}. Your deposit has to follow it.</p>
            <p v-else><b>This pool is very small.</b> Your deposit would be {{ percent(share) }} of it, so almost nothing stands behind its price: {{ rateText }}. At a wrong price others can take a part of your deposit.</p>
            <label class="lq-ack"><input v-model="ticked" type="checkbox" data-test="lq-tick"> I checked this price and it is right.</label>
          </div>
          <p v-for="t in unlisted" :key="t.address" class="st-warn" data-test="unlisted"><b>{{ t.symbol }} is not on the OysBio list.</b> Anyone can create a token with any name and picture. Check its address <a :href="explorerHref(`/token/${t.address}`)" target="_blank" rel="noopener">{{ t.address.slice(0, 10) }}…</a> before you deposit.</p>
          <div class="st-end">
            <p class="st-note lq-risk">The two tokens you deposit move with the price: when one rises against the other, the pool holds less of it than you put in. Your share of the pool, and of its fees, stays the same.</p>
            <ol v-if="(action.ok && wallet.account) || adding" class="st-steps">
              <li :class="{ on: /^Approving/.test(busy), done: adding && !/^Approving/.test(busy) }"><b>Approve</b>only what this deposit needs</li>
              <li :class="{ on: adding && !/^Approving/.test(busy) }"><b>{{ isNew ? 'Open the pool' : 'Deposit' }}</b>both tokens go in together</li>
            </ol>
            <button class="btn primary st-go" type="button" :class="{ busy: adding }" :disabled="!!busy || !action.ok" data-test="add-go" @click="add">{{ adding ? busy : action.label }}</button>
            <p v-if="!wallet.account && !msg" class="st-hint">{{ hasWallet() ? 'Connecting shows your balances. Nothing is signed until you confirm it in your wallet.' : 'No browser wallet found. Install OysBio Wallet or another EVM wallet, then reload.' }}</p>
            <p v-if="msg && !taking" class="st-msg" :class="txHash ? 'ok' : 'no'" role="status" data-test="lq-msg">{{ msg }} <a v-if="txHash" :href="explorerHref(`/tx/${txHash}`)" target="_blank" rel="noopener">View transaction ↗</a></p>
          </div>
        </section>

        <section class="card pg-win dq-pic lq-pic" aria-label="What the pool holds">
          <PoolPiles :a="pile" :b="pile" :mine-a="drawn.mine" :mine-b="drawn.mine" :label="drawn.label" />
          <div class="lq-say">
            <p v-if="blocked || (pool && pool.empty)" data-test="lq-shut"><b>Not open yet</b>The pool contract of these two tokens exists, but it holds next to nothing.</p>
            <p v-else-if="!pools.length" data-test="no-pools"><b>No pools yet</b>Choose two tokens in the form: your deposit creates the first pool and sets its starting price.</p>
            <template v-else-if="pool">
              <dl>
                <div><dt><i class="lq-a"></i>{{ T(a).symbol }} in the pool</dt><dd>{{ num(held(a), 2) }}</dd></div>
                <div><dt><i class="lq-b"></i>{{ T(b).symbol }} in the pool</dt><dd>{{ num(held(b), 2) }}</dd></div>
                <div><dt><i class="lq-m"></i>{{ weiA > 0n ? 'Yours, with this deposit' : 'Yours now' }}</dt><dd>{{ drawn.share ? (drawn.share < 0.0001 ? '< 0.01%' : percent(drawn.share)) : '—' }}</dd></div>
              </dl>
              <p>Both piles are always worth the same. One block is 1% of the pool.</p>
            </template>
            <p v-else><b>{{ b ? 'Your deposit fills this pool' : 'Two tokens, two piles' }}</b>{{ b ? `All of it is yours until others add. Your two amounts say what one ${T(a).symbol} is worth.` : 'Choose the second token to see what its pool holds.' }}</p>
          </div>
        </section>
        </template>
        <template v-else-if="dex.error">
          <DexFault :message="dex.error" :read="read" />
          <section class="card pg-win dq-pic" aria-label="How a pool sets its price"><p class="dq-say"><b>How a pool sets its price.</b> Move the slider to see it on an example.</p><PoolTake /></section>
        </template>
      </div>
      <DexClosed v-if="dex.info && !dex.info.enabled" what="Liquidity" page="liquidity" />
      <template v-else-if="dex.info">
        <section v-if="wallet.account" class="card pg-win dx-win lq-pos">
          <div class="card-h"><h2>Your positions</h2><span class="sub mono">{{ short(wallet.account, 6, 4) }}</span></div>
          <p v-if="msg && taking" class="lq-took" :class="txHash ? 'ok' : 'no'" role="status" data-test="lq-msg">{{ msg }} <a v-if="txHash" :href="explorerHref(`/tx/${txHash}`)" target="_blank" rel="noopener">View transaction ↗</a></p>
          <div v-if="!known" class="lq-read"><template v-if="late">Your positions could not be read. <button type="button" class="dx-link" @click="again">Read again</button></template><template v-else>Reading your positions…</template></div>
          <p v-else-if="!positions.length" class="pg-empty"><Spot k="empty" /><b>Nothing in a pool yet</b>Your share of each pool shows here once you have added some.</p>
          <ul v-else class="lq-mine" data-test="positions">
            <li v-for="x in positions" :key="x.pair" :class="{ open: removing === x.pair }">
              <div class="lq-p">
                <span class="dx-pair"><span class="dx-icons"><TokenIcon :token="showToken(x.p.base)" :size="34" /><TokenIcon :token="showToken(x.p.quote)" :size="34" /></span><b>{{ pairLabel(x.p) }}</b><small v-if="!isTrustedPool(x.p)" class="dq-unl">not listed</small></span>
                <dl>
                  <div><dt>You hold</dt><dd>{{ num(posAmount(x, 'base')) }} {{ symbolOf(x.p.base) }}<br>{{ num(posAmount(x, 'quote')) }} {{ symbolOf(x.p.quote) }}</dd></div>
                  <div><dt>Value</dt><dd>{{ money(posValue(x), valueUnit) }}</dd></div>
                  <div><dt>Your share</dt><dd>{{ x.share < 0.0001 ? '< 0.01%' : percent(x.share) }}</dd></div>
                </dl>
                <button class="btn" type="button" :aria-expanded="removing === x.pair" :data-remove="pairLabel(x.p)" @click="removing = removing === x.pair ? '' : x.pair">{{ removing === x.pair ? 'Close' : 'Remove' }}</button>
              </div>
              <div v-if="removing === x.pair" class="lq-rm">
                <div class="lq-rm-a"><span>How much to take out</span><span class="pg-chips"><button v-for="v in [25, 50, 75, 100]" :key="v" type="button" :class="{ on: removePct === v }" :aria-pressed="removePct === v" @click="removePct = v">{{ v }}%</button></span></div>
                <p class="lq-rm-get"><span>You get about</span><b>{{ num(Number(posAmount(x, 'base')) * removePct / 100) }} {{ symbolOf(x.p.base) }}</b> and <b>{{ num(Number(posAmount(x, 'quote')) * removePct / 100) }} {{ symbolOf(x.p.quote) }}</b></p>
                <button class="btn primary" type="button" :disabled="!!busy" data-test="remove-go" @click="remove(x)">{{ busy || `Withdraw ${removePct}%` }}</button>
              </div>
            </li>
          </ul>
        </section>

        <section v-if="pools.length" class="card pg-win dx-win lq-pools" aria-labelledby="pools-h">
          <div class="card-h"><h2 id="pools-h">Pools</h2><span class="sub">{{ pools.length }} {{ pools.length === 1 ? 'pool' : 'pools' }}, deepest first</span></div>
          <div class="table-wrap"><table>
            <thead><tr><th>Pool</th><th class="r hide-s">In the pool</th><th class="r hide-s">Liquidity</th><th class="r hide-s hide-m">24h volume</th><th class="r hide-s">24h fees to LPs</th><th class="r"></th></tr></thead>
            <tbody>
              <tr v-for="p in pools" :key="p.address" :data-pool="pairLabel(p)" :class="{ on: pool && p.address === pool.address }">
                <td><span class="dx-pair"><span class="dx-icons"><TokenIcon :token="showToken(p.base)" :size="30" /><TokenIcon :token="showToken(p.quote)" :size="30" /></span><span class="dq-nm"><b>{{ pairLabel(p) }}</b><small v-if="!isTrustedPool(p)" class="dq-unl" data-test="pool-unlisted">not listed</small><small class="only-s">{{ money(p.liquidityUsd, valueUnit) }}<i> in the pool</i></small></span></span></td>
                <td class="r hide-s"><span class="dq-in">{{ reserveOf(p, p.base) }} {{ symbolOf(p.base) }}</span><span class="dq-in">{{ reserveOf(p, p.quote) }} {{ symbolOf(p.quote) }}</span></td>
                <td class="r mono hide-s">{{ money(p.liquidityUsd, valueUnit) }}</td>
                <td class="r mono hide-s hide-m">{{ money(p.volume24hUsd, valueUnit) }}</td>
                <td class="r mono hide-s">{{ money(p.volume24hUsd == null ? null : p.volume24hUsd * (dex.info.protocolFee === 'on' ? 0.0025 : 0.003), valueUnit) }}</td>
                <td class="r"><button class="btn sm" type="button" :aria-label="`Add to ${pairLabel(p)}`" @click="prefill(p)">Add</button></td>
              </tr>
            </tbody>
          </table></div>
        </section>
        <p class="lq-foot">Fee: {{ feeText() }}. Pool tokens are called {{ dex.info.lp ? `${dex.info.lp.name} (${dex.info.lp.symbol})` : 'LP tokens' }}: they are your claim on the pool and can be moved like any token.</p>
        <TokenPicker v-if="picking" :exclude="picking === 'a' ? b : a" @pick="pick" @close="picking = ''" />
      </template>
    </div>
  </div>
</template>

<style scoped>
.lq-h { scroll-margin-top: 130px; }
.st-warn p { margin: 0; } .st-warn p + p { margin-top: 8px; }
.lq-ack { display: flex; align-items: center; gap: 12px; min-height: 44px; margin-top: 6px; color: var(--t1); cursor: pointer; }
.lq-ack input { flex: none; width: 20px; height: 20px; margin: 0; accent-color: #0c5f5a; }
.dq-unl { display: block; font-size: var(--fs-label); color: var(--warn); }
html.night .dq .dx-ticket .lq-risk { margin: 0 6px 18px; }
/* the piles, and beside them what they are */
html.night .dq .lq-pic { display: grid; grid-template-columns: minmax(0, 1.12fr) minmax(0, 1fr); align-items: center; gap: 10px 30px; padding: 22px 30px 24px 24px; }
.lq-say dl { margin: 0; display: grid; gap: 14px; }
.lq-say dt { display: flex; align-items: center; gap: 8px; font-size: var(--fs-small); color: var(--t2); }
.lq-say dt i { flex: none; width: 10px; height: 10px; border-radius: 3px; } .lq-a { background: #2f9384; } .lq-b { background: #1d5f56; box-shadow: inset 0 0 0 1px rgba(169, 232, 203, .4); } .lq-m { background: #eef4e4; }
.lq-say dd { margin: 3px 0 0; font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); font-variant-numeric: tabular-nums; }
.lq-say p { margin: 0; font-size: var(--fs-body); line-height: var(--lh-body); color: var(--t2); text-wrap: pretty; } .lq-say dl + p { margin-top: 18px; font-size: var(--fs-small); color: var(--t3); }
.lq-say p b { display: block; margin-bottom: 6px; font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); color: var(--t1); text-wrap: balance; }

.lq-mine { list-style: none; margin: 0; padding: 0; }
.lq-mine li + li { border-top: 1px solid var(--hair); }
.lq-took { margin: 14px 14px 0; padding: 14px 18px; border-radius: 16px; background: rgba(232, 246, 236, .06); font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t1); overflow-wrap: anywhere; }
.lq-took.ok { box-shadow: inset 0 0 0 1px rgba(169, 232, 203, .34); } .lq-took.no { box-shadow: inset 0 0 0 1px rgba(255, 155, 147, .34); } .lq-took a { color: inherit; font-weight: 500; text-decoration: underline; text-decoration-color: var(--link); text-underline-offset: 3px; }
.lq-read { padding: 26px 24px 28px; font-size: var(--fs-body); line-height: var(--lh-body); color: var(--t2); }
.lq-p { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.7fr) auto; align-items: center; gap: 16px 24px; padding: 18px 24px; }
.dq .lq-p .dx-pair > b { font: 500 var(--fs-h3) var(--display); letter-spacing: var(--ls-h3); }
.lq-p dl { margin: 0; display: grid; grid-template-columns: 1.5fr 1fr .8fr; gap: 0 20px; }
.lq-p dt { font-size: var(--fs-small); color: var(--t3); } .lq-p dd { margin: 3px 0 0; font-size: var(--fs-small); line-height: var(--lh-small); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.lq-p .btn { height: 44px; min-width: 94px; justify-content: center; padding: 0 20px; border-radius: 999px; }
.lq-rm { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: end; gap: 16px 34px; margin: 0 14px 14px; padding: 18px 18px 18px 20px; border-radius: 20px; background: rgba(232, 246, 236, .05); }
.lq-rm-a { display: grid; gap: 10px; font-size: var(--fs-small); color: var(--t3); } .lq-rm .pg-chips { gap: 6px; } html.night .lq-rm .pg-chips button { height: 44px; }
.lq-rm-get { margin: 0; font-size: var(--fs-body); line-height: var(--lh-body); color: var(--t2); } .lq-rm-get span { display: block; font-size: var(--fs-small); color: var(--t3); } .lq-rm-get b { font-weight: 500; color: var(--t1); font-variant-numeric: tabular-nums; }
.lq-rm .btn { height: 48px; padding: 0 24px; border-radius: 999px; justify-content: center; }
html.night .lq-pools tr.on td { background: rgba(232, 246, 236, .05); }
@media (max-width: 1020px) { .lq-pools .hide-m { display: none; } }
@media (min-width: 721px) and (max-width: 860px) { html.night .lq-pools :is(th, td):not(:first-child, :last-child) { padding-inline: 10px; } }
.lq-foot { margin: 0; padding: 14px 24px 16px; font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t3); text-wrap: pretty; }
@media (max-width: 720px) {
  html.night .dq .lq-pic { grid-template-columns: minmax(0, 1fr); padding: 16px 18px 20px; } .lq-pic > :first-child { max-width: 360px; margin: 0 auto; }
  .lq-say dl { grid-template-columns: 1fr 1fr; gap: 16px 14px; } .lq-say dd { font-size: var(--fs-h3); } .lq-say dl > :last-child { grid-column: 1 / -1; }
  .lq-p { grid-template-columns: minmax(0, 1fr) auto; padding: 16px 18px; } .lq-p dl { grid-column: 1 / -1; grid-row: 2; }
  .lq-rm { grid-template-columns: minmax(0, 1fr); margin: 0 8px 10px; padding: 16px; } .lq-rm .pg-chips { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); } html.night .lq-rm .pg-chips button { padding: 0; display: grid; place-items: center; }
  .lq-foot { padding: 12px 18px 14px; }
}
</style>
