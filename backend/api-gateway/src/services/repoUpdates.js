const axios = require('axios');
const pool = require('../db/db_connection');
const { logger } = require('../utils/logger');
const { decryptToken } = require('../utils/tokenCrypto');

const CHECK_EVERY_MINUTES = parseInt(process.env.UPDATE_CHECK_MINUTES || '15', 10);
const GITHUB_API = process.env.GITHUB_API_URL || 'https://api.github.com';

async function github(path, storedToken, accept = 'application/vnd.github+json') {
  const get = (headers) => axios.get(`${GITHUB_API}${path}`, { headers, timeout: 8000 });
  const token = decryptToken(storedToken);
  if (token) {
    try {
      return (await get({ Accept: accept, Authorization: `Bearer ${token}` })).data;
    } catch (err) {
      if (err.response?.status !== 401) throw err; 
    }
  }
  return (await get({ Accept: accept })).data;
}

function repoPath(githubUrl) {
  return `/repos/${new URL(githubUrl).pathname.slice(1).replace(/\.git$/, '')}`;
}

function compareCommits(repo, headSha) {
  return github(`${repoPath(repo.github_url)}/compare/${repo.last_indexed_commit}...${headSha}`, repo.github_token_enc);
}

async function checkRepo(repo) {
  try {
    const head = await github(`${repoPath(repo.github_url)}/commits/HEAD`, repo.github_token_enc, 'application/vnd.github.sha');
    let count = 0;
    if (head !== repo.last_indexed_commit) {
      count = await compareCommits(repo, head).then((c) => c.total_commits, () => null);
    }
    await pool.query(
      `INSERT INTO repo_updates AS u (repo_id, base_sha, head_sha, commit_count, found_at)
       VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (repo_id) DO UPDATE SET
         base_sha = EXCLUDED.base_sha,
         head_sha = EXCLUDED.head_sha,
         commit_count = EXCLUDED.commit_count,
         checked_at = now(),
         found_at     = CASE WHEN u.head_sha = EXCLUDED.head_sha THEN u.found_at ELSE now() END,
         read_at      = CASE WHEN u.head_sha = EXCLUDED.head_sha THEN u.read_at END,
         dismissed_at = CASE WHEN u.head_sha = EXCLUDED.head_sha THEN u.dismissed_at END`,
      [repo.id, repo.last_indexed_commit, head, count]
    );
  } catch (err) {
    logger.warn('update_check_failed', { repoId: repo.id, error: err.message });
  }
}

const REPO_FIELDS = `r.id, r.github_url, r.last_indexed_commit, u.github_token_enc`;

async function checkUserRepos(userId) {
  const { rows } = await pool.query(
    `WITH claimed AS (
       INSERT INTO repo_updates AS x (repo_id)
       SELECT id FROM repos
       WHERE user_id = $1 AND status = 'completed' AND last_indexed_commit IS NOT NULL
       ON CONFLICT (repo_id) DO UPDATE SET checked_at = now()
         WHERE x.checked_at < now() - make_interval(mins => $2::int)
       RETURNING repo_id
     )
     SELECT ${REPO_FIELDS} FROM claimed c
     JOIN repos r ON r.id = c.repo_id JOIN users u ON u.id = r.user_id`,
    [userId, CHECK_EVERY_MINUTES]
  );
  for (let i = 0; i < rows.length; i += 5) {
    await Promise.all(rows.slice(i, i + 5).map(checkRepo));
  }
}

async function checkReposByUrl(cloneUrl) {
  const { rows } = await pool.query(
    `SELECT ${REPO_FIELDS} FROM repos r JOIN users u ON u.id = r.user_id
     WHERE lower(r.clone_url) = lower($1)
       AND r.status = 'completed' AND r.last_indexed_commit IS NOT NULL`,
    [cloneUrl]
  );
  for (const repo of rows) await checkRepo(repo);
}

module.exports = { checkUserRepos, checkReposByUrl, compareCommits, github, repoPath };