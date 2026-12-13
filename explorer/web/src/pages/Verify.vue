<script setup>
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Icon from '../components/Icon.vue';
import Addr from '../components/Addr.vue';
import { PageHead } from '../components/Ui.js';
import { api, post } from '../lib/api.js';
import { wallet, signIn, walletError, hasWallet } from '../lib/wallet.js';
import { toast, chainName } from '../lib/store.js';

const route = useRoute();
const router = useRouter();
const versions = ref([]);
const evmVersions = ref(['default', 'paris', 'shanghai', 'cancun', 'london']);
const versionsError = ref('');
const form = ref({
  address: String(route.query.address || ''),
  compilerVersion: '',
  mode: 'single',
  fileName: 'Contract.sol',
  contractName: '',
  optimizer: true,
  runs: 200,
  evmVersion: 'paris',
  viaIR: false,
  source: '',
  standardJson: '',
});
const busy = ref(false);
const error = ref('');
const done = ref(null);
const showNightly = ref(false);

onMounted(async () => {
  try {
    const r = await api('/solc/versions');
    versions.value = r.versions;
    evmVersions.value = r.evmVersions;
    if (!form.value.compilerVersion && r.versions.length) {
      const pick = r.versions.find((v) => v.release.startsWith('0.8.')) || r.versions[0];
      form.value.compilerVersion = pick.version;
    }
  } catch (e) {
    versionsError.value = e.message;
  }
});
watch(() => route.query.address, (a) => a && (form.value.address = String(a)));

const validAddress = computed(() => /^0x[0-9a-fA-F]{40}$/.test(form.value.address.trim()));

async function pickFile(ev, field) {
  const f = ev.target.files && ev.target.files[0];
  if (!f) return;
  if (f.size > 8 * 1024 * 1024) return toast('That file is larger than 8 MB.');
  form.value[field] = await f.text();
  if (field === 'source' && /\.sol$/i.test(f.name)) form.value.fileName = f.name;
  ev.target.value = '';
}

async function doSignIn() {
  try {
    await signIn();
  } catch (e) {
    toast(walletError(e));
  }
}

async function submit() {
  error.value = '';
  done.value = null;
  if (!validAddress.value) {
    error.value = 'Enter the contract address (0x followed by 40 hex characters).';
    return;
  }
  busy.value = true;
  try {
    const f = form.value;
    const body = {
      address: f.address.trim(),
      compilerVersion: f.compilerVersion,
      mode: f.mode,
      contractName: f.contractName.trim() || undefined,
    };
    if (f.mode === 'single') Object.assign(body, { source: f.source, fileName: f.fileName.trim(), optimizer: f.optimizer, runs: Number(f.runs), evmVersion: f.evmVersion, viaIR: f.viaIR });
    else body.standardJson = f.standardJson;
    done.value = await post('/verify', body);
  } catch (e) {
    error.value = e.message;
    if (e.status === 401) wallet.session = null;
  } finally {
    busy.value = false;
  }
}
const goToContract = () => router.push({ path: `/address/${done.value.address}`, query: { tab: 'contract' } });
</script>

