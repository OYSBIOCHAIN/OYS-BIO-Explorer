// Mining in the browser, without its look: the work from the server, the threads and the card, sending solutions, the free limit of the
// day. Used by the page Mining of the app and by the page Mining of the airdrop site (which reads the Testnet server: `server`).
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { isAddress } from 'viem';
import { api, post } from './api.js';
import { apiBase } from './net.js';
import { coins } from './ghai-core.js';
import { sym, toast } from './store.js';
import { everySeen, clearSeen } from './seen.js';
import { createMiner, cores } from './miner.js';

export function useMiningSession({ server = apiBase } = {}) {
  const info = ref(null);
  const recent = ref(null);
  const error = ref('');
  const S = computed(() => (info.value && info.value.symbol) || sym());
  const store = (k, v) => {
    try {
      if (v === undefined) return localStorage.getItem(k);
      localStorage.setItem(k, v);
    } catch {
      return null;
    }
    return null;
  };

  const address = ref(store('oys.mining.address') || '');
  const threads = ref(Math.min(cores(), Number(store('oys.mining.threads')) || Math.max(1, cores() - 1)));
  const valid = computed(() => isAddress(address.value.trim()) && !/^0x0{40}$/.test(address.value.trim()));
  const found = reactive([]);
  const dayDone = ref(''); // the time at which free mining starts again here, when today's is used up; an open page then goes on by itself
  let tomorrow = 0;
  function waitForTomorrow() {
    if (tomorrow) return;
    const at = (Math.floor(Date.now() / 86400e3) + 1) * 86400e3 + 20e3;
    dayDone.value = new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    tomorrow = setInterval(async () => { // a sleeping device wakes up late: look at the clock, do not count
      if (Date.now() < at) return;
      endWait();
      await load();
      start();
    }, 15e3);
  }
  function endWait() { clearInterval(tomorrow); tomorrow = 0; dayDone.value = ''; }
  const session = reactive({ started: 0, solutions: 0, earned: 0, ghai: 0, points: 0, refused: 0 });
  const miner = createMiner({
    onFound: (s) => submit(s),
    onError: (e) => toast(e.message),
  });
  const ms = miner.state;
  // WebGPU: Chrome and Edge on most computers. On unless the visitor turned it off.
  const hasCard = !!globalThis.navigator?.gpu, useCard = ref(hasCard && store('oys.mining.gpu') !== 'off');
  miner.setGpu(useCard.value);
  watch(useCard, (on) => { store('oys.mining.gpu', on ? 'on' : 'off'); miner.setGpu(on); });

  async function load() {
    try {
      const [i, r] = await Promise.all([api('/mining', server()), api('/mining/recent', server())]);
      info.value = i;
      recent.value = r;
      error.value = '';
      if (ms.running) retarget();
      // solutions kept for the next round are sent then, also when the miner was stopped meanwhile
      else if (held.length && i.work && i.work.epoch !== fullEpoch) release(i.work.epoch);
    } catch (e) {
      if (!info.value) error.value = e.message;
    }
  }

  // a server that counts mining points asks for a fixed amount of work; what also meets the target of the contract is paid
  const goal = computed(() => (info.value && info.value.work && (info.value.work.point || info.value.work)) || null);
  const keyOf = () => { const w = info.value.work, r = info.value.relayer; return [w.epoch, w.challenge, goal.value.target, r.address, r.feeBps].join('|'); };
  function base() {
    const w = info.value.work;
    return {
      base: { challenge: w.challenge, beneficiary: address.value.trim(), feeRecipient: info.value.relayer.address, feeBps: info.value.relayer.feeBps, target: goal.value.target },
      meta: { epoch: w.epoch, beneficiary: address.value.trim(), feeRecipient: info.value.relayer.address, feeBps: info.value.relayer.feeBps },
    };
  }
  let current = '';
  function retarget() {
    const w = info.value.work;
    if (!w || !info.value.relayer) return;
    const key = keyOf();
    if (key === current) return;
    current = key;
    const j = base();
    miner.update(j.base, j.meta);
    if (held.length && w.epoch !== fullEpoch) release(w.epoch);
  }
  function start() {
    if (!valid.value || !info.value || !info.value.relayer) return;
    endWait();
    store('oys.mining.address', address.value.trim());
    current = keyOf();
    const j = base();
    miner.start(j.base, j.meta, threads.value);
    if (!session.started) session.started = Date.now();
  }
  function stop() {
    miner.stop();
    current = '';
  }
  watch(threads, (n) => {
    store('oys.mining.threads', String(n));
    miner.setThreads(n);
  });
  watch(address, () => {
    endWait();
    if (ms.running) stop();
  });

  // A full round refuses more solutions, but the contract still accepts them during the next round:
  // they are held and sent as soon as the next round starts.
  const held = [];
  let fullEpoch = -1;
  function release(epoch) {
    const all = held.splice(0);
    const keep = all.filter((x) => x.s.epoch === epoch - 1);
    for (const x of all) if (!keep.includes(x)) Object.assign(x.entry, { status: 'refused', note: 'Its round was over before it could be sent' });
    fullEpoch = -1;
    for (const x of keep) send(x.s, x.entry);
  }
  function submit(s) {
    const entry = reactive({ nonce: s.nonce, epoch: s.epoch, status: 'sending', tx: '', note: '', ghai: '', at: Date.now() });
    found.unshift(entry);
    if (found.length > 8) found.pop();
    return send(s, entry);
  }
  // The line or the explorer was busy: the solution is good until the end of the next round, so it is sent again.
  const busy = (e) => (!e.status || e.status === 429 || e.status >= 500) && !/this hour|daily limit/i.test(e.message);
  async function send(s, entry, tries = 0) {
    if (s.epoch === fullEpoch) {
      entry.status = 'held';
      entry.note = 'Round full: sent when the next round starts';
      if (held.length < 200) held.push({ s, entry });
      return;
    }
    entry.status = 'sending';
    try {
      const r = await post('/mining/submit', { epoch: s.epoch, beneficiary: s.beneficiary, feeRecipient: s.feeRecipient, feeBps: s.feeBps, nonce: s.nonce, points: true }, server());
      if (r.point) { // the free solutions of the day are used up: this one is a mining point, and the work goes on
        entry.status = 'paid';
        entry.note = 'as 1 mining point';
        session.points++;
        if (account.value) account.value.points = r.points;
        return;
      }
      entry.status = 'paid';
      entry.tx = r.txHash;
      session.solutions++;
      const got = r.arrives != null ? Number(r.arrives) : Number(r.reward) * (1 - r.feeBps / 10000);
      session.earned += got;
      session.ghai += r.split ? Number(r.split.toGhai) : 0;
      entry.note = `${got.toLocaleString('en-US', { maximumFractionDigits: 4 })} ${S.value}`;
      entry.ghai = r.split ? `${coins(r.split.toGhai)} ${S.value}` : '';
      loadAccount();
    } catch (e) {
      if (/free mining limit/i.test(e.message)) {
        // Solutions that were on their way at this moment all get this answer: one sentence says it, not a line for each.
        stop();
        const at = found.indexOf(entry);
        if (at >= 0) found.splice(at, 1);
        waitForTomorrow();
        loadAccount();
        return;
      }
      if (/round has paid all/i.test(e.message)) {
        fullEpoch = s.epoch;
        entry.status = 'held';
        entry.note = 'Round full: sent when the next round starts';
        if (held.length < 200) held.push({ s, entry });
        return;
      }
      if (tries && e.status === 409 && /already/i.test(e.message)) {
        entry.status = 'paid';
        entry.note = '(taken at the first try)';
        session.solutions++;
        loadAccount();
        return;
      }
      const now = info.value?.work?.epoch ?? s.epoch;
      if (busy(e) && tries < 8 && now - s.epoch <= 1) {
        entry.status = 'held';
        entry.note = 'Not sent yet: trying again';
        setTimeout(() => send(s, entry, tries + 1), Math.min(5000 * 2 ** tries, 60_000));
        return;
      }
      entry.status = 'refused';
      entry.note = e.message;
      session.refused++;
      if (/old challenge|no longer available/.test(e.message)) load();
    }
  }

  const account = ref(null);
  let accountSeq = 0;
  async function loadAccount() {
    const a = address.value.trim();
    const seq = ++accountSeq;
    if (!info.value || !info.value.enabled || !isAddress(a)) {
      account.value = null;
      return;
    }
    try {
      const r = await api(`/mining/address/${a}`, server());
      if (seq === accountSeq) account.value = r;
    } catch {
      if (seq === accountSeq) account.value = null;
    }
  }

  let timer = 0;
  onMounted(async () => {
    timer = everySeen(load, 6000, () => ms.running || held.length > 0);
    await load();
    loadAccount();
  });
  watch(address, () => loadAccount());
  onBeforeUnmount(() => { endWait(); clearSeen(timer); miner.stop(); });

  return { info, goal, recent, error, S, address, threads, valid, found, dayDone, endWait, session, ms, hasCard, useCard, load, start, stop, account, loadAccount };
}
