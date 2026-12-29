const { createHash } = require('crypto');
const redisClient = require('../db/redis');

const WAIT_MS = 3000; 

const keyFor = (token) => `auth:signed-out:${createHash('sha256').update(token).digest('hex')}`;
const redis = () => redisClient.withAbortSignal(AbortSignal.timeout(WAIT_MS));

async function signOutToken(token, expiresAt) {
  await redis().set(keyFor(token), '1', { EXAT: expiresAt });
}

async function isSignedOut(token) {
  return (await redis().exists(keyFor(token))) === 1;
}

module.exports = { signOutToken, isSignedOut };
