import { defineAsyncComponent, h } from 'vue';
import { RouterLink, useRoute } from 'vue-router';
import Icon from './Icon.vue';
import SearchBox from './SearchBox.vue';
import { group } from '../lib/format.js';

// One isometric object, for the eye only. The file of the objects comes after the page, its place is kept by the styles (night.css).
const AppSpot = defineAsyncComponent(() => import('./AppSpot.vue'));
/** k: which object (lib/spot-objects.js); sm: beside a line that says "done"; floor: with the lines of the floor under it. */
export const Spot = (props) => h('span', { class: ['spot', { sm: props.sm, big: props.floor }], 'aria-hidden': 'true' }, [h(AppSpot, { k: props.k, floor: props.floor })]);
Spot.props = { k: String, sm: Boolean, floor: Boolean };

export const EmptyState = (props) =>
  h('div', { class: 'empty' }, [h(Icon, { name: 'layers' }), h('b', props.title), props.sub || '']);
EmptyState.props = ['title', 'sub'];

export const PageHead = (props, { slots }) =>
  h('div', { class: ['wrap page-head', { 'has-art': props.art }] }, [
    props.crumbs === false ? null : h('div', { class: 'crumbs' }, [
      h(RouterLink, { to: '/' }, () => 'Home'),
      ...(props.crumbs || []).flatMap((c) => [
        h('span', { 'aria-hidden': 'true' }, '/'),
        typeof c === 'string' ? h('span', c) : h(RouterLink, { to: c.to }, () => c.label),
      ]),
    ]),
    slots.default ? slots.default() : h('h1', props.quiet ? [props.title + ' ', h('em', props.quiet)] : props.title),
    props.sub ? h('p', props.sub) : null,
    slots.after ? slots.after() : null,
    props.art ? h(Spot, { k: props.art, floor: true, key: props.art }) : null,
  ]);
PageHead.props = ['crumbs', 'title', 'quiet', 'sub', 'art'];

export const Kv = (props, { slots }) => [
  h('dt', [h(Icon, { name: props.icon || 'info' }), props.label, slots.label ? slots.label() : null]),
  h('dd', slots.default ? slots.default() : []),
];
Kv.props = ['icon', 'label'];

export const KvGap = () => h('div', { class: 'gap', 'aria-hidden': 'true' });

// a row of tabs that is wider than a phone opens at the chosen one
const showActive = (v) => {
  const nav = v.el, a = nav.querySelector('a.active');
  if (!a || nav.shownTab === a || nav.scrollWidth <= nav.clientWidth) return; // once per chosen tab: a refresh of the page must not undo a swipe
  nav.shownTab = a;
  const n = nav.getBoundingClientRect(), r = a.getBoundingClientRect();
  if (r.left < n.left || r.right > n.right - 44) nav.scrollLeft += r.left - n.left - (n.width - r.width) / 2;
};
export const Tabs = (props) => {
  const route = useRoute();
  return h('nav', { class: 'tabs', 'aria-label': 'Sections', onVnodeMounted: showActive, onVnodeUpdated: showActive },
    props.items.map((t, i) =>
      h(RouterLink, {
        to: { path: route.path, query: i === 0 ? {} : { tab: t.key } },
        class: t.key === props.active ? 'active' : '',
        replace: false,
      }, () => [t.label, t.count != null ? h('span', { class: 'count' }, group(t.count)) : null])
    ));
};
Tabs.props = ['items', 'active'];

