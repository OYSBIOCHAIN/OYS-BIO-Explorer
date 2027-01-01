// The human check of Cloudflare (Turnstile) in the browser. Only pages/AirdropJoin.vue uses it: on any other page the security policy
// of the site refuses the script (explorer/server.js JOIN_PAGE).
const SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
let loading = null;
export function loadTurnstile() {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loading ??= new Promise((ok, no) => {
    const s = document.createElement('script'), fail = () => { loading = null; s.remove(); no(new Error('blocked')); };
    s.src = SRC;
    s.async = true;
    s.onload = () => (window.turnstile ? ok(window.turnstile) : fail());
    s.onerror = fail;
    document.head.append(s);
  });
  return loading;
}

/** Draws the check in `el`. onToken gets the token when it passed and '' when that token is used up or too old; onTrouble when it cannot run.
 *  A token is good for one question to our server, so the page calls again() after every try that failed. */
export async function drawCheck(el, { siteKey, onToken, onTrouble }) {
  const t = await loadTurnstile();
  const id = t.render(el, {
    sitekey: siteKey, action: 'airdrop-join', theme: 'light', size: el.clientWidth < 300 ? 'compact' : 'flexible',
    callback: (token) => onToken(token),
    'expired-callback': () => onToken(''),
    'timeout-callback': () => onToken(''),
    'error-callback': () => { onToken(''); onTrouble(); return true; },
  });
  return { again() { onToken(''); t.reset(id); }, remove() { try { t.remove(id); } catch { /* already gone */ } } };
}
