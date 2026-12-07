/**
 * Tumkur (Tumakuru) launch data: six restaurants with Karnataka-style menus in
 * the existing "tumkur" zone, so the city shows real menus on the website and
 * apps from day one. They are approved and accepting orders, by the owner's
 * choice: orders placed with them must be handled or cancelled by the team.
 *
 * Follows seed-tamil-nadu.mjs and seed-west-bengal.mjs, with two differences:
 *   - the zone is NOT created here: it was drawn in the admin panel and is
 *     looked up by name;
 *   - no ratings are written: every restaurant starts unrated ("NEW") and
 *     earns its rating from real orders.
 *
 * Photos are hand-picked per dish (see the photos section), so nothing is
 * uploaded. Idempotent: re-running updates rather than duplicating
 * (restaurant on the name+phone unique pair, dishes by restaurant+name).
 *
 * To remove one later: turn it off (or delete it) from the admin panel.
 *
 *   node scripts/seed-tumkur.mjs
 */
import 'dotenv/config';
import { prisma } from '../src/config/prisma.js';
import { deriveRestaurantFields, fromRestaurantLocation } from '../src/modules/food/restaurant/restaurant.mapper.js';
import { invalidateActiveZonesCache } from '../src/modules/food/landing/controllers/zonePublic.controller.js';
import { invalidateCache } from '../src/middleware/cache.js';

const STATE = 'Karnataka';
const CITY = 'Tumakuru';

// ---- zone (drawn in the admin panel) ----------------------------------------------
const zone = await prisma.foodZone.findFirst({
    where: { name: { equals: 'tumkur', mode: 'insensitive' }, isActive: true },
});
if (!zone) throw new Error('active "tumkur" zone not found: create it in the admin panel first');
console.log(`zone: ${zone.name} (${zone.id})`);

// ---- photos ----------------------------------------------------------------------------
// Every photo was checked by eye against its dish. Name lookups on the platform
// picked up mismatched pictures (a spring roll for kabab, dal for chicken), so
// each dish names its own picture: free Unsplash photos (hotlinking allowed),
// plus a few platform seed photos. Dishes with no faithful photo get none.
const U = (id) => `https://images.unsplash.com/photo-${id}?w=800&q=80&auto=format&fit=crop`;
const S3 = 'https://minto-media.s3.ap-south-1.amazonaws.com/seed/foods';
const platform = async (name) =>
    (await prisma.foodItem.findFirst({
        where: { name: { contains: name, mode: 'insensitive' }, image: { startsWith: 'http' } },
        select: { image: true },
    }))?.image || '';
const P = {
    dosa: U('1668236543090-82eba5ee5976'),
    idli: U('1741376509166-cbd74b608f5a'),
    idliVada: U('1787024231387-edccb8c44700'),
    upma: U('1630409349197-b733a524b24e'),
    pongal: U('1630409349416-24884761a307'),
    coffee: U('1587955245893-389f2215c6eb'),
    biryani: U('1782541370275-6761522e39d1'),
    muttonBiryani: U('1633945274309-2c16c9682a8c'),
    eggBiryani: U('1681546897975-592f87121960'),
    kebab: U('1757445060056-6d6aeec73de4'),
    pulao: U('1789992252165-28c05878c442'),
    chops: U('1716551028663-eb6435eca4b4'),
    roastChicken: U('1652545296821-09a023a9fd08'),
    gheeRoast: U('1710508774177-7ac2f3492675'),
    meals: U('1625398407796-82650a8c135f'),
    paneer: U('1631452180519-c014fe946bc7'),
    curdRice: U('1633383718081-22ac93e3db65'),
    plainRice: U('1536304993881-ff6e9eefa2a6'),
    pavbhaji: U('1753357303396-704b5abe8945'),
    panipuri: U('1781243680771-1fea4521e196'),
    masalaPuri: U('1788621138170-6854f17c9e2e'),
    chaat: U('1788602563638-840d0d1d3ad2'),
    samosa: U('1601050690597-df0568f70950'),
    manchurian: U('1629115918385-b0256a232511'),
    lassi: U('1630409346699-79481a79db52'),
    chickenCurry: U('1708782344490-9026aaa5eec7'),
    muttonPulao: U('1716550781939-beb7d7247aae'),
    eggCurry: U('1764315197254-94385571df22'),
    sweetsShop: U('1758910536889-43ce7b3199fd'),
    cake: U('1606890737304-57a1ca8a5b62'),
    limeSoda: U('1621263764928-df1444c5e859'),
    puff: U('1742362010549-7e2df94614be'),
    badamMilk: U('1601436423474-51738541c1b1'),
    akkiRotti: U('1754394483922-4d3a10cc6187'),
    dal: `${S3}/dal_tadka.png`,
    roti: `${S3}/roti.png`,
    noodles: `${S3}/veg_chowmein.png`,
    friedRice: (await platform('veg fried rice')) || (await platform('fried rice')),
    jamun: await platform('gulab jamun'),
    none: '',
};
console.log(`photos: ${Object.values(P).filter(Boolean).length}/${Object.keys(P).length - 1}`);

