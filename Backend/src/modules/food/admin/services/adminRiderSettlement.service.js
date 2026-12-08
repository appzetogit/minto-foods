import { prisma } from '../../../../config/prisma.js';
import { isId } from '../../../../utils/helpers.js';
import { ValidationError } from '../../../../core/auth/errors.js';
import { riderBalances } from '../../delivery/services/riderBalance.service.js';

/**
 * The rider side of the balance sheet: one running account per rider, the
 * same one the rider app shows, and settling it.
 *
 * It used to be worked out per week from the order transactions' "rider
 * settled" flags, while the rider app kept a running account. Paying a rider
 * flipped the flags, which also made the COD cash they were holding disappear
 * from the sheet (the app still showed it); "Settle" on a rider who owed cash
 * recorded a payment TO the rider; bonuses were never marked paid, so a paid
 * bonus came back as payable; and the double-pay guard read the app's account,
 * so a rider the sheet said was owed money could not be paid at all. After any
 * payout the two disagreed, and riders showed negative.
 *
 * Now every figure comes from the rider's account:
 *   owedToRider  earned + cancel pay + bonuses + adjustments
 *                - paid (withdrawals approved, balance-sheet payouts)
 *                - withdrawal requests still waiting
 *   cashHeld     COD cash collected on delivered orders - cash deposited
 *                (the rider app's "cash in hand")
 *   net          owedToRider - cashHeld
 *                > 0: the platform pays the rider; < 0: the rider hands cash in
 *
 * The selected week only decides which activity columns are shown; the
 * balance is always the account as it stands now, so a payout made on Monday
 * for last week takes the rider to zero instead of leaving last week owing.
 */

const num = (value) => Number(value ?? 0) || 0;
const money = (value) => Math.round(num(value) * 100) / 100;

/**
 * Cash each rider is holding, exactly as the rider app works it out
 * (deliveryFinance.service.js): COD totals on delivered orders, less completed
 * deposits, or the admin's manual figure on the wallet when that is higher.
 */
export async function riderCashHeld(riderIds, client = prisma) {
    const ids = [...new Set((riderIds || []).map(String).filter(Boolean))];
    const out = new Map(ids.map((id) => [id, { collected: 0, deposited: 0, manual: 0, cashHeld: 0 }]));
    if (!ids.length) return out;

    const [collected, deposited, wallets] = await Promise.all([
        client.foodOrder.groupBy({
            by: ['dispatchDeliveryPartnerId'],
            where: { dispatchDeliveryPartnerId: { in: ids }, orderStatus: 'delivered', paymentMethod: 'cash' },
            _sum: { total: true },
        }),
        client.foodDeliveryCashDeposit.groupBy({
            by: ['deliveryPartnerId'],
            where: { deliveryPartnerId: { in: ids }, status: 'Completed' },
            _sum: { amount: true },
        }),
        client.wallet.findMany({
            where: { entityType: 'deliveryBoy', entityId: { in: ids } },
            select: { entityId: true, cashInHand: true },
        }),
    ]);

    for (const g of collected) {
        const row = out.get(g.dispatchDeliveryPartnerId);
        if (row) row.collected = money(g._sum.total);
    }
    for (const g of deposited) {
        const row = out.get(g.deliveryPartnerId);
        if (row) row.deposited = money(g._sum.amount);
    }
    for (const w of wallets) {
        const row = out.get(w.entityId);
        if (row) row.manual = money(w.cashInHand);
    }
    for (const row of out.values()) {
        row.cashHeld = money(Math.max(0, row.collected - row.deposited, row.manual));
    }
    return out;
}