<template>
  <div>
    <PageHead :crumbs="[{ to: '/contracts', label: 'Contracts' }, 'Verify']" title="Verify a contract." quiet="Publish its source."
      :sub="`Compile your Solidity source with the exact settings you deployed with. If the result is identical to the code on ${chainName()}, the source, ABI and constructor arguments are published on the contract's page.`" />
    <div class="wrap verify-grid desk">
      <section class="card iv">
        <div v-if="!wallet.session" class="card-b vstart">
          <h2>Sign in with your wallet first.</h2>
          <p>Your wallet asks you to sign a short message that proves which address you control.
            It is free and does not send a transaction. Your address is shown as the verifier of the contract.</p>
          <dl>
            <div><dt>You will need</dt><dd>The contract address</dd></div>
            <div><dt>Compiler</dt><dd>Its version, the optimizer setting and the EVM version</dd></div>
            <div><dt>Source</dt><dd>One flattened .sol file, or the standard JSON input</dd></div>
          </dl>
          <div>
            <button v-if="hasWallet()" class="btn primary" type="button" :disabled="wallet.busy" @click="doSignIn">
              <Icon name="wallet" />{{ wallet.busy ? 'Check your wallet…' : 'Sign in with wallet' }}
            </button>
            <p v-else class="faint" style="margin:0">No browser wallet found. Install MetaMask (or another wallet extension), then reload this page.</p>
          </div>
        </div>

        <form v-else class="card-b vform" @submit.prevent="submit">
          <div class="signed">Signed in as <Addr :address="wallet.session" /></div>

          <label class="field">
            <span>Contract address</span>
            <input v-model="form.address" class="mono" placeholder="0x…" autocomplete="off" spellcheck="false" required>
          </label>

          <div class="row2">
            <label class="field">
              <span>Compiler version</span>
              <select v-model="form.compilerVersion" required>
                <option v-for="v in versions" :key="v.version" :value="v.version">{{ v.version }}{{ v.cached ? ' (ready)' : '' }}</option>
              </select>
              <small v-if="versionsError" class="err-text">{{ versionsError }}</small>
            </label>
            <label class="field">
              <span>Input type</span>
              <select v-model="form.mode">
                <option value="single">Solidity, single file</option>
                <option value="standard-json">Solidity, standard JSON input</option>
              </select>
            </label>
          </div>

          <template v-if="form.mode === 'single'">
            <div class="row3">
              <label class="field">
                <span>Optimization</span>
                <select v-model="form.optimizer"><option :value="true">Yes</option><option :value="false">No</option></select>
              </label>
              <label class="field">
                <span>Runs</span>
                <input v-model.number="form.runs" type="number" min="0" max="4294967295" :disabled="!form.optimizer">
              </label>
              <label class="field">
                <span>EVM version</span>
                <select v-model="form.evmVersion"><option v-for="e in evmVersions" :key="e" :value="e">{{ e }}</option></select>
              </label>
            </div>
            <div class="row2">
              <label class="field">
                <span>File name <small class="faint">(as compiled, e.g. src/MyToken.sol)</small></span>
                <input v-model="form.fileName" class="mono" placeholder="Contract.sol">
              </label>
              <label class="field">
                <span>Contract name <small class="faint">(optional, found automatically)</small></span>
                <input v-model="form.contractName" placeholder="MyToken">
              </label>
            </div>
            <label class="check"><input v-model="form.viaIR" type="checkbox"> Compiled with via-IR</label>
            <label class="field">
              <span class="field-row">Solidity source code
                <span class="upload btn sm"><Icon name="upload" />Load .sol file<input type="file" accept=".sol,text/plain" @change="pickFile($event, 'source')"></span>
              </span>
              <textarea v-model="form.source" class="mono" rows="16" spellcheck="false" placeholder="// SPDX-License-Identifier: MIT&#10;pragma solidity ^0.8.20;&#10;&#10;contract MyToken { … }" required />
              <small class="faint">One file containing every contract it imports (flattened). For projects with many files use standard JSON input.</small>
            </label>
          </template>

          <template v-else>
            <label class="field">
              <span>Contract name <small class="faint">(optional, e.g. src/MyToken.sol:MyToken)</small></span>
              <input v-model="form.contractName" placeholder="src/MyToken.sol:MyToken">
            </label>
            <label class="field">
              <span class="field-row">Standard JSON input
                <span class="upload btn sm"><Icon name="upload" />Load .json file<input type="file" accept=".json,application/json" @change="pickFile($event, 'standardJson')"></span>
              </span>
              <textarea v-model="form.standardJson" class="mono" rows="16" spellcheck="false" placeholder='{"language":"Solidity","sources":{…},"settings":{…}}' required />
              <small class="faint">Foundry: <span class="mono">forge verify-contract --show-standard-json-input &lt;address&gt; src/MyToken.sol:MyToken</span>. Hardhat: the "input" object in artifacts/build-info/*.json.</small>
            </label>
          </template>

          <div class="vactions">
            <button class="btn primary" type="submit" :disabled="busy || !form.compilerVersion">
              <Icon name="badgeCheck" />{{ busy ? 'Compiling and comparing…' : 'Verify and publish' }}
            </button>
            <span v-if="busy" class="faint">The first use of a compiler version downloads it, which can take a minute.</span>
          </div>

          <div v-if="error" class="notice err"><b>Not verified</b><pre class="err-pre">{{ error }}</pre></div>
          <div v-if="done" class="notice ok-notice">
            <b><Icon name="badgeCheck" />Verified: {{ done.name }} ({{ done.match }} match)</b>
            <p style="margin:6px 0 10px">The source code and ABI are now public on the contract's page. Compiled in {{ done.seconds.toFixed(1) }} s.</p>
            <button class="btn primary sm" type="button" @click="goToContract">Open the contract</button>
          </div>
        </form>
      </section>

      <aside class="card verify-help">
        <div class="card-b">
          <h3>Getting an exact match</h3>
          <ul>
            <li>Use the <b>same compiler version</b> and the same optimizer setting and runs you deployed with.</li>
            <li>Choose the EVM version the contract was compiled with. {{ chainName() }} runs the London EVM plus PUSH0, MCOPY, TLOAD and TSTORE, so <b>paris</b> (the default here), <b>shanghai</b> and <b>cancun</b> builds run. Blob opcodes are not available, and SELFDESTRUCT keeps its pre-Cancun behaviour.</li>
            <li><b>Exact match</b> needs the same file names and settings too. A <b>partial match</b> means the code is identical but the metadata differs (comments, file paths); you can upgrade it later with an exact one.</li>
            <li>Constructor arguments are read from the creation transaction automatically.</li>
            <li>Imports must be included: flatten into one file, or use standard JSON input.</li>
          </ul>
        </div>
      </aside>
    </div>
  </div>
</template>
