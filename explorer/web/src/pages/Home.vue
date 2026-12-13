<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Icon from '../components/Icon.vue';
import Addr from '../components/Addr.vue';
import Ago from '../components/Ago.vue';
import SearchBox from '../components/SearchBox.vue';
import AddToWallet from '../components/AddToWallet.vue';
import MarketStrip from '../components/MarketStrip.vue';
import { BlockLink, TxLink } from '../components/Links.js';
import { MethodBadge } from '../components/Badges.js';
import { EmptyState } from '../components/Ui.js';
import { api } from '../lib/api.js';
import { store, onBlock, onReorg, sym, chainName, isTestnet, labelOf, feeVault, feeVaultAt } from '../lib/store.js';
import { areaChart, barChart } from '../lib/charts.js';
import { burned, compact, dayLabel, group, gwei, units } from '../lib/format.js';

const TAPE = 48; // columns of the weave (the API gives at most 50); phones show the newest half
const ROWS = { blocks: 9, txs: 5 };
const stats = ref(null);
const vaultWei = ref(null); // balance of the fee vault; null until read (and on a network without one)
const blocks = ref([]);
// The first window of the desk: the newest blocks (oldest on the left), who sealed each one and who is in turn next.
// Clique hands block n to signers[n % count], signers sorted by address.
const tape = ref([]);
const txs = ref([]);
const charts = ref(null);
const error = ref(null);
const newBlocks = ref(new Set());
const newTxs = ref(new Set());
const dailyMode = ref('chart');
const btimeMode = ref('chart');
const dailyEl = ref(null);
const btimeEl = ref(null);
const fieldEl = ref(null);
const fieldOn = ref(false);
let field = null;
let timers = [];
let statTimer = 0;

async function loadVault() {
  const f = feeVault();
  if (!f) return;
  try {
    vaultWei.value = (await api(`/address/${f.address}`)).balance;
  } catch {
    // the card keeps the last balance it read
  }
}

async function loadAll() {
  const [s, bl, tx, ch] = await Promise.all([api('/stats'), api(`/blocks?limit=${TAPE}`), api(`/txs?limit=${ROWS.txs}`), api('/charts')]);
  store.stats = s;
  stats.value = s;
  tape.value = bl.blocks.slice(0, TAPE);
  blocks.value = bl.blocks.slice(0, ROWS.blocks);
  txs.value = tx.txs;
  charts.value = ch;
  loadVault();
}

function drawCharts() {
  const ch = charts.value;
  if (!ch) return;
  if (dailyEl.value && dailyMode.value === 'chart') {
    areaChart(dailyEl.value, ch.daily.map((d) => ({
      label: dayLabel(d.day), value: d.count, tipLabel: dayLabel(d.day, true),
      tipValue: `${group(d.count)} transaction${d.count === 1 ? '' : 's'}`,
    })), { label: 'Transactions per day, last 14 days', xLabelEvery: 2 });
  }
  if (btimeEl.value && btimeMode.value === 'chart') {
    barChart(btimeEl.value, ch.blocks.map((b) => ({
      label: '#' + b.number, value: b.blockTime, tipLabel: `Block #${group(b.number)} · ${b.txCount} txn${b.txCount === 1 ? '' : 's'}`,
      tipValue: `${b.blockTime} s`,
    })), { label: 'Seconds between blocks, last 60 blocks', ref: { value: ch.target, label: `${ch.target} s target` }, xLabelEvery: 15 });
  }
}
watch([charts, dailyMode, btimeMode], () => nextTick(drawCharts));

const chartMeta = computed(() => {
  const ch = charts.value;
  if (!ch) return null;
  const times = ch.blocks.map((b) => b.blockTime);
  return {
    total: ch.daily.reduce((s, d) => s + d.count, 0),
    today: ch.daily[ch.daily.length - 1].count,
    avg: times.length ? times.reduce((s, v) => s + v, 0) / times.length : 0,
    slow: times.filter((t) => t > ch.target).length,
    n: times.length,
  };
});

function mark(set, key) {
  set.value.add(key);
  setTimeout(() => set.value.delete(key), 900);
}

