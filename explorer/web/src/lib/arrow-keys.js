// Arrow keys, Home and End in every tab list, radio group and menu of the pages. One listener for
// all of them; a component with its own keys (TermPicker, the menu of the chat) has answered before and is left alone.
const ITEMS = { tablist: '[role="tab"]', radiogroup: '[role="radio"]', menu: '[role^="menuitem"]' };
const STEP = {
  tablist: { ArrowLeft: -1, ArrowRight: 1 },
  radiogroup: { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 },
  menu: { ArrowUp: -1, ArrowDown: 1 },
};
/** The place the key goes to from place i of n in a list of this kind; -1 when the key is not for it. */
export function placeAfter(kind, key, i, n) {
  if (!STEP[kind] || i < 0 || n < 2) return -1;
  if (key === 'Home') return 0;
  if (key === 'End') return n - 1;
  const d = STEP[kind][key];
  return d ? (i + d + n) % n : -1;
}
export function onArrow(e) {
  if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !e.target || !e.target.closest) return;
  const box = e.target.closest('[role="tablist"], [role="radiogroup"], [role="menu"]');
  if (!box) return;
  const kind = box.getAttribute('role');
  const items = [...box.querySelectorAll(ITEMS[kind])].filter((x) => !x.disabled && x.getAttribute('aria-disabled') !== 'true');
  const to = placeAfter(kind, e.key, items.indexOf(e.target.closest(ITEMS[kind])), items.length);
  if (to < 0) return;
  e.preventDefault();
  items[to].focus();
  // a tab or a choice is taken as it is reached; an entry of a menu only does something when it is pressed
  if (kind !== 'menu') items[to].click();
}
export const arrowKeys = () => window.addEventListener('keydown', onArrow);
