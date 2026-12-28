<script setup>
// The team behind OysBio (app.oys.bio/team). Profiles come from lib/team.json, filled in only with what
// the people themselves approved: name, role, a short line, a photo and public links. Nothing invented.
import { computed } from 'vue';
import Icon from '../components/Icon.vue';
import { PageHead } from '../components/Ui.js';
import { avatarStyle } from '../lib/format.js';
import TEAM from '../lib/team.json';

const members = computed(() => (TEAM.members || []).filter((m) => m && m.name && m.role));
const groups = computed(() => {
  const order = [];
  const by = {};
  for (const m of members.value) {
    const g = m.group || 'Team';
    if (!by[g]) {
      by[g] = [];
      order.push(g);
    }
    by[g].push(m);
  }
  return order.map((g) => [g, by[g]]);
});
const initials = (n) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
const LINK = { linkedin: 'LinkedIn', x: 'X', github: 'GitHub', web: 'Website' };
</script>

<template>
  <div>
    <PageHead art="team" :crumbs="['Team']" title="The work behind OysBio," quiet="open to check." sub="OysBio publishes what it builds and how it is run: the code, the contracts, the reviews and every change." />
    <div class="wrap desk tm-wrap">
      <section v-if="!members.length" class="card tm-list" data-test="team-empty">
        <a href="https://oys.bio/security"><b>Security review</b><span>Every finding of the internal review, with its fix and its test.</span><Icon name="external" /></a>
        <a href="https://explorer.oys.bio/governance"><b>Governance</b><span>The 48-hour timelock, the Safes that propose changes and what is waiting in line.</span><Icon name="external" /></a>
        <a href="https://explorer.oys.bio/contracts"><b>Verified contracts</b><span>The source of every program, matched to the code on the chain.</span><Icon name="external" /></a>
        <a href="https://oys.bio/updates"><b>Updates</b><span>Every release and change to the chain and its apps, with its date.</span><Icon name="external" /></a>
      </section>
      <section v-for="[g, list] in groups" :key="g" class="tm-group">
        <h2>{{ g }}</h2>
        <div class="tm-grid">
          <article v-for="m in list" :key="m.name" class="card tm-card" data-test="team-member">
            <span class="tm-photo" :style="m.photo ? {} : avatarStyle(m.name)">
              <img v-if="m.photo" :src="m.photo" :alt="m.name">
              <b v-else>{{ initials(m.name) }}</b>
            </span>
            <h3>{{ m.name }}</h3>
            <span class="tm-role">{{ m.role }}</span>
            <p v-if="m.bio">{{ m.bio }}</p>
            <div v-if="m.links" class="tm-links">
              <a v-for="(url, k) in m.links" :key="k" :href="url" target="_blank" rel="noopener">{{ LINK[k] || k }} <span aria-hidden="true">↗</span></a>
            </div>
          </article>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.tm-list { overflow: hidden; }
.tm-list > a { display: grid; grid-template-columns: minmax(0, 4fr) minmax(0, 7fr) 16px; align-items: center; gap: 6px 28px; min-height: 92px; padding: 18px 28px; border-top: 1px solid var(--hair); color: var(--t1); transition: background .2s; }
.tm-list > a:first-child { border-top: 0; }
.tm-list > a:hover { background: rgba(232, 246, 236, .035); }
.tm-list b { font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); }
.tm-list span { font-size: var(--fs-body); line-height: var(--lh-body); color: var(--t2); }
.tm-list :deep(.icon) { width: 15px; height: 15px; color: var(--t3); }
.tm-group h2 { margin: 14px 20px 16px; font: 500 var(--fs-h2) var(--display); letter-spacing: var(--ls-h2); }
.tm-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 9px; }
.tm-card { display: grid; justify-items: start; gap: 6px; padding: 24px; }
.tm-photo { display: grid; place-items: center; width: 84px; height: 84px; margin-bottom: 10px; overflow: hidden; border-radius: 26px; }
.tm-photo img { width: 100%; height: 100%; object-fit: cover; }
.tm-photo b { padding: 3px 8px; border-radius: 8px; background: rgba(4, 30, 27, .55); color: #fff; font: 500 var(--fs-h3) var(--display); }
.tm-card h3 { margin: 0; font: 500 var(--fs-h3) var(--display); letter-spacing: var(--ls-h3); }
.tm-role { font-size: var(--fs-small); color: var(--t2); }
.tm-card p { margin: 4px 0 0; color: var(--t2); font-size: var(--fs-small); line-height: var(--lh-small); }
.tm-links { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.tm-links a { padding: 4px 10px; border-radius: 999px; border: 1px solid var(--hair-2); font-size: var(--fs-small); color: var(--t2); }
.tm-links a:hover { color: var(--t1); }
@media (max-width: 720px) { .tm-list > a { grid-template-columns: minmax(0, 1fr) 16px; padding: 18px; } .tm-list span { grid-row: 2; grid-column: 1 / -1; } }
</style>
