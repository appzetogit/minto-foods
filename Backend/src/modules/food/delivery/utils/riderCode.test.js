import test from 'node:test';
import assert from 'node:assert/strict';
import { riderCode } from './riderCode.js';

test('first two letters of the first name + first six digits of the number', () => {
    assert.equal(riderCode({ name: 'Arman Shah', phone: '7420895246' }), 'AR742089');
    assert.equal(riderCode({ name: 'tanu', phone: '+91 93019 88718' }), 'TA930198');
    assert.equal(riderCode({ name: 'J', phone: '9812345670' }), 'JX981234');
    assert.equal(riderCode({ name: 'Ravi', phone: '' }), null);
});
