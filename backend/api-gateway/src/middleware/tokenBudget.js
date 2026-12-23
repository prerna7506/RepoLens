const pool = require('../db/db_connection');
const { logger } = require('../utils/logger');

const DAILY_TOKEN_LIMIT = parseInt(process.env.DAILY_TOKEN_LIMIT || '50000', 10);
const TODAY = "(now() AT TIME ZONE 'utc')::date";

async function getUsage(userId) {
  const { rows } = await pool.query(
    `SELECT COALESCE(SUM(tokens) FILTER (WHERE source <> 'overview'), 0)::int AS used,
            COALESCE(SUM(tokens) FILTER (WHERE source = 'overview'), 0)::int AS overview
     FROM token_usage WHERE user_id = $1 AND day = ${TODAY}`,
    [userId]
  );
  const resetsAt = new Date();
  resetsAt.setUTCHours(24, 0, 0, 0);
  return { ...rows[0], limit: DAILY_TOKEN_LIMIT, resetsAt: resetsAt.toISOString() };
}

// Never throws: the user already has a paid-for answer, so don't lose it.
async function addUsage(userId, source, tokens) {
  if (!tokens) return;
  try {
    await pool.query(
      `INSERT INTO token_usage (user_id, day, source, tokens) VALUES ($1, ${TODAY}, $2, $3)
       ON CONFLICT (user_id, day, source)
       DO UPDATE SET tokens = token_usage.tokens + EXCLUDED.tokens`,
      [userId, source, tokens]
    );
  } catch (err) {
    logger.error('token_usage_not_saved', { userId, source, tokens, error: err.message });
  }
}

async function tokenBudget(req, res, next) {
  try {
    const usage = await getUsage(req.user.id);
    if (usage.used < usage.limit) return next();
    res.status(429).json({ error: 'You have used all your AI tokens for today.', ...usage });
  } catch (err) {
    next(err);
  }
}

module.exports = { tokenBudget, getUsage, addUsage };