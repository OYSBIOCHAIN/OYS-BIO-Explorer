// Applies the saved theme before first paint (loaded blocking in <head>).
try {
  var t = localStorage.getItem('oys-theme');
  if (t === 'dark' || t === 'light') document.documentElement.setAttribute('data-theme', t);
} catch (e) { /* storage blocked: follow the system theme */ }
