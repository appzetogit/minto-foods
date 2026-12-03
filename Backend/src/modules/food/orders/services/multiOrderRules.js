/**
 * Who gets an order: free riders first, multi-orders only when riders are short
 * and only along the way.
 *
 * Before, a second order at a restaurant went to whoever already held an order
 * there, ahead of every free rider, whatever direction its customer lived in;
 * a third went to the same rider again. The operations team's rules (Dec 2026):
 *
 *  1. Free riders first. While a rider with no order is within the free-rider
 *     radius (default 4 km by road) of the restaurant and has not been asked
 *     in this round, the order goes to free riders only, nearest first.
 *  2. Multi-orders only in a rider shortage: when no free rider is left to ask
 *     within that radius.
 *  3. Same customer, second order within the same-customer window (default
 *     15 min) from the same or a nearby restaurant: the rider holding the
 *     first order is asked first, even if free riders are around -- as long as
 *     the restaurant and drop lie near or along that rider's trip.
 *  4. In a shortage, riders whose trip the order fits are asked first, best
 *     fit first. It fits when the restaurant is near the ongoing pickup or on
 *     the way from there to the ongoing drop, AND its drop is near the ongoing
 *     drop, on the way to it, or a little past it in the same direction. A
 *     rider for whom it is far or the opposite way is never given it; free
 *     riders further out come next.
 *
 * Everything here is pure (no database, no network) so each rule is tested on
 * its own. Distances are straight-line km on a local flat projection, which is
 * accurate to well under 1% at city scale.
 */
import { haversineKm } from './order.helpers.js';

/** Road distance is roughly this much longer than straight-line in town. */
export const ROAD_FACTOR = 1.3;
/** A restaurant this close to the ongoing pickup counts as the same stop. */
export const NEAR_PICKUP_KM = 1.5;
/** How far off the line between pickup and drop still counts as on the way. */
export const CORRIDOR_KM = 1.0;
/** A drop this close to the ongoing drop counts as the same area. */
export const NEAR_DROP_KM = 2.0;
/** How far past the ongoing drop, in the same direction, still fits. */
export const AHEAD_KM = 3.0;

export const DEFAULT_RULES = Object.freeze({
  multiOrderEnabled: true,
  vacantRadiusKm: 4,
  sameCustomerMinutes: 15,
});

const finite = (p) => p && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng));
const round1 = (n) => Math.round(n * 10) / 10;

/** km east/north of `origin`. */
function toXY(origin, p) {
  const kmPerDegLat = 110.574;
  const kmPerDegLng = 111.32 * Math.cos((Number(origin.lat) * Math.PI) / 180);
  return {
    x: (Number(p.lng) - Number(origin.lng)) * kmPerDegLng,
    y: (Number(p.lat) - Number(origin.lat)) * kmPerDegLat,
  };
}

/**
 * Where P lies relative to the segment S→E: t (0 at S, 1 at E, >1 past E),
 * lateralKm (distance from the infinite line), lengthKm of the segment.
 */
export function alongSegment(S, E, P) {
  const e = toXY(S, E);
  const p = toXY(S, P);
  const len2 = e.x * e.x + e.y * e.y;
  const lengthKm = Math.sqrt(len2);
  if (lengthKm < 0.05) {
    return { t: 0, lateralKm: Math.hypot(p.x, p.y), lengthKm };
  }
  const t = (p.x * e.x + p.y * e.y) / len2;
  const lateralKm = Math.abs(p.x * e.y - p.y * e.x) / lengthKm;
  return { t, lateralKm, lengthKm };
}

/**
 * Does the new order fit one ongoing trip?
 *
 * trip: { pickup, drop, start, pickedUp, restaurantId, restaurantName }
 *   start is where the rider heads from now: the pickup until they collect it,
 *   their current position after.
 * order: { pickup, drop, restaurantId }
 *
 * Returns { fit, score, pickupKm, dropKm, pickupHow, dropHow, note }. A lower
 * score is a smaller detour.
 */
