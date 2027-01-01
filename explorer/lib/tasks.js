'use strict';
// The points of the airdrop on airdrop.oys.bio are counted on OysBio's own explorer. This copy runs no such season: its tasks API
// says so, and every other part of the explorer works as usual.
const createMailHas = () => null;
function createTasks({ httpError }) {
  const none = async () => { throw httpError(404, 'No season is running here.'); }, off = async () => ({ enabled: false });
  return { apiBoard: () => ({ enabled: false }), apiInfo: off, apiAccount: off, apiJoin: none, apiCheck: none, apiEarly: none, apiAward: none, stop() {}, metrics: () => null };
}
module.exports = { createMailHas, createTasks };
