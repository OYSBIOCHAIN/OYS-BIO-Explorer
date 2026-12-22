// Private transactions on the Testnet: what the page asks the validators' service, and what it does not take from it.
// The format and every check are in private-tx-core.js, the file the service and the OysBio Wallet use as well.
//
//   - a request goes out only encrypted to a service key of today that two of the three validators signed (their addresses
//     are built into the page), so no server on the way, and no company in front of it, can read it;
//   - "sent" is said only with a receipt of exactly this order that two validators signed;
//   - a signed order is kept until it is clear what happened to it, and only ever sent again as it is: it cannot be paid
//     twice. A refusal is signed by nobody, so an order that was refused is remembered too (counted);
//   - the signature that makes the history key is turned into the key here and dropped. The key lives in the object that
//     open() returns, in the memory of this tab;
//   - a wallet that signs the same text in another way each time (MPC and threshold wallets do) makes another key each time.
//     It is found out before such a key is registered, so nobody adds coins behind a door that does not open again.
import { stringToHex } from 'viem';
import * as c from './private-tx-core.js';

const MAX_NUMBER = 99;
const MAX_RENEWED = 9999; // a key for each visit; a service that names a higher number wants to use the numbers up
// the answers that say for sure that an order which may have been taken in before was not, and cannot be any more
const FIRM = new Set(['order', 'signature', 'expired', 'nonce', 'balance', 'contract', 'key']);
// the answer got lost, or says itself that it does not know: the order can be in the book
const LOST = new Set(['offline', 'answer', 'unknown']);
const CLOCK = 900; // seconds a device may be wrong
const fault = (message, code, more = {}) => Object.assign(new Error(message), { code, ...more });
const LOOSE = 'This wallet signs the same text in another way each time, so its history cannot be opened. Use a wallet with an ordinary key.';
const AWAY = 'The private service does not answer right now. Your balance is safe; try again in a moment.';

