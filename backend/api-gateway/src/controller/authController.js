const { logger } = require('../utils/logger');
const axios = require('axios');
const pool = require('../db/db_connection.js');
const {
  signAccessToken,
  signRefreshToken,
  verifyRefreshToken
} = require('../utils/jwt');

const { encryptToken } = require('../utils/tokenCrypto');
const { SCOPES, revoke } = require('../services/githubAccess');
const crypto = require('crypto');

const COOKIE_OPTS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'strict',
  maxAge: 7 * 24 * 60 * 60 * 1000
};

const STATE_COOKIE_OPTS = { ...COOKIE_OPTS, sameSite: 'lax', maxAge: 10 * 60 * 1000 };

function redirectToGithub(req, res) {
  const state = crypto.randomBytes(24).toString('hex');
  res.cookie('oauthState', state, STATE_COOKIE_OPTS);

  const params = new URLSearchParams({
    client_id: process.env.GITHUB_CLIENT_ID,
    redirect_uri: process.env.GITHUB_CALLBACK_URL,
    scope: req.query.access === 'private' ? SCOPES.private : SCOPES.public,
    state,
    prompt: 'select_account'
  });
  res.redirect(`https://github.com/login/oauth/authorize?${params.toString()}`);
}

async function githubCallback(req, res) {
  const backToLogin = (error) => res.redirect(`${process.env.FRONTEND_URL}/login?error=${error}`);
  const { code, state, error } = req.query;
  const expectedState = req.cookies.oauthState;
  res.clearCookie('oauthState', STATE_COOKIE_OPTS);

  if (!state || state !== expectedState) return backToLogin('failed');
  if (!code) return backToLogin(error === 'access_denied' ? 'cancelled' : 'failed');

  try {
    const tokenResp = await axios.post(
      'https://github.com/login/oauth/access_token',
      {
        client_id: process.env.GITHUB_CLIENT_ID,
        client_secret: process.env.GITHUB_CLIENT_SECRET,
        code
      },
      { headers: { Accept: 'application/json' } }
    );

    const githubAccessToken = tokenResp.data.access_token;
    if (!githubAccessToken) return backToLogin('failed');
    // What the user really allowed, e.g. 'read:user,repo'
    const scopes = (tokenResp.data.scope || '').split(/[\s,]+/).filter(Boolean).join(',');

    const profileResp = await axios.get('https://api.github.com/user', {
      headers: { Authorization: `Bearer ${githubAccessToken}` }
    });
    const { id: githubId, login: username, avatar_url, name, email } = profileResp.data;

    let resolvedEmail = email;
    if (!resolvedEmail) {
      try {
        const emailsResp = await axios.get('https://api.github.com/user/emails', {
          headers: { Authorization: `Bearer ${githubAccessToken}` }
        });
        const primary = emailsResp.data.find(e => e.primary) || emailsResp.data[0];
        resolvedEmail = primary?.email || null;
      } catch {
        resolvedEmail = null;
      }
    }

    const previous = await pool.query(
      'SELECT github_token_enc, github_scopes FROM users WHERE github_id = $1',
      [String(githubId)]
    );

    const result = await pool.query(
      `INSERT INTO users (github_id, username, avatar_url, name, email, github_token_enc, github_scopes)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (github_id)
       DO UPDATE SET avatar_url = $3, github_token_enc = $6, github_scopes = $7
       RETURNING id, username, avatar_url, name, email`,
      [String(githubId), username, avatar_url, name, resolvedEmail, encryptToken(githubAccessToken), scopes]
    );
    const user = result.rows[0];

    // The user went from private to public access, so the old token must stop working
    const hadPrivate = previous.rows[0]?.github_scopes?.split(',').includes('repo');
    if (hadPrivate && !scopes.split(',').includes('repo')) {
      revoke('token', previous.rows[0].github_token_enc).catch((err) =>
        logger.warn('old_github_token_not_revoked', { userId: user.id, error: err.message })
      );
    }

    const accessToken = signAccessToken(user);
    const refreshToken = signRefreshToken(user);

    res.cookie('refreshToken', refreshToken, COOKIE_OPTS);
    res.redirect(
      `${process.env.FRONTEND_URL}/auth/callback#access_token=${accessToken}`
    );
  } catch (err) {
    logger.error('github_sign_in_failed', { error: err.message });
    backToLogin('failed');
  }
}
async function refresh(req, res) {
  const token = req.cookies.refreshToken;
  if (!token) return res.status(401).json({ error: 'No refresh token' });

  try {
    const payload = verifyRefreshToken(token);
    const result = await pool.query(
      'SELECT id, username FROM users WHERE id = $1',
      [payload.sub]
    );
    const user = result.rows[0];
    if (!user) return res.status(401).json({ error: 'User not found' });

    const accessToken = signAccessToken(user);
    res.json({ accessToken });
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired refresh token' });
  }
}

async function getMe(req, res) {
  try {
    const result = await pool.query(
      'SELECT id, username, name, email, avatar_url, github_id FROM users WHERE id = $1',
      [req.user.id]
    );
    const user = result.rows[0];
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json(user);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch profile' });
  }
}

function logout(req, res) {
  res.clearCookie('refreshToken', COOKIE_OPTS);
  res.status(204).send();
}

module.exports = { redirectToGithub, githubCallback, refresh, logout, getMe };