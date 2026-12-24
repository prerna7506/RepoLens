const { github, repoPath } = require('./repoUpdates');
const { logger } = require('../utils/logger');

const MAX_CODE_FILES = parseInt(process.env.MAX_CODE_FILES || '3000', 10);
const MAX_REPO_MB = parseInt(process.env.MAX_REPO_MB || '300', 10);

const EXTENSIONS = [
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.html', '.htm', '.css', '.scss', '.json',
  '.md', '.yml', '.yaml', '.java', '.go', '.rb', '.php', '.c', '.h', '.cpp', '.hpp', '.rs', '.sql',
  '.sh', '.bash', '.ipynb', '.vue'
];
const SKIP_SUFFIXES = [
  '.spec.ts', '.test.ts', '.test.js', '.test.tsx', '.test.jsx', '.min.js', '.min.css', '.map'
];
const SKIP_FILES = ['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'poetry.lock'];
const SKIP_FOLDERS = [
  'node_modules', '.git', 'dist', 'build', '.angular', '__pycache__', '.next', 'venv', '.venv', 'vendor'
];

function isCodeFile(path) {
  const folders = path.split('/');
  const name = folders.pop();
  return EXTENSIONS.some((e) => name.endsWith(e))
    && !SKIP_SUFFIXES.some((s) => name.endsWith(s))
    && !SKIP_FILES.includes(name)
    && !folders.some((f) => SKIP_FOLDERS.includes(f));
}

async function findSizeProblem(githubUrl, storedToken) {
  let list;
  try {
    list = await github(`${repoPath(githubUrl)}/git/trees/HEAD?recursive=1`, storedToken);
  } catch (err) {
    logger.warn('repo_size_not_checked', { error: err.message });
    return null;
  }

  const files = list.tree.filter((item) => item.type === 'blob' && item.mode !== '120000'); // not links
  const codeFiles = files.filter((f) => isCodeFile(f.path)).length;
  const megabytes = files.reduce((sum, f) => sum + f.size, 0) / 1e6;
  const n = (value) => Math.round(value).toLocaleString('en-US');

  if (codeFiles > MAX_CODE_FILES) {
    const count = `${list.truncated ? 'more than ' : ''}${n(codeFiles)}`;
    return `This repository is too large. It has ${count} code files, and RepoLens can index up to ${n(MAX_CODE_FILES)}.`;
  }
  if (megabytes > MAX_REPO_MB) {
    return `This repository is too large. Its files take up ${n(megabytes)} MB, and RepoLens can index up to ${n(MAX_REPO_MB)} MB.`;
  }
  return list.truncated ? 'This repository is too large for RepoLens to index.' : null;
}

module.exports = { findSizeProblem, isCodeFile };