const express = require('express');
const pool = require('../db/db_connection.js');

const router = express.Router();

router.get('/', async (req, res) => {
  const status = { postgres: 'down', redis: 'down', worker: 'down' };

  try {
    await pool.query('SELECT 1');
    status.postgres = 'ok';
  } catch (_) {}

  try {
    status.redis = 'ok';
  } catch (_) {}

  try {
    status.worker = 'ok';const express = require('express');
const axios = require('axios');
const pool = require('../db/db_connection.js');
const redisClient = require('../db/redis');

const router = express.Router();
const WORKER_URL = process.env.WORKER_URL || 'http://localhost:8000';
const CHECK_TIMEOUT_MS = 3000;

function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))
  ]);
}

router.get('/', async (req, res) => {
  const [pg, redis, worker] = await Promise.allSettled([
    withTimeout(pool.query('SELECT 1'), CHECK_TIMEOUT_MS),
    redisClient.isReady
      ? withTimeout(redisClient.ping(), CHECK_TIMEOUT_MS)
      : Promise.reject(new Error('redis not connected')),
    axios.get(`${WORKER_URL}/`, { timeout: CHECK_TIMEOUT_MS })
  ]);

  const status = {
    postgres: pg.status === 'fulfilled' ? 'ok' : 'down',
    redis: redis.status === 'fulfilled' ? 'ok' : 'down',
    worker: worker.status === 'fulfilled' ? 'ok' : 'down'
  };

  const allOk = Object.values(status).every((v) => v === 'ok');
  res.status(allOk ? 200 : 503).json(status);
});

module.exports = router;
  } catch (_) {}

  const allOk = Object.values(status).every((v) => v === 'ok');
  res.status(allOk ? 200 : 503).json(status);
});

module.exports = router;