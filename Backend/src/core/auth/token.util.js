import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { config } from '../../config/env.js';

/**
 * Riders get a longer-lived access token.
 *
 * The rider app's Accept / Reject buttons on the order notification run in a
 * background isolate that sends the stored access token and, in the builds
 * riders have today, never renews it. With 15 minutes, a rider whose app sat in
 * the background longer got a silent 401 on Accept: the notification closed,
 * the rider thought they had the order, and it timed out to someone else.
 * A rider token is still checked on every request against the device that
 * last logged in (sessionRefusal / tokenVersion), so logging out or logging in
 * on another phone ends it at once, whatever its expiry.
 */
export const accessTokenLifetime = (payload) =>
    payload?.role === 'DELIVERY_PARTNER' ? config.jwtRiderAccessExpiresIn : config.jwtAccessExpiresIn;

export const signAccessToken = (payload) => {
    return jwt.sign(payload, config.jwtAccessSecret, {
        expiresIn: accessTokenLifetime(payload)
    });
};

export const signRefreshToken = (payload) => {
    // jwtid makes two tokens minted in the same second differ. Without it the payload +
    // iat are identical and the unique index on food_refresh_tokens.token throws E11000
    // when a user double-taps "Verify".
    return jwt.sign(payload, config.jwtRefreshSecret, {
        expiresIn: config.jwtRefreshExpiresIn,
        jwtid: crypto.randomUUID()
    });
};

export const verifyAccessToken = (token) => {
    return jwt.verify(token, config.jwtAccessSecret);
};

export const verifyRefreshToken = (token) => {
    return jwt.verify(token, config.jwtRefreshSecret);
};

