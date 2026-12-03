// Multi-order rule scenarios, run end to end through tryAutoAssign against a
// scratch COPY of live data:  node scripts/dryrun-multiorder-scenarios.mjs
// Safety: refuses to run unless the database is minto_dryrun and the job queue
// is off; every outgoing web call (FCM push, Google Maps) is blocked.
globalThis.fetch = async (url) => { throw new Error(`blocked in dry run: ${String(url).slice(0, 40)}`); };

const base = process.cwd();
const { prisma } = await import(base + '/src/config/prisma.js');
const { config } = await import(base + '/src/config/env.js');
const db = (await prisma.$queryRawUnsafe('select current_database() as d'))[0].d;
if (db !== 'minto_dryrun' || config.redisEnabled) { console.log('REFUSING: db', db, 'redis', config.redisEnabled); process.exit(1); }
const dispatch = await import(base + '/src/modules/food/orders/services/order-dispatch.service.js');
const manual = await import(base + '/src/modules/food/orders/services/manualDispatch.service.js');
const { logger } = await import(base + '/src/utils/logger.js');
logger.info = () => {}; logger.warn = () => {}; logger.error = () => {};

const [rest] = await prisma.$queryRaw`
  SELECT r.id, r.latitude, r.longitude, r."zoneId", COUNT(o.id)::int AS n
  FROM food_restaurants r JOIN food_orders o ON o."restaurantId" = r.id
  WHERE r.latitude IS NOT NULL AND r.longitude IS NOT NULL AND r."zoneId" IS NOT NULL
  GROUP BY r.id ORDER BY n DESC LIMIT 1`;
const A = { lat: Number(rest.latitude), lng: Number(rest.longitude) };
const at = (eastKm, northKm) => ({
  lat: A.lat + northKm / 110.574,
  lng: A.lng + eastKm / (111.32 * Math.cos((A.lat * Math.PI) / 180)),
});
const riders = await prisma.foodDeliveryPartner.findMany({ where: { status: 'approved' }, take: 3, orderBy: { createdAt: 'asc' }, select: { id: true, name: true } });
const [HOLDER, FREE, FAR] = riders.map((r) => r.id);
const nameOf = new Map(riders.map((r) => [r.id, r.name]));
const users = await prisma.foodUser.findMany({ take: 2, select: { id: true } });
await manual.setZoneDispatchMode(rest.zoneId, 'auto').catch(() => {});
await prisma.foodSettings.upsert({ where: { key: 'dispatch' }, create: { key: 'dispatch', maxActiveOrdersPerRider: 3 }, update: { maxActiveOrdersPerRider: 3, dispatchMode: 'auto' } });
// The stop switch only exists in the new code; the old code has nothing to switch.
const setSwitch = async (on) => { try { await prisma.foodSettings.update({ where: { key: 'dispatch' }, data: { multiOrderEnabled: on } }); return true; } catch { return false; } };

const place = async (id, pos, online = true) => prisma.$executeRaw`UPDATE food_delivery_partners SET
  "availabilityStatus"=${online ? 'online' : 'offline'}::"AvailabilityStatus",
  "lastLocation"=ST_MakePoint(${pos.lng}, ${pos.lat})::geography, "lastLat"=${pos.lat}, "lastLng"=${pos.lng}, "lastLocationAt"=now() WHERE id=${id}`;
