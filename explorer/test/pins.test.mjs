// The contract addresses built into the pages (explorer/web/src/lib/pins.js) must equal the registry of each network:
// a deployment that changes one of them has to update the pins in the same change, or this test fails.
//   node --test explorer/test/pins.test.mjs
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PINS, pinMismatch, FUNDS, fundsMismatch, earlierMarketMismatch, shopMismatch } from '../web/src/lib/pins.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const reg = (net) => JSON.parse(fs.readFileSync(path.join(ROOT, 'chain', net, 'contracts.json'), 'utf8'));
const lc = (s) => String(s).toLowerCase();

test('every network whose registry has a privacy pool or OysBio Intents is pinned, with the same addresses', () => {
  for (const net of ['mainnet', 'testnet']) {
    const r = reg(net);
    const id = Number(r.chainId);
    const live = r.intents && r.intents.status === 'live';
    // the private bridge between other chains (Intents): the page's pins equal the registry's
    const x = r.xchain && r.xchain.status === 'live' ? r.xchain : null;
    if (x) {
      const px = PINS[id] && PINS[id].xchain;
      assert.ok(px, `${net} has the private bridge between chains but no pins for it`);
      const sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex'); // the page pins these by their hash
      assert.equal(px.apiHash, sha(x.api));
      assert.equal(px.confidentiality, x.confidentiality);
      assert.equal(px.feeBps, x.feeBps);
      assert.equal(px.feeRecipient, lc(x.feeRecipient));
      assert.deepEqual(Object.keys(px.assetHashes).sort(), x.assets.map((a) => a.id).sort(), `${net} xchain assets`);
      for (const a of x.assets) {
        assert.equal(px.assetHashes[a.id], sha(a.asset), `${net} xchain asset ${a.id}`);
        assert.equal((px.tokens || {})[a.id], a.token ? lc(a.token) : undefined, `${net} xchain token ${a.id}`);
      }
      // the standard bridge's routers (page-only pins): every asset of the registry, the same EVM chain and token the
      // wallet pays, each router's own coordinates in the same chain where it is an EVM chain, the same fee and vault
      if (x.standard && x.standard.status === 'live') {
        const sp = px.standard;
        assert.ok(sp, `${net} has the standard bridge but no router pins`);
        assert.equal(sp.feeBps, x.feeBps);
        assert.equal(sp.feeRecipient, lc(x.feeRecipient));
        assert.deepEqual(Object.keys(sp.assets).sort(), x.assets.map((a) => a.id).sort(), `${net} standard assets`);
        for (const a of x.assets) {
          const s = sp.assets[a.id];
          if (!a.evm) { assert.equal(s.chainId, undefined, `${a.id} is not paid from an EVM wallet`); assert.equal(s.across, undefined); continue; }
          assert.equal(s.chainId, a.chainId, `${a.id} chain`);
          assert.equal(s.token, a.token ? lc(a.token) : null, `${a.id} token`);
          for (const r of ['relay', 'across', 'debridge']) {
            assert.deepEqual(s[r], [a.chainId, a.token ? lc(a.token) : '0x0000000000000000000000000000000000000000'], `${a.id} on ${r}`);
          }
          assert.ok((sp.across.contracts[a.chainId] || []).length >= 2, `Across contracts for chain ${a.chainId}`);
        }
        for (const list of [sp.relay.contracts, sp.debridge.contracts, ...Object.values(sp.across.contracts)]) {
          for (const c of list) assert.match(c, /^0x[0-9a-f]{40}$/, 'contracts in lower case');
        }
      }
    } else if (PINS[id]) assert.equal(PINS[id].xchain, undefined, `${net} has no private bridge between chains: nothing may be pinned for it`);
    // the first service for private balances is retired: no page may pay in to its address
    assert.equal((PINS[id] || {}).privateBalance, undefined, `${net}: the retired private balance is not pinned`);
    if (r.privateBalance) assert.equal(r.privateBalance.retired, true);
    if (!r.privacy && !live) {
      assert.ok(!PINS[id] || (Object.keys(PINS[id]).length === 1 && PINS[id].xchain), `${net} has neither feature: nothing but the private bridge between chains may be pinned for it`);
      continue;
    }
    const p = PINS[id];
    assert.ok(p, `${net} (${id}) has a privacy pool or OysBio Intents but no pins`);
    if (r.privacy) {
      assert.equal(p.privacy.entrypoint, lc(r.privacy.entrypoint), `${net} privacy entrypoint`);
      assert.equal(p.privacy.pool, lc(r.privacy.pool), `${net} privacy pool`);
      assert.equal(p.privacy.scope, lc(r.privacy.scope), `${net} privacy scope`);
    }
    if (live) {
      const mode = r.intents.mode === 'router' ? 'router' : 'solver';
      assert.equal(p.intents.mode || 'solver', mode, `${net} OysBio Intents mode`);
      if (mode === 'router') {
        assert.equal(p.intents.router, lc(r.intents.router), `${net} router of the deposit addresses`);
        assert.equal(p.intents.wrappedNative, lc(r.intents.wrappedNative), `${net} wrapped coin of the router`);
        assert.equal(p.intents.router, lc(r.swap.router), `${net} the router is the OysBio DeFi router`);
        assert.equal(p.intents.verifier, undefined);
      } else {
        assert.equal(p.intents.verifier, lc(r.intents.verifier), `${net} OysBio Intents ledger`);
      }
      const one = (l) => (l.mode === 'router' ? ['router', lc(l.router), lc(l.wrappedNative), lc(l.deposits)] : ['solver', lc(l.verifier), lc(l.deposits)]);
      assert.deepEqual((p.intentsLegacy || []).map(one), (r.intents.legacy || []).map(one), `${net} earlier deployments`);
      assert.equal(p.intents.deposits, lc(r.intents.deposits), `${net} OysBio Intents deposit factory`);
      assert.equal(p.intents.route, lc(r.intents.bridge.route), `${net} bridge route of OysBio Intents`);
      assert.equal(p.intents.destination, r.intents.bridge.destination, `${net} bridge destination`);
      // OysBio Intents shields into the same pool the privacy page uses
      assert.equal(lc(r.intents.privacy.entrypoint), p.privacy.entrypoint);
      assert.equal(lc(r.intents.privacy.pool), p.privacy.pool);
      // beyond Base (the router): the remote deposit factory on Base and its contracts, and every far chain's wrapped ETH
      const rm = r.intents.remote;
      if (!rm) assert.equal(p.remote, undefined, `${net} has no route beyond the bridge: nothing may be pinned for it`);
      else {
        assert.ok(p.remote, `${net} has a route beyond the bridge but no pins for it`);
        for (const k of ['deposits', 'spokePool', 'wrappedNative', 'warp']) assert.equal(p.remote[k], lc(rm[k]), `${net} remote ${k}`);
        assert.equal(p.remote.chainId, rm.chainId);
        assert.equal(p.remote.homeDomain, rm.homeDomain);
        assert.equal(p.remote.warp, lc(r.bridge.routes.find((x) => lc(x.local) === lc(r.intents.bridge.route)).remote), `${net} the remote route is the bridge's own`);
        assert.deepEqual(Object.keys(p.remote.chains).map(Number).sort(), rm.chains.map((x) => x.chainId).sort(), `${net} far chains`);
        for (const x of rm.chains) assert.equal(p.remote.chains[x.chainId].wrappedNative, lc(x.wrappedNative), `${net} wrapped ETH of ${x.chainId}`);
      }
    }
  }
});

