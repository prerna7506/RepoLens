const axios = require('axios');
const pool = require('../db/db_connection');
const { logger } = require('../utils/logger');
const { decryptToken } = require('../utils/tokenCrypto');
const { findRepo } = require('../services/githubAccess');
const { findSizeProblem } = require('../services/repoSize');

const WORKER_URL = process.env.WORKER_URL || 'http://localhost:8000';
const STALE_MINUTES = parseInt(process.env.INGEST_STALE_MINUTES || '45', 10);
const IN_PROGRESS_STATUSES = ['pending', 'queued', 'cloning', 'parsing', 'embedding'];

function isValidGithubUrl(url) {
  return /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+(\.git)?$/.test(url);
}

async function failStaleRepos(userId) {
  await pool.query(
    `UPDATE repos SET status = 'failed'
     WHERE user_id = $1
       AND status = ANY($2::text[])
       AND COALESCE(updated_at, created_at) < now() - make_interval(mins => $3::int)`,
    [userId, IN_PROGRESS_STATUSES, STALE_MINUTES]
  );
}

async function userOwnsRepo(repoId, userId) {
  const result = await pool.query(
    'SELECT 1 FROM repos WHERE id = $1 AND user_id = $2',
    [repoId, userId]
  );
  return result.rowCount > 0;
}

// Marks the repo as queued only if nothing is processing it.
// One UPDATE, so two simultaneous clicks can't both succeed.
async function claimRepo(repoId, userId) {
  const result = await pool.query(
    `UPDATE repos SET status = 'queued', task_id = NULL
     WHERE id = $1 AND user_id = $2 AND status <> ALL($3::text[])
     RETURNING clone_url`,
    [repoId, userId, IN_PROGRESS_STATUSES]
  );
  return result.rows[0] || null;
}

// The repo must already be 'queued'. Afterwards only task_id is saved,
// so the worker's own status updates are never overwritten.
async function startIngest(repoId, cloneUrl) {
  let taskId;
  try {
    const response = await axios.post(`${WORKER_URL}/ingest`, {
      repo_id: repoId,
      clone_url: cloneUrl
    });
    taskId = response.data.task_id;
  } catch (err) {
    await pool.query("UPDATE repos SET status = 'failed' WHERE id = $1", [repoId]);
    throw err;
  }
  await pool.query('UPDATE repos SET task_id = $1 WHERE id = $2', [taskId, repoId]);
  return taskId;
}

async function checkVisible(githubUrl, userId, res) {
  const { rows } = await pool.query('SELECT github_token_enc FROM users WHERE id = $1', [userId]);
  const { found, isPrivate } = await findRepo(githubUrl, rows[0]?.github_token_enc);
  if (found === false) {
    res.status(404).json({ error: 'RepoLens can’t see this repository', code: 'REPO_NOT_VISIBLE' });
    return null;
  }
  const problem = await findSizeProblem(githubUrl, rows[0]?.github_token_enc);
  if (problem) {
    res.status(422).json({ error: problem, code: 'REPO_TOO_LARGE' });
    return null;
  }
  return { isPrivate };
}