const pool = await prisma.foodOrder.findMany({ where: { restaurantId: rest.id }, select: { id: true }, take: 40, orderBy: { createdAt: 'desc' } });
let next = 0;
const all = () => pool.slice(0, next).map((o) => o.id);
const reset = async () => {
  await prisma.foodDeliveryPartner.updateMany({ where: { id: { notIn: riders.map((r) => r.id) } }, data: { availabilityStatus: 'offline' } });
  await prisma.orderDispatchOffer.updateMany({ where: { orderId: { in: all() }, action: 'offered' }, data: { action: 'timeout' } });
  await prisma.foodOrder.updateMany({ where: { OR: [{ id: { in: all() } }, { dispatchDeliveryPartnerId: { in: riders.map((r) => r.id) } }], orderStatus: { notIn: ['delivered', 'cancelled_by_admin', 'cancelled_by_user', 'cancelled_by_restaurant'] } }, data: { orderStatus: 'delivered' } });
  await prisma.wallet.updateMany({ where: { entityType: 'deliveryBoy', entityId: { in: riders.map((r) => r.id) } }, data: { cashInHand: 0 } });
};
const makeOrder = async (drop, userId, { acceptedBy = null } = {}) => {
  const { id } = pool[next++];
  await prisma.orderDispatchOffer.deleteMany({ where: { orderId: id } });
  await prisma.foodOrder.update({
    where: { id },
    data: {
      orderStatus: 'preparing', paymentMethod: 'razorpay', userId, addrLat: drop.lat, addrLng: drop.lng, createdAt: new Date(),
      dispatchStatus: acceptedBy ? 'accepted' : 'unassigned', dispatchDeliveryPartnerId: acceptedBy,
      dispatchAssignedAt: acceptedBy ? new Date() : null, dispatchAcceptedAt: acceptedBy ? new Date() : null,
      dispatchingAt: null, awaitingManualAt: null,
    },
  });
  return id;
};
const offeredTo = async (id) => (await prisma.foodOrder.findUnique({ where: { id }, select: { dispatchDeliveryPartnerId: true } })).dispatchDeliveryPartnerId;
const results = [];
const expect = (name, got, want) => results.push({ name, got: got ? nameOf.get(got) || got : 'nobody', want: want ? nameOf.get(want) : 'nobody', ok: got === want });

// Holder carries an order from this restaurant to a customer 5 km east.
const scenario = async (name, { freeOnline, multiOn = true, newDrop, sameCustomer = false }, want) => {
  await reset();
  if (!(await setSwitch(multiOn)) && !multiOn) { results.push({ name, got: 'n/a', want: 'n/a', ok: false, skipped: true }); return; }
  await place(HOLDER, at(0.1, 0));
  await place(FREE, at(0.8, 0.5), freeOnline);
  await place(FAR, at(0, -9));
  await makeOrder(at(5, 0), users[0].id, { acceptedBy: HOLDER });
  const id = await makeOrder(newDrop, sameCustomer ? users[0].id : users[1].id);
  await dispatch.tryAutoAssign(id);
  expect(name, await offeredTo(id), want);
};

await scenario('1  free rider 1 km away gets it, not the same-restaurant holder', { freeOnline: true, newDrop: at(5.3, 0.4) }, FREE);
await scenario('2  rider shortage: same restaurant, drop near holder\'s drop -> holder', { freeOnline: false, newDrop: at(5.3, 0.4) }, HOLDER);
await scenario('2b rider shortage: drop on the way -> holder', { freeOnline: false, newDrop: at(2.5, 0.5) }, HOLDER);
await scenario('2c rider shortage: drop 2 km past holder\'s drop, same way -> holder', { freeOnline: false, newDrop: at(7, 0.3) }, HOLDER);
await scenario('4  rider shortage: drop opposite direction -> not holder (far free rider)', { freeOnline: false, newDrop: at(-4, 0) }, FAR);
await scenario('3  same customer again, free rider nearby -> holder', { freeOnline: true, newDrop: at(5, 0.1), sameCustomer: true }, HOLDER);
await scenario('5  switch OFF, rider shortage -> not holder', { freeOnline: false, multiOn: false, newDrop: at(5.3, 0.4) }, FAR);
await scenario('5b switch OFF, same customer -> free rider', { freeOnline: true, multiOn: false, newDrop: at(5, 0.1), sameCustomer: true }, FREE);

await setSwitch(true);
console.log(`\nDB ${db} | holder ${nameOf.get(HOLDER)}, free ${nameOf.get(FREE)}, far ${nameOf.get(FAR)} (9 km)`);
for (const r of results) console.log(r.skipped ? `SKIP  ${r.name.padEnd(66)} -> no stop switch in this version` : `${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(66)} -> ${r.got}${r.ok ? '' : ` (wanted ${r.want})`}`);
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} as expected`);
process.exit(0);
