import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';

import { signAccessToken, accessTokenLifetime } from './token.util.js';

/**
 * A rider's Accept from the order notification sends the stored access token
 * without renewing it, so a 15-minute token failed every Accept after the app
 * sat in the background. Riders get a day; everyone else keeps 15 minutes.
 */
const lifetimeSeconds = (token) => {
    const { iat, exp } = jwt.decode(token);
    return exp - iat;
};

test('a rider access token lasts a day', () => {
    assert.equal(accessTokenLifetime({ role: 'DELIVERY_PARTNER' }), '24h');
    const token = signAccessToken({ userId: 'a'.repeat(24), role: 'DELIVERY_PARTNER', tokenVersion: 1 });
    assert.equal(lifetimeSeconds(token), 24 * 60 * 60);
});

test('customers, restaurants and admins keep the short token', () => {
    for (const role of ['USER', 'RESTAURANT', 'ADMIN']) {
        const token = signAccessToken({ userId: 'a'.repeat(24), role });
        assert.equal(lifetimeSeconds(token), 15 * 60, role);
    }
});
