import test from 'node:test';
import assert from 'node:assert/strict';

import { routeFit, rankForDispatch, alongSegment } from './multiOrderRules.js';

/**
 * The multi-order rules from the operations team (Dec 2026), one test each.
 * Points are placed by kilometres east/north of a restaurant in Bhiwandi.
 */
const A = { lat: 19.2967, lng: 73.0631 };
const at = (eastKm, northKm) => ({
  lat: A.lat + northKm / 110.574,
  lng: A.lng + eastKm / (111.32 * Math.cos((A.lat * Math.PI) / 180)),
});
const NOW = new Date('2026-12-03T13:00:00Z');
const minsAgo = (m) => new Date(NOW.getTime() - m * 60000);

// Ongoing trip: restaurant A, customer 5 km east.
const trip = (over = {}) => ({
  pickup: A, drop: at(5, 0), start: A, pickedUp: false,
  restaurantId: 'restA', restaurantName: 'Zinger', userId: 'cust1', createdAt: minsAgo(5), ...over,
});
const order = (over = {}) => ({
  pickup: A, drop: at(5.5, 0.3), restaurantId: 'restA', userId: 'cust2', createdAt: NOW, ...over,
});
const free = (id, km) => ({ partnerId: id, distanceKm: km / 1.3 }); // roughly km by road
const busy = (id, km) => ({ partnerId: id, distanceKm: km });

test('geometry: a point halfway along and 0.5 km off the line', () => {
  const s = alongSegment(A, at(4, 0), at(2, 0.5));
  assert.ok(Math.abs(s.t - 0.5) < 0.01);
  assert.ok(Math.abs(s.lateralKm - 0.5) < 0.02);
});

test('rule 1: a free rider within 4 km beats the rider holding an order at the same restaurant', () => {
  const trips = new Map([['holder', [trip()]]]);
  const { ranked, shortage } = rankForDispatch([busy('holder', 0.1), free('vacant', 2)], trips, order());
  assert.equal(shortage, false);
  assert.deepEqual(ranked.map((r) => r.partner.partnerId), ['vacant']);
});

test('rule 2: with no free rider left to ask nearby, the same-restaurant holder is asked', () => {
  const trips = new Map([['holder', [trip()]]]);
  const { ranked, shortage } = rankForDispatch([busy('holder', 0.1), free('far', 9)], trips, order());
  assert.equal(shortage, true);
  assert.deepEqual(ranked.map((r) => r.partner.partnerId), ['holder', 'far']);
  assert.equal(ranked[0].reason, 'same_restaurant');
});

test('rule 2: free riders already asked this round count as gone', () => {
  const trips = new Map([['holder', [trip()]]]);
  const { ranked, shortage } = rankForDispatch(
    [busy('holder', 0.1), free('vacant', 2)], trips, order(), undefined, new Set(['vacant']),
  );
  assert.equal(shortage, true);
  assert.equal(ranked.find((r) => r.tier === 2)?.partner.partnerId, 'holder');
});

test('rule 3: the same customer ordering again within 15 min goes to the first order\'s rider, even with free riders around', () => {
  const trips = new Map([['holder', [trip({ userId: 'cust9' })]]]);
  const second = order({ userId: 'cust9', restaurantId: 'restB', pickup: at(0.8, 0.4), drop: at(5, 0.1) });
  const { ranked } = rankForDispatch([free('vacant', 1), busy('holder', 0.2)], trips, second);
  assert.equal(ranked[0].partner.partnerId, 'holder');
  assert.match(ranked[0].note, /Same customer/);
});

test('rule 3: not after the window, and not from a restaurant the other way', () => {
  const late = new Map([['holder', [trip({ userId: 'cust9', createdAt: minsAgo(25) })]]]);
  const r1 = rankForDispatch([free('vacant', 1), busy('holder', 0.2)], late, order({ userId: 'cust9' }));
  assert.equal(r1.ranked[0].partner.partnerId, 'vacant');

  const opposite = new Map([['holder', [trip({ userId: 'cust9' })]]]);
  const r2 = rankForDispatch(
    [free('vacant', 1), busy('holder', 0.2)], opposite,
    order({ userId: 'cust9', restaurantId: 'restB', pickup: at(-4, 0), drop: at(5, 0) }),
  );
  assert.equal(r2.ranked[0].partner.partnerId, 'vacant');
});

test('rule 4: restaurant on the way and drop near the ongoing drop fits', () => {
  const f = routeFit(trip(), order({ restaurantId: 'restB', pickup: at(2, 0.4), drop: at(5.2, -0.5) }));
  assert.equal(f.fit, true);
  assert.equal(f.pickupHow, 'on_route');
  assert.equal(f.dropHow, 'near_drop');
});

test('rule 4: a drop a little past the ongoing drop in the same direction fits', () => {
  const f = routeFit(trip(), order({ drop: at(7.5, 0.3) }));
  assert.equal(f.fit, true);
  assert.equal(f.dropHow, 'ahead');
});

test('rule 4: a drop on the way, before the ongoing drop, fits', () => {
  const f = routeFit(trip(), order({ drop: at(2.5, 0.5) }));
  assert.equal(f.fit, true);
  assert.equal(f.dropHow, 'on_route');
});

test('rule 4: a drop in the opposite direction never fits, even at the same restaurant', () => {
  const f = routeFit(trip(), order({ drop: at(-4, 0) }));
  assert.equal(f.fit, false);
  assert.equal(f.dropHow, 'opposite');
  const { ranked } = rankForDispatch([busy('holder', 0.1), free('far', 9)], new Map([['holder', [trip()]]]), order({ drop: at(-4, 0) }));
  assert.deepEqual(ranked.map((r) => r.partner.partnerId), ['far']);
});

test('rule 4: a restaurant far from the route never fits', () => {
  const f = routeFit(trip(), order({ restaurantId: 'restB', pickup: at(2, 4), drop: at(5, 0) }));
  assert.equal(f.fit, false);
  assert.equal(f.pickupHow, 'off_route');
});

test('rule 4: after pickup, only a restaurant ahead on the way to the drop fits', () => {
  const carrying = trip({ pickedUp: true, start: at(2, 0) });
  assert.equal(routeFit(carrying, order()).fit, false); // back at the first restaurant
  assert.equal(routeFit(carrying, order({ restaurantId: 'restB', pickup: at(3.5, 0.3) })).fit, true);
});

test('rule 4: in a shortage the best fit is asked first', () => {
  const trips = new Map([
    ['ok', [trip({ drop: at(5, 1.5) })]],
    ['best', [trip()]],
  ]);
  const { ranked } = rankForDispatch([busy('ok', 0.1), busy('best', 0.1)], trips, order({ drop: at(5, 0.2) }));
  assert.deepEqual(ranked.map((r) => r.partner.partnerId), ['best', 'ok']);
});

test('switch off: no multi-orders at all, only free riders', () => {
  const trips = new Map([['holder', [trip({ userId: 'cust9' })]]]);
  const { ranked } = rankForDispatch(
    [busy('holder', 0.1), free('far', 9)], trips, order({ userId: 'cust9' }), { multiOrderEnabled: false },
  );
  assert.deepEqual(ranked.map((r) => r.partner.partnerId), ['far']);
});

test('the dispatch note says how far and which way', () => {
  const f = routeFit(trip(), order({ restaurantId: 'restB', pickup: at(1.2, 0), drop: at(5.8, 0) }));
  assert.match(f.note, /Restaurant 1\.2 km from ongoing pickup \(Zinger\)/);
  assert.match(f.note, /drop 0\.8 km from ongoing drop/);
});
