const { randomUUID } = require('crypto');
const jwt = require('jsonwebtoken');


function accessSecret() {
  const secret = process.env.JWT_ACCESS_SECRET || process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET (or JWT_ACCESS_SECRET) is not set');
  }
  return secret;
}

function refreshSecret() {
  if (process.env.JWT_REFRESH_SECRET) return process.env.JWT_REFRESH_SECRET;
  if (!process.env.JWT_SECRET) {
    throw new Error('JWT_SECRET (or JWT_REFRESH_SECRET) is not set');
  }
  return `${process.env.JWT_SECRET}:refresh`;
}

function signAccessToken(user) {
  return jwt.sign(
    { sub: user.id, username: user.username },
    accessSecret(),
    { expiresIn: '15m' }
  );
}

function signRefreshToken(user) {
  return jwt.sign(
    { sub: user.id },
    refreshSecret(),
    { expiresIn: '7d', jwtid: randomUUID() } // unique, so logout cancels only this one
  );
}

function verifyAccessToken(token) {
  return jwt.verify(token, accessSecret());
}

function verifyRefreshToken(token) {
  return jwt.verify(token, refreshSecret());
}

module.exports = {
  signAccessToken,
  signRefreshToken,
  verifyAccessToken,
  verifyRefreshToken
};