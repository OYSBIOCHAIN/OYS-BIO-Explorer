<script setup>
// The shell of airdrop.oys.bio: one site for both networks, so it has no network switch, and no wallet in the bar: an address is enough.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import Icon from '../components/Icon.vue';
import BrandLogo from '../components/BrandLogo.vue';
import GhaiLink from '../components/GhaiLink.vue';
import SiteFooter from '../components/SiteFooter.vue';
import WalletChooser from '../components/WalletChooser.vue';
import { focusBack } from '../lib/keep-focus.js';
import { store } from '../lib/store.js';
import { testnetHref } from '../lib/net.js';
import AirdropGate from './components/AirdropGate.vue';
import AirdropTour from './components/AirdropTour.vue';
import { gate, tour } from './gate.js';
import { load, mining, takeCode } from './state.js';

const route = useRoute();
const menuOpen = ref(false);
const touring = computed(() => tour.value && route.name === 'a-home');
async function toggle(e) {
  menuOpen.value = !menuOpen.value;
  if (!menuOpen.value || e.detail) return;
  await nextTick();
  focusBack('.menu.open a');
}
const onKey = (e) => { if (e.key === 'Escape' && menuOpen.value) { menuOpen.value = false; focusBack('.menu-toggle'); } };
watch(() => route.fullPath, () => { menuOpen.value = false; });
watch(() => route.path, () => { tour.value = false; });
watch(() => route.query.i, (i) => takeCode(i), { immediate: true });
onMounted(() => { document.addEventListener('keydown', onKey); if (route.name !== 'airdrop-join') load(); });
onBeforeUnmount(() => document.removeEventListener('keydown', onKey));
const NAV = [['/', 'Overview'], ['/tasks', 'Tasks'], ['/mining', 'Mining'], ['/leaderboard', 'Leaderboard'], ['/points', 'Your points'], ['/rules', 'Rules']];
</script>

<template>
  <header class="nav" :inert="!!gate || touring">
    <div class="wrap nav-row">
      <RouterLink class="brand" to="/" aria-label="OysBio Airdrop home">
        <BrandLogo class="bl-full" tone="auto" :height="20" />
        <BrandLogo class="bl-sym" variant="symbol" tone="auto" :height="24" />
        <span class="brand-label">Airdrop</span>
      </RouterLink>
      <GhaiLink />
      <nav class="menu" :class="{ open: menuOpen }" aria-label="Main">
        <RouterLink v-for="[to, label] in NAV" :key="to" :to="to" :class="{ active: route.path === to }">{{ label }}<i v-if="to === '/mining' && mining === 'on'" class="am-live" role="img" aria-label="running" /></RouterLink>
      </nav>
      <div class="nav-right">
        <a class="btn" :href="testnetHref('app', '/')">Open the Testnet</a>
        <button class="btn icon-only menu-toggle" type="button" aria-label="Open menu" :aria-expanded="menuOpen" @click="toggle"><Icon name="menu" /></button>
      </div>
    </div>
  </header>
  <div class="sky" aria-hidden="true"><div class="sky-dots" /></div>

  <main :inert="!!gate || touring">
    <!-- the miner goes on while other pages of this site are read -->
    <RouterView v-slot="{ Component }"><KeepAlive include="AirdropMining"><component :is="Component" :key="String(route.name)" /></KeepAlive></RouterView>
  </main>

  <SiteFooter site="airdrop" :inert="!!gate || touring">
    <template #note><p class="of-note">The tasks are on the test network. Its coins have no value and are never exchanged for OYS. No amount of OYS is promised.</p></template>
  </SiteFooter>
  <div class="toast" :class="{ show: !!store.toast }" role="status" aria-live="polite">{{ store.toast }}</div>
  <Transition name="ag"><AirdropGate v-if="gate" /></Transition>
  <AirdropTour v-if="touring" />
  <!-- the page of the human check runs a script of Cloudflare: no wallet is offered there -->
  <WalletChooser v-if="route.name !== 'airdrop-join'" />
</template>

<style scoped>
.am-live { display: inline-block; width: 7px; height: 7px; margin-left: 7px; border-radius: 50%; background: var(--lime, #b6f34a); vertical-align: middle; animation: am-live 1.6s ease-in-out infinite; }
@keyframes am-live { 50% { opacity: .35; } }
@media (prefers-reduced-motion: reduce) { .am-live { animation: none; } }
</style>
