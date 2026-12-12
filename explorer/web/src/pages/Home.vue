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
import { burned, compact, dayLabel, group, gwei, pct, units } from '../lib/format.js';

const TAPE = 24;
const stats = ref(null);
const vaultWei = ref(null); // balance of the fee vault; null until read (and on a network without one)
const blocks = ref([]);
// The live seal panel in the hero: the newest blocks as a tape (oldest on the left), who sealed the latest one and
// who is in turn next. Clique hands block n to signers[n % count], signers sorted by address.
const tape = ref([]);
const txs = ref([]);
const charts = ref(null);
const error = ref(null);
const newBlocks = ref(new Set());
const newTxs = ref(new Set());
const flash = ref(false);
const dailyMode = ref('chart');
const btimeMode = ref('chart');
const dailyEl = ref(null);
const btimeEl = ref(null);
const fieldEl = ref(null);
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
  const [s, bl, tx, ch] = await Promise.all([api('/stats'), api(`/blocks?limit=${TAPE}`), api('/txs?limit=8'), api('/charts')]);
  store.stats = s;
  stats.value = s;
  tape.value = bl.blocks.slice(0, TAPE);
  blocks.value = bl.blocks.slice(0, 8);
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
    // the ledger field behind the hero; a ring of light on every new block
    const mod = await import('../lib/field3d.js');
    if (fieldEl.value) field = mod.createField(fieldEl.value, { variant: 'forest', origin: [8, -10], fogFrom: ['--band-1', '--band-2', 0.62] });
  } catch (e) {
    console.warn('3D background unavailable:', e);
  }
});

