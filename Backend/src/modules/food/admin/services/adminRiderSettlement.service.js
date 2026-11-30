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
        });
    }
    return out;
}

/** What happened in the selected week, for the activity columns. */
async function weekActivity(start, end) {
    const inWeek = { gte: start, lte: end };
    const [delivered, cancelled, cash, bonuses, deposits, settlements, withdrawals] = await Promise.all([
        prisma.foodOrder.groupBy({
            by: ['dispatchDeliveryPartnerId'],
            where: { dispatchDeliveryPartnerId: { not: null }, orderStatus: 'delivered', createdAt: inWeek },
            _sum: { riderEarning: true },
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
            act.set(id, { deliveries: 0, earned: 0, cancelPay: 0, bonus: 0, cashCollected: 0, cashDeposited: 0, paid: 0 });
        }
        return act.get(id);
    };
    for (const g of delivered) {
        const a = at(g.dispatchDeliveryPartnerId);
        a.deliveries = g._count._all;
        a.earned = money(g._sum.riderEarning);
    }
    for (const g of cancelled) at(g.dispatchDeliveryPartnerId).cancelPay = money(g._sum.riderCancelPay);
    for (const g of cash) at(g.dispatchDeliveryPartnerId).cashCollected = money(g._sum.total);
    for (const g of bonuses) at(g.deliveryPartnerId).bonus = money(g._sum.amount);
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
    const empty = { deliveries: 0, earned: 0, cancelPay: 0, bonus: 0, cashCollected: 0, cashDeposited: 0, paid: 0 };

    const rows = ids
        .map((id) => {
            const a = activity.get(id) || empty;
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
                bonus: a.bonus,
                cashCollected: a.cashCollected,
                cashDeposited: a.cashDeposited,
                paidThisWeek: money(a.paid),
                // Now
                owedToRider: acc.owedToRider,
                pendingWithdrawals: acc.pendingWithdrawals,
                cashInHand: acc.cashHeld,
                payable: acc.net,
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
            || r.paidThisWeek || r.owedToRider || r.cashInHand)
        .sort((x, y) => Math.abs(y.payable) - Math.abs(x.payable));

    const sum = (key) => money(rows.reduce((s, r) => s + num(r[key]), 0));
    return {
        period: { from: start, to: end },
        rows,
        totals: {
            entities: rows.length,
            deliveries: rows.reduce((s, r) => s + r.deliveries, 0),
            weekEarnings: sum('weekEarnings'),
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
