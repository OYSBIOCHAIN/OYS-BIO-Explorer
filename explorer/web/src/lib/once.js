// One run at a time: a second click while the first is still working does nothing. The busy text of a page appears only when the
// wallet is asked, some requests later; until then a double click would start the same thing twice.
export function once(fn) {
  let on = false;
  return async (...args) => {
    if (on) return undefined;
    on = true;
    try {
      return await fn(...args);
    } finally {
      on = false;
    }
  };
}
