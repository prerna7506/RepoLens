const express = require('express');
const router = express.Router();
const { requireAuth } = require('../middleware/auth');
const { rateLimit } = require('../middleware/rateLimiter');
const {
  createRepo,
  getRepo,
  listRepos,
  getTaskStatus,
  getRepoFiles,
  getFileContent,
  deleteRepo,
  reindexRepo
} = require('../controller/repoController');
const { getOverview, requestOverview } = require('../controller/overviewController');

const HOUR = 60 * 60;
// One shared limit, because adding and re-indexing cost the worker the same
const indexLimit = rateLimit('index', 10, HOUR);
const overviewLimit = rateLimit('overview', 5, 24 * HOUR);

router.post('/', requireAuth, indexLimit, createRepo);
router.get('/', requireAuth, listRepos);
router.get('/:id', requireAuth, getRepo);
router.get('/:id/files', requireAuth, getRepoFiles);
router.get('/:id/files/content', requireAuth, getFileContent);
router.get('/:id/overview', requireAuth, getOverview);
router.post('/:id/overview', requireAuth, overviewLimit, requestOverview);
router.post('/:id/reindex', requireAuth, indexLimit, reindexRepo);
router.delete('/:id', requireAuth, deleteRepo);
router.get('/tasks/:taskId', requireAuth, getTaskStatus);

module.exports = router;