test('pinMismatch: equal values pass, any other value or an unknown chain is refused', () => {
  const t = PINS[69798];
  assert.equal(pinMismatch(69798, 'privacy', { ...t.privacy }), null);
  assert.equal(pinMismatch('69798', 'privacy', { entrypoint: t.privacy.entrypoint.toUpperCase().replace('0X', '0x'), pool: t.privacy.pool, scope: t.privacy.scope }), null, 'case does not matter');
  assert.match(pinMismatch(69798, 'privacy', { ...t.privacy, pool: '0x' + '22'.repeat(20) }), /the pool the server named/);
  assert.match(pinMismatch(69798, 'privacy', { ...t.privacy, scope: '0x01' }), /the scope/);
  assert.match(pinMismatch(69798, 'privacy', {}), /entrypoint/);
  assert.match(pinMismatch(1, 'privacy', { ...t.privacy }), /no privacy pool contracts for chain 1/);
  assert.equal(pinMismatch(69798, 'privacy', { entrypoint: t.privacy.entrypoint, pool: t.privacy.pool }, PINS, ['entrypoint', 'pool']), null, 'only the keys asked for');
  assert.match(pinMismatch(69798, 'privacy', { entrypoint: t.privacy.entrypoint }, PINS, ['entrypoint', 'nope']), /the nope/, 'a key that is not pinned is refused, not skipped');
});

