// The line of blocks on the explorer's home page (components/BlockLine.vue): which blocks stand on it, in what state, and what
// is on each of them. Only plain functions here, so the order and the states are tested without a browser.
export const KEEP = 9; // the newest block and the eight before it
export const HYBRID = { mainnet: 457750, testnet: 555000 }; // from here on every block carries the ML-DSA-44 seal beside the secp256k1 seal

const row = (b) => ({ n: Number(b.number ?? b.n), txs: b.txCount ?? b.txs?.length ?? (typeof b.txs === 'number' ? b.txs : null) });

/** The line after a list from the server: newest first, no gaps, no doubles. A missing block stands there with txs null: not read yet. */
export function fromList(list) {
  const known = new Map((list || []).map(row).filter((b) => Number.isSafeInteger(b.n) && b.n >= 0).map((b) => [b.n, b]));
  if (!known.size) return [];
  const top = Math.max(...known.keys()), line = [];
  for (let n = top; n >= 0 && n > top - KEEP; n--) line.push(known.get(n) || { n, txs: null });
  return line;
}

/** The line after one or more new blocks. A block with a number that is already there replaces it and all above it (a reorganisation). */
export function withBlocks(line, fresh) {
  let all = line.map((b) => ({ number: b.n, txCount: b.txs }));
  for (const b of fresh) all = [{ number: b.number, txCount: row(b).txs }, ...all.filter((x) => x.number < b.number)];
  return fromList(all);
}
/** Fills in what was not read yet; never moves the line. */
export function filled(line, list) {
  const known = new Map((list || []).map(row).map((b) => [b.n, b.txs]));
  return line.map((b) => (b.txs == null && known.get(b.n) != null ? { ...b, txs: known.get(b.n) } : b));
}

/** How the line gets from one head to the next: it moves for up to three blocks, else it is simply there (after a long pause). */
export const travel = (from, to) => (from == null || to <= from || to - from > 3 ? 'swap' : 'move');

/** next, now, old or final. The newest block is always "now". */
export const stateOf = (n, head, safe) => (n > head ? 'next' : n === head ? 'now' : safe != null && n <= safe ? 'final' : 'old');
export const SAY = { next: 'being sealed', now: 'latest', old: 'sealed', final: 'final' };
export const seals = (n, testnet) => (n >= (testnet ? HYBRID.testnet : HYBRID.mainnet) ? 2 : 1);

const FILL = [4, 3, 5, 1, 7, 6, 2, 0, 8]; // the middle first
export const LAYERS = 3;
/** The places of the tiles on a block, one per transaction, up to 27: { c, r, y }, in the order to draw them (back to front, low to high). */
export function tiles(txs) {
  const out = [];
  for (let i = 0; i < Math.min(txs || 0, 9 * LAYERS); i++) { const s = FILL[i % 9]; out.push({ c: (s % 3) - 1, r: Math.floor(s / 3) - 1, y: Math.floor(i / 9) }); }
  return out.sort((a, b) => a.y - b.y || a.c + a.r - (b.c + b.r) || a.c - b.c);
}

const count = (n) => (n == null ? '' : n === 0 ? 'no transactions' : `${n} transaction${n === 1 ? '' : 's'}`);
/** What a screen reader says for a block. */
export const label = (b, state, nice = String) => ['Block ' + nice(b.n), SAY[state], count(b.txs)].filter(Boolean).join(', ');
