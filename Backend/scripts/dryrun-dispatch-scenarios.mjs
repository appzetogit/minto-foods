// Dispatch accept scenarios, run against a scratch COPY of live data.
// Run from the backend folder under test:  node scenarios.mjs
// Safety: refuses to run unless the database is minto_dryrun, the job queue is
// off, and every outgoing web call (FCM push, Google Maps) is blocked.
globalThis.fetch = async (url) => { throw new Error(`blocked in dry run: ${String(url).slice(0, 40)}`); };

const base = process.cwd();
const { prisma } = await import(base + '/src/config/prisma.js');
const { config } = await import(base + '/src/config/env.js');
const db = (await prisma.$queryRawUnsafe('select current_database() as d'))[0].d;
if (db !== 'minto_dryrun' || config.redisEnabled) {
  console.log('REFUSING: db', db, 'redis', config.redisEnabled);
  process.exit(1);
}
const dispatch = await import(base + '/src/modules/food/orders/services/order-dispatch.service.js');
const delivery = await import(base + '/src/modules/food/orders/services/order-delivery.service.js');
const emergency = await import(base + '/src/modules/food/delivery/services/orderEmergencyRequest.service.js');
const manual = await import(base + '/src/modules/food/orders/services/manualDispatch.service.js');
const { logger } = await import(base + '/src/utils/logger.js');
logger.info = () => {}; logger.warn = () => {}; logger.error = () => {};

// ---- setup on the copy -------------------------------------------------------
const [rest] = await prisma.$queryRaw`
  SELECT r.id, r.latitude, r.longitude, r."zoneId", COUNT(o.id)::int AS n
  FROM food_restaurants r JOIN food_orders o ON o."restaurantId" = r.id
  WHERE r.latitude IS NOT NULL AND r.longitude IS NOT NULL AND r."zoneId" IS NOT NULL
  GROUP BY r.id ORDER BY n DESC LIMIT 1`;
const riders = await prisma.foodDeliveryPartner.findMany({ where: { status: 'approved' }, take: 3, orderBy: { createdAt: 'asc' }, select: { id: true, name: true } });
const [R1, R2, R3] = riders.map((r) => r.id);
const nameOf = new Map(riders.map((r) => [r.id, r.name]));
const who = (id) => (id ? nameOf.get(id) || id.slice(-4) : '-');
const admin = await prisma.foodAdmin.findFirst({ select: { id: true } });

await prisma.foodDeliveryPartner.updateMany({ where: { id: { notIn: riders.map((r) => r.id) } }, data: { availabilityStatus: 'offline' } });
for (const r of riders) {
  await prisma.$executeRaw`UPDATE food_delivery_partners SET "availabilityStatus"='online',
    "lastLocation"=ST_MakePoint(${Number(rest.longitude)}, ${Number(rest.latitude)})::geography,
    "lastLat"=${Number(rest.latitude)}, "lastLng"=${Number(rest.longitude)}, "lastLocationAt"=now() WHERE id=${r.id}`;
}
await prisma.foodOrder.updateMany({
  where: { dispatchDeliveryPartnerId: { in: riders.map((r) => r.id) }, orderStatus: { notIn: ['delivered', 'cancelled_by_user', 'cancelled_by_restaurant', 'cancelled_by_admin'] } },
  data: { orderStatus: 'delivered' },
});
await prisma.wallet.updateMany({ where: { entityType: 'deliveryBoy', entityId: { in: riders.map((r) => r.id) } }, data: { cashInHand: 0 } });
await manual.setZoneDispatchMode(rest.zoneId, 'auto').catch(() => {});

