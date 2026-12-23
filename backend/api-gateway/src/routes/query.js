const express = require('express');
const router = express.Router();
const { requireAuth } = require('../middleware/auth');
const { rateLimit } = require('../middleware/rateLimiter');
const { tokenBudget } = require('../middleware/tokenBudget');
const {
  queryRepo, verifyAnswer, getHistory, getAllHistory, getQueryStats, getTokenUsage, getUsageHistory
} = require('../controller/queryController');

const HOUR = 60 * 60;

router.post('/', requireAuth, rateLimit('chat', 20, HOUR), tokenBudget, queryRepo);
router.post('/:id/verify', requireAuth, rateLimit('verify', 20, HOUR), tokenBudget, verifyAnswer);

router.get('/history', requireAuth, getAllHistory);
router.get('/stats', requireAuth, getQueryStats);
router.get('/usage', requireAuth, getTokenUsage);
router.get('/usage/history', requireAuth, getUsageHistory); // must stay above /:repo_id/history
router.get('/:repo_id/history', requireAuth, getHistory);
module.exports = router;