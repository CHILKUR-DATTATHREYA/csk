'use strict';

const express = require('express');
const customerController = require('../controllers/customerController');
const { authenticateToken, requireRole } = require('../middleware/auth');

const router = express.Router();

router.use(authenticateToken, requireRole(['customer']));

router.post('/request', customerController.createRequest);
router.get('/requests', customerController.getRequests);
router.post('/estimate/respond', customerController.respondToEstimate);

module.exports = router;
