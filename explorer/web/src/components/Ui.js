import { h } from 'vue';
import { RouterLink, useRoute } from 'vue-router';
import Icon from './Icon.vue';
import { group } from '../lib/format.js';

export const EmptyState = (props) =>
  h('div', { class: 'empty' }, [h(Icon, { name: 'layers' }), h('b', props.title), props.sub || '']);
EmptyState.props = ['title', 'sub'];

export const PageHead = (props, { slots }) =>
  h('div', { class: 'wrap page-head' }, [
    h('div', { class: 'crumbs' }, [
      h(RouterLink, { to: '/' }, () => 'Home'),
      ...(props.crumbs || []).flatMap((c) => [
        h('span', { 'aria-hidden': 'true' }, '/'),
        typeof c === 'string' ? h('span', c) : h(RouterLink, { to: c.to }, () => c.label),
      ]),
    ]),
    slots.default ? slots.default() : h('h1', props.title),
    props.sub ? h('p', props.sub) : null,
    slots.after ? slots.after() : null,
  ]);
PageHead.props = ['crumbs', 'title', 'sub'];

export const Kv = (props, { slots }) => [
  h('dt', [h(Icon, { name: props.icon || 'info' }), props.label, slots.label ? slots.label() : null]),
  h('dd', slots.default ? slots.default() : []),
];
Kv.props = ['icon', 'label'];

export const KvGap = () => h('div', { class: 'gap', 'aria-hidden': 'true' });

export const Tabs = (props) => {
  const route = useRoute();
  return h('nav', { class: 'tabs', 'aria-label': 'Sections' },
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

export const Loading = () =>
  h('div', { class: 'wrap loading' }, [h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' })]);

export const ErrorState = (props) =>
  h('div', [
    h('div', { class: 'wrap page-head' }, [h('div', { class: 'crumbs' }, [h(RouterLink, { to: '/' }, () => 'Home'), h('span', '/'), 'Error']), h('h1', 'Nothing to show')]),
    h('div', { class: 'wrap' }, [
      h('div', { class: 'notice err' }, [
        h('b', props.message),
        h('p', { style: 'margin:6px 0 0' }, ['Check the address, hash or block number and search again, or go back to the ', h(RouterLink, { to: '/' }, () => 'home page'), '.']),
      ]),
    ]),
  ]);
ErrorState.props = ['message'];
