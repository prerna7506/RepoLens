const crypto = require('crypto');
const { logger } = require('../utils/logger');
const { checkReposByUrl } = require('../services/repoUpdates');

const WEBHOOK_SECRET = process.env.GITHUB_WEBHOOK_SECRET || '';

function verifySignature(rawBody, signature) {
  // Without a secret we can't tell GitHub from anyone else, so refuse everything
  if (!WEBHOOK_SECRET || !Buffer.isBuffer(rawBody)) return false;
  const expected = Buffer.from(
    `sha256=${crypto.createHmac('sha256', WEBHOOK_SECRET).update(rawBody).digest('hex')}`
  );
  const received = Buffer.from(signature);
  return expected.length === received.length && crypto.timingSafeEqual(expected, received);
}

// A push no longer re-indexes anything. It only makes the notification appear sooner.
function handleWebhook(req, res) {
  if (!verifySignature(req.body, req.headers['x-hub-signature-256'] || '')) {
    logger.warn('webhook_invalid_signature');
    return res.status(401).json({ error: 'Invalid signature' });
  }

  let payload;
  try {
    payload = JSON.parse(req.body.toString('utf8'));
  } catch {
    return res.status(400).json({ error: 'Invalid JSON payload' });
  }

  const repo = payload.repository;
  if (req.headers['x-github-event'] !== 'push' || !repo?.clone_url
      || payload.ref !== `refs/heads/${repo.default_branch}`) {
    return res.status(200).json({ message: 'Nothing to do' });
  }

  // Answer first: GitHub gives up on slow webhooks
  res.status(202).json({ message: 'Checking for updates' });
  checkReposByUrl(repo.clone_url).catch((err) =>
    logger.error('webhook_error', { error: err.message }));
}

module.exports = { handleWebhook };