const pool = await prisma.foodOrder.findMany({ where: { restaurantId: rest.id }, select: { id: true }, take: 40, orderBy: { createdAt: 'desc' } });
let next = 0;
const clearRiders = () => prisma.foodOrder.updateMany({
  where: { dispatchDeliveryPartnerId: { in: riders.map((r) => r.id) }, dispatchStatus: 'accepted', orderStatus: { notIn: ['delivered', 'cancelled_by_user', 'cancelled_by_restaurant', 'cancelled_by_admin'] } },
  data: { orderStatus: 'delivered' },
});
const freshOrder = async (keepRiders = false) => {
  if (!keepRiders) {
    await clearRiders();
    // Close what earlier scenarios left open, so no rider counts as holding an offer.
    const used = pool.slice(0, next).map((o) => o.id);
    await prisma.orderDispatchOffer.updateMany({ where: { orderId: { in: used }, action: 'offered' }, data: { action: 'timeout' } });
    await prisma.foodOrder.updateMany({ where: { id: { in: used }, dispatchStatus: { not: 'accepted' } }, data: { orderStatus: 'cancelled_by_admin', dispatchStatus: 'unassigned', dispatchDeliveryPartnerId: null } });
  }
  const { id } = pool[next++];
  await prisma.orderDispatchOffer.deleteMany({ where: { orderId: id } });
  await prisma.foodOrder.update({
    where: { id },
    data: {
      orderStatus: 'preparing', paymentMethod: 'razorpay', dispatchStatus: 'unassigned',
      dispatchDeliveryPartnerId: null, dispatchAssignedAt: null, dispatchAcceptedAt: null,
      dispatchingAt: null, awaitingManualAt: null,
    },
  });
  return id;
};
const state = (id) => prisma.foodOrder.findUnique({ where: { id }, select: { orderStatus: true, dispatchStatus: true, dispatchDeliveryPartnerId: true, dispatchOffers: { orderBy: { at: 'asc' }, select: { id: true, partnerId: true, action: true, expiresAt: true } } } });
const holder = async (id) => (await state(id)).dispatchDeliveryPartnerId;
const lastOffer = async (id, pid) => [...(await state(id)).dispatchOffers].reverse().find((o) => o.partnerId === pid);
const accept = async (id, pid) => {
  try { await delivery.acceptOrderDelivery(id, pid); const s = await state(id); return s.dispatchStatus === 'accepted' && s.dispatchDeliveryPartnerId === pid ? 'ACCEPTED' : `odd: ${s.dispatchStatus}`; }
  catch (e) { return `REFUSED (${e.message})`; }
};
const results = [];
const check = (name, got, want) => {
  const ok = want === 'ACCEPTED' ? got === 'ACCEPTED' : got.startsWith('REFUSED');
  results.push({ name, got, want, ok });
};

const run = async (name, fn) => { try { await fn(); } catch (e) { results.push({ name: name + ' crashed', got: e.message, want: 'no error', ok: false }); } };

// ---- scenarios ---------------------------------------------------------------
// A. Normal accept within the window.
await run('A', async () => { const id = await freshOrder(); await dispatch.tryAutoAssign(id); const h = await holder(id);
  check('A  offer accepted in time', await accept(id, h), 'ACCEPTED'); });

// B. Accept a few seconds after the window ran out, order already offered on.
await run('B', async () => { const id = await freshOrder(); await dispatch.tryAutoAssign(id); const h1 = await holder(id); const off = await lastOffer(id, h1);
  await dispatch.processDispatchTimeout(id, h1, { offerId: off.id });
  const h2 = await holder(id);
  const got = await accept(id, h1);
  const o2 = await lastOffer(id, h2);
  check(`B  late tap (offer moved on to ${who(h2)})`, got, 'ACCEPTED');
  if (got === 'ACCEPTED') results.push({ name: `B2 ${who(h2)}'s offer closed`, got: o2?.action, want: 'withdrawn', ok: o2?.action === 'withdrawn' }); });

// C. Far too late (5 minutes after the window): refused.
await run('C', async () => { const id = await freshOrder(); await dispatch.tryAutoAssign(id); const h1 = await holder(id); const off = await lastOffer(id, h1);
  await dispatch.processDispatchTimeout(id, h1, { offerId: off.id });
  await prisma.orderDispatchOffer.updateMany({ where: { orderId: id, partnerId: h1 }, data: { expiresAt: new Date(Date.now() - 5 * 60000) } });
  check('C  tap 5 min after window', await accept(id, h1), 'REFUSED'); });

// D. A rider who declined cannot take it from the next rider.
await run('D', async () => { const id = await freshOrder(); await dispatch.tryAutoAssign(id); const h1 = await holder(id);
  await delivery.rejectOrderDelivery(id, h1);
  await new Promise((r) => setTimeout(r, 1500));
  if (!(await holder(id))) await dispatch.tryAutoAssign(id);
  const h2 = await holder(id);
  check(`D  declined rider vs open offer to ${who(h2)}`, h2 && h2 !== h1 ? await accept(id, h1) : 'REFUSED (no next rider)', 'REFUSED'); });

