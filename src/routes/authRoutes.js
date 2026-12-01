'use strict';

const express = require('express');
const authController = require('../controllers/authController');
const { authenticateToken } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/errorHandler');

const router = express.Router();

router.get('/status', authController.getAuthStatus);
router.get('/me', authenticateToken, authController.getMe);
router.post('/send-verification', asyncHandler(authController.sendVerification));
router.post('/register', asyncHandler(authController.register));
router.post('/send-login-otp', asyncHandler(authController.sendLoginOtp));
router.post('/verify-login-otp', asyncHandler(authController.verifyLoginOtp));
router.post('/login', asyncHandler(authController.login));
router.post('/forgot-password', asyncHandler(authController.forgotPassword));
router.post('/reset-password', asyncHandler(authController.resetPassword));
router.post('/change-password', authenticateToken, asyncHandler(authController.changePassword));

module.exports = router;