export function routeFit(trip, order) {
  const out = { fit: false, score: Infinity, pickupKm: null, dropKm: null, pickupHow: 'unknown', dropHow: 'unknown', note: '' };
  if (!finite(trip.pickup) || !finite(trip.drop) || !finite(order.pickup) || !finite(order.drop)) {
    out.note = 'Location missing, cannot compare routes';
    return out;
  }
  const start = finite(trip.start) ? trip.start : trip.pickup;
  out.pickupKm = round1(haversineKm(order.pickup.lat, order.pickup.lng, trip.pickup.lat, trip.pickup.lng));
  out.dropKm = round1(haversineKm(order.drop.lat, order.drop.lng, trip.drop.lat, trip.drop.lng));

  // Pickup: the same restaurant, or near the ongoing one before it is
  // collected, or on the way from where the rider is heading from to the drop.
  let pickupCost = Infinity;
  const sameRestaurant = String(order.restaurantId || '') !== '' && String(order.restaurantId) === String(trip.restaurantId);
  const pickupLeg = alongSegment(start, trip.drop, order.pickup);
  if (sameRestaurant && !trip.pickedUp) {
    out.pickupHow = 'same_restaurant';
    pickupCost = 0;
  } else if (!trip.pickedUp && out.pickupKm <= NEAR_PICKUP_KM) {
    out.pickupHow = 'near_pickup';
    pickupCost = out.pickupKm;
  } else if (pickupLeg.t >= 0 && pickupLeg.t <= 1 && pickupLeg.lateralKm <= CORRIDOR_KM) {
    out.pickupHow = 'on_route';
    pickupCost = pickupLeg.lateralKm;
  } else {
    out.pickupHow = 'off_route';
  }

  // Drop: near the ongoing drop, on the way to it, or a little past it in the
  // same direction.
  let dropCost = Infinity;
  const dropLeg = alongSegment(trip.pickup, trip.drop, order.drop);
  const aheadLimit = dropLeg.lengthKm > 0.05 ? 1 + AHEAD_KM / dropLeg.lengthKm : 1;
  if (out.dropKm <= NEAR_DROP_KM) {
    out.dropHow = 'near_drop';
    dropCost = out.dropKm;
  } else if (dropLeg.t >= 0 && dropLeg.t <= 1 && dropLeg.lateralKm <= CORRIDOR_KM) {
    out.dropHow = 'on_route';
    dropCost = dropLeg.lateralKm;
  } else if (dropLeg.t > 1 && dropLeg.t <= aheadLimit && dropLeg.lateralKm <= CORRIDOR_KM) {
    out.dropHow = 'ahead';
    dropCost = dropLeg.lateralKm + (dropLeg.t - 1) * dropLeg.lengthKm * 0.5;
  } else {
    out.dropHow = dropLeg.t < 0 ? 'opposite' : 'off_route';
  }

  out.fit = Number.isFinite(pickupCost) && Number.isFinite(dropCost);
  out.score = out.fit ? round1(pickupCost + dropCost) : Infinity;
  out.note = describeFit(out, trip);
  return out;
}

/** One short sentence for the dispatch team. */
function describeFit(f, trip) {
  const name = trip.restaurantName ? ` (${trip.restaurantName})` : '';
  const pickup = {
    same_restaurant: `Same restaurant as ongoing order${name}`,
    near_pickup: `Restaurant ${f.pickupKm} km from ongoing pickup${name}`,
    on_route: `Restaurant on the way to ongoing drop (${f.pickupKm} km from ongoing pickup${name})`,
    off_route: `Restaurant off the route, ${f.pickupKm} km from ongoing pickup${name}`,
  }[f.pickupHow] || '';
  const drop = {
    near_drop: `drop ${f.dropKm} km from ongoing drop`,
    on_route: `drop on the way, ${f.dropKm} km before ongoing drop`,
    ahead: `drop ${f.dropKm} km past ongoing drop, same direction`,
    opposite: `drop in the opposite direction, ${f.dropKm} km from ongoing drop`,
    off_route: `drop off the route, ${f.dropKm} km from ongoing drop`,
  }[f.dropHow] || '';
  return [pickup, drop].filter(Boolean).join(' · ');
}