// the contracts that receive funds (holder staking, validator staking, booster shop, DEX router) are pinned per network
test('AW2: the pinned fund contracts equal the registry of each network', () => {
  for (const net of ['mainnet', 'testnet']) {
    const r = reg(net);
    const f = FUNDS[Number(r.chainId)];
    assert.ok(f, `${net} has no fund pins`);
    assert.equal(f.earn, r.holderStaking ? lc(r.holderStaking.address) : null, `${net} holder staking`);
    assert.equal(f.healthPool, r.healthPool ? lc(r.healthPool.address) : null, `${net} GHAI contract`);
    assert.equal(f.staking, r.staking ? lc(r.staking.address) : null, `${net} validator staking`);
    assert.equal(f.dexRouter, r.swap ? lc(r.swap.router) : null, `${net} DEX router`);
    assert.equal(f.dexWoys, r.swap ? lc(r.swap.woys) : null, `${net} WOYS`);
    assert.equal(f.nftMarket, r.market ? lc(r.market.address) : null, `${net} NFT market (DN1)`);
    // the earlier markets the server reads (those with a deployBlock), newest first
    assert.deepEqual(f.nftMarketEarlier, (r.marketPrevious || []).filter((p) => p.deployBlock).map((p) => lc(p.address)).reverse(), `${net} earlier NFT markets`);
    // the Multi-Send contract the server names (V2 when there is one, else V1) is the pinned one
    const ms = (r.contracts.OysBioMultiSenderV3 && r.contracts.OysBioMultiSenderV3.address) || (r.contracts.OysBioMultiSenderV2 && r.contracts.OysBioMultiSenderV2.address) || (r.contracts.OysBioMultiSender && r.contracts.OysBioMultiSender.address);
    assert.equal(f.multiSender, ms ? lc(ms) : null, `${net} Multi-Send (OYS-61)`);
    const b = r.mining && r.mining.boosterShop;
    if (!b) assert.equal(f.miningShop, null, `${net} has no booster shop, so none is pinned`);
    else {
      assert.equal(f.miningShop.address, lc(b.address));
      assert.equal(f.miningShop.paymentToken, lc(b.paymentToken));
      assert.equal(f.miningShop.paymentDecimals, b.paymentDecimals);
      assert.deepEqual(f.miningShop.prices, b.tiers.map((t) => (BigInt(t.priceUsd) * 10n ** BigInt(b.paymentDecimals)).toString()));
    }
  }
});

test('AW2: a fund contract other than the pinned one is refused before anything is sent', () => {
  const t = FUNDS[69798];
  assert.equal(fundsMismatch(69798, 'earn', t.earn.toUpperCase().replace('0X', '0x')), null);
  assert.match(fundsMismatch(69798, 'earn', '0x' + '12'.repeat(20)), /another .* contract than this page knows/);
  assert.match(fundsMismatch(69797, 'miningShop', '0x' + '12'.repeat(20)), /There is no .* on this network/);
  assert.match(fundsMismatch(1, 'staking', t.staking), /does not know/);
  assert.match(fundsMismatch(69798, 'dexRouter', undefined), /Nothing was sent/);
  const s = t.miningShop;
  const shop = { address: s.address, paymentToken: s.paymentToken };
  assert.equal(shopMismatch(69798, shop, 0, s.prices[0]), null);
  assert.match(shopMismatch(69798, { ...shop, paymentToken: '0x' + '34'.repeat(20) }, 0, s.prices[0]), /payment token/);
  assert.match(shopMismatch(69798, shop, 0, '1'), /booster price/);
  assert.match(shopMismatch(69798, shop, 9, s.prices[0]), /booster price/);
  assert.match(shopMismatch(69797, shop, 0, s.prices[0]), /There is no/);
});

test('DN1: the NFT market is pinned per chain and any other market is refused before a purchase or an approval', () => {
  for (const id of [69797, 69798]) {
    const m = FUNDS[id].nftMarket;
    assert.match(m, /^0x[0-9a-f]{40}$/);
    assert.equal(fundsMismatch(id, 'nftMarket', m.toUpperCase().replace('0X', '0x')), null);
    assert.match(fundsMismatch(id, 'nftMarket', '0x' + '34'.repeat(20)), /another NFT market contract than this page knows/);
    assert.match(fundsMismatch(id, 'nftMarket', undefined), /another NFT market contract/);
  }
  assert.notEqual(FUNDS[69797].nftMarket, FUNDS[69798].nftMarket);
  // a market of the other network is refused too
  assert.match(fundsMismatch(69797, 'nftMarket', FUNDS[69798].nftMarket), /another NFT market contract/);
  assert.match(fundsMismatch(5, 'nftMarket', FUNDS[69797].nftMarket), /does not know the NFT market contract/);
});

test('OYS-1172: an earlier market is only one of the pinned ones of that chain, never the market in use or another contract', () => {
  for (const id of [69797, 69798]) {
    assert.ok(FUNDS[id].nftMarketEarlier.length >= 2);
    for (const a of FUNDS[id].nftMarketEarlier) {
      assert.equal(earlierMarketMismatch(id, a.toUpperCase().replace('0X', '0x')), null);
      assert.match(fundsMismatch(id, 'nftMarket', a), /another NFT market contract/, 'no purchase or listing there');
      assert.match(earlierMarketMismatch(id === 69797 ? 69798 : 69797, a), /does not know/);
    }
    for (const bad of [FUNDS[id].nftMarket, '0x' + '34'.repeat(20), '', null, undefined]) assert.match(earlierMarketMismatch(id, bad), /does not know\. Nothing was sent/);
  }
  assert.match(earlierMarketMismatch(5, FUNDS[69797].nftMarketEarlier[0]), /does not know/);
});
