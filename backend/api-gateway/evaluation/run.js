// Measures how often the right code is found.
// Usage: node eval/run.js [questions file]
// The three repositories in the questions file must be added in RepoLens first.
// The questions are .jsonl and not .json, so RepoLens doesn't index them as code.
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../../../.env'), quiet: true });
const pool = require('../src/db/db_connection');
const { retrieveChunks } = require('../src/services/retrieval');

const file = process.argv[2] || path.join(__dirname, 'questions.jsonl');
const questions = fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line));

async function findRepo(url) {
  const { rows } = await pool.query(
    `SELECT id FROM repos
     WHERE lower(regexp_replace(github_url, '\\.git$', '')) = lower($1) AND status = 'completed'
     ORDER BY updated_at DESC LIMIT 1`,
    [url]
  );
  if (!rows[0]) throw new Error(`${url} is not indexed yet. Add it in RepoLens first.`);
  return rows[0].id;
}

// A question can only be scored if its answer is in the index
async function checkAnswer(repoId, { question, answers }) {
  for (const [filePath, code] of answers) {
    const { rowCount } = await pool.query(
      `SELECT 1 FROM chunks c JOIN files f ON f.id = c.file_id
       WHERE f.repo_id = $1 AND f.path = $2 AND strpos(c.content, $3) > 0 LIMIT 1`,
      [repoId, filePath, code]
    );
    if (rowCount) return;
  }
  throw new Error(`The answer to "${question}" is not in the index. Update ${path.basename(file)}.`);
}

function score(ranks) {
  const top = (k) => +((100 * ranks.filter((r) => r > 0 && r <= k).length) / ranks.length).toFixed(1);
  const mrr = ranks.reduce((sum, r) => sum + (r > 0 ? 1 / r : 0), 0) / ranks.length;
  return { questions: ranks.length, 'top 1 %': top(1), 'top 5 %': top(5), 'top 10 %': top(10), MRR: +mrr.toFixed(3) };
}

async function main() {
  const repoIds = {};
  const ranks = {};
  const missed = [];
  for (const item of questions) {
    const repoId = (repoIds[item.repo] ??= await findRepo(item.repo));
    await checkAnswer(repoId, item);
    const chunks = await retrieveChunks(item.question, repoId);
    const rank = 1 + chunks.findIndex((chunk) =>
      item.answers.some(([filePath, code]) => chunk.path === filePath && chunk.content.includes(code)));
    (ranks[item.repo.split('/').pop()] ??= []).push(rank); // 0 = not in the top 10
    if (rank === 0) missed.push(item.question);
  }

  const table = Object.fromEntries(Object.entries(ranks).map(([repo, list]) => [repo, score(list)]));
  table.all = score(Object.values(ranks).flat());
  console.table(table);
  console.log(`Not in the top 10:\n${missed.map((q) => `- ${q}`).join('\n') || '- none'}`);
}

main()
  .catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());