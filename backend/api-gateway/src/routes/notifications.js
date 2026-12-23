const express = require('express');
const router = express.Router();
const { requireAuth } = require('../middleware/auth');
const {
  listNotifications, getNotification, dismissNotification
} = require('../controller/notificationController');

router.get('/', requireAuth, listNotifications);
router.get('/:repoId', requireAuth, getNotification);
router.post('/:repoId/dismiss', requireAuth, dismissNotification);

module.exports = router;