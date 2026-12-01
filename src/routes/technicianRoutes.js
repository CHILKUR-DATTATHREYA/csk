'use strict';

const express = require('express');
const technicianController = require('../controllers/technicianController');
const { authenticateToken, requireRole } = require('../middleware/auth');

const router = express.Router();

router.use(authenticateToken, requireRole(['technician', 'admin']));

router.get('/requests', technicianController.getRequests);
router.post('/estimate', technicianController.submitEstimate);
router.post('/complete', technicianController.completeRepair);

module.exports = router;
