// Applies the saved theme before first paint (loaded blocking in <head>).
try {
  var t = localStorage.getItem('oys-theme');
  if (t === 'dark' || t === 'light') document.documentElement.setAttribute('data-theme', t);
} catch (e) { /* storage blocked: follow the system theme */ }
// The home-screen manifest of the network this page is for: the app, DEX and NFT hosts serve the Testnet under /testnet/.
try {
  if (/^\/testnet(\/|$)/.test(location.pathname)) document.querySelector('link[rel="manifest"]').href = '/testnet/manifest.webmanifest';
} catch (e) { /* no manifest link: nothing to change */ }
