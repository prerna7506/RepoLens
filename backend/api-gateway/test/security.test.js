process.env.TOKEN_ENCRYPTION_KEY = 'ab'.repeat(32);
process.env.JWT_ACCESS_SECRET = 'test-access';
process.env.JWT_REFRESH_SECRET = 'test-refresh';

const test = require('node:test');
const assert = require('node:assert/strict');
const { encryptToken, decryptToken } = require('../src/utils/tokenCrypto');
const { signAccessToken, signRefreshToken } = require('../src/utils/jwt');
const { requireAuth } = require('../src/middleware/auth');

function callWith(authorization) {
  const result = {};
  const req = { headers: { authorization } };
  const res = { status: (code) => ({ json: () => { result.status = code; } }) };
  requireAuth(req, res, () => { result.user = req.user; });
  return result;
}

test('a GitHub token can be encrypted and read back', () => {
  const stored = encryptToken('gho_secret');
  assert.ok(!stored.includes('gho_secret'));
  assert.notEqual(stored, encryptToken('gho_secret'));
  assert.equal(decryptToken(stored), 'gho_secret');
});
test('a changed encrypted token is refused', () => {
  const [iv, text, tag] = encryptToken('gho_secret').split(':');
  const changed = Buffer.from(text, 'base64');
  changed[0] ^= 1;
  assert.equal(decryptToken([iv, changed.toString('base64'), tag].join(':')), null);
});
test('a valid access token is accepted', () => {
  assert.equal(callWith(`Bearer ${signAccessToken({ id: 'u1', username: 'demo' })}`).user.id, 'u1');
});
test('a missing or wrong token gets 401', () => {
  assert.equal(callWith(undefined).status, 401);
  assert.equal(callWith('Bearer nonsense').status, 401);
});
test('a refresh token cannot be used as an access token', () => {
  assert.equal(callWith(`Bearer ${signRefreshToken({ id: 'u1' })}`).status, 401);
});