const offBlock = onBlock((b) => {
  if (!stats.value) return;
  if (field) field.pulse(Math.min(1, 0.55 + b.txs.length * 0.15));
  blocks.value = [b, ...blocks.value.filter((x) => x.number < b.number)].slice(0, 8);
  tape.value = [{ ...b, txCount: b.txCount ?? b.txs.length }, ...tape.value.filter((x) => x.number < b.number)].slice(0, TAPE);
  mark(newBlocks, b.hash);
  if (b.txs.length) {
    txs.value = [...b.txs.slice().reverse(), ...txs.value].slice(0, 8);
    b.txs.forEach((t) => mark(newTxs, t.hash));
  }
  clearTimeout(statTimer);
  statTimer = setTimeout(async () => {
    try {
      const st = await api('/stats');
      store.stats = st;
      stats.value = st;
      if (b.txs.length) loadVault();
      flash.value = false;
      await nextTick();
      flash.value = true;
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
const tapeAsc = computed(() => [...tape.value].reverse());
const signers = computed(() => (stats.value && stats.value.signers ? [...stats.value.signers].map((a) => a.toLowerCase()).sort() : []));
const nextSigner = computed(() => (head.value && signers.value.length ? signers.value[(head.value.number + 1) % signers.value.length] : null));
const validators = computed(() => {
  const online = new Set(((c.value && c.value.activeSigners) || []).map((a) => a.toLowerCase()));
  return signers.value
    .map((a) => ({ address: a, label: labelOf(a) || `${a.slice(0, 6)}…${a.slice(-4)}`, online: online.has(a) }))
    .sort((x, y) => x.label.localeCompare(y.label, 'en', { numeric: true }));
});
const signerName = (a) => (a ? labelOf(a.toLowerCase()) || `${a.slice(0, 6)}…${a.slice(-4)}` : '');
// Taller tiles for blocks that carry transactions; an empty block is a low tile.
const tileH = (b) => (b.txCount ? Math.min(1, 0.62 + Math.log2(b.txCount + 1) * 0.12) : 0.42).toFixed(2);
</script>

<template>
  <section class="hero">
    <!-- The logo's two linked rings, drawn as one fine line over the ledger field. -->
    <svg class="hero-rings" viewBox="11 17 98 66" aria-hidden="true" focusable="false">
      <defs>
        <mask id="xr-a" maskUnits="userSpaceOnUse" x="0" y="0" width="120" height="100"><rect width="120" height="100" fill="#fff" /><path d="M 66.73 78.53 A 30 30 0 0 1 54.42 70.84" fill="none" stroke="#000" stroke-width="8" /></mask>
        <mask id="xr-b" maskUnits="userSpaceOnUse" x="0" y="0" width="120" height="100"><rect width="120" height="100" fill="#fff" /><path d="M 53.27 21.47 A 30 30 0 0 1 65.58 29.16" fill="none" stroke="#000" stroke-width="8" /></mask>
      </defs>
      <circle cx="44" cy="50" r="30" mask="url(#xr-a)" />
      <circle cx="76" cy="50" r="30" mask="url(#xr-b)" />
    </svg>
    <div ref="fieldEl" class="hero-field" aria-hidden="true" />
    <div class="wrap hero-grid">
      <div class="hero-inner">
        <p class="eyebrow" :class="{ test: isTestnet() }"><i />{{ isTestnet() ? 'Testnet' : 'Mainnet' }} <span aria-hidden="true">·</span> Chain ID <b>{{ store.stats ? store.stats.network.chainId : '…' }}</b></p>
        <h1>{{ chainName() }} <em>Explorer.</em></h1>
        <p class="lead">Every block, transaction, token and verified contract on {{ chainName() }}, open for anyone to read.</p>
        <SearchBox id="hero-q" hint="Address, ENS name, tx hash, block or token" short="Address, tx hash or block" />
        <AddToWallet />
      </div>

      <aside class="seal" :class="{ test: isTestnet() }" aria-label="The chain right now" data-test="live-seal">
        <div class="seal-top">
          <span class="seal-k"><i />Latest block</span>
          <span class="seal-k soft">A new block every {{ period }} s</span>
        </div>
        <RouterLink v-if="head" class="seal-num" :to="`/block/${head.number}`">{{ group(head.number) }}</RouterLink>
        <div v-else class="seal-num" aria-hidden="true"><span class="seal-ph" /></div>
        <p class="seal-by">
          <template v-if="head">Sealed by <b>{{ signerName(head.signer) }}</b> <span aria-hidden="true">·</span> {{ head.txCount }} txn{{ head.txCount === 1 ? '' : 's' }} <span aria-hidden="true">·</span> <Ago :ts="head.timestamp" /></template>
          <template v-else>Reading the chain…</template>
        </p>
        <div class="seal-bar" aria-hidden="true"><i v-if="head" :key="head.number" :style="{ animationDuration: period + 's' }" /></div>

        <div class="seal-sec">
          <div class="seal-h">
            <span>Last {{ tape.length || TAPE }} blocks</span>
            <span class="seal-legend"><i class="lg-safe" />Safe<i class="lg-wait" />Becoming safe</span>
          </div>
          <ol v-if="!tape.length" class="tape" aria-hidden="true"><li v-for="i in TAPE" :key="i" class="ghost" /></ol>
          <ol v-else class="tape">
            <li v-for="b in tapeAsc" :key="b.hash" :class="{ newest: head && b.number === head.number, safe: safeHead != null && b.number <= safeHead }" :style="{ '--h': tileH(b) }">
              <RouterLink :to="`/block/${b.number}`" :aria-label="`Block ${group(b.number)}, ${b.txCount} transactions, sealed by ${signerName(b.signer)}`" :title="`#${group(b.number)} · ${b.txCount} txn${b.txCount === 1 ? '' : 's'} · ${signerName(b.signer)}`" />
            </li>
          </ol>
        </div>

        <div class="seal-sec">
          <div class="seal-h">
            <span>Validators</span>
            <RouterLink to="/validators">{{ c ? `${c.active} of ${c.validators} online` : '…' }}</RouterLink>
          </div>
          <ul v-if="!validators.length" class="vals" aria-hidden="true">
            <li v-for="i in 3" :key="i" class="ghost"><span class="v-dot" /><span class="v-name"><span class="seal-ph" /></span><span class="v-tag"><span class="seal-ph" /></span></li>
          </ul>
          <ul v-else class="vals">
            <li v-for="v in validators" :key="v.address" :class="{ sealed: head && v.address === head.signer.toLowerCase(), next: v.address === nextSigner, off: !v.online }">
              <span class="v-dot" aria-hidden="true" />
              <span class="v-name">{{ v.label }}</span>
              <span class="v-tag">{{ head && v.address === head.signer.toLowerCase() ? 'sealed it' : v.address === nextSigner ? 'next in turn' : v.online ? 'online' : 'offline' }}</span>
            </li>
          </ul>
        </div>
      </aside>
    </div>
  </section>

  <div v-if="error" class="wrap section"><div class="notice err"><b>{{ error }}</b><p style="margin:6px 0 0">The explorer cannot reach the chain right now. It retries on its own; reload in a moment.</p></div></div>
  <div v-else-if="!stats" class="wrap"><div class="statbar"><div v-for="i in 6" :key="i" class="s"><div class="skeleton" style="width:60%" /><div class="skeleton" style="width:80%;height:22px;margin-top:10px" /></div></div></div>
  <template v-else>
    <div class="wrap">
      <div class="statbar">
        <div class="s">
          <div class="s-k">Block height</div>
          <div class="s-v" :class="{ flash }">{{ group(stats.head) }}</div>
          <div class="s-sub">{{ stats.avgBlockTime ? `${stats.avgBlockTime.toFixed(2)} s average block time` : 'Waiting for blocks' }}</div>
        </div>
        <div class="s">
          <div class="s-k">Transactions</div>
          <div class="s-v">{{ compact(stats.txCount) }}</div>
          <div class="s-sub">{{ group(stats.internalCount) }} internal · {{ group(stats.pending ?? 0) }} pending</div>
        </div>
        <div class="s">
          <div class="s-k">Accounts</div>
          <div class="s-v">{{ compact(stats.accountCount) }}</div>
          <div class="s-sub">{{ group(stats.tokenCount) }} token contract{{ stats.tokenCount === 1 ? '' : 's' }}</div>
        </div>
        <div class="s">
          <div class="s-k">Base fee</div>
          <div class="s-v">{{ gwei(stats.baseFee) }}</div>
          <div class="s-sub">{{ feeVaultAt(stats.head) ? 'per gas unit, to the fee vault' : 'per gas unit, burned' }}</div>
        </div>
        <RouterLink v-if="feeVaultAt(stats.head)" class="s s-link" :to="`/address/${feeVault().address}`" data-test="fee-vault">
          <div class="s-k">Fee vault</div>
          <div class="s-v">{{ vaultWei == null ? '—' : units(vaultWei, 18, 4) }}</div>
          <div class="s-sub">{{ sym() }}, every gas fee goes here</div>
        </RouterLink>
        <div v-else class="s">
          <div class="s-k">Burned</div>
          <div class="s-v">{{ burned(stats.burnedWei) }}</div>
          <div class="s-sub">{{ sym() }}, of <RouterLink to="/supply">{{ compact(stats.network.totalSupply) }} fixed supply</RouterLink></div>
        </div>
        <RouterLink class="s s-link" to="/validators">
          <div class="s-k">Validators</div>
          <div class="s-v">
            <template v-if="c && c.validators">{{ c.active }}<small> / {{ c.validators }} online</small></template>
            <template v-else>{{ stats.signers ? stats.signers.length : '—' }}</template>
          </div>
          <div class="s-sub" :class="{ warn: c && c.mode === 'fallback' }">{{ c && c.mode === 'fallback' ? 'Fallback mode, slower blocks' : 'Proof of Authority' }}</div>
        </RouterLink>
      </div>

      <MarketStrip />

      <div v-if="charts && chartMeta" class="grid2 section">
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

      <div class="grid2 section">
        <section class="card">
          <div class="card-h"><h2>Latest blocks</h2><span class="sub">Updates live</span></div>
          <TransitionGroup tag="ul" class="feed" name="feed">
            <li v-for="b in blocks" :key="b.hash" :class="{ new: newBlocks.has(b.hash) }">
              <div class="main">
                <div class="t1"><BlockLink :n="b.number" /><span class="faint" style="font-size:12.5px"><Ago :ts="b.timestamp" /></span></div>
                <div class="t2">Sealed by <Addr :address="b.signer" /></div>
              </div>
              <div class="end">
                <span class="end-v">{{ b.txCount }} txn{{ b.txCount === 1 ? '' : 's' }}</span>
                <span class="faint" style="font-size:12px">{{ pct(b.gasUsed, b.gasLimit, 2) }} gas</span>
              </div>
            </li>
          </TransitionGroup>
          <div class="card-f"><RouterLink to="/blocks">View all blocks</RouterLink></div>
        </section>
        <section class="card">
          <div class="card-h"><h2>Latest transactions</h2><span class="sub">{{ group(stats.txCount) }} total</span></div>
          <ul v-if="txs.length" class="feed">
            <li v-for="t in txs" :key="t.hash" :class="{ new: newTxs.has(t.hash) }">
              <div class="main">
                <div class="t1"><TxLink :hash="t.hash" /><span class="faint" style="font-size:12.5px"><Ago :ts="t.timestamp" /></span></div>
                <div class="t2"><Addr :address="t.from" /> <Icon name="arrowRight" class="arrow" /> <Addr v-if="t.to" :address="t.to" /><span v-else class="faint">New contract</span></div>
              </div>
              <div class="end"><span class="end-v">{{ units(t.value, 18, 4) }} {{ sym() }}</span><MethodBadge :tx="t" /></div>
            </li>
          </ul>
          <EmptyState v-else title="No transactions yet" :sub="`Send ${sym()} from any wallet and it shows up here within a block.`" />
          <div class="card-f"><RouterLink to="/txs">View all transactions</RouterLink></div>
        </section>
      </div>
    </div>
  </template>
</template>