// get: () => the public JSON of the service; box: (text) => its answer; ask: (method, params) => the visitor's wallet
export function privateClient({ chainId, get, box, ask, typed, now = () => Math.floor(Date.now() / 1000), wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const network = c.NETWORKS[chainId];
  if (!network) throw new Error('There is no private service on this network.');
  let svc = null;
  let offset = 0; // a device whose clock is a little wrong goes by the clock of the service
  const refused = []; // { order, hash }: orders that were refused, until it is clear that they cannot be carried out any more
  const forget = (which) => { for (let i = refused.length - 1; i >= 0; i--) if (which(refused[i])) refused.splice(i, 1); };
  const time = () => now() + offset;

  // what the service says about itself; refused when it is not the one of this network or its key is not signed
  async function info(fresh = true) {
    if (!fresh && svc) return svc;
    const i = await get();
    if (!i || i.chainId !== chainId || String(i.vault).toLowerCase() !== c.VAULT) throw fault('This is not the private service of this network. Nothing was sent to it.', 'service');
    const d = Number(i.time) - now();
    // Not more: with another time than the real one a service could get an order that it can hold back for hours.
    if (!Number.isFinite(d) || Math.abs(d) > CLOCK) throw fault('The clock of this device and the one of the private service differ by more than 15 minutes. Let your device set its time by itself, then open this page again.', 'clock');
    offset = Math.abs(d) > 5 ? Math.trunc(d) : 0;
    let key = null;
    if (i.serviceKey) { try { key = c.checkServiceKey(i.serviceKey, network, time()); } catch { throw fault('The key of the private service is not signed by enough validators, or it is out of date. Nothing was sent to it.', 'service'); } }
    let statement = null, problem = '';
    if (i.statement) { try { statement = c.checkStatement(i.statement, network); } catch (e) { problem = e.message; } }
    // worked out here from what two validators signed, not taken from the one that answers
    const unassigned = statement ? BigInt(statement.held) - BigInt(statement.owed) : 0n;
    svc = { ...i, key, statement, problem, unassigned };
    return svc;
  }
  async function exchange(make) {
    for (let fresh = false; ; fresh = true) {
      const i = await info(fresh || !svc?.serviceKey || time() > svc.serviceKey.until); // there is a new key every day
      if (!i.key) throw fault('Enough validators have to answer first. Try again in a moment.', 'waiting');
      const q = make(i.key);
      let a;
      try { a = await box(q.box); } catch (e) {
        if (e.status === 400 && !fresh) continue; // the service may have a new key
        if (e.status === 429) throw fault('Too many requests at the moment. Try again in a minute.', 'busy');
        throw fault(AWAY, 'offline');
      }
      let out;
      try { out = q.open(a.box); } catch { throw fault('The answer of the private service cannot be read.', 'answer'); }
      if (out && out.error) throw fault(String(out.error.message || 'The private service refused this.').slice(0, 220), String(out.error.code || ''), { line: out.error.line, number: out.error.number });
      return out;
    }
  }

  // ---- opening: the history key from one signature ----
  async function keyOf(owner, number) {
    const signature = await ask('personal_sign', [stringToHex(c.historyKeyText(owner, chainId, number)), owner]);
    return c.historyKey({ owner, chainId, number, signature });
  }
  async function sign(order) {
    const signature = await typed(c.walletRequest(c.checkOrder(order), chainId));
    if (!c.orderSigned(order, chainId, signature)) throw fault('Your wallet signed with another account or changed the text. Nothing was sent.', 'signature');
    return signature;
  }
  // A wallet that was here before gives one signature. A new one gives three: the same text twice, to see that the key will be
  // the same the next time, and then the one that lets the key open its history. say(text) tells the person what is asked for.
  // Returns the reader of this account. Throws with the code 'wallet' when the key would be another one the next time.
  //   renew: the person knows that and has coins here. The address gets a new key, which lives as long as this reader does. What
  //   was sealed to the keys before it stays closed. An address without an account is still refused: it has nothing to open.
  async function open(owner, say = () => {}, { renew = false } = {}) {
    const keys = new Map();
    let number = renew ? 2 : 1; // a new key needs a higher number than the one that is registered, which is 1 at least
    let same = renew;
    const need = async (n) => { if (!keys.has(n)) keys.set(n, await keyOf(owner, n)); return keys.get(n); };
    const read = async (method, more = {}) => { const k = await need(number); return exchange((s) => c.readRequest(s, method, { owner, key: k, now: time(), ...more })); };
    for (let i = 0; ; i++) {
      try { const b = await read('balance'); if (renew && i && !b.account) throw fault(LOOSE, 'wallet', { empty: true }); break; } catch (e) { if (e.code !== 'key' || i > 5) throw e; }
      if (!same) {
        say('The first time the same text is signed twice. Sign it once more');
        if ((await keyOf(owner, number)).publicKey !== (await need(number)).publicKey) throw fault(LOOSE, 'wallet');
        same = true;
      }
      say('One more signature: it lets this key open your history');
      const order = c.historyKeyOrder({ owner, key: (await need(number)).publicKey, number, now: time() });
      const signature = await sign(order);
      try {
        for (let t = 0; ; t++) {
          const a = await exchange((s) => c.request(s, { method: 'register', order, signature }));
          if (a.state === 'final') break;
          if (t > 4) throw fault('Enough validators have to take in the key, and not all of them answered yet. Try again in a moment.', 'waiting');
          await wait(2000);
        }
      } catch (e) {
        if (e.code !== 'key' || !Number.isSafeInteger(e.number) || e.number < number || e.number > (renew ? MAX_RENEWED : MAX_NUMBER)) throw e;
        if (renew) { number = e.number + 1; say('This address had more keys before: sign for a new one'); continue; }
        if (e.number === number) throw fault(LOOSE, 'wallet'); // registered with the same number, but it is another key
        number = e.number; // the owner has a newer key from another place
        say('This wallet has a newer history key: sign once more');
      }
    }
    return {
      owner,
      renewed: renew,
      async balance() {
        const b = await read('balance');
        if (b.owner !== owner || !/^\d{1,30}$/.test(b.balance) || !Number.isSafeInteger(b.nonce)) throw fault('The answer of the private service cannot be read.', 'answer');
        let listed = null, problem = '';
        if (b.statement) { try { c.checkStatement(b.statement, network); listed = { amount: b.proof ? c.checkBalanceProof(b.proof, b.statement, owner) : null, at: b.statement.at, block: b.statement.block, owed: BigInt(b.statement.owed), held: BigInt(b.statement.held) }; } catch (e) { problem = e.message; } }
        // final: what is left when the steps that no second validator has signed yet are taken back
        return { balance: BigInt(b.balance), final: /^\d{1,30}$/.test(b.final) ? BigInt(b.final) : BigInt(b.balance), nonce: b.nonce, account: b.account === true, state: b.state, open: b.open, today: b.today, listed, problem };
      },
      // one page of the history, newest first; every entry is opened here and compared with its receipt
      async history(before = null) {
        const h = await read('history', { limit: 20, ...(before ? { before } : {}) });
        const items = [];
        for (const x of h.items) {
          try {
            if (renew && (x.number || number) !== number) throw new Error('sealed to a key that cannot be made again');
            items.push({ n: x.n, ...c.openEntry(await need(x.number || number), x.box, { owner, network }) });
          } catch (e) {
            if (e.code === 4001) throw e;
            items.push({ n: x.n, kind: 'closed', verified: false, problem: 'This entry cannot be opened with the key of this wallet.' });
          }
        }
        return { items, next: h.next };
      },
    };
  }

  // ---- orders ----
  // Hands over a signed order, the same one again until it is clear what happened.
  //   { state: 'final', receipt, signers }   two validators signed exactly this order
  //   { state: 'waiting', heard }            hand over the same order again. heard: the service has said that it has it; false:
  //                                          no answer came, so nobody here knows whether it arrived
  // Throws when it was refused and nothing happened. `again`: it was handed over before.
  async function submit({ order, signature }, { again = false, tries = 5 } = {}) {
    const hash = c.orderHash(order, chainId);
    let unsure = again, heard = false;
    for (let i = 0; i < tries; i++) {
      if (i) await wait(1500 * i);
      let a;
      try { a = await exchange((s) => c.request(s, { method: 'order', order, signature })); } catch (e) {
        if (unsure ? FIRM.has(e.code) : !LOST.has(e.code)) { refused.push({ order, hash }); throw e; }
        unsure = true;
        continue;
      }
      if (a.state === 'final') {
        try {
          if (a.receipt.order !== hash) throw new Error('it is for another order');
          const { signers } = c.checkReceipt(a.receipt, network);
          forget((r) => r.order.from === order.from && r.order.nonce <= order.nonce); // this one has the number now, so no other can
          return { state: 'final', receipt: a.receipt, signers };
        } catch (e) { throw fault(`The service says it is done, but its receipt does not prove it (${e.message}). Look at your balance before you send again.`, 'receipt'); }
      }
      unsure = heard = true;
    }
    return { state: 'waiting', heard };
  }
  // Before a new order is signed. nonce: the number of the next order, as the service says now. A service that refuses an order
  // and carries it out all the same has counted one more: returns that order (once), so the person looks before sending again.
  // While the number is the same, only one of the two can ever be carried out.
  function counted(owner, nonce) {
    const odd = refused.find((r) => r.order.from === owner && r.order.nonce < nonce) ?? null;
    forget((r) => r === odd || r.order.deadline < time() - 120);
    return odd && odd.order;
  }
  return { info, open, sign, submit, counted, network, time };
}

// ---- "Check my balance" ----
// Compares four things that do not come from the same place: the sum two validators signed, the proof of the own balance in it,
// the entries of the history (each with a signed receipt) since then, and the coins of the vault, read by the wallet.
//   listed   of balance(): { amount (null: not in the sum), at, block, owed, held }     balance, open   of balance() too
//   entries  the history, newest first, back to one that is older than the sum; all of it when the own balance is not in the
//            sum (that nothing was in it is only a claim then). complete: they go back that far
//   coins    { then, now, left }: the vault at the block of the sum and now, and what it has paid since; then, left null: not known
// Returns { bad, unsure, lines: [{ ok, head, text }] }. unsure: something is on its way; look again in some seconds.
const SOON = 1800; // seconds; a new sum comes every ten minutes
export function verdict({ listed, balance, open = [], entries, complete, coins, now, show = (v) => c.formatAmount(v), when = (t) => new Date(t * 1000).toISOString() }) {
  const lines = [];
  let unsure = false;
  const say = (ok, head, text) => lines.push({ ok, head, text });
  // ---- what is yours
  const mine = balance + open.reduce((n, w) => n + BigInt(w.left), 0n);
  const move = (e) => { // what an entry changed of the balance and of what is still on its way out
    if (e.kind === 'sent') return -c.totalOf(e.order);
    if (e.kind === 'withdrawal') return -BigInt(e.order.fee);
    return e.kind === 'paid' ? -BigInt(e.amount) : BigInt(e.amount);
  };
  const since = entries.filter((e) => !(e.at < listed.at)); // an entry without a time cannot be opened
  const old = listed.amount === null ? entries.filter((e) => e.at < listed.at) : [];
  const missing = !complete || entries.some((e, i) => i && entries[i - 1].n - e.n !== 1) || (listed.amount === null && entries.length > 0 && entries.at(-1).n !== 1);
  const readable = !missing && [...since, ...old].every((e) => e.verified);
  const was = listed.amount ?? (readable ? old.reduce((n, e) => n + move(e), 0n) : 0n); // not in the sum: then it was nothing
  let should = [was];
  if (readable) for (const e of [...since].reverse()) {
    const next = should.map((x) => x + move(e));
    should = e.at === listed.at && should.length < 1000 ? [...new Set([...should, ...next])] : next; // of the same second: before or behind the sum
  }
  if (!readable) say(false, 'Your balance cannot be compared with the sum.', missing ? 'A part of your history is missing, or it is too long to read here. Compare your receipts.' : 'An entry of your history cannot be read.');
  else if (listed.amount === null && was) say(false, 'Something is wrong with your balance.', `Your history says that ${show(was)} were yours when the sum was signed, but the service has no proof that they are in it. Save your receipts and tell us.`);
  else if (!should.includes(mine)) {
    unsure = true;
    say(false, 'Something is wrong with your balance.', listed.amount === null ? `The service says ${show(balance)}, but this is not in the sum and your history does not explain it. Save your receipts and tell us.` : `${show(was)} of yours was in the sum, and with what your history shows since then it is not the ${show(balance)} the service says. Save your receipts and tell us.`);
  } else if (listed.amount === null) say(true, mine ? 'Your balance is newer than this sum.' : 'You have no balance in this sum.', mine ? 'It is in the next one, in about 10 minutes.' : entries.length ? 'Nothing is owed to you, and your whole history says the same.' : 'The service has no entry for this account. If you have a receipt that says otherwise, tell us.');
  else say(true, `${show(was)} of yours is in the sum`, `that the validators signed ${when(listed.at)}. ${since.length ? 'With what your history shows since then, it is your balance.' : 'It is your whole balance.'}`);
  // ---- whether the coins are there
  if (coins.then !== null && (coins.then < listed.owed || coins.then / c.GWEI < listed.held / c.GWEI)) say(false, 'The vault holds less than is owed.', 'Do not add coins, and tell us.');
  else if (coins.left === null) say(false, 'The sum was covered.', `What has left the vault since ${when(listed.at)} cannot be read at the moment.`);
  else if (coins.now + coins.left < listed.owed) say(false, 'The vault holds less than is owed.', 'Coins have left it that no list of payments explains. Do not add coins, and tell us.');
  else say(true, 'The sum is covered.', `Your wallet reads ${show(coins.now)} in the vault now.`);
  if (now - listed.at > SOON) say(false, `This sum is ${Math.floor((now - listed.at) / 60)} minutes old.`, 'There should be a new one every 10 minutes. Until it comes, nobody has signed that everything is still there.');
  return { bad: lines.some((l) => !l.ok), unsure, lines };
}
