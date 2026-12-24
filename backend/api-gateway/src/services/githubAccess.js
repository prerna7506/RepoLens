const axios = require('axios');
const { decryptToken } = require('../utils/tokenCrypto');
const { github, repoPath } = require('./repoUpdates');

const GITHUB_API = process.env.GITHUB_API_URL || 'https://api.github.com';

const SCOPES = {
  public: 'read:user',
  private: 'read:user repo'
};
const USER_FIELDS = `id, username, name, email, avatar_url, github_id,
  COALESCE('repo' = ANY(string_to_array(github_scopes, ',')), false) AS private_access`;
async function findRepo(githubUrl, storedToken) {
  try {
    const repo = await github(repoPath(githubUrl), storedToken);
    return { found: true, isPrivate: repo.private };
  } catch (err) {
    return { found: err.response?.status === 404 ? false : null, isPrivate: null };
  }
}

async function revoke(what, storedToken) {
  const token = decryptToken(storedToken);
  if (!token) return;
  try {
    await axios.delete(`${GITHUB_API}/applications/${process.env.GITHUB_CLIENT_ID}/${what}`, {
      auth: { username: process.env.GITHUB_CLIENT_ID, password: process.env.GITHUB_CLIENT_SECRET },
      data: { access_token: token },
      headers: { Accept: 'application/vnd.github+json' },
      timeout: 8000
    });
  } catch (err) {
    if (![404, 422].includes(err.response?.status)) throw err;
  }
}

module.exports = { SCOPES, USER_FIELDS, findRepo, revoke };