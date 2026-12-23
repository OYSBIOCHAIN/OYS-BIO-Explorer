// The night look of oys.bio/buy on every OysBio site (decided 13 December 2026), set before the first paint so a page never
// flashes light. The file name carries a number on purpose: an install never overwrites a public file that is already on
// the server, so a change here needs a new name (night-5.js).
(function () {
  var r = document.documentElement;
  r.classList.add('night');
  r.setAttribute('data-theme', 'dark');
  var m = document.querySelector('meta[name="theme-color"]');
  if (m) m.setAttribute('content', '#031513');
})();