onMounted(async () => {
  try {
    await loadAll();
  } catch (e) {
    error.value = e.message;
    return;
  }
  await nextTick();
  drawCharts();
  timers.push(setInterval(async () => {
    try {
      charts.value = await api('/charts');
    } catch {
    }
  }, 15000));
  try {
    // the ledger field behind the desk; a ring of light on every new block
    const mod = await import('../lib/field3d.js');
    if (fieldEl.value) field = mod.createField(fieldEl.value, { variant: 'forest', origin: [0, -10], look: { fog: '#041a18', base: '#082d29', top: '#17594f', fogDensity: 0.02 } });
    if (field) setTimeout(() => { fieldOn.value = true; }, 400);
  } catch (e) {
    console.warn('3D background unavailable:', e);
  }
});

const offBlock = onBlock((b) => {
  if (!stats.value) return;
  if (field) field.pulse(Math.min(1, 0.55 + b.txs.length * 0.15));
  blocks.value = [b, ...blocks.value.filter((x) => x.number < b.number)].slice(0, ROWS.blocks);
  tape.value = [{ ...b, txCount: b.txCount ?? b.txs.length }, ...tape.value.filter((x) => x.number < b.number)].slice(0, TAPE);
  mark(newBlocks, b.hash);
  if (b.txs.length) {
    txs.value = [...b.txs.slice().reverse(), ...txs.value].slice(0, ROWS.txs);
    b.txs.forEach((t) => mark(newTxs, t.hash));
  }
  clearTimeout(statTimer);
  statTimer = setTimeout(async () => {
    try {
      const st = await api('/stats');
      store.stats = st;
      stats.value = st;
      if (b.txs.length) loadVault();
    } catch {
    }
  }, 400);
});
const offReorg = onReorg(() => loadAll().catch(() => {}));

onBeforeUnmount(() => {
  offBlock();
  offReorg();
  timers.forEach(clearInterval);
  clearTimeout(statTimer);
  if (field) field.dispose();
});

const c = computed(() => (stats.value ? stats.value.consensus : null));

const head = computed(() => tape.value[0] || null);
const period = computed(() => (store.stats ? store.stats.network.blockPeriod : 3));
const safeHead = computed(() => (c.value ? c.value.safeHead : null));
const signers = computed(() => (stats.value && stats.value.signers ? [...stats.value.signers].map((a) => a.toLowerCase()).sort() : []));
const nextSigner = computed(() => (head.value && signers.value.length ? signers.value[(head.value.number + 1) % signers.value.length] : null));
const validators = computed(() => {
  const online = new Set(((c.value && c.value.activeSigners) || []).map((a) => a.toLowerCase()));
  return signers.value
    .map((a) => ({ address: a, label: labelOf(a) || `${a.slice(0, 6)}…${a.slice(-4)}`, online: online.has(a) }))
    .sort((x, y) => x.label.localeCompare(y.label, 'en', { numeric: true }));
});
const signerName = (a) => (a ? labelOf(a.toLowerCase()) || `${a.slice(0, 6)}…${a.slice(-4)}` : '');
// The rows of the weave: the validators now, then any signer of the blocks shown that has left the set since.
const lanes = computed(() => {
  const now = validators.value;
  const known = new Set(now.map((v) => v.address));
  const gone = [...new Set(tape.value.map((b) => b.signer.toLowerCase()))].filter((a) => !known.has(a));
  return [...now, ...gone.map((a) => ({ address: a, label: signerName(a), online: false }))];
});
const weave = computed(() => {
  const n = lanes.value.length || 3;
  const rows = Array.from({ length: n }, (_, i) => i + 1);
  if (!tape.value.length) return Array.from({ length: TAPE }, (_, i) => ({ key: 'w' + i, number: null, txCount: 0, empty: rows }));
  const rowOf = new Map(lanes.value.map((v, i) => [v.address, i + 1]));
  return [...tape.value].reverse().map((b) => {
    const row = rowOf.get(b.signer.toLowerCase()) || 1;
    return {
      key: b.hash, number: b.number, txCount: b.txCount, row, by: signerName(b.signer), empty: rows.filter((r) => r !== row),
      newest: !!head.value && b.number === head.value.number, safe: safeHead.value != null && b.number <= safeHead.value,
    };
  });
});
</script>

