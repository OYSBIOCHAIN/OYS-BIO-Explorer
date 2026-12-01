import { h } from 'vue';
import Icon from './Icon.vue';
import { methodName } from '../lib/sigs.js';

export const StatusBadge = (props) => {
  if (props.status === 1) return h('span', { class: 'badge b-ok' }, [h(Icon, { name: 'check' }), 'Success']);
  if (props.status === 0) return h('span', { class: 'badge b-bad' }, [h(Icon, { name: 'x' }), 'Failed']);
  return h('span', { class: 'badge b-warn' }, [h(Icon, { name: 'hourglass' }), 'Pending']);
};
StatusBadge.props = ['status'];

export const MethodBadge = (props) =>
  h('span', { class: 'badge b-method', title: props.tx.method || '' }, methodName(props.tx));
MethodBadge.props = ['tx'];

export const FinalityBadge = (props) => {
  const f = props.f;
  if (!f) return null;
  return f.safe
    ? h('span', { class: 'badge b-ok', title: `${f.required} of ${f.validators} validators built on this block in two rounds, so nodes no longer replace it.` },
        [h(Icon, { name: 'shield' }), 'Safe'])
    : h('span', { class: 'badge b-warn', title: `Not final yet: ${f.required} of ${f.validators} validators must build on this block in two rounds. Wait before treating it as final.` },
        [h(Icon, { name: 'hourglass' }), 'Not safe yet']);
};
FinalityBadge.props = ['f'];

export const MatchBadge = (props) =>
  props.match === 'exact'
    ? h('span', { class: 'badge b-ok', title: 'Bytecode and metadata are identical to the compiled source.' }, [h(Icon, { name: 'badgeCheck' }), 'Verified · exact match'])
    : h('span', { class: 'badge b-brand', title: 'Bytecode is identical; the metadata hash differs (comments, file names or settings that do not change the code).' }, [h(Icon, { name: 'badgeCheck' }), 'Verified · partial match']);
MatchBadge.props = ['match'];
