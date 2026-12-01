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
    <PageHead :crumbs="['Team']" title="The people behind OysBio" sub="Who builds and runs OysBio Chain and its apps." />
    <div class="wrap tm-wrap">
      <section v-if="!members.length" class="card tm-empty" data-test="team-empty">
        <span class="tm-empty-ico"><Icon name="users" /></span>
        <div>
          <h2>Profiles are on their way</h2>
          <p>The team is preparing its profiles. Until then, everything OysBio publishes about the chain, the programs and their security is on <a href="https://oys.bio">oys.bio</a>, and every contract and change is public on the explorer.</p>
        </div>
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
.tm-wrap { display: grid; gap: 28px; }
.tm-empty { display: flex; gap: 20px; align-items: flex-start; padding: 32px; }
.tm-empty-ico { display: grid; place-items: center; flex: none; width: 52px; height: 52px; border-radius: 16px; background: var(--chip-on); color: var(--chip-on-fg); }
.tm-empty-ico :deep(.icon) { width: 24px; height: 24px; }
.tm-empty h2 { margin: 0 0 8px; font: 600 22px var(--display); letter-spacing: -0.03em; }
.tm-empty p { margin: 0; max-width: 62ch; color: var(--text-2); line-height: 1.6; }
.tm-group h2 { margin: 0 0 14px; font: 600 24px var(--display); letter-spacing: -0.035em; }
.tm-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 16px; }
.tm-card { display: grid; justify-items: start; gap: 6px; padding: 22px; }
.tm-photo { display: grid; place-items: center; width: 84px; height: 84px; margin-bottom: 10px; overflow: hidden; border-radius: 26px; box-shadow: 0 0 0 4px var(--surface-2); }
.tm-photo img { width: 100%; height: 100%; object-fit: cover; }
.tm-photo b { padding: 3px 8px; border-radius: 8px; background: rgba(4, 30, 27, .55); color: #ffffff; font: 600 18px var(--display); }
.tm-card h3 { margin: 0; font: 600 19px var(--display); letter-spacing: -0.03em; }
.tm-role { color: var(--brand); font-size: 13.5px; font-weight: 600; }
.tm-card p { margin: 4px 0 0; color: var(--text-2); font-size: 14px; line-height: 1.55; }
.tm-links { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.tm-links a { padding: 4px 10px; border-radius: 999px; background: var(--surface-2); color: var(--text-2); font-size: 12.5px; text-decoration: none; }
.tm-links a:hover { color: var(--text); }
@media (max-width: 640px) {
  .tm-empty { flex-direction: column; padding: 22px; }
}
</style>
