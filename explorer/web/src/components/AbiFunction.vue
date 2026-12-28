<script setup>
import { computed, onMounted, ref } from 'vue';
import { decodeFunctionResult, encodeFunctionData, parseEther } from 'viem';
import { formatAbiItem } from 'viem/utils';
import Icon from './Icon.vue';
import { TxLink } from './Links.js';
import { coerce, placeholder } from '../lib/abiInput.js';
import { post } from '../lib/api.js';
import { plain } from '../lib/format.js';
import { wallet, sendTransaction, walletError } from '../lib/wallet.js';
import { sym } from '../lib/store.js';

const props = defineProps({
  fn: { type: Object, required: true },
  address: { type: String, required: true },
  mode: { type: String, default: 'read' },
  index: { type: Number, default: 0 },
});
const args = ref(props.fn.inputs.map(() => ''));
const value = ref('');
const busy = ref(false);
const error = ref('');
const result = ref(null);
const txHash = ref('');
const open = ref(props.mode === 'read' && props.fn.inputs.length === 0);
const payable = computed(() => props.fn.stateMutability === 'payable');
const signature = computed(() => {
  try {
    return formatAbiItem(props.fn);
  } catch {
    return props.fn.name;
  }
});

async function query() {
  error.value = '';
  result.value = null;
  busy.value = true;
  try {
    const values = props.fn.inputs.map((p, i) => coerce(p, args.value[i]));
    const data = encodeFunctionData({ abi: [props.fn], functionName: props.fn.name, args: values });
    const r = await post('/call', { to: props.address, data });
    if (r.error) throw new Error(r.error);
    const out = decodeFunctionResult({ abi: [props.fn], functionName: props.fn.name, data: r.result });
    const list = props.fn.outputs.length === 1 ? [out] : Array.from(out ?? []);
    result.value = props.fn.outputs.map((o, i) => ({ name: o.name, type: o.type, value: list[i] }));
  } catch (e) {
    error.value = e.shortMessage || e.message;
  } finally {
    busy.value = false;
  }
}

async function write() {
  error.value = '';
  txHash.value = '';
  busy.value = true;
  try {
    const values = props.fn.inputs.map((p, i) => coerce(p, args.value[i]));
    const data = encodeFunctionData({ abi: [props.fn], functionName: props.fn.name, args: values });
    let wei = 0n;
    if (payable.value && value.value.trim()) {
      try {
        wei = parseEther(value.value.trim());
      } catch {
        throw new Error(`Amount: "${value.value}" is not a valid ${sym()} amount`);
      }
    }
    txHash.value = await sendTransaction({ to: props.address, data, value: wei, expect: wallet.account });
  } catch (e) {
    error.value = walletError(e);
  } finally {
    busy.value = false;
  }
}

onMounted(() => {
  if (open.value) query();
});
</script>

<template>
  <details class="fn" :open="open" @toggle="open = $event.target.open">
    <summary>
      <span class="fn-i">{{ index + 1 }}.</span>
      <span class="fn-name">{{ fn.name }}</span>
      <span v-if="payable" class="badge b-warn">payable</span>
      <Icon name="chevD" class="fn-chev" />
    </summary>
    <form class="fn-body" @submit.prevent="mode === 'read' ? query() : write()">
      <div class="mono faint fn-sig">{{ signature }}</div>
      <label v-if="payable" class="field">
        <span>Amount to send ({{ sym() }})</span>
        <input v-model="value" inputmode="decimal" placeholder="0.0" autocomplete="off">
      </label>
      <label v-for="(p, i) in fn.inputs" :key="i" class="field">
        <span>{{ p.name || `arg${i}` }} <span class="mono faint">{{ p.type }}</span></span>
        <select v-if="p.type === 'bool'" v-model="args[i]">
          <option value="" disabled>Choose</option><option value="true">true</option><option value="false">false</option>
        </select>
        <input v-else v-model="args[i]" :placeholder="placeholder(p)" autocomplete="off" spellcheck="false">
      </label>
      <div class="fn-actions">
        <button class="btn primary sm" type="submit" :disabled="busy">
          <template v-if="mode === 'read'">{{ busy ? 'Querying…' : 'Query' }}</template>
          <template v-else>{{ busy ? 'Confirm in your wallet…' : 'Write' }}</template>
        </button>
      </div>
      <div v-if="error" class="notice err fn-out"><b>{{ error }}</b></div>
      <div v-if="result" class="fn-out">
        <div v-for="(o, i) in result" :key="i" class="fn-res">
          <span class="mono faint">{{ o.name ? `${o.name} ` : '' }}{{ o.type }}</span>
          <RouterLink v-if="o.type === 'address'" class="mono" :to="`/address/${String(o.value).toLowerCase()}`">{{ o.value }}</RouterLink>
          <span v-else class="mono">{{ plain(o.value) }}</span>
        </div>
      </div>
      <div v-if="txHash" class="notice fn-out">
        Transaction sent: <TxLink :hash="txHash" full />. It appears in a block within a few seconds.
      </div>
    </form>
  </details>
</template>
