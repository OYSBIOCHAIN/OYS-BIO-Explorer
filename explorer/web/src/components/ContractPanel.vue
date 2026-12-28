<script setup>
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Icon from './Icon.vue';
import Addr from './Addr.vue';
import Ago from './Ago.vue';
import CopyBtn from './CopyBtn.vue';
import AbiFunction from './AbiFunction.vue';
import { MatchBadge } from './Badges.js';
import { api } from '../lib/api.js';
import { group, plain, utc } from '../lib/format.js';
import { wallet, connect, walletError, hasWallet } from '../lib/wallet.js';
import { toast, chainName, sym } from '../lib/store.js';

const props = defineProps({
  address: { type: String, required: true },
  code: { type: String, default: '' },
  codeSize: { type: Number, default: 0 },
  verified: { type: Object, default: null },
});
const route = useRoute();
const router = useRouter();
const c = ref(null);
const error = ref('');
const view = computed(() => (['read', 'write'].includes(route.query.view) ? route.query.view : 'code'));
const setView = (v) => router.replace({ query: { ...route.query, view: v === 'code' ? undefined : v } });

watch(
  () => props.address,
  async () => {
    c.value = null;
    error.value = '';
    if (!props.verified) return;
    try {
      c.value = await api('/contract/' + props.address);
    } catch (e) {
      error.value = e.message;
    }
  },
  { immediate: true }
);

const fns = computed(() => (c.value ? c.value.abi.filter((x) => x.type === 'function') : []));
const reads = computed(() => fns.value.filter((f) => f.stateMutability === 'view' || f.stateMutability === 'pure'));
const writes = computed(() => fns.value.filter((f) => f.stateMutability !== 'view' && f.stateMutability !== 'pure'));
const files = computed(() => (c.value ? Object.entries(c.value.sources) : []));
const abiText = computed(() => (c.value ? JSON.stringify(c.value.abi, null, 2) : ''));
const lines = (src) => src.split('\n');

async function doConnect() {
  try {
    await connect();
  } catch (e) {
    toast(walletError(e));
  }
}
</script>