/** Each rider's account now: owed, cash held, net. */
export async function riderAccounts(riderIds, client = prisma) {
    const [balances, cash] = await Promise.all([
        riderBalances(riderIds, client),
        riderCashHeld(riderIds, client),
    ]);
    const out = new Map();
    for (const [id, b] of balances) {
        const c = cash.get(id) || { cashHeld: 0 };
        // Not floored at zero: a rider paid more than they earned is a real
        // (if rare) state and the sheet should show it.
        const owedToRider = money(b.totalEarned - b.paidOut - b.pending);
        out.set(id, {
            totalEarned: b.totalEarned,
            paidOut: b.paidOut,
            pendingWithdrawals: b.pending,
            owedToRider,
            cashHeld: c.cashHeld,
            net: money(owedToRider - c.cashHeld),
            // Everything the rider has ever earned, part by part. These add
            // up to totalEarned, which is what the payable is worked out from.
            lifetime: {
                deliveries: b.deliveries,
                tripPay: b.tripPay,
                tips: b.tips,
                cancelPay: b.cancelPay,
                incentives: b.incentives,
                bonus: b.otherBonus,
                adjustments: b.adjustments,
                totalEarned: b.totalEarned,
                withdrawn: b.withdrawn,
                settled: b.settled,
                cashCollected: c.collected,
                cashDeposited: c.deposited,
            },
        });
    }
    return out;
}

/** Earning add-ons, as their approval writes them (adminEarningAddon.service). */
const INCENTIVE_WHERE = {
    OR: [{ transactionId: { startsWith: 'ADDON-' } }, { reference: { startsWith: 'Earning Addon' } }],
};

const EMPTY_ACTIVITY = Object.freeze({
    deliveries: 0, earned: 0, tripPay: 0, tips: 0, cancelPay: 0, bonus: 0, incentives: 0, adjustments: 0,
    pendingIncentives: 0, pendingIncentiveCount: 0, cashCollected: 0, cashDeposited: 0, paid: 0,
});

/** What happened in the selected week, for the activity columns. */
async function weekActivity(start, end) {
    const inWeek = { gte: start, lte: end };
    const [delivered, cancelled, cash, bonuses, incentives, adjustments, pendingIncentives, deposits, settlements, withdrawals] = await Promise.all([
        prisma.foodOrder.groupBy({
            by: ['dispatchDeliveryPartnerId'],
            where: { dispatchDeliveryPartnerId: { not: null }, orderStatus: 'delivered', createdAt: inWeek },
            _sum: { riderEarning: true, tipAmount: true },
            _count: { _all: true },
        }),
        prisma.foodOrder.groupBy({
            by: ['dispatchDeliveryPartnerId'],
            where: { dispatchDeliveryPartnerId: { not: null }, riderCancelPay: { gt: 0 }, createdAt: inWeek },
            _sum: { riderCancelPay: true },
        }),
        prisma.foodOrder.groupBy({
            by: ['dispatchDeliveryPartnerId'],
            where: { dispatchDeliveryPartnerId: { not: null }, orderStatus: 'delivered', paymentMethod: 'cash', createdAt: inWeek },
            _sum: { total: true },
        }),
        prisma.deliveryBonusTransaction.groupBy({
            by: ['deliveryPartnerId'],
            where: { createdAt: inWeek },
            _sum: { amount: true },
        }),
        prisma.deliveryBonusTransaction.groupBy({
            by: ['deliveryPartnerId'],
            where: { createdAt: inWeek, ...INCENTIVE_WHERE },
            _sum: { amount: true },
        }),
        // Manual admin changes, the same rows riderBalances counts.
        prisma.transaction.groupBy({
            by: ['entityId', 'type'],
            where: {
                entityType: 'deliveryBoy', category: 'adjustment', idempotencyKey: null,
                status: 'completed', createdAt: inWeek,
            },
            _sum: { amount: true },
        }),
        // Targets met but not approved yet: not owed until an admin credits
        // them, so not in the payable -- but the admin must see them before
        // paying, or the rider is paid short and asks why.
        prisma.foodEarningAddonHistory.groupBy({
            by: ['deliveryPartnerId'],
            where: { status: 'pending' },
            _sum: { earningAmount: true },
            _count: { _all: true },
        }),
        prisma.foodDeliveryCashDeposit.groupBy({
            by: ['deliveryPartnerId'],
            where: { status: 'Completed', createdAt: inWeek },
            _sum: { amount: true },
        }),
        prisma.settlement.groupBy({
            by: ['entityId'],
            where: { entityType: 'deliveryBoy', status: 'processed', processedAt: inWeek },
            _sum: { amount: true },
        }),
        prisma.foodDeliveryWithdrawal.groupBy({
            by: ['deliveryPartnerId'],
            where: { status: 'approved', OR: [{ processedAt: inWeek }, { processedAt: null, updatedAt: inWeek }] },
            _sum: { amount: true },
        }),
    ]);

    const act = new Map();
    const at = (id) => {
        if (!act.has(id)) {
            act.set(id, { ...EMPTY_ACTIVITY });
        }
        return act.get(id);
    };
    for (const g of delivered) {
        const a = at(g.dispatchDeliveryPartnerId);
        a.deliveries = g._count._all;
        a.earned = money(g._sum.riderEarning);
        a.tips = money(Math.min(num(g._sum.tipAmount), a.earned));
        a.tripPay = money(a.earned - a.tips);
    }
    for (const g of cancelled) at(g.dispatchDeliveryPartnerId).cancelPay = money(g._sum.riderCancelPay);
    for (const g of cash) at(g.dispatchDeliveryPartnerId).cashCollected = money(g._sum.total);
    for (const g of bonuses) at(g.deliveryPartnerId).bonus = money(g._sum.amount);
    for (const g of incentives) at(g.deliveryPartnerId).incentives = money(g._sum.amount);
    for (const g of adjustments) {
        const a = at(g.entityId);
        a.adjustments = money(a.adjustments + (g.type === 'credit' ? 1 : -1) * num(g._sum.amount));
    }
    for (const g of pendingIncentives) {
        const a = at(g.deliveryPartnerId);
        a.pendingIncentives = money(g._sum.earningAmount);
        a.pendingIncentiveCount = g._count._all;
    }
    for (const g of deposits) at(g.deliveryPartnerId).cashDeposited = money(g._sum.amount);
    for (const g of settlements) at(g.entityId).paid += money(g._sum.amount);
    for (const g of withdrawals) at(g.deliveryPartnerId).paid += money(g._sum.amount);
    return act;
}

