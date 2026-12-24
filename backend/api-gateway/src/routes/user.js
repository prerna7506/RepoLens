const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { updateProfile, turnOffPrivateAccess } = require('../controller/userController');
const router = express.Router();

router.put('/profile', requireAuth, updateProfile);
router.delete('/private-access', requireAuth, turnOffPrivateAccess);
module.exports = router;