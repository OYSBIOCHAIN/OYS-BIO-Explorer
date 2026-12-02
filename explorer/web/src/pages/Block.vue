<script setup>
import { computed } from 'vue';
import Icon from '../components/Icon.vue';
import Addr from '../components/Addr.vue';
import Ago from '../components/Ago.vue';
import CopyBtn from '../components/CopyBtn.vue';
import TxTable from '../components/TxTable.vue';
import { FinalityBadge } from '../components/Badges.js';
import { PageHead, Kv, KvGap, Meter, Loading, ErrorState } from '../components/Ui.js';
import { api } from '../lib/api.js';
import { useLoad } from '../lib/useLoad.js';
import { group, pct, units, utc, gwei } from '../lib/format.js';
import { sym, feeVaultAt } from '../lib/store.js';

const { data: b, error } = useLoad((route) => api('/block/' + encodeURIComponent(route.params.id)));
const vault = computed(() => (b.value ? feeVaultAt(b.value.number) : null));
const burnt = computed(() => (b.value && !vault.value ? (BigInt(b.value.baseFee || 0) * BigInt(b.value.gasUsed)).toString() : '0'));
</script>

<template>
  <ErrorState v-if="error" :message="error" />
  <Loading v-else-if="!b" />
  <div v-else>
    <PageHead :crumbs="[{ to: '/blocks', label: 'Blocks' }, '#' + group(b.number)]">
      <h1>Block <span class="n">#{{ group(b.number) }}</span></h1>
    </PageHead>
    <div class="wrap stack">
      <section class="card">
        <dl class="kv">
          <Kv icon="cube" label="Block height">
            <b class="num">{{ group(b.number) }}</b>
            <RouterLink v-if="b.number > 0" class="btn sm icon-only" :to="`/block/${b.number - 1}`" title="Previous block" aria-label="Previous block"><Icon name="chevL" /></RouterLink>
            <RouterLink v-if="b.number < b.head" class="btn sm icon-only" :to="`/block/${b.number + 1}`" title="Next block" aria-label="Next block"><Icon name="chevR" /></RouterLink>
          </Kv>
          <Kv icon="shield" label="Status">
            <span class="badge b-ok"><Icon name="check" />Sealed</span>
            <FinalityBadge :f="b.finality" />
            <span class="faint">{{ group(b.confirmations) }} blocks on top</span>
          </Kv>
          <Kv v-if="b.finality" icon="info" label="Finality">
            <span v-if="b.finality.safe" class="faint">{{ b.finality.required }} of {{ b.finality.validators }} validators built on it in two rounds, so nodes no longer replace it</span>
            <span v-else-if="b.finality.mode === 'fallback'" class="faint">Too few validators are online to confirm it. It becomes safe once they reconnect.</span>
            <span v-else class="faint">Becomes safe once {{ b.finality.required }} of {{ b.finality.validators }} validators have built on it in two rounds, usually within 15 seconds</span>
          </Kv>
          <Kv icon="clock" label="Timestamp"><Ago :ts="b.timestamp" /> <span class="faint">({{ utc(b.timestamp) }})</span></Kv>
          <Kv v-if="b.secondsAfterParent != null" icon="hourglass" label="Block time">
            {{ b.secondsAfterParent }} s after the previous block
            <span v-if="b.fallbackAfter && b.secondsAfterParent >= b.fallbackAfter" class="badge b-warn" title="Sealed after the fallback delay, when too few validators were online">Fallback timing</span>
          </Kv>
          <Kv icon="tx" label="Transactions"><b>{{ b.txCount }}</b> transaction{{ b.txCount === 1 ? '' : 's' }} in this block<span v-if="b.txCount" class="faint">(listed below)</span></Kv>
          <KvGap />
          <Kv icon="user" label="Sealed by"><Addr :address="b.signer" full copy /></Kv>
          <Kv icon="gauge" label="Difficulty">
            {{ b.difficulty }}
            <span v-if="b.difficulty === 2" class="badge b-ok">In turn</span>
            <span v-else-if="b.difficulty === 1" class="badge b-warn">Out of turn</span>
          </Kv>
          <Kv v-if="b.vote" icon="users" label="Validator vote">
            <span v-if="b.vote.authorize" class="badge b-ok">Add</span><span v-else class="badge b-bad">Remove</span>
            <Addr :address="b.vote.address" full copy />
          </Kv>
          <Kv icon="layers" label="Size">{{ group(b.size) }} bytes</Kv>
          <KvGap />
          <Kv icon="fuel" label="Gas used">{{ group(b.gasUsed) }} <span class="faint">({{ pct(b.gasUsed, b.gasLimit, 3) }})</span> <Meter :value="(b.gasUsed / b.gasLimit) * 100" /></Kv>
          <Kv icon="fuel" label="Gas limit">{{ group(b.gasLimit) }}</Kv>
          <Kv icon="coins" label="Base fee per gas">{{ gwei(b.baseFee) }}</Kv>
          <Kv v-if="vault" icon="wallet" label="To the fee vault">{{ units(b.totalFees, 18, 12) }} {{ sym() }} <Addr :address="vault.address" /></Kv>
          <Kv v-else icon="flame" label="Burnt fees">{{ units(burnt, 18, 12) }} {{ sym() }}</Kv>
          <Kv icon="coins" label="Transaction fees">{{ units(b.totalFees, 18, 12) }} {{ sym() }} <span class="faint">{{ vault ? '(all of it, base fee and tips, goes to the fee vault)' : '(tips to the signer plus burnt base fee)' }}</span></Kv>
          <KvGap />
          <Kv icon="hash" label="Hash"><span class="mono">{{ b.hash }}</span><CopyBtn :text="b.hash" /></Kv>
          <Kv icon="hash" label="Parent hash">
            <RouterLink v-if="b.number > 0" class="mono" :to="`/block/${b.parentHash}`">{{ b.parentHash }}</RouterLink><template v-else>—</template>
          </Kv>
          <Kv icon="hash" label="State root"><span class="mono">{{ b.stateRoot }}</span></Kv>
          <Kv icon="code" label="Extra data"><pre class="code" title="32-byte vanity, signer list on checkpoints, 65-byte seal">{{ b.extraData }}</pre></Kv>
        </dl>
      </section>
      <section v-if="b.txCount" class="card">
        <div class="card-h"><h2>Transactions</h2><span class="sub">{{ b.txCount }} in block {{ group(b.number) }}</span></div>
        <TxTable :txs="b.transactions" />
      </section>
    </div>
  </div>
</template>
