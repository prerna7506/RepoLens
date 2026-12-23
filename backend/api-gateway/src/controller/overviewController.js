const axios = require('axios');
const pool = require('../db/db_connection');
const { logger } = require('../utils/logger');

const WORKER_URL = process.env.WORKER_URL || 'http://localhost:8000';
const REWRITE_WAIT_MINUTES = 10;

const IS_STALE = `(
  (o.status = 'running' AND o.updated_at < now() - interval '10 minutes')
  OR (o.status = 'pending' AND o.updated_at < now() - interval '30 minutes')
)`;

async function getOverview(req, res, next) {
  try {
    const { rows } = await pool.query(
      `SELECT r.last_indexed_commit,
              cur.status, cur.error, cur.progress, cur.stale,
              best.content, best.commit_sha, best.updated_at
       FROM repos r
       LEFT JOIN LATERAL (
         SELECT o.status, o.error, o.progress, ${IS_STALE} AS stale
         FROM repo_overviews o
         WHERE o.repo_id = r.id AND o.commit_sha = r.last_indexed_commit
       ) cur ON true
       LEFT JOIN LATERAL (
         SELECT o.content, o.commit_sha, o.updated_at
         FROM repo_overviews o
         WHERE o.repo_id = r.id AND o.content IS NOT NULL
         ORDER BY (o.commit_sha = r.last_indexed_commit) DESC NULLS LAST, o.updated_at DESC
         LIMIT 1
       ) best ON true
       WHERE r.id = $1 AND r.user_id = $2`,
      [req.params.id, req.user.id]
    );
    const row = rows[0];
    if (!row) return res.status(404).json({ error: 'Repo not found' });

    let status = row.status || (row.content ? 'completed' : 'none');
    let error = row.error;
    if (row.stale) {
      status = 'failed';
      error = 'Writing the overview stopped unexpectedly. Please try again.';
    }
    const working = status === 'pending' || status === 'running';

    res.json({
      status,
      error: error || null,
      progress: working ? row.progress : null,
      overview: row.content,
      commit: row.commit_sha,
      outdated: Boolean(row.content) && row.commit_sha !== row.last_indexed_commit
    });
  } catch (err) {
    next(err);
  }
}

async function requestOverview(req, res, next) {
  try {
    const { rows } = await pool.query(
      'SELECT id, status, last_indexed_commit FROM repos WHERE id = $1 AND user_id = $2',
      [req.params.id, req.user.id]
    );
    const repo = rows[0];
    if (!repo) return res.status(404).json({ error: 'Repo not found' });
    if (repo.status !== 'completed' || !repo.last_indexed_commit) {
      return res.status(409).json({ error: 'The repo must finish indexing first' });
    }

    const claimed = await pool.query(
      `INSERT INTO repo_overviews AS o (repo_id, commit_sha, status)
       VALUES ($1, $2, 'pending')
       ON CONFLICT (repo_id, commit_sha) DO UPDATE
         SET status = 'pending', error = NULL, progress = NULL, updated_at = now()
         WHERE o.status = 'failed'
            OR ${IS_STALE}
            OR (o.status = 'completed'
                AND (o.error IS NOT NULL
                     OR o.updated_at < now() - make_interval(mins => $3::int)))
       RETURNING id`,
      [repo.id, repo.last_indexed_commit, REWRITE_WAIT_MINUTES]
    );
    if (!claimed.rows[0]) {
      return res.status(409).json({
        error: 'The overview is already being written, or was finished a few minutes ago'
      });
    }

    try {
      await axios.post(`${WORKER_URL}/overview`, { repo_id: repo.id }, { timeout: 60000 });
    } catch (err) {
      logger.error('overview_request_failed', { repoId: repo.id, error: err.message });
      await pool.query(
        `UPDATE repo_overviews
         SET status = CASE WHEN content IS NULL THEN 'failed' ELSE 'completed' END,
             error = 'The worker could not be reached', updated_at = now()
         WHERE id = $1 AND status = 'pending'`,
        [claimed.rows[0].id]
      );
      return res.status(502).json({ error: 'Could not start writing the overview. Please try again.' });
    }
    res.status(202).json({ status: 'pending' });
  } catch (err) {
    next(err);
  }
}

module.exports = { getOverview, requestOverview };