/** The rider's best-fitting ongoing trip for this order, or the closest miss. */
export function bestTripFit(trips, order) {
  let best = null;
  for (const trip of trips || []) {
    const f = routeFit(trip, order);
    if (!best || f.score < best.score || (best.score === Infinity && f.score === Infinity && (f.dropKm ?? 1e9) < (best.dropKm ?? 1e9))) {
      best = { ...f, trip };
    }
  }
  return best;
}

/** Same customer, ordered within the window of an ongoing trip's order. */
export function isSameCustomerFollowUp(trip, order, minutes) {
  if (!trip.userId || !order.userId || String(trip.userId) !== String(order.userId)) return false;
  const a = new Date(trip.createdAt).getTime();
  const b = new Date(order.createdAt || Date.now()).getTime();
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(b - a) <= minutes * 60 * 1000;
}

/**
 * The riders to ask, in order.
 *
 * candidates: [{ partnerId, distanceKm, roadKm? }] nearest first; riders at
 *   their order limit and riders holding another offer are already removed.
 * tripsByRider: Map(partnerId -> [trip]) of each rider's ongoing orders.
 * order: { pickup, drop, restaurantId, userId, createdAt }
 * rules: { multiOrderEnabled, vacantRadiusKm, sameCustomerMinutes }
 * askedThisRound: Set of partner ids already asked in this round.
 *
 * Returns { ranked: [{ partner, tier, reason, note }], shortage }.
 *   tier 0  same customer's follow-up, fits the holder's trip
 *   tier 1  free rider within the radius
 *   tier 2  (shortage) busy rider the order fits, best fit first
 *   tier 3  (shortage) free rider beyond the radius
 * `reason` keeps the codes the rider app already shows: same_restaurant,
 * same_route, or '' for a free rider.
 */
export function rankForDispatch(candidates, tripsByRider, order, rules = DEFAULT_RULES, askedThisRound = new Set()) {
  const r = { ...DEFAULT_RULES, ...(rules || {}) };
  const tier0 = [];
  const tier1 = [];
  const tier2 = [];
  const tier3 = [];
  const appReason = (f) => (f.pickupHow === 'same_restaurant' ? 'same_restaurant' : 'same_route');

  for (const partner of candidates) {
    const trips = tripsByRider.get(String(partner.partnerId)) || [];
    if (!trips.length) {
      const km = Number.isFinite(Number(partner.roadKm)) ? Number(partner.roadKm) : Number(partner.distanceKm) * ROAD_FACTOR;
      const entry = { partner, reason: '', note: `Free rider, ${round1(km)} km from the restaurant`, km };
      (km <= r.vacantRadiusKm ? tier1 : tier3).push(entry);
      continue;
    }
    if (!r.multiOrderEnabled) continue;
    const best = bestTripFit(trips, order);
    if (!best?.fit) continue; // far or the opposite way: never batched
    const sameCustomer = trips.some((t) => isSameCustomerFollowUp(t, order, r.sameCustomerMinutes) && routeFit(t, order).fit);
    const entry = {
      partner,
      reason: appReason(best),
      note: sameCustomer ? `Same customer's 2nd order · ${best.note}` : best.note,
      score: best.score,
    };
    (sameCustomer ? tier0 : tier2).push(entry);
  }

  tier1.sort((a, b) => a.km - b.km);
  tier2.sort((a, b) => a.score - b.score);
  tier3.sort((a, b) => a.km - b.km);

  const freeLeft = tier1.some((e) => !askedThisRound.has(String(e.partner.partnerId)));
  const shortage = !freeLeft;
  const ranked = [
    ...tier0.map((e) => ({ ...e, tier: 0 })),
    ...tier1.map((e) => ({ ...e, tier: 1 })),
    ...(shortage ? tier2.map((e) => ({ ...e, tier: 2 })) : []),
    ...(shortage ? tier3.map((e) => ({ ...e, tier: 3 })) : []),
  ];
  return {
    shortage,
    ranked: ranked.map(({ partner, tier, reason, note }) => ({ partner, tier, reason, note })),
  };
}