<template>
  <section class="hx">
    <div ref="fieldEl" class="hx-field" :class="{ on: fieldOn }" aria-hidden="true" />
    <div class="wrap hx-lead">
      <p class="n-chip" :class="{ test: isTestnet() }"><i />{{ isTestnet() ? 'Testnet' : 'Mainnet' }}<em>Chain ID {{ store.stats ? store.stats.network.chainId : '…' }}</em></p>
      <h1>{{ chainName() }}, <em>block by block.</em></h1>
      <p class="hx-intro">Every block, transaction, token and verified contract, open for anyone to read.</p>
    </div>

    <div class="wrap desk hx-desk">
      <!-- the head of the desk: the one light object of the page is the thing people come here to do -->
      <div class="iv hx-search"><SearchBox id="hero-q" hint="Address, ENS name, transaction hash, block or token" short="Address, tx hash or block" /></div>

      <div v-if="error" class="notice err"><b>{{ error }}</b><p style="margin:6px 0 0">The explorer cannot reach the chain right now. It retries on its own; reload in a moment.</p></div>

      <div class="hx-now">
        <section class="card hx-seal" :class="{ test: isTestnet() }" aria-label="The chain right now" data-test="live-seal">
          <div class="card-h"><h2>Latest block</h2><span class="on-air"><i />A block every {{ period }} s</span></div>
          <div class="hx-head">
            <div class="hx-head-l">
              <RouterLink v-if="head" class="hx-num" :to="`/block/${head.number}`">{{ group(head.number) }}</RouterLink>
              <div v-else class="hx-num" aria-hidden="true"><span class="n-ph" /></div>
              <p>
                <template v-if="head">Sealed by <b>{{ signerName(head.signer) }}</b>, {{ head.txCount }} transaction{{ head.txCount === 1 ? '' : 's' }}, <Ago :ts="head.timestamp" /></template>
                <template v-else>Reading the chain…</template>
              </p>
            </div>
            <div v-if="head && nextSigner" class="hx-next">
              <span>Next in turn</span>
              <b>{{ signerName(nextSigner) }}</b>
              <div class="hx-fill" aria-hidden="true"><i :key="head.number" :style="{ animationDuration: period + 's' }" /></div>
            </div>
          </div>

          <!-- The weave: one column per block, one row per validator. The tile sits in the row of the validator that sealed
               the block, so the turns they take show as a pattern, and a missed turn shows as a break in it. -->
          <div class="wv" :style="{ '--rows': lanes.length || 3, '--rh': lanes.length === 1 ? '74px' : lanes.length === 2 ? '46px' : '30px' }">
            <ul class="wv-l" aria-label="Validators">
              <template v-if="lanes.length">
                <li v-for="v in lanes" :key="v.address" :class="{ sealed: head && v.address === head.signer.toLowerCase(), off: !v.online }">
                  <b>{{ v.label }}</b><small>{{ v.online ? 'online' : 'offline' }}</small>
                </li>
              </template>
              <template v-else><li v-for="i in 3" :key="i" aria-hidden="true"><span class="n-ph" /></li></template>
            </ul>
            <ol class="wv-g" :class="{ wait: !tape.length }" aria-label="The newest blocks, oldest first">
              <li v-for="b in weave" :key="b.key" :class="{ newest: b.newest, safe: b.safe, busy: b.txCount > 0 }">
                <RouterLink v-if="b.number != null" :style="{ gridRow: b.row }" :to="`/block/${b.number}`" :aria-label="`Block ${group(b.number)}, ${b.txCount} transactions, sealed by ${b.by}`" :title="`#${group(b.number)} · ${b.txCount} txn${b.txCount === 1 ? '' : 's'} · ${b.by}`" />
                <i v-for="r in b.empty" :key="r" :style="{ gridRow: r }" aria-hidden="true" />
              </li>
            </ol>
          </div>
          <div class="wv-f">
            <span><i class="k-safe" />Safe</span><span><i class="k-wait" />Becoming safe</span><span><i class="k-busy" />With transactions</span>
            <RouterLink to="/validators">{{ c ? `${c.active} of ${c.validators} validators online` : 'Validators' }}</RouterLink>
          </div>
        </section>

        <section class="card hx-figs" aria-label="The network in figures">
          <div class="card-h"><h2>Network</h2><span class="tag-r">{{ c && c.mode === 'fallback' ? 'Fallback mode' : 'Proof of Authority' }}</span></div>
          <div v-if="!stats" class="n-kk"><div v-for="i in 6" :key="i"><span class="n-ph" style="width:50%;height:10px" /><span class="n-ph" style="width:70%;height:22px" /></div></div>
          <div v-else class="n-kk">
            <RouterLink to="/txs"><span>Transactions</span><b>{{ compact(stats.txCount) }}</b><small>{{ group(stats.internalCount) }} internal, {{ group(stats.pending ?? 0) }} pending</small></RouterLink>
            <RouterLink to="/accounts"><span>Accounts</span><b>{{ compact(stats.accountCount) }}</b><small>{{ group(stats.tokenCount) }} token contract{{ stats.tokenCount === 1 ? '' : 's' }}</small></RouterLink>
            <RouterLink to="/stats"><span>Base fee</span><b>{{ gwei(stats.baseFee) }}</b><small>{{ feeVaultAt(stats.head) ? 'per unit of gas' : 'per unit of gas, burned' }}</small></RouterLink>
            <RouterLink v-if="feeVaultAt(stats.head)" :to="`/address/${feeVault().address}`" data-test="fee-vault"><span>Fee vault</span><b>{{ vaultWei == null ? '—' : units(vaultWei, 18, 4) }}<em>{{ sym() }}</em></b><small>every gas fee goes here</small></RouterLink>
            <RouterLink v-else to="/supply"><span>Burned</span><b>{{ burned(stats.burnedWei) }}<em>{{ sym() }}</em></b><small>of {{ compact(stats.network.totalSupply) }} fixed supply</small></RouterLink>
            <RouterLink to="/status"><span>Block time</span><b>{{ stats.avgBlockTime ? stats.avgBlockTime.toFixed(2) : '—' }}<em>s</em></b><small>average, {{ period }} s target</small></RouterLink>
            <RouterLink to="/validators"><span>Validators</span><b><template v-if="c && c.validators">{{ c.active }}<em>of {{ c.validators }}</em></template><template v-else>{{ stats.signers ? stats.signers.length : '—' }}</template></b><small :class="{ warn: c && c.mode === 'fallback' }">{{ c && c.mode === 'fallback' ? 'slower blocks for now' : 'online and sealing' }}</small></RouterLink>
          </div>
        </section>
      </div>

      <MarketStrip />

      <div v-if="!stats && !error" class="hx-lists" aria-hidden="true">
        <section class="card hx-blocks">
          <div class="card-h"><h2>Latest blocks</h2></div>
          <ul><li v-for="i in ROWS.blocks" :key="i"><span class="n-ph" style="height:10px" /><span class="n-ph" style="width:46%;height:10px" /></li></ul>
          <div class="card-f"><RouterLink to="/blocks" tabindex="-1">All blocks</RouterLink></div>
        </section>
        <section class="card hx-txs">
          <div class="card-h"><h2>Latest transactions</h2></div>
          <ul><li v-for="i in ROWS.txs" :key="i"><div class="l"><span class="n-ph" style="width:54%;height:11px" /><span class="n-ph" style="width:72%;height:9px" /></div></li></ul>
          <div class="card-f"><RouterLink to="/txs" tabindex="-1">All transactions</RouterLink></div>
        </section>
      </div>
      <div v-if="stats" class="hx-lists">
        <section class="card hx-blocks">
          <div class="card-h"><h2>Latest blocks</h2><span class="on-air"><i />Live</span></div>
          <TransitionGroup tag="ul" name="feed">
            <li v-for="b in blocks" :key="b.hash" :class="{ new: newBlocks.has(b.hash) }">
              <BlockLink :n="b.number" /><span class="by">{{ signerName(b.signer) }}</span><span>{{ b.txCount }} tx</span><Ago :ts="b.timestamp" />
            </li>
          </TransitionGroup>
          <div class="card-f"><RouterLink to="/blocks">All blocks</RouterLink></div>
        </section>
        <section class="card hx-txs">
          <div class="card-h"><h2>Latest transactions</h2><span class="tag-r">{{ group(stats.txCount) }} in all</span></div>
          <ul v-if="txs.length">
            <li v-for="t in txs" :key="t.hash" :class="{ new: newTxs.has(t.hash) }">
              <div class="l"><span class="t"><TxLink :hash="t.hash" /><MethodBadge :tx="t" /></span><span class="p"><Addr :address="t.from" /><Icon name="arrowRight" class="arrow" /><Addr v-if="t.to" :address="t.to" /><span v-else class="faint">New contract</span></span></div>
              <div class="r"><b>{{ units(t.value, 18, 4) }} {{ sym() }}</b><Ago :ts="t.timestamp" /></div>
            </li>
          </ul>
          <EmptyState v-else title="No transactions yet" :sub="`Send ${sym()} from any wallet and it shows up here within a block.`" />
          <div class="card-f"><RouterLink to="/txs">All transactions</RouterLink></div>
        </section>
      </div>
    </div>
  </section>

  <section v-if="charts && chartMeta" class="wrap n-sec">
    <div class="n-sec-h"><p>Activity</p><h2>Two weeks of transactions. <em>Sixty blocks of timing.</em></h2></div>
    <div class="n-sec-desk two">
      <section class="card">
        <div class="card-h">
          <h2>Daily transactions</h2>
          <div class="seg">
            <button type="button" :class="{ on: dailyMode === 'chart' }" @click="dailyMode = 'chart'">Chart</button>
            <button type="button" :class="{ on: dailyMode === 'table' }" @click="dailyMode = 'table'">Table</button>
          </div>
        </div>
        <div class="chart-meta"><div><b>{{ group(chartMeta.total) }}</b>last 14 days</div><div><b>{{ group(chartMeta.today) }}</b>today, UTC</div></div>
        <div v-show="dailyMode === 'chart'" ref="dailyEl" />
        <div v-if="dailyMode === 'table'" class="chart-table">
          <table>
            <thead><tr><th>Date (UTC)</th><th class="r">Transactions</th></tr></thead>
            <tbody><tr v-for="d in [...charts.daily].reverse()" :key="d.day"><td>{{ dayLabel(d.day, true) }}</td><td class="r">{{ group(d.count) }}</td></tr></tbody>
          </table>
        </div>
      </section>
      <section class="card">
        <div class="card-h">
          <h2>Block time</h2>
          <div class="seg">
            <button type="button" :class="{ on: btimeMode === 'chart' }" @click="btimeMode = 'chart'">Chart</button>
            <button type="button" :class="{ on: btimeMode === 'table' }" @click="btimeMode = 'table'">Table</button>
          </div>
        </div>
        <div class="chart-meta"><div><b>{{ chartMeta.avg.toFixed(2) }} s</b>average, last {{ chartMeta.n }} blocks</div><div><b>{{ chartMeta.slow }}</b>slower than the {{ charts.target }} s target</div></div>
        <div v-show="btimeMode === 'chart'" ref="btimeEl" />
        <div v-if="btimeMode === 'table'" class="chart-table">
          <table>
            <thead><tr><th>Block</th><th class="r">Block time</th><th class="r">Txns</th></tr></thead>
            <tbody><tr v-for="b in [...charts.blocks].reverse()" :key="b.number"><td><BlockLink :n="b.number" /></td><td class="r">{{ b.blockTime }} s</td><td class="r">{{ b.txCount }}</td></tr></tbody>
          </table>
        </div>
      </section>
    </div>
  </section>

  <section v-else-if="!error" class="wrap n-sec" aria-hidden="true">
    <div class="n-sec-h"><p>Activity</p><h2>Two weeks of transactions. <em>Sixty blocks of timing.</em></h2></div>
    <div class="n-sec-desk two">
      <section class="card hx-cw"><div class="card-h"><h2>Daily transactions</h2></div></section>
      <section class="card hx-cw"><div class="card-h"><h2>Block time</h2></div></section>
    </div>
  </section>

  <section class="wrap n-sec n-split">
    <div class="n-sec-h">
      <p>Your wallet</p>
      <h2>Add the network once. <em>Then just use it.</em></h2>
      <div class="n-sec-i"><p>Any EVM wallet works: MetaMask, OKX, Rabby or the OysBio Wallet. Your wallet shows the same values as on this page and asks you to confirm. Nothing is sent and no fee is paid.</p></div>
    </div>
    <section class="card hx-net">
      <div class="card-h"><h2>Network details</h2><span class="tag-r">{{ isTestnet() ? 'Testnet' : 'Mainnet' }}</span></div>
      <AddToWallet panel />
    </section>
  </section>
</template>