export const Pager = (props) => {
  const route = useRoute();
  const pages = Math.max(1, Math.ceil(props.total / props.size));
  if (pages <= 1) return null;
  const to = (p) => ({ path: route.path, query: { ...route.query, page: String(p) } });
  const btn = (p, label, disabled, icon, after) =>
    h(RouterLink, { class: 'btn sm', to: to(p), 'aria-disabled': disabled ? 'true' : undefined, tabindex: disabled ? -1 : undefined, 'aria-label': label || undefined },
      () => [icon && !after ? h(Icon, { name: icon }) : null, label && !icon ? label : null, icon && after ? h(Icon, { name: icon }) : null]);
  return h('div', { class: 'pager' }, [
    h('span', { class: 'pages' }, `Page ${group(props.page)} of ${group(pages)} · ${group(props.total)} records`),
    h('div', { class: 'nav-btns' }, [
      btn(1, 'First', props.page <= 1),
      btn(props.page - 1, 'Previous page', props.page <= 1, 'chevL'),
      btn(props.page + 1, 'Next page', props.page >= pages, 'chevR', true),
      btn(pages, 'Last', props.page >= pages),
    ]),
  ]);
};
Pager.props = ['page', 'total', 'size'];

export const Meter = (props) =>
  h('span', { class: 'meter', style: props.width ? { width: props.width } : undefined }, [
    h('i', { style: { width: Math.max(0, Math.min(100, props.value || 0)) + '%' } }),
  ]);
Meter.props = ['value', 'width'];

// A share in a table: the line and the number each keep their own width, so both stand in one column. A holder never reads 0%.
export const Share = (props) =>
  h('span', { class: 'share' }, [
    h(Meter, { value: props.value, width: '80px' }),
    h('span', { class: 'share-n' }, props.value < 0.01 && !props.none ? '< 0.01%' : `${props.value.toFixed(2)}%`),
  ]);
Share.props = { value: Number, none: Boolean };

export const Loading = () =>
  h('div', { class: 'wrap loading', role: 'status', 'aria-label': 'Loading' }, [h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' })]);

// On the explorer the visitor gets the search again, in the same ivory bar as on the home page.
// The server did not answer, or not now: that is no wrong address, and the way on is to load the page again.
export const NO_ANSWER = /^(failed to fetch|load failed|networkerror|request failed \((429|5\d\d)\))/i;
const again = () => h('button', { class: 'btn', type: 'button', onClick: () => location.reload() }, 'Load this page again');
export const ErrorState = (props) => {
  const silent = !props.title && NO_ANSWER.test(props.message || '');
  const said = silent ? 'The server did not answer. This is usually over in a moment.' : props.message;
  if (document.documentElement.classList.contains('night') && document.documentElement.dataset.site !== 'tool')
    return h('div', [
      h('div', { class: ['wrap page-head', { 'has-art': props.art }] }, [
        h('div', { class: 'crumbs' }, [h(RouterLink, { to: '/' }, () => 'Home'), h('span', { 'aria-hidden': 'true' }, '/'), h('span', props.title ? 'Not found' : 'Error')]),
        h('h1', props.title || (silent ? 'This page could not be loaded' : 'Nothing to show')),
        silent ? h('p', { class: 'err-msg', role: 'alert' }, said) : h('p', { class: 'err-msg', role: 'alert' }, [props.title ? '' : said + ' ', 'Check the address, hash or block number and search again, or go back to the ', h(RouterLink, { to: '/' }, () => 'home page'), '.']),
        silent ? h('p', { class: 'tool-err-go' }, [again()]) : null,
        props.art ? h(Spot, { k: props.art, floor: true }) : null,
      ]),
      h('div', { class: 'wrap desk desk-search' }, [h('div', { class: 'iv hx-search' }, [h(SearchBox, { id: 'err-q', hint: 'Address, OysBio name, transaction hash, block or token', short: 'Address, tx or block' })])]),
    ]);
  // On the app, the exchange and the market: inside the page's own desk, what went wrong and a way on.
  return h('div', { class: 'wrap tool-err' }, [
    h('div', { class: 'notice err', role: 'alert' }, [
      h('b', props.title || said),
      h('p', { class: 'tool-err-go' }, [again(), h('span', ['or go back to the ', h(RouterLink, { to: '/' }, () => 'home page'), '.'])]),
    ]),
  ]);
};
ErrorState.props = ['message', 'title', 'art'];
