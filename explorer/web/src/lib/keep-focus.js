// Keyboard in the header (28 December 2026): Escape closes what is open there and the focus goes back to the button that
// opened it, so the next Tab goes on from the same place; inside the search panel Tab stays in the panel.
const ITEMS = 'a[href], button:not([disabled]), input:not([disabled])';
/** Gives the focus to an element, or to the first visible one that the selector finds. */
export function focusBack(to) {
  const el = typeof to === 'string' ? [...document.querySelectorAll(to)].find((x) => x.offsetParent !== null) : to;
  if (el && el.isConnected && el.focus) el.focus({ preventScroll: true });
}
/** Tab and Shift Tab go round inside the box. */
export function keepIn(e, box) {
  if (e.key !== 'Tab' || !box) return;
  const f = [...box.querySelectorAll(ITEMS)].filter((x) => x.offsetParent !== null || x.getClientRects().length), a = document.activeElement;
  if (!f.length) return;
  const last = f[f.length - 1], out = !box.contains(a);
  if (e.shiftKey ? a === f[0] || out : a === last || out) {
    e.preventDefault();
    (e.shiftKey ? last : f[0]).focus();
  }
}
