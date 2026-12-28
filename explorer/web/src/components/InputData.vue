<script setup>
import { computed, ref } from 'vue';
import { decodeKnownInput } from '../lib/sigs.js';
import { plain } from '../lib/format.js';

const props = defineProps({ input: { type: String, default: '0x' }, decoded: { type: Object, default: null } });
const mode = ref('dec');
const dec = computed(() => props.decoded || decodeKnownInput(props.input));
</script>

<template>
  <span v-if="!input || input === '0x'" class="faint">0x (plain transfer, no data)</span>
  <pre v-else-if="!dec" class="code">{{ input }}</pre>
  <div v-else style="width:100%;display:grid;gap:10px">
    <div class="seg" style="justify-self:start">
      <button type="button" :class="{ on: mode === 'dec' }" @click="mode = 'dec'">Decoded</button>
      <button type="button" :class="{ on: mode === 'raw' }" @click="mode = 'raw'">Original</button>
    </div>
    <div v-if="mode === 'dec'" style="display:grid;gap:10px">
      <div class="mono">Function: <b>{{ dec.signature }}</b>&ensp;<span v-if="dec.verified" class="badge b-ok">from verified ABI</span></div>
      <div class="mono faint">MethodID: {{ input.slice(0, 10) }}</div>
      <div v-if="dec.params.length" class="inner-table rows">
        <table>
          <thead><tr><th>#</th><th>Name</th><th>Type</th><th>Data</th></tr></thead>
          <tbody>
            <tr v-for="(p, i) in dec.params" :key="i">
              <td class="c-x">{{ i }}</td>
              <td class="c-l">{{ p.name || `#${i}` }}</td>
              <td class="mono faint c-r">{{ p.type }}</td>
              <td class="mono c-w">
                <RouterLink v-if="p.type === 'address'" :to="`/address/${String(p.value).toLowerCase()}`">{{ p.value }}</RouterLink>
                <div v-else class="in-val" :tabindex="plain(p.value).length > 700 ? 0 : undefined" :role="plain(p.value).length > 700 ? 'group' : undefined" :aria-label="plain(p.value).length > 700 ? `Value of ${p.name || `#${i}`}` : undefined">{{ plain(p.value) }}</div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
    <pre v-else class="code">{{ input }}</pre>
  </div>
</template>

<style scoped>
/* a long value (a letter, a proof) scrolls in its own box instead of making the page many screens long */
.in-val { max-height: 260px; overflow: auto; overscroll-behavior: auto; }
</style>
