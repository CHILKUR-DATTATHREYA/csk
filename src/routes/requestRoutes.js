'use strict';

const express = require('express');
const requestController = require('../controllers/requestController');
const { authenticateToken, requireRole } = require('../middleware/auth');

const router = express.Router();

router.get('/requests/:id', authenticateToken, requestController.getRequestById);
router.post('/requests/:id/close', authenticateToken, requestController.closeRequest);
router.post(
  '/invoice/:id/sign',
  authenticateToken,
  requireRole(['customer', 'admin']),
  requestController.signInvoice
);

module.exports = router;
