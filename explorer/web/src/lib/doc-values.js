// Live network values put into the bundled guides ({{NAME}}, {{RPC_URL}}, ...) before marked renders them for v-html.
// The values come from the /stats answer, which on the app host's /testnet/ is another server: a value that is not
// plain text is dropped for the page's own default, and every value is HTML-escaped (review of 22 December 2026, AW1).
export const PLAIN = /^[\w .:/,()\u2026-]{1,120}$/;

export const escapeHtml = (s) => String(s).replace(/[&<>"'`]/g, (c) => '&#' + c.charCodeAt(0) + ';');

// The value to show for a key: the live one when plain, else the built-in default when plain, else null.
export function plainValue(v, d) {
  for (const x of [v, d]) if (x != null && PLAIN.test(String(x))) return escapeHtml(x);
  return null;
}

// Replace {{KEY}} in `src`; a key without a plain value stays as {{KEY}}.
export function fillDoc(src, values, defaults = {}) {
  return String(src).replace(/\{\{([A-Z_]+)\}\}/g, (_, k) => plainValue(values[k], defaults[k]) ?? `{{${k}}}`);
}
