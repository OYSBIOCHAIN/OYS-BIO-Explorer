// A dialog of the market: Tab stays inside it, the page behind it does not scroll, and closing it gives the focus back.
import { onBeforeUnmount, onMounted } from 'vue';

const CAN = 'a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex="0"]';
export function useDialog(box) {
  const before = document.activeElement;
  const root = document.documentElement;
  const kept = root.style.overflow;
  const onTab = (e) => {
    if (e.key !== 'Tab' || !box.value) return;
    const all = [...box.value.querySelectorAll(CAN)].filter((x) => x.offsetParent !== null);
    if (!all.length) return;
    const first = all[0], last = all[all.length - 1], at = document.activeElement;
    if (!box.value.contains(at)) { e.preventDefault(); first.focus(); }
    else if (e.shiftKey && at === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
  };
  onMounted(() => { document.addEventListener('keydown', onTab); root.style.overflow = 'hidden'; });
  onBeforeUnmount(() => {
    document.removeEventListener('keydown', onTab);
    root.style.overflow = kept;
    if (before && before.isConnected && before.focus) before.focus({ preventScroll: true });
  });
}
