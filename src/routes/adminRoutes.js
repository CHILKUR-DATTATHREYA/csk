'use strict';

const express = require('express');
const adminController = require('../controllers/adminController');
const { authenticateToken, requireRole } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/errorHandler');

const router = express.Router();

router.use(authenticateToken, requireRole(['admin']));

router.post('/verify-password', adminController.verifyAdminPassword);
router.get('/stats', adminController.getStats);
router.get('/users', adminController.getUsers);
router.post('/users', asyncHandler(adminController.createUser));
router.delete('/users/:id', asyncHandler(adminController.deleteUser));
router.post('/purge-non-admin', asyncHandler(adminController.purgeNonAdminData));
router.get('/requests', adminController.getRequests);
router.patch('/requests/:id/status', adminController.updateRequestStatus);
router.delete('/requests/:id', adminController.deleteRequest);
router.get('/audit-logs', adminController.getAuditLogs);
router.delete('/audit-logs/:createdAt', adminController.deleteAuditLog);
router.get('/email-logs', adminController.getEmailLogs);
router.get('/email-config', adminController.getEmailConfig);
router.post('/email-config', adminController.updateEmailConfig);
router.post('/email-config/test', asyncHandler(adminController.testEmailConfig));
router.post('/assign', adminController.assignTechnician);

module.exports = router;