// ---- categories --------------------------------------------------------------------
const globalCategory = async (name) =>
    prisma.foodCategory.findFirst({
        where: { restaurantId: null, name: { equals: name, mode: 'insensitive' }, isActive: true },
        select: { id: true, name: true },
    });
// A Tumkur-only home category, the way Tamil Nadu got "South Indian" and West Bengal "Bengali".
const karnataka =
    (await prisma.foodCategory.findFirst({ where: { name: 'Karnataka Specials', zoneId: zone.id, restaurantId: null } })) ??
    (await prisma.foodCategory.create({
        data: {
            name: 'Karnataka Specials', image: P.dosa, zoneId: zone.id,
            isApproved: true, approvalStatus: 'approved', isActive: true, sortOrder: 0,
        },
    }));
const C = {
    ka: karnataka,
    main: await globalCategory('Main Course'),
    breakfast: await globalCategory('Breakfast'),
    snacks: await globalCategory('Snacks'),
    dessert: await globalCategory('Dessert'),
    beverages: await globalCategory('beverages'),
    breads: await globalCategory('Breads'),
    chinese: await globalCategory('Chinese'),
};
console.log('categories:', Object.entries(C).map(([k, v]) => `${k}=${v ? v.name : 'MISSING'}`).join(', '));

// ---- restaurants --------------------------------------------------------------------
// menu rows: [name, price, foodType, category key, photo key, description, recommended?]
const RESTAURANTS = [
    {
        name: 'Kalpataru Tiffin Room', phone: '9000013001', lat: 13.3409, lng: 77.101,
        area: 'B H Road', address: 'B H Road', pincode: '572101',
        cuisines: ['South Indian', 'Breakfast', 'Beverages'], veg: true, eta: '20-25 mins', cover: 'dosa',
        open: '07:00', close: '22:00',
        menu: [
            ['Benne Masala Dosa', 90, 'Veg', 'ka', 'dosa', 'Crisp butter dosa with potato palya, coconut chutney and sambar.', true],
            ['Thatte Idli', 50, 'Veg', 'breakfast', 'idli', 'One big, soft plate idli with white butter, chutney and sambar.', true],
            ['Idli Vada (2+1)', 60, 'Veg', 'breakfast', 'idliVada', 'Two idlis and one crisp medu vada with chutney and sambar.'],
            ['Khara Bath', 50, 'Veg', 'breakfast', 'upma', 'Rava upma with vegetables, ghee and a squeeze of lime.'],
            ['Chow Chow Bath', 70, 'Veg', 'ka', 'upma', 'Khara bath and kesari bath served together, the Bengaluru way.'],
            ['Ven Pongal', 60, 'Veg', 'breakfast', 'pongal', 'Rice and moong dal with pepper, cumin, cashew and ghee.'],
            ['Kesari Bath', 45, 'Veg', 'dessert', 'none', 'Semolina sweet with ghee, saffron and cashews.'],
            ['Filter Coffee', 30, 'Veg', 'beverages', 'coffee', 'Strong decoction coffee with frothy hot milk.'],
        ],
    },
    {
        name: 'Tumkur Donne Biryani House', phone: '9000013002', lat: 13.3560, lng: 77.0980,
        area: 'Batawadi', address: 'Batawadi Main Road', pincode: '572103',
        cuisines: ['Biryani', 'North Indian', 'Kebabs'], veg: false, eta: '30-35 mins', cover: 'biryani',
        open: '11:00', close: '23:00',
        menu: [
            ['Chicken Donne Biryani', 220, 'NonVeg', 'ka', 'biryani', 'Green-masala jeerige sanna rice biryani, served in a leaf donne.', true],
            ['Mutton Donne Biryani', 320, 'NonVeg', 'ka', 'muttonBiryani', 'Slow-cooked mutton in mint-coriander masala rice.', true],
            ['Chicken Kabab (8 pcs)', 180, 'NonVeg', 'snacks', 'kebab', 'Spicy fried chicken kabab, the Karnataka street style.'],
            ['Egg Biryani', 160, 'NonVeg', 'main', 'eggBiryani', 'Biryani rice with two masala-fried eggs.'],
            ['Veg Pulao', 140, 'Veg', 'main', 'pulao', 'Mixed vegetable pulao with raita.'],
            ['Chicken Chops', 240, 'NonVeg', 'main', 'roastChicken', 'Dry chicken chops in a thick pepper-onion masala.'],
            ['Gulab Jamun (2 pcs)', 50, 'Veg', 'dessert', 'jamun', 'Soft jamuns in warm sugar syrup.'],
        ],
    },
    {
        name: 'Malnad Oota Mane', phone: '9000013003', lat: 13.3450, lng: 77.1100,
        area: 'Ashok Nagar', address: 'Ashok Nagar 2nd Cross', pincode: '572102',
        cuisines: ['South Indian', 'Thali', 'North Indian'], veg: true, eta: '25-30 mins', cover: 'meals',
        open: '11:30', close: '22:30',
        menu: [
            ['Karnataka Veg Meals', 150, 'Veg', 'ka', 'meals', 'Rice, chapati, palya, kootu, sambar, rasam, curd, pickle and a sweet.', true],
            ['Bisi Bele Bath', 100, 'Veg', 'ka', 'none', 'Spicy lentil-rice with vegetables, served with boondi and ghee.'],
            ['Ragi Mudde with Saaru', 110, 'Veg', 'ka', 'none', 'Finger-millet balls with a tangy bassaru.'],
            ['Akki Rotti', 80, 'Veg', 'breads', 'akkiRotti', 'Rice-flour rotti with onion, dill and green chilli, with chutney.'],
            ['Paneer Butter Masala', 190, 'Veg', 'main', 'paneer', 'Paneer in a rich, mildly spiced tomato-butter gravy.', true],
            ['Dal Fry', 120, 'Veg', 'main', 'dal', 'Yellow dal tempered with garlic, cumin and red chilli.'],
            ['Curd Rice', 80, 'Veg', 'main', 'curdRice', 'Cool curd rice with mustard tempering and pomegranate.'],
            ['Butter Roti', 25, 'Veg', 'breads', 'roti', 'Whole-wheat roti brushed with butter.'],
        ],
    },
    {
        name: 'Namma Chaat Corner', phone: '9000013004', lat: 13.3290, lng: 77.1260,
        area: 'SIT Extension', address: 'SIT Main Road', pincode: '572103',
        cuisines: ['Street Food', 'Snacks', 'Chinese'], veg: true, eta: '15-20 mins', cover: 'masalaPuri',
        open: '15:00', close: '23:00',
        menu: [
            ['Masala Puri', 60, 'Veg', 'snacks', 'masalaPuri', 'Crushed puris under hot green-pea masala, onion, sev and chutneys.', true],
            ['Pani Puri (6 pcs)', 40, 'Veg', 'snacks', 'panipuri', 'Crisp puris with spicy mint water and sweet chutney.'],
            ['Pav Bhaji', 90, 'Veg', 'snacks', 'pavbhaji', 'Buttery mashed-vegetable bhaji with two toasted pavs.', true],
            ['Samosa Chaat', 60, 'Veg', 'snacks', 'chaat', 'Samosa topped with chole, curd, chutneys and sev.'],
            ['Gobi Manchurian', 110, 'Veg', 'chinese', 'manchurian', 'Crisp cauliflower tossed in a garlicky Indo-Chinese sauce.'],
            ['Veg Fried Rice', 120, 'Veg', 'chinese', 'friedRice', 'Wok-tossed rice with vegetables and spring onion.'],
            ['Veg Hakka Noodles', 120, 'Veg', 'chinese', 'noodles', 'Noodles stir-fried with crunchy vegetables and soy.'],
            ['Masala Lassi', 50, 'Veg', 'beverages', 'lassi', 'Spiced chilled buttermilk-style lassi.'],
        ],
    },
    {
        name: 'Gubbi Gate Military Hotel', phone: '9000013005', lat: 13.3470, lng: 77.0950,
        area: 'Gubbi Gate', address: 'Gubbi Gate Circle', pincode: '572102',
        cuisines: ['South Indian', 'Biryani'], veg: false, eta: '30-35 mins', cover: 'chickenCurry',
        open: '12:00', close: '23:00',
        menu: [
            ['Nati Koli Saaru with Mudde', 260, 'NonVeg', 'ka', 'chickenCurry', 'Country-chicken curry with two ragi mudde.', true],
            ['Mutton Pulao', 280, 'NonVeg', 'main', 'muttonPulao', 'Mutton cooked with rice in a light, aromatic masala.', true],
            ['Chicken Ghee Roast', 260, 'NonVeg', 'main', 'gheeRoast', 'Chicken in a tangy, fiery ghee-roasted masala.'],
            ['Pepper Chicken Dry', 230, 'NonVeg', 'main', 'chops', 'Chicken tossed with crushed black pepper and curry leaves.'],
            ['Egg Curry', 130, 'NonVeg', 'main', 'eggCurry', 'Boiled eggs in an onion-tomato coconut gravy.'],
            ['Chapati (2 pcs)', 40, 'Veg', 'breads', 'roti', 'Soft layered chapatis.'],
            ['Plain Rice', 60, 'Veg', 'main', 'plainRice', 'Steamed sona masoori rice.'],
        ],
    },
    {
        name: 'Siri Sweets & Bakes', phone: '9000013006', lat: 13.3500, lng: 77.1150,
        area: 'Siddaganga Extension', address: 'Siddaganga Extension Main Road', pincode: '572102',
        cuisines: ['Desserts', 'Bakery', 'Snacks'], veg: true, eta: '20-25 mins', cover: 'sweetsShop',
        open: '09:00', close: '22:00',
        menu: [
            ['Mysore Pak (250 g)', 160, 'Veg', 'ka', 'none', 'Melt-in-the-mouth gram flour and ghee sweet.'],
            ['Dharwad Peda (250 g)', 150, 'Veg', 'dessert', 'none', 'Caramelised milk peda from North Karnataka.'],
            ['Gulab Jamun (4 pcs)', 90, 'Veg', 'dessert', 'jamun', 'Soft khoya jamuns in rose-cardamom syrup.', true],
            ['Veg Puff', 30, 'Veg', 'snacks', 'puff', 'Flaky bakery puff with spiced vegetable filling.'],
            ['Samosa (2 pcs)', 40, 'Veg', 'snacks', 'samosa', 'Potato-pea samosas with green chutney.'],
            ['Black Forest Pastry', 70, 'Veg', 'dessert', 'cake', 'Chocolate sponge, cream and cherries.', true],
            ['Badam Milk', 50, 'Veg', 'beverages', 'badamMilk', 'Chilled almond milk with saffron.'],
            ['Fresh Lime Soda', 40, 'Veg', 'beverages', 'limeSoda', 'Sweet or salted lime soda.'],
        ],
    },
];

