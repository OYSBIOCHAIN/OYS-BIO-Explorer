'use strict';
// Private transactions of the Mainnet are offered everywhere but in the countries under a full embargo: Iran, North Korea, Syria
// and Cuba. The country comes from the edge (Cloudflare, cf-ipcountry). When it is not known, or the
// visitor comes through Tor, the answer is no as well. Whoever holds something in there can always take it out, from everywhere.
const REFUSED = new Set('IR KP SY CU'.split(' '));
// { country, allowed }: country is null when nobody can tell
function regionOf(req) {
  const country = String(req.headers['cf-ipcountry'] ?? '').trim().toUpperCase();
  const known = /^[A-Z]{2}$/.test(country) && country !== 'XX';
  return { country: known ? country : null, allowed: known && !REFUSED.has(country) };
}
const REGION_TEXT = 'Private transfers are not offered in your country. What you hold in there can still be withdrawn.';
const ENDED_TEXT = 'The trial of private transfers has ended. What you hold in there can still be withdrawn.';
module.exports = { REFUSED, regionOf, REGION_TEXT, ENDED_TEXT };
