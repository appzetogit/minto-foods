import test from 'node:test';
import assert from 'node:assert/strict';

import { planRiderSettlement } from './adminRiderSettlement.service.js';

/**
 * Settling a rider on the balance sheet. The cases are the ones the dry run
 * on a copy of live data (30 Nov 2026) got wrong before this was rebuilt.
 */

test('a rider holding more cash than they earned hands in the difference', () => {
    // tanu: owed 100 in earnings, holding 412.50 of COD cash.
    const plan = planRiderSettlement({ owedToRider: 100, cashHeld: 412.5 }, 312.5);
    assert.equal(plan.before.net, -312.5);
    assert.equal(plan.offset, 100); // earnings kept out of the cash
    assert.equal(plan.payRider, 0); // nothing is sent to her
    assert.equal(plan.collect, 312.5);
    assert.deepEqual(plan.after, { owedToRider: 0, cashHeld: 0, net: 0 });
});

test('a rider owed more than the cash they hold is paid the difference', () => {
    const plan = planRiderSettlement({ owedToRider: 600, cashHeld: 200 }, 400);
    assert.equal(plan.offset, 200);
    assert.equal(plan.payRider, 400);
    assert.equal(plan.collect, 0);
    assert.deepEqual(plan.after, { owedToRider: 0, cashHeld: 0, net: 0 });
});

test('a part payment leaves the rest outstanding, in the right direction', () => {
    const plan = planRiderSettlement({ owedToRider: 215, cashHeld: 1169 }, 500);
    assert.equal(plan.offset, 215);
    assert.equal(plan.collect, 500);
    assert.deepEqual(plan.after, { owedToRider: 0, cashHeld: 454, net: -454 });
});

test('a rider with no cash is simply paid', () => {
    const plan = planRiderSettlement({ owedToRider: 250, cashHeld: 0 }, 250);
    assert.equal(plan.offset, 0);
    assert.equal(plan.payRider, 250);
    assert.equal(plan.after.net, 0);
});

test('an exact match settles by the offset alone, with no money moving', () => {
    const plan = planRiderSettlement({ owedToRider: 300, cashHeld: 300 }, 0);
    assert.equal(plan.offset, 300);
    assert.equal(plan.payRider + plan.collect, 0);
    assert.equal(plan.after.net, 0);
});

test('more than the balance is refused, both ways', () => {
    assert.throws(() => planRiderSettlement({ owedToRider: 600, cashHeld: 200 }, 401), /owes this rider ₹400/);
    assert.throws(() => planRiderSettlement({ owedToRider: 100, cashHeld: 412.5 }, 313), /owes ₹312.5/);
});

test('nothing to do is refused rather than recording an empty payout', () => {
    assert.throws(() => planRiderSettlement({ owedToRider: 0, cashHeld: 0 }, 0), /Enter the amount/);
    assert.throws(() => planRiderSettlement({ owedToRider: 0, cashHeld: 0 }, 50), /settled/);
});

test('a negative amount is refused', () => {
    assert.throws(() => planRiderSettlement({ owedToRider: 100, cashHeld: 0 }, -5), /zero or more/);
});

test('an overpaid rider hands in only the cash they hold; the rest comes off future earnings', () => {
    // arham momin: paid ₹1,400 more than earned, holding ₹4,417.40 cash.
    const account = { owedToRider: -1400, cashHeld: 4417.4 };
    assert.throws(() => planRiderSettlement(account, 5817.4), /holding ₹4417.4 in cash.*₹1400 is an overpayment/);
    const plan = planRiderSettlement(account, 4417.4);
    assert.equal(plan.offset, 0);
    assert.equal(plan.collect, 4417.4);
    assert.deepEqual(plan.after, { owedToRider: -1400, cashHeld: 0, net: -1400 });
});
