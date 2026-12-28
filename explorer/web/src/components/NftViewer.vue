<script setup>
import { ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../lib/api.js';
import { nameOfToken, tokenOfName } from '../lib/name-token.js';
import { isNamesContract, loadNamesContract } from '../lib/oys-names.js';

const props = defineProps({ token: { type: String, required: true } });
const route = useRoute();
const router = useRouter();
const id = ref(String(route.query.id || ''));
const item = ref(null);
const busy = ref(false);
const error = ref('');
// the official names collection of this network: an item can be asked for by its name, and shows it (its token ID is the name)
loadNamesContract().catch(() => {});
const isNames = () => isNamesContract(props.token);

async function show(value) {
  error.value = '';
  item.value = null;
  if (value && !/^\d/.test(value) && (await loadNamesContract().catch(() => '')) && isNames()) value = tokenOfName(value) || value;
  if (!/^\d{1,78}$/.test(value)) {
    if (value) error.value = isNames() ? 'Enter a name (5 to 10 letters a-z and digits) or a token ID.' : 'Enter a token ID (a whole number).';
    return;
  }
  busy.value = true;
  try {
    item.value = await api(`/nft/${props.token}/${value}`);
  } catch (e) {
    error.value = e.message;
  } finally {
    busy.value = false;
  }
}
function go() {
  const v = id.value.trim();
  router.replace({ query: { ...route.query, id: v || undefined } });
}
watch(() => [props.token, route.query.id], () => {
  id.value = String(route.query.id || '');
  show(id.value);
}, { immediate: true });
</script>

<template>
  <section class="card nv">
    <div class="card-h"><h2>Look at one item</h2><span class="sub">Picture and details from the token's metadata</span></div>
    <div class="card-b nv-b">
      <form class="nv-form" @submit.prevent="go">
        <input v-model="id" :inputmode="isNames() ? 'text' : 'numeric'" :placeholder="isNames() ? 'Name or token ID' : 'Token ID, e.g. 1'" autocomplete="off" :aria-label="isNames() ? 'Name or token ID' : 'Token ID'" data-test="nv-id">
        <button class="btn" type="submit" :disabled="busy">{{ busy ? 'Loading…' : 'Show' }}</button>
      </form>
      <p v-if="error" class="err-text nv-p">{{ error }}</p>
      <div v-if="item" class="nv-item">
        <div class="nv-art">
          <img v-if="item.image" :src="item.image" alt="" referrerpolicy="no-referrer">
          <span v-else class="faint">No picture</span>
        </div>
        <div class="nv-meta">
          <b data-test="nv-name">{{ item.name || (isNames() && nameOfToken(item.tokenId)) || `#${item.tokenId}` }}</b>
          <p v-if="item.description" class="nv-p">{{ item.description }}</p>
          <p class="nv-p faint">{{ item.standard || 'Unknown standard' }} · token ID <span class="mono">{{ item.tokenId }}</span><template v-if="item.sources && item.sources.image"> · picture {{ item.sources.image === 'onchain' ? 'stored on the chain' : `from ${item.sources.image}, fetched by this explorer` }}</template></p>
          <p v-if="item.error" class="nv-p faint">Not shown: {{ item.error }}.</p>
          <p v-if="item.metadataUrl || item.imageUrl" class="nv-p faint">
            <a v-if="item.metadataUrl" :href="item.metadataUrl" target="_blank" rel="noreferrer nofollow">metadata</a><template v-if="item.metadataUrl && item.imageUrl"> · </template><a v-if="item.imageUrl" :href="item.imageUrl" target="_blank" rel="noreferrer nofollow">picture</a>
            (external, opens another site)
          </p>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.nv { margin-bottom: 20px; }
.nv-b { display: grid; gap: 14px; }
.nv-form { display: flex; align-items: stretch; gap: 10px; flex-wrap: wrap; }
.nv-form .btn { height: auto; min-height: 40px; }
.nv-form input { flex: 1 1 200px; min-width: 0; max-width: 360px; font-family: inherit; }
.nv-p { margin: 0; font-size: var(--fs-small); line-height: var(--lh-small); }
.nv-item { display: grid; grid-template-columns: 160px minmax(0, 1fr); gap: 18px; align-items: start; }
.nv-art { width: 160px; height: 160px; border-radius: 12px; border: 1px solid var(--border); background: var(--surface-2); display: grid; place-items: center; overflow: hidden; }
.nv-art img { width: 100%; height: 100%; object-fit: contain; }
.nv-meta { display: grid; gap: 6px; min-width: 0; word-break: break-word; }
.nv-meta b { font: 600 var(--fs-body) var(--display); }
@media (max-width: 560px) { .nv-item { grid-template-columns: minmax(0, 1fr); } }
</style>