// E. Deassign, give it back to the same rider by hand, twice.
await run('E', async () => { const id = await freshOrder(); await dispatch.tryAutoAssign(id); const h1 = await holder(id);
  check('E0 first accept', await accept(id, h1), 'ACCEPTED');
  for (const round of [1, 2]) {
    await emergency.deassignAndResendOrderAdmin(id, admin?.id);
    try { await manual.assignRiderManually(id, h1, admin?.id, { force: true, reason: 'dry run' }); } catch (e) { results.push({ name: `E${round} assign back`, got: e.message, want: 'ok', ok: false }); continue; }
    const off = await lastOffer(id, h1);
    results.push({ name: `E${round} assignment has offer expiry`, got: off?.expiresAt ? 'yes' : 'no', want: 'yes', ok: Boolean(off?.expiresAt) });
    check(`E${round} same rider accepts after deassign #${round}`, await accept(id, h1), 'ACCEPTED');
  } });

// F. Deassigned after reaching the restaurant: the next rider can accept.
await run('F', async () => { const id = await freshOrder(); await dispatch.tryAutoAssign(id); const h1 = await holder(id);
  await accept(id, h1);
  await prisma.foodOrder.update({ where: { id }, data: { orderStatus: 'reached_pickup' } });
  await emergency.deassignAndResendOrderAdmin(id, admin?.id);
  const h2 = await holder(id);
  check(`F  next rider (${who(h2)}) after deassign at pickup`, h2 ? await accept(id, h2) : 'REFUSED (not offered)', 'ACCEPTED'); });

// I. Race: the late rider and the new rider tap Accept at the same instant.
await run('I', async () => { for (let k = 1; k <= 5; k++) {
  const id = await freshOrder(); await dispatch.tryAutoAssign(id); const h1 = await holder(id); const off = await lastOffer(id, h1);
  await dispatch.processDispatchTimeout(id, h1, { offerId: off.id });
  const h2 = await holder(id);
  const [a, b] = await Promise.all([accept(id, h1), accept(id, h2)]);
  const s = await state(id);
  const winners = [a, b].filter((x) => x === 'ACCEPTED').length;
  results.push({ name: `I${k} same-instant taps: exactly one wins`, got: `${winners} winner(s), order with ${who(s.dispatchDeliveryPartnerId)}`, want: '1', ok: winners === 1 && s.dispatchStatus === 'accepted' });
} });

// G. Manual zone: two orders to the same rider (multi-order).
await manual.setZoneDispatchMode(rest.zoneId, 'manual');
await run('G', async () => { const a = await freshOrder(); const b = await freshOrder(true);
  await dispatch.tryAutoAssign(a); await dispatch.tryAutoAssign(b);
  await manual.assignRiderManually(a, R1, admin?.id, { force: true, reason: 'dry run' });
  check('G1 manual order 1', await accept(a, R1), 'ACCEPTED');
  await manual.assignRiderManually(b, R1, admin?.id, { force: true, reason: 'dry run' });
  check('G2 manual order 2 to same busy rider', await accept(b, R1), 'ACCEPTED'); });

// H. Manual zone: rider taps just after the manual window, order back in queue.
await run('H', async () => { const id = await freshOrder(); await dispatch.tryAutoAssign(id);
  await manual.assignRiderManually(id, R2, admin?.id, { force: true, reason: 'dry run' });
  const off = await lastOffer(id, R2);
  await dispatch.processDispatchTimeout(id, R2, { offerId: off.id, manual: true });
  if (!off.expiresAt) await prisma.orderDispatchOffer.update({ where: { id: off.id }, data: {} });
  check('H  manual late tap, order back in queue', await accept(id, R2), 'ACCEPTED'); });
await manual.setZoneDispatchMode(rest.zoneId, 'auto');

console.log(`\nDB ${db} | restaurant ${rest.id.slice(-6)} | riders ${riders.map((r) => r.name).join(', ')}`);
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(48)} -> ${r.got}`);
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} as expected`);
process.exit(0);
