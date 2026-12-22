'use strict';
// Where private transactions of the Mainnet are not offered (owner, 16 December 2026): the United States with its territories, the European
// Union and the European Economic Area with the parts of France outside Europe, and the countries the sale of OYS is closed to
// (website/src/data/portal-rules.json). The country comes from the edge (Cloudflare, cf-ipcountry). When it is not known, or the visitor comes
// through Tor, the answer is no as well. Whoever holds something in there can always take it out, from everywhere.
const REFUSED = new Set((
  'US PR GU VI AS MP UM ' +
  'AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE ' + // European Union
  'IS LI NO AX GF GP MQ RE YT MF ' + // European Economic Area, Aland, overseas France
  'CN IR KP SY CU RU BY' // as the sale
).split(' '));
// { country, allowed }: country is null when nobody can tell
function regionOf(req) {
  const country = String(req.headers['cf-ipcountry'] ?? '').trim().toUpperCase();
  const known = /^[A-Z]{2}$/.test(country) && country !== 'XX';
  return { country: known ? country : null, allowed: known && !REFUSED.has(country) };
}
const REGION_TEXT = 'Private transfers are not offered in your country. What you hold in there can still be withdrawn.';
const ENDED_TEXT = 'The trial of private transfers has ended. What you hold in there can still be withdrawn.';
module.exports = { REFUSED, regionOf, REGION_TEXT, ENDED_TEXT };