async function createRepo(req, res, next) {
  try {
    const { github_url } = req.body;
    const userId = req.user.id;
    await failStaleRepos(userId);
    if (!github_url) {
      return res.status(400).json({ error: 'github_url is required' });
    }
    if (!isValidGithubUrl(github_url)) {
      return res.status(400).json({ error: 'Invalid GitHub URL' });
    }

    const cloneUrl = github_url.endsWith('.git')
      ? github_url
      : `${github_url}.git`;


    const existing = await pool.query(
      `SELECT id, status FROM repos 
       WHERE user_id = $1 
       AND (github_url = $2 OR clone_url = $3)
       LIMIT 1`,
      [userId, github_url, cloneUrl]
    );

    if (existing.rows[0]) {
      const { status, id } = existing.rows[0];


      if (status === 'failed') {
        const visible = await checkVisible(github_url, userId, res);
        if (!visible) return;
        const claimed = await claimRepo(id, userId);
        if (!claimed) {
          return res.status(409).json({ error: 'Repo is already being processed' });
        }
        const taskId = await startIngest(id, claimed.clone_url);
        const result = await pool.query(
          `UPDATE repos SET is_private = COALESCE($2, is_private) WHERE id = $1
          RETURNING id, github_url, status, task_id, is_private`,
          [id, visible.isPrivate]
        );
        return res.status(200).json({
          repo: result.rows[0],
          task_id: taskId,
          retried: true
        });
      }


      if (status === 'completed') {
        return res.status(400).json({
          error: 'Repo already indexed. Use the Re-index button instead.'
        });
      }


      return res.status(400).json({
        error: `Repo is currently being processed (${status})`
      });
    }

    const visible = await checkVisible(github_url, userId, res);
    if (!visible) return;

    const result = await pool.query(
      `INSERT INTO repos (user_id, github_url, clone_url, status, is_private)
       VALUES ($1, $2, $3, 'queued', $4)
       RETURNING id, github_url, status, is_private`,
      [userId, github_url, cloneUrl, visible.isPrivate]
    );
    const repo = result.rows[0];
    const taskId = await startIngest(repo.id, cloneUrl);

    res.status(201).json({ repo, task_id: taskId });

  } catch (err) {
    next(err);
  }
}

async function listRepos(req, res, next) {
  try {
    await failStaleRepos(req.user.id);
    const result = await pool.query(
      `SELECT r.id, r.github_url, r.status, r.task_id, r.created_at, r.updated_at, 
      r.last_indexed_commit, r.is_private, COUNT(f.id) as file_count
       FROM repos r
       LEFT JOIN files f ON f.repo_id = r.id
       WHERE r.user_id = $1
       GROUP BY r.id
       ORDER BY r.created_at DESC`,
      [req.user.id]
    );
    res.json({ repos: result.rows });
  } catch (err) {
    next(err);
  }
}

async function getRepo(req, res, next) {
  try {
    const { id } = req.params;
    await failStaleRepos(req.user.id);
    const result = await pool.query(
      `SELECT r.id, r.github_url, r.status, r.created_at, r.updated_at,
              r.last_indexed_commit, r.is_private, COUNT(f.id) as file_count
       FROM repos r
       LEFT JOIN files f ON f.repo_id = r.id
       WHERE r.id = $1 AND r.user_id = $2
       GROUP BY r.id`,
      [id, req.user.id]
    );
    if (!result.rows[0]) {
      return res.status(404).json({ error: 'Repo not found' });
    }
    res.json({ repo: result.rows[0] });
  } catch (err) {
    next(err);
  }
}

async function getTaskStatus(req, res, next) {
  try {
    const { taskId } = req.params;
    const owned = await pool.query(
      'SELECT 1 FROM repos WHERE task_id = $1 AND user_id = $2',
      [taskId, req.user.id]
    );
    if (!owned.rows[0]) {
      return res.status(404).json({ error: 'Task not found' });
    }
    const response = await axios.get(`${WORKER_URL}/tasks/${taskId}`);
    res.json(response.data);
  } catch (err) {
    next(err);
  }
}

async function getRepoFiles(req, res, next) {
  try {
    const { id } = req.params;
    if (!(await userOwnsRepo(id, req.user.id))) {
      return res.status(404).json({ error: 'Repo not found' });
    }
    const result = await pool.query(
      `SELECT path, language, index_status, size_bytes
       FROM files
       WHERE repo_id = $1
       ORDER BY path ASC`,
      [id]
    );
    res.json({ files: result.rows });
  } catch (err) {
    next(err);
  }
}