<template>
  <div v-if="!verified" class="card-b stack-sm">
    <div class="callout" style="margin:0">
      <Icon name="info" />
      <div>
        <b>Source code is not verified.</b> If you deployed this contract, publish its Solidity source so anyone can read it and
        call it from here. The deployed bytecode is {{ group(codeSize) }} bytes.
      </div>
    </div>
    <div><RouterLink class="btn primary" :to="{ path: '/verify', query: { address } }"><Icon name="badgeCheck" />Verify and publish source code</RouterLink></div>
    <pre class="code" style="max-height:420px">{{ code }}</pre>
  </div>

  <div v-else-if="error" class="card-b"><div class="notice err"><b>{{ error }}</b></div></div>
  <div v-else-if="!c" class="card-b"><div class="skeleton" style="width:40%" /></div>

  <div v-else>
    <div class="subtabs">
      <button type="button" :class="{ on: view === 'code' }" @click="setView('code')"><Icon name="code" />Code</button>
      <button type="button" :class="{ on: view === 'read' }" @click="setView('read')"><Icon name="book" />Read contract <span class="count">{{ reads.length }}</span></button>
      <button type="button" :class="{ on: view === 'write' }" @click="setView('write')"><Icon name="pen" />Write contract <span class="count">{{ writes.length }}</span></button>
    </div>

    <div v-if="view === 'code'" class="card-b stack-sm">
      <div class="verified-head">
        <MatchBadge :match="c.match" />
        <span class="faint">Verified <Ago :ts="c.verifiedAt" /> by <Addr v-if="/^0x[0-9a-f]{40}$/i.test(c.verifiedBy || '')" :address="c.verifiedBy" /><template v-else>{{ c.verifiedBy === 'sourcify-api' ? 'the Sourcify API' : c.verifiedBy || '—' }}</template></span>
      </div>
      <div class="ci-grid">
        <div><span>Contract name</span><b>{{ c.name }}</b></div>
        <div><span>Compiler</span><b class="mono"><template v-for="(p, i) in String(c.compiler || '').split('+')" :key="i"><template v-if="i"><wbr>+</template>{{ p }}</template></b></div>
        <div><span>Optimization</span><b>{{ c.optimizer ? `Yes, ${c.runs} runs` : 'No' }}</b></div>
        <div><span>EVM version</span><b>{{ c.evmVersion }}{{ c.viaIR ? ' · via IR' : '' }}</b></div>
        <div><span>License</span><b>{{ c.license || 'None stated' }}</b></div>
        <div><span>Verified</span><b>{{ utc(c.verifiedAt) }}</b></div>
      </div>

      <div v-if="c.constructorDecoded && c.constructorDecoded.length">
        <h3 class="sec-h">Constructor arguments</h3>
        <div class="inner-table rows">
          <table>
            <thead><tr><th>Name</th><th>Type</th><th>Value</th></tr></thead>
            <tbody>
              <tr v-for="(a, i) in c.constructorDecoded" :key="i">
                <td class="c-l">{{ a.name || `arg${i}` }}</td><td class="mono faint c-r">{{ a.type }}</td>
                <td class="mono c-w">
                  <RouterLink v-if="a.type === 'address'" :to="`/address/${String(a.value).toLowerCase()}`">{{ a.value }}</RouterLink>
                  <template v-else>{{ plain(a.value) }}</template>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <h3 class="sec-h">Source code <span class="faint">({{ files.length }} file{{ files.length === 1 ? '' : 's' }})</span></h3>
        <div v-for="[name, src] in files" :key="name" class="src-file">
          <div class="src-h"><Icon name="file" /><span class="mono" :title="name">{{ name }}</span><span class="faint">{{ group(lines(src).length) }} {{ lines(src).length === 1 ? 'line' : 'lines' }}</span><CopyBtn :text="src" label="Copy source" /></div>
          <pre class="src"><code><span v-for="(ln, i) in lines(src)" :key="i" class="ln">{{ ln }}
</span></code></pre>
        </div>
      </div>

      <div>
        <h3 class="sec-h">Contract ABI <CopyBtn :text="abiText" label="Copy ABI" /></h3>
        <pre class="code" style="max-height:320px">{{ abiText }}</pre>
      </div>

      <details>
        <summary class="sec-h" style="cursor:pointer">Deployed bytecode ({{ group(codeSize) }} bytes)</summary>
        <pre class="code" style="max-height:320px;margin-top:10px">{{ code }}</pre>
      </details>
    </div>

    <div v-else-if="view === 'read'" class="card-b stack-sm">
      <p class="faint" style="margin:0">Reading is free and does not need a wallet. Functions without inputs are queried as soon as this tab opens.</p>
      <AbiFunction v-for="(f, i) in reads" :key="f.name + i" :fn="f" :index="i" :address="address" mode="read" />
      <p v-if="!reads.length" class="faint">This contract has no read functions.</p>
    </div>

    <div v-else class="card-b stack-sm">
      <div class="callout" style="margin:0">
        <Icon name="wallet" />
        <div v-if="!hasWallet()">Writing sends a transaction from your wallet. Install OysBio Wallet or another EVM wallet to use this tab.</div>
        <div v-else-if="!wallet.account">
          Writing sends a transaction from your wallet and costs a small {{ sym() }} fee.
          <button class="btn sm" type="button" style="margin-left:8px" @click="doConnect">Connect wallet</button>
        </div>
        <div v-else>Connected as <Addr :address="wallet.account" />. Your wallet asks you to confirm every transaction and switches to {{ chainName() }} if needed.</div>
      </div>
      <AbiFunction v-for="(f, i) in writes" :key="f.name + i" :fn="f" :index="i" :address="address" mode="write" />
      <p v-if="!writes.length" class="faint">This contract has no functions that change state.</p>
    </div>
  </div>
</template>
