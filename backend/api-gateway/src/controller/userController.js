const pool = require('../db/db_connection.js');
const { logger } = require('../utils/logger');
const { USER_FIELDS, findRepo, revoke } = require('../services/githubAccess');
async function updateProfile(req, res) {
  const { name, username, email } = req.body;
  const userId = req.user.id;
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  
  if (!name || !username || !email) {
    return res.status(400).json({ message: 'name, username, and email are required' });
  }

  if (!EMAIL_RE.test(email.trim())) {
    return res.status(400).json({ message: 'Invalid email format' });
  }

  try {
    const result = await pool.query(
      `UPDATE users SET name = $1, username = $2, email = $3 WHERE id = $4 RETURNING ${USER_FIELDS}`,
      [name, username, email, userId]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'User not found' });
    }
    res.json({ user: result.rows[0] });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ message: 'Username or email already in use' });
    }
    res.status(500).json({ message: 'Could not update profile' });
  }
}

async function findPrivateRepoIds(userId, storedToken) {
  const { rows } = await pool.query(
    'SELECT id, github_url, is_private FROM repos WHERE user_id = $1',
    [userId]
  );
  const ids = [];
  for (let i = 0; i < rows.length; i += 5) {
    await Promise.all(rows.slice(i, i + 5).map(async (repo) => {
      const { found, isPrivate } = await findRepo(repo.github_url, storedToken);
      if (found === null && repo.is_private === null) {
        throw new Error('Could not check whether a repository is private');
      }
      const notPublic = found === null ? repo.is_private : !found || isPrivate;
      if (notPublic) ids.push(repo.id);
    }));
  }
  return ids;
}

async function turnOffPrivateAccess(req, res, next) {
  const userId = req.user.id;
  let repoIds = [];

  try {
    const { rows } = await pool.query('SELECT github_token_enc FROM users WHERE id = $1', [userId]);
    if (!rows[0]) return res.status(404).json({ error: 'User not found' });
    const storedToken = rows[0].github_token_enc;

    try {
      if (req.query.deleteRepos === 'true') {
        repoIds = await findPrivateRepoIds(userId, storedToken);
      }
      await revoke('grant', storedToken);
    } catch (err) {
      logger.error('private_access_not_removed', { userId, error: err.message });
      return res.status(502).json({ error: 'GitHub did not respond, so nothing was changed. Please try again.' });
    }

    const db = await pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("UPDATE users SET github_token_enc = NULL, github_scopes = '' WHERE id = $1", [userId]);
      // Saved answers contain code too, and are not removed with the repository
      await db.query('DELETE FROM queries WHERE repo_id = ANY($1::uuid[])', [repoIds]);
      await db.query('DELETE FROM repos WHERE id = ANY($1::uuid[]) AND user_id = $2', [repoIds, userId]);
      await db.query('COMMIT');
    } catch (err) {
      await db.query('ROLLBACK');
      throw err;
    } finally {
      db.release();
    }
    res.json({ deleted: repoIds.length });
  } catch (err) {
    next(err);
  }
}

module.exports = { updateProfile, turnOffPrivateAccess };