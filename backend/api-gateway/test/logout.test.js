process.env.JWT_ACCESS_SECRET = 'test-access';
process.env.JWT_REFRESH_SECRET = 'test-refresh';
process.env.TOKEN_ENCRYPTION_KEY = 'ab'.repeat(32);

const test = require('node:test');
const assert = require('node:assert/strict');

// A pretend Redis and database, so the test needs no servers
const saved = new Map();
let redisDown = false;
const answer = (work) => async (...args) => {
  if (redisDown) throw new Error('Redis is down');
  return work(...args);
};
const fakeRedis = {
  set: answer((key, value, options) => { saved.set(key, options); }),
  exists: answer((key) => (saved.has(key) ? 1 : 0)),
  withAbortSignal: () => fakeRedis
};
const replace = (file, exports) => {
  const id = require.resolve(file);
  require.cache[id] = { id, filename: id, loaded: true, exports };
};
replace('../src/db/redis', fakeRedis);
replace('../src/db/db_connection', { query: async () => ({ rows: [{ id: 'u1', username: 'demo' }] }) });

const { refresh, logout } = require('../src/controller/authController');
const { signRefreshToken, verifyRefreshToken } = require('../src/utils/jwt');

async function call(handler, refreshToken) {
  const result = { status: 200, cleared: false };
  const res = {
    status(code) { result.status = code; return res; },
    json(body) { result.body = body; return res; },
    send() { return res; },
    clearCookie() { result.cleared = true; }
  };
  await handler({ cookies: { refreshToken } }, res);
  return result;
}

test.beforeEach(() => { saved.clear(); redisDown = false; });

test('a refresh token stops working after logout', async () => {
  const token = signRefreshToken({ id: 'u1' });
  assert.ok((await call(refresh, token)).body.accessToken);

  const out = await call(logout, token);
  assert.equal(out.status, 204);
  assert.equal(out.cleared, true);

  const after = await call(refresh, token);
  assert.equal(after.status, 401);
  assert.equal(after.body.accessToken, undefined);
});
test('logging out on one device keeps the others signed in', async () => {
  await call(logout, signRefreshToken({ id: 'u1' }));
  const otherDevice = signRefreshToken({ id: 'u1' });
  assert.equal((await call(refresh, otherDevice)).status, 200);
});
test('Redis gets a hash that expires with the token, never the token', async () => {
  const token = signRefreshToken({ id: 'u1' });
  await call(logout, token);
  const [[key, options]] = [...saved];
  assert.ok(!key.includes(token));
  assert.equal(options.EXAT, verifyRefreshToken(token).exp);
});
test('logout without a valid token still clears the cookie', async () => {
  for (const token of [undefined, 'nonsense']) {
    const out = await call(logout, token);
    assert.equal(out.status, 204);
    assert.equal(out.cleared, true);
  }
  assert.equal(saved.size, 0);
});
test('while Redis is down, no token is let in unchecked', async () => {
  const token = signRefreshToken({ id: 'u1' });
  redisDown = true;
  assert.equal((await call(refresh, token)).status, 503);
  const out = await call(logout, token);
  assert.equal(out.status, 503);
  assert.equal(out.cleared, true);
});
