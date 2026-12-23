const pool = require('../db/db_connection');
const { logger } = require('../utils/logger');
const { checkUserRepos, compareCommits } = require('../services/repoUpdates');

// base_sha must still be the indexed commit, so a notification
// disappears by itself once the repo is updated.
const HAS_UPDATE = `r.status = 'completed'
  AND n.base_sha = r.last_indexed_commit AND n.head_sha <> n.base_sha`;

async function listNotifications(req, res, next) {
  try {
    await checkUserRepos(req.user.id);
    const { rows } = await pool.query(
      `SELECT r.id AS repo_id, r.github_url, n.commit_count, n.found_at, n.read_at
       FROM repo_updates n JOIN repos r ON r.id = n.repo_id
       WHERE r.user_id = $1 AND n.dismissed_at IS NULL AND ${HAS_UPDATE}
       ORDER BY n.found_at DESC`,
      [req.user.id]
    );
    res.json({ notifications: rows });
  } catch (err) {
    next(err);
  }
}

// Opening a notification marks it as read and loads what changed from GitHub.
async function getNotification(req, res, next) {
  try {
    const { rows } = await pool.query(
      `UPDATE repo_updates n SET read_at = COALESCE(n.read_at, now())
       FROM repos r JOIN users u ON u.id = r.user_id
       WHERE n.repo_id = $1 AND r.id = n.repo_id AND r.user_id = $2 AND ${HAS_UPDATE}
       RETURNING r.github_url, r.last_indexed_commit, n.head_sha, u.github_token_enc`,
      [req.params.repoId, req.user.id]
    );
    const update = rows[0];
    if (!update) return res.status(404).json({ error: 'This update is no longer available' });

    let diff;
    try {
      diff = await compareCommits(update, update.head_sha);
    } catch (err) {
      logger.warn('update_details_failed', { repoId: req.params.repoId, error: err.message });
      return res.status(502).json({ error: 'Could not load the changes from GitHub. You can still update.' });
    }

    res.json({
      total_commits: diff.total_commits,
      compare_url: diff.html_url,
      commits: diff.commits.slice(-20).reverse().map((c) => ({
        sha: c.sha.slice(0, 7),
        message: c.commit.message.split('\n')[0],
        author: c.commit.author?.name || 'Unknown',
        date: c.commit.author?.date
      })),
      files: (diff.files || []).slice(0, 50).map((f) => ({
        path: f.filename, status: f.status, additions: f.additions, deletions: f.deletions
      }))
    });
  } catch (err) {
    next(err);
  }
}

async function dismissNotification(req, res, next) {
  try {
    await pool.query(
      `UPDATE repo_updates n SET dismissed_at = now()
       FROM repos r WHERE n.repo_id = $1 AND r.id = n.repo_id AND r.user_id = $2`,
      [req.params.repoId, req.user.id]
    );
    res.status(204).send();
  } catch (err) {
    next(err);
  }
}

module.exports = { listNotifications, getNotification, dismissNotification };