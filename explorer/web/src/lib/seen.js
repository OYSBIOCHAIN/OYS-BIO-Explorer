// A timer for reading the server again: nothing is asked while the page is out of sight, and one reading comes at once when it
// is looked at again, so nobody sees old figures. always(): true keeps it going out of sight.
const watched = new Map();
export function everySeen(fn, ms, always = () => false) {
  let missed = false;
  const id = setInterval(() => {
    if (document.hidden && !always()) missed = true;
    else fn();
  }, ms);
  const back = () => {
    if (document.hidden || !missed) return;
    missed = false;
    fn();
  };
  document.addEventListener('visibilitychange', back);
  watched.set(id, back);
  return id;
}
/** Ends a timer of everySeen(); any other timer is ended like clearInterval() does. */
export function clearSeen(id) {
  clearInterval(id);
  const back = watched.get(id);
  if (back) document.removeEventListener('visibilitychange', back);
  watched.delete(id);
}
