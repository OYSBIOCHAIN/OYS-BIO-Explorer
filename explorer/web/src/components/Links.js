import { h } from 'vue';
import { RouterLink } from 'vue-router';
import { group, short } from '../lib/format.js';

export const BlockLink = (props) =>
  props.n == null ? h('span', { class: 'faint' }, '—') : h(RouterLink, { class: 'num', to: `/block/${props.n}` }, () => group(props.n));
BlockLink.props = ['n'];

export const TxLink = (props) =>
  h(RouterLink, { class: 'mono', to: `/tx/${props.hash}`, title: props.hash }, () => (props.full ? props.hash : short(props.hash)));
TxLink.props = ['hash', 'full'];