let items = 0;
for (const r of RESTAURANTS) {
    const derived = deriveRestaurantFields({ restaurantName: r.name, ownerPhone: r.phone, estimatedDeliveryTime: r.eta });
    const location = fromRestaurantLocation({
        latitude: r.lat,
        longitude: r.lng,
        formattedAddress: `${r.address}, ${r.area}, ${CITY}, ${STATE} ${r.pincode}`,
        addressLine1: r.address,
        area: r.area,
        city: CITY,
        state: STATE,
        pincode: r.pincode,
    });
    const cover = P[r.cover];
    const data = {
        restaurantName: r.name,
        ownerName: `${r.name} Owner`,
        ownerEmail: `owner.${r.phone}@mintofood.com`,
        ownerPhone: r.phone,
        primaryContactNumber: r.phone,
        ...derived,
        ...location,
        zoneId: zone.id,
        deliveryRadiusKm: 10,
        cuisines: r.cuisines,
        openingTime: r.open,
        closingTime: r.close,
        openDays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
        pureVegRestaurant: r.veg,
        isAcceptingOrders: true,
        estimatedDeliveryTime: r.eta,
        featuredDish: r.menu[0][0],
        featuredPrice: r.menu[0][1],
        // Cover = the signature dish (Siri: its sweets counter), so each card
        // looks like its own kitchen.
        profileImage: cover,
        coverImages: [cover],
        status: 'approved',
        approvedAt: new Date(),
    };
    const restaurant = await prisma.foodRestaurant.upsert({
        where: {
            restaurantNameNormalized_ownerPhoneLast10: {
                restaurantNameNormalized: derived.restaurantNameNormalized,
                ownerPhoneLast10: derived.ownerPhoneLast10,
            },
        },
        create: data,
        update: data,
    });

    for (const [dish, price, foodType, cat, img, description, recommended] of r.menu) {
        const category = C[cat];
        const image = P[img] || '';
        const payload = {
            restaurantId: restaurant.id,
            name: dish,
            description,
            price,
            foodType,
            categoryId: category?.id || null,
            categoryName: category?.name || '',
            image,
            images: image ? [image] : [],
            isAvailable: true,
            isRecommended: Boolean(recommended),
            approvalStatus: 'approved',
        };
        const existing = await prisma.foodItem.findFirst({ where: { restaurantId: restaurant.id, name: dish } });
        if (existing) await prisma.foodItem.update({ where: { id: existing.id }, data: payload });
        else await prisma.foodItem.create({ data: payload });
        items += 1;
    }

    const [inside] = await prisma.$queryRaw`
        SELECT ST_Contains(z.boundary::geometry, ST_SetSRID(ST_MakePoint(${r.lng}, ${r.lat}), 4326)) AS inside
        FROM food_zones z WHERE z.id = ${zone.id}`;
    console.log(`  ${r.name.padEnd(30)} id=${restaurant.id} inZone=${inside?.inside} dishes=${r.menu.length}`);
    if (!inside?.inside) throw new Error(`${r.name} is outside the tumkur zone`);
}
console.log(`restaurants=${RESTAURANTS.length} dishes=${items}`);

await invalidateActiveZonesCache().catch(() => {});
await invalidateCache('restaurants:*').catch(() => {});
await invalidateCache('restaurant_detail:*').catch(() => {});
await invalidateCache('categories*').catch(() => {});
await prisma.$disconnect();
process.exit(0);