async function getFileContent(req, res, next) {
  try {
    const { id } = req.params;
    const filePath = req.query.path;

    if (!filePath) {
      return res.status(400).json({ error: 'path query parameter is required' });
    }
    if (filePath.includes('..')) {
      return res.status(400).json({ error: 'Invalid path' });
    }

    const result = await pool.query(
      `SELECT r.github_url, r.last_indexed_commit, u.github_token_enc
       FROM repos r JOIN users u ON u.id = r.user_id
       WHERE r.id = $1 AND r.user_id = $2`,
      [id, req.user.id]
    );
    if (!result.rows[0]) {
      return res.status(404).json({ error: 'Repo not found' });
    }

    const { github_url, last_indexed_commit, github_token_enc } = result.rows[0];
    const match = github_url.match(/github\.com\/([\w.-]+)\/([\w.-]+?)(\.git)?$/);
    if (!match) {
      return res.status(400).json({ error: 'Could not parse GitHub URL' });
    }
    const [, owner, repoName] = match;
    const ref = last_indexed_commit || 'HEAD';

    const encodedPath = filePath.split('/').map(encodeURIComponent).join('/');
    const token = decryptToken(github_token_enc);

    const response = token
      ? await axios.get(
        `https://api.github.com/repos/${owner}/${repoName}/contents/${encodedPath}`,
        {
          params: { ref },
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/vnd.github.raw'
          },
          transformResponse: (data) => data
        }
      )
      : await axios.get(
        `https://raw.githubusercontent.com/${owner}/${repoName}/${ref}/${encodedPath}`,
        { transformResponse: (data) => data }
      );
    function notebookToText(data) {
      const nb = typeof data === 'string' ? JSON.parse(data) : data;
      const out = [];
      (nb.cells || []).forEach((cell, idx) => {
        let src = Array.isArray(cell.source) ? cell.source.join('') : (cell.source || '');
        src = src.replace(/\n+$/, '');
        if (cell.cell_type === 'code') out.push(`# %% [cell ${idx + 1}]`, src);
        else if (cell.cell_type === 'markdown') out.push(`# %% [markdown] [cell ${idx + 1}]`, ...src.split('\n').map(l => '# ' + l));
        else return;
        out.push('');
      });
      return out.join('\n');
    }
    let content = response.data;
    if (filePath.endsWith('.ipynb')) {
      try {
        content = notebookToText(response.data);
      } catch (e) {
        logger.warn('notebook_conversion_failed', { path: filePath, error: e.message });
      }
    }
    res.json({ content });
  } catch (err) {
    if (err.response && err.response.status === 404) {
      return res.status(404).json({ error: 'File not found in repository at the indexed commit' });
    }
    next(err);
  }
}

async function deleteRepo(req, res, next) {
  try {
    const { id } = req.params;
    await pool.query(
      'DELETE FROM repos WHERE id = $1 AND user_id = $2',
      [id, req.user.id]
    );
    res.status(204).send();
  } catch (err) {
    next(err);
  }
}

async function reindexRepo(req, res, next) {
  try {
    const { id } = req.params;
    const userId = req.user.id;
    await failStaleRepos(userId);

    const { rows } = await pool.query(
      `SELECT r.github_url, u.github_token_enc
       FROM repos r JOIN users u ON u.id = r.user_id
       WHERE r.id = $1 AND r.user_id = $2`,
      [id, userId]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Repo not found' });

    const problem = await findSizeProblem(rows[0].github_url, rows[0].github_token_enc);
    if (problem) return res.status(422).json({ error: problem, code: 'REPO_TOO_LARGE' });

    const claimed = await claimRepo(id, userId);
    if (!claimed) return res.status(409).json({ error: 'Repo is already being processed' });

    const taskId = await startIngest(id, claimed.clone_url);
    res.json({ task_id: taskId });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  createRepo, getRepo, listRepos,
  getTaskStatus, getRepoFiles, getFileContent,
  deleteRepo, reindexRepo
};