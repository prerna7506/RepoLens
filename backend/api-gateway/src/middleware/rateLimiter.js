const { randomUUID } = require('crypto');
const redisClient = require('../db/redis');
const { logger } = require('../utils/logger');

const memory = new Map(); // used only while Redis is down

// Both return the number of requests in the window and the oldest one's time.
async function hitRedis(key, max, windowMs, now) {
  const id = `${now}-${randomUUID()}`; // unique, so two requests in one millisecond both count
  const [, , count, oldest] = await redisClient.multi()
    .zRemRangeByScore(key, '-inf', now - windowMs)
    .zAdd(key, { score: now, value: id })
    .zCard(key)
    .zRangeWithScores(key, 0, 0)
    .pExpire(key, windowMs)
    .exec();
  if (count > max) await redisClient.zRem(key, id); // blocked requests don't use up a slot
  return { count, oldest: oldest[0]?.score ?? now };
}

function hitMemory(key, max, windowMs, now) {
  if (memory.size > 10000) memory.clear();
  const hits = (memory.get(key) || []).filter((t) => t > now - windowMs);
  const count = hits.length + 1;
  if (count <= max) hits.push(now);
  memory.set(key, hits);
  return { count, oldest: hits[0] ?? now };
}

// rateLimit('chat', 20, 3600) = at most 20 requests per user per hour
function rateLimit(name, max, windowSeconds) {
  const windowMs = windowSeconds * 1000;

  return async (req, res, next) => {
    const key = `ratelimit:${name}:${req.user.id}`;
    const now = Date.now();
    let result;
    try {
      if (!redisClient.isReady) throw new Error('Redis is not connected');
      result = await hitRedis(key, max, windowMs, now);
    } catch (err) {
      logger.warn('rate_limiter_using_memory', { error: err.message });
      result = hitMemory(key, max, windowMs, now);
    }

    res.setHeader('X-RateLimit-Limit', max);
    res.setHeader('X-RateLimit-Remaining', Math.max(0, max - result.count));
    if (result.count <= max) return next();

    const retryAfter = Math.max(1, Math.ceil((result.oldest + windowMs - now) / 1000));
    res.setHeader('Retry-After', retryAfter);
    res.status(429).json({
      error: `Too many requests. Try again in ${Math.ceil(retryAfter / 60)} min.`,
      retryAfter
    });
  };
}

module.exports = { rateLimit };