/**
 * Every rider with activity in the week or anything outstanding now.
 * `period` is { start, end } already parsed by the caller.
 */
export async function getRiderSheet({ start, end }) {
    const activity = await weekActivity(start, end);

    // Riders with something outstanding, even if quiet this week: an unpaid
    // balance or cash still held does not go away because a week ended.
    const others = await prisma.foodDeliveryPartner.findMany({
        where: { id: { notIn: [...activity.keys()] } },
        select: { id: true },
    });
    const ids = [...activity.keys(), ...others.map((p) => p.id)];
    const [accounts, partners] = await Promise.all([
        riderAccounts(ids),
        prisma.foodDeliveryPartner.findMany({
            where: { id: { in: ids } },
            select: {
                id: true, name: true, phone: true,
                bankAccountNumber: true, bankIfscCode: true, bankName: true,
                bankAccountHolderName: true, upiId: true,
            },
        }),
    ]);
    const partnerById = new Map(partners.map((p) => [p.id, p]));

    const rows = ids
        .map((id) => {
            const a = activity.get(id) || EMPTY_ACTIVITY;
            const otherBonus = money(a.bonus - a.incentives);
            const acc = accounts.get(id);
            const p = partnerById.get(id);
            if (!acc || !p) return null;
            return {
                entityType: 'rider',
                entityId: id,
                name: p.name || 'Unknown rider',
                contact: p.phone || '',
                // This week
                deliveries: a.deliveries,
                weekEarnings: money(a.earned + a.cancelPay),
                // The week's earnings part by part; periodTotal is all of them.
                tripPay: a.tripPay,
                tips: a.tips,
                cancelPay: a.cancelPay,
                incentives: a.incentives,
                otherBonus,
                adjustments: a.adjustments,
                periodTotal: money(a.earned + a.cancelPay + a.bonus + a.adjustments),
                pendingIncentives: a.pendingIncentives,
                pendingIncentiveCount: a.pendingIncentiveCount,
                bonus: a.bonus,
                cashCollected: a.cashCollected,
                cashDeposited: a.cashDeposited,
                paidThisWeek: money(a.paid),
                // Now
                owedToRider: acc.owedToRider,
                pendingWithdrawals: acc.pendingWithdrawals,
                cashInHand: acc.cashHeld,
                payable: acc.net,
                lifetime: acc.lifetime,
                // What a settle can actually move now: pay up to the net, or
                // collect up to the cash held (an overpayment is not cash).
                settleAmount: acc.net > 0
                    ? acc.net
                    : money(Math.min(-acc.net, acc.cashHeld - Math.max(0, Math.min(acc.owedToRider, acc.cashHeld)))),
                overpaid: acc.owedToRider < 0 ? money(-acc.owedToRider) : 0,
                hasBankDetails: Boolean((p.bankAccountNumber && p.bankIfscCode) || p.upiId),
                bank: {
                    accountHolderName: p.bankAccountHolderName || '',
                    accountNumber: p.bankAccountNumber || '',
                    ifscCode: p.bankIfscCode || '',
                    bankName: p.bankName || '',
                    upiId: p.upiId || '',
                },
            };
        })
        .filter(Boolean)
        .filter((r) => r.deliveries || r.weekEarnings || r.bonus || r.cashCollected || r.cashDeposited
            || r.paidThisWeek || r.owedToRider || r.cashInHand || r.adjustments || r.pendingIncentives)
        .sort((x, y) => Math.abs(y.payable) - Math.abs(x.payable));

    const sum = (key) => money(rows.reduce((s, r) => s + num(r[key]), 0));
    return {
        period: { from: start, to: end },
        rows,
        totals: {
            entities: rows.length,
            deliveries: rows.reduce((s, r) => s + r.deliveries, 0),
            weekEarnings: sum('weekEarnings'),
            tripPay: sum('tripPay'),
            tips: sum('tips'),
            cancelPay: sum('cancelPay'),
            incentives: sum('incentives'),
            otherBonus: sum('otherBonus'),
            adjustments: sum('adjustments'),
            periodTotal: sum('periodTotal'),
            pendingIncentives: sum('pendingIncentives'),
            pendingIncentiveCount: rows.reduce((s, r) => s + r.pendingIncentiveCount, 0),
            pendingWithdrawals: sum('pendingWithdrawals'),
            bonus: sum('bonus'),
            cashCollected: sum('cashCollected'),
            paidThisWeek: sum('paidThisWeek'),
            owedToRider: sum('owedToRider'),
            cashInHand: sum('cashInHand'),
            // What the platform has to pay out, and what riders have to hand in.
            toPay: money(rows.reduce((s, r) => s + Math.max(0, r.payable), 0)),
            toCollect: money(rows.reduce((s, r) => s + Math.max(0, -r.payable), 0)),
            payable: sum('payable'),
        },
    };
}

/**
 * The plan for settling one rider: what will be recorded and the account
 * after. Pure, so it can be shown before anything is written and tested
 * without a database.
 *
 *   offset    the part of what the rider is owed that is simply kept out of
 *             the cash they hold: recorded as paid to them AND as cash handed
 *             in, so both sides of the account drop by the same amount
 *   payRider  money the platform actually sends (net > 0)
 *   collect   cash the rider actually hands in (net < 0)
 */
export function planRiderSettlement(account, amount) {
    const owed = money(account.owedToRider);
    const cash = money(account.cashHeld);
    const net = money(owed - cash);
    const moved = money(amount);

    if (!(moved >= 0)) throw new ValidationError('Amount must be zero or more');
    const offset = money(Math.max(0, Math.min(owed, cash)));

    // Cash can only be collected up to what the rider is holding. A rider paid
    // more than they earned (owed < 0) is not asked for it in cash here: the
    // excess comes off their next earnings by itself, and the sheet shows it.
    const maxCollect = money(cash - offset);

    let payRider = 0;
    let collect = 0;
    if (net > 0) {
        if (moved > net) throw new ValidationError(`The platform owes this rider ₹${net}. You cannot pay ₹${moved}.`);
        payRider = moved;
    } else if (net < 0) {
        if (moved > maxCollect) {
            throw new ValidationError(
                owed < 0
                    ? `This rider is holding ₹${maxCollect} in cash. The other ₹${money(-owed)} is an overpayment and comes off their next earnings.`
                    : `This rider owes ₹${money(-net)}. You cannot collect ₹${moved}.`,
            );
        }
        collect = moved;
    } else if (moved > 0) {
        throw new ValidationError('This rider is settled: nothing to pay or collect.');
    }
    if (!offset && !payRider && !collect) {
        throw new ValidationError('Enter the amount paid to the rider, or the cash received from them.');
    }

    const owedAfter = money(owed - offset - payRider);
    const cashAfter = money(cash - offset - collect);
    return {
        before: { owedToRider: owed, cashHeld: cash, net },
        maxCollect,
        offset,
        payRider,
        collect,
        after: { owedToRider: owedAfter, cashHeld: cashAfter, net: money(owedAfter - cashAfter) },
    };
}

/**
 * Settle a rider: pay them, take their cash, or both through the offset.
 * `dryRun` returns the plan without writing anything.
 *
 * Per-rider advisory lock, so two admins (or a double click) cannot settle the
 * same rider at once from the same balance.
 */
export async function settleRider(entityId, body = {}, period = {}) {
    if (!isId(entityId)) throw new ValidationError('Invalid rider id');
    const riderId = String(entityId);
    const amount = body.amount === undefined || body.amount === null || body.amount === '' ? 0 : Number(body.amount);
    if (!Number.isFinite(amount)) throw new ValidationError('Amount must be a number');
    const reference = String(body.reference || '').slice(0, 200);
    const adminId = isId(body.adminId) ? String(body.adminId) : null;

    if (body.dryRun === true || body.dryRun === 'true') {
        const account = (await riderAccounts([riderId])).get(riderId);
        if (!account) throw new ValidationError('Rider not found');
        return { dryRun: true, ...planRiderSettlement(account, amount) };
    }

    return prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`rider-settle:${riderId}`}))`;
        const account = (await riderAccounts([riderId], tx)).get(riderId);
        if (!account) throw new ValidationError('Rider not found');
        const plan = planRiderSettlement(account, amount);
        const now = new Date();
        const common = {
            entityType: 'deliveryBoy',
            entityId: riderId,
            status: 'processed',
            processedAt: now,
            processedBy: adminId,
            periodStart: period.start || null,
            periodEnd: period.end || null,
        };
        const records = [];

        if (plan.offset > 0) {
            records.push(await tx.settlement.create({
                data: {
                    ...common,
                    amount: plan.offset,
                    payoutRef: 'Kept from COD cash',
                    notes: 'Earnings settled against the COD cash the rider was holding',
                    metadata: { kind: 'cash_offset' },
                },
            }));
            await tx.foodDeliveryCashDeposit.create({
                data: {
                    deliveryPartnerId: riderId,
                    amount: plan.offset,
                    paymentMethod: 'cash',
                    status: 'Completed',
                    adminId,
                    adminNote: 'Balance sheet: kept against earnings owed',
                },
            });
        }
        if (plan.payRider > 0) {
            records.push(await tx.settlement.create({
                data: {
                    ...common,
                    amount: plan.payRider,
                    payoutRef: reference,
                    notes: 'Paid to rider',
                    metadata: { kind: 'paid_to_rider' },
                },
            }));
        }
        if (plan.collect > 0) {
            await tx.foodDeliveryCashDeposit.create({
                data: {
                    deliveryPartnerId: riderId,
                    amount: plan.collect,
                    paymentMethod: 'cash',
                    status: 'Completed',
                    adminId,
                    adminNote: `Balance sheet: cash received from rider${reference ? ` (${reference})` : ''}`,
                },
            });
        }

        // A manual cash figure on the wallet (set from the admin wallet page)
        // would otherwise keep showing the cash as held.
        const cashIn = money(plan.offset + plan.collect);
        if (cashIn > 0) {
            const wallet = await tx.wallet.findUnique({
                where: { entityType_entityId: { entityType: 'deliveryBoy', entityId: riderId } },
                select: { cashInHand: true },
            });
            if (num(wallet?.cashInHand) > 0) {
                await tx.wallet.update({
                    where: { entityType_entityId: { entityType: 'deliveryBoy', entityId: riderId } },
                    data: { cashInHand: money(Math.max(0, num(wallet.cashInHand) - cashIn)) },
                });
            }
        }

        const after = (await riderAccounts([riderId], tx)).get(riderId);
        return {
            ...plan,
            entityType: 'rider',
            entityId: riderId,
            amount: money(plan.payRider || plan.collect),
            settlementIds: records.map((r) => r.id),
            // Read back, not assumed: what the account actually is now.
            account: after,
        };
    });
}

/**
 * One rider's statement for the period: every order that paid them, with the
 * tip pulled out of the trip pay, then bonuses, incentives, adjustments, cash
 * and payouts -- and the account now, so the payable can be traced line by
 * line back to the money that makes it up.
 */
export async function getRiderStatement(entityId, { start, end }) {
    if (!isId(entityId)) throw new ValidationError('Invalid rider id');
    const riderId = String(entityId);
    const inPeriod = { gte: start, lte: end };
    const { buildAdminSplitDetails } = await import('../../orders/services/order.service.js');

    const [partner, orders, bonuses, pendingIncentives, adjustments, deposits, settlements, withdrawals, accounts] = await Promise.all([
        prisma.foodDeliveryPartner.findUnique({ where: { id: riderId }, select: { id: true, name: true, phone: true } }),
        prisma.foodOrder.findMany({
            where: {
                dispatchDeliveryPartnerId: riderId,
                createdAt: inPeriod,
                OR: [{ orderStatus: 'delivered' }, { riderCancelPay: { gt: 0 } }],
            },
            orderBy: { createdAt: 'desc' },
            take: 1000,
            select: {
                id: true, orderId: true, orderStatus: true, createdAt: true, deliveredAt: true, paymentMethod: true,
                subtotal: true, packagingFee: true, deliveryFee: true, deliveryFeeGst: true, platformFee: true,
                tax: true, discount: true, total: true, tipAmount: true, riderEarning: true,
                riderCancelPay: true, riderCancelPayReason: true,
                restaurant: { select: { restaurantName: true } },
            },
        }),
        prisma.deliveryBonusTransaction.findMany({
            where: { deliveryPartnerId: riderId, createdAt: inPeriod },
            orderBy: { createdAt: 'desc' },
            select: { transactionId: true, amount: true, reference: true, createdAt: true },
        }),
        prisma.foodEarningAddonHistory.findMany({
            where: { deliveryPartnerId: riderId, status: 'pending' },
            orderBy: { completedAt: 'desc' },
            select: { id: true, earningAmount: true, completedAt: true, offer: { select: { title: true } } },
        }),
        prisma.transaction.findMany({
            where: {
                entityType: 'deliveryBoy', entityId: riderId, category: 'adjustment', idempotencyKey: null,
                status: 'completed', createdAt: inPeriod,
            },
            orderBy: { createdAt: 'desc' },
            select: { type: true, amount: true, description: true, createdAt: true },
        }),
        prisma.foodDeliveryCashDeposit.findMany({
            where: { deliveryPartnerId: riderId, status: 'Completed', createdAt: inPeriod },
            orderBy: { createdAt: 'desc' },
            select: { amount: true, paymentMethod: true, adminNote: true, createdAt: true },
        }),
        prisma.settlement.findMany({
            where: { entityType: 'deliveryBoy', entityId: riderId, status: 'processed', processedAt: inPeriod },
            orderBy: { processedAt: 'desc' },
            select: { amount: true, payoutRef: true, notes: true, processedAt: true },
        }),
        prisma.foodDeliveryWithdrawal.findMany({
            where: {
                deliveryPartnerId: riderId,
                status: { in: ['approved', 'pending'] },
                createdAt: inPeriod,
            },
            orderBy: { createdAt: 'desc' },
            select: { amount: true, status: true, createdAt: true, processedAt: true },
        }),
        riderAccounts([riderId]),
    ]);
    if (!partner) throw new ValidationError('Rider not found');

    const orderLines = orders.map((o) => {
        const delivered = o.orderStatus === 'delivered';
        const earning = delivered ? money(o.riderEarning) : 0;
        const split = buildAdminSplitDetails(o);
        const tip = delivered ? money(Math.min(split.tipTotal, earning)) : 0;
        const tipAtCheckout = money(Math.min(split.tipOnOrder, tip));
        const cancelPay = delivered ? 0 : money(o.riderCancelPay);
        return {
            orderId: o.orderId,
            id: o.id,
            date: o.deliveredAt || o.createdAt,
            status: o.orderStatus,
            restaurant: o.restaurant?.restaurantName || '',
            paymentMethod: o.paymentMethod,
            tripPay: money(earning - tip),
            tipAtCheckout,
            tipAfterDelivery: money(tip - tipAtCheckout),
            tip,
            cancelPay,
            cancelPayReason: o.riderCancelPayReason || null,
            total: money(earning + cancelPay),
            // Cash the rider took from the customer on this order.
            codCollected: delivered && o.paymentMethod === 'cash' ? money(o.total) : 0,
        };
    });
    const bonusLines = bonuses.map((b) => {
        const incentive = String(b.transactionId).startsWith('ADDON-') || String(b.reference).startsWith('Earning Addon');
        return {
            type: incentive ? 'incentive' : 'bonus',
            title: String(b.reference || '').replace(/^Earning Addon:\s*/, '') || (incentive ? 'Incentive' : 'Bonus'),
            transactionId: b.transactionId,
            amount: money(b.amount),
            date: b.createdAt,
        };
    });
    const adjustmentLines = adjustments.map((t) => ({
        amount: money((t.type === 'credit' ? 1 : -1) * num(t.amount)),
        description: t.description,
        date: t.createdAt,
    }));
    const payoutLines = [
        ...settlements.map((st) => ({
            kind: st.notes === 'Paid to rider' ? 'paid' : 'kept_from_cash',
            amount: money(st.amount), reference: st.payoutRef, note: st.notes, date: st.processedAt,
        })),
        ...withdrawals.map((w) => ({
            kind: w.status === 'approved' ? 'withdrawal' : 'withdrawal_pending',
            amount: money(w.amount), reference: '', note: w.status === 'approved' ? 'Withdrawal approved' : 'Withdrawal requested',
            date: w.processedAt || w.createdAt,
        })),
    ].sort((a, b) => new Date(b.date) - new Date(a.date));

    const add = (list, key) => money(list.reduce((s, x) => s + num(x[key]), 0));
    const incentiveTotal = add(bonusLines.filter((b) => b.type === 'incentive'), 'amount');
    const bonusTotal = add(bonusLines.filter((b) => b.type === 'bonus'), 'amount');
    const summary = {
        deliveries: orderLines.filter((o) => o.status === 'delivered').length,
        tripPay: add(orderLines, 'tripPay'),
        tipAtCheckout: add(orderLines, 'tipAtCheckout'),
        tipAfterDelivery: add(orderLines, 'tipAfterDelivery'),
        tips: add(orderLines, 'tip'),
        cancelPay: add(orderLines, 'cancelPay'),
        incentives: incentiveTotal,
        bonus: bonusTotal,
        adjustments: add(adjustmentLines, 'amount'),
        codCollected: add(orderLines, 'codCollected'),
        cashDeposited: add(deposits, 'amount'),
        paid: add(payoutLines.filter((p) => p.kind !== 'withdrawal_pending'), 'amount'),
    };
    summary.totalEarned = money(summary.tripPay + summary.tips + summary.cancelPay
        + summary.incentives + summary.bonus + summary.adjustments);

    return {
        rider: partner,
        period: { from: start, to: end },
        summary,
        // The account as it stands now: what the payout is worked out from.
        account: accounts.get(riderId) || null,
        orders: orderLines,
        bonuses: bonusLines,
        pendingIncentives: pendingIncentives.map((h) => ({
            id: h.id, title: h.offer?.title || 'Incentive', amount: money(h.earningAmount), completedAt: h.completedAt,
        })),
        adjustments: adjustmentLines,
        deposits: deposits.map((d) => ({ amount: money(d.amount), method: d.paymentMethod, note: d.adminNote, date: d.createdAt })),
        payouts: payoutLines,
    };
}
