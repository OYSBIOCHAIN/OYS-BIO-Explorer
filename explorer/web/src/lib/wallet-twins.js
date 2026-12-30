// Two copies of OysBio Wallet in one browser (the store's and one loaded by hand) both answer the page: two windows open, one copy
// shares its address and the other then refuses to sign for it. A harmless question shows it: more than one answer to the same id.
export function walletTwins(win = window, ms = 500) {
  if (!win.oysbio) return Promise.resolve(false);
  return new Promise((done) => {
    const id = crypto.randomUUID();
    let n = 0, timer = 0;
    const end = () => { clearTimeout(timer); win.removeEventListener('message', on); done(n > 1); };
    const on = (e) => {
      const d = e.data;
      if (e.source === win && d && d.target === 'oysbio-wallet:page' && d.kind === 'result' && d.id === id && ++n > 1) end();
    };
    win.addEventListener('message', on);
    timer = setTimeout(end, ms);
    win.postMessage({ target: 'oysbio-wallet:wallet', id, method: 'eth_chainId', params: [] }, win.location.origin);
  });
}

export const TWINS = 'Two copies of OysBio Wallet are switched on in this browser, and both answer this site. Open chrome://extensions and switch off the copy without your account. Do not remove a copy: that deletes the keys in it. Then reload this page.';

// Asked before the wallet is: a copy starts only when a page loads, so one answer is enough for the life of the page.
let one = false;
export async function oneCopy(provider, win = window) {
  if (one || !provider || provider.isOysBio !== true) return;
  if (await walletTwins(win)) throw Object.assign(new Error(TWINS), { code: 'TWINS' });
  one = true;
}
