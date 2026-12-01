'use strict';

const crypto = require('crypto');
const db = require('../db/database');
const {
  JWT_SECRET,
  OTP_EXPIRY_MINUTES,
  OTP_RESEND_COOLDOWN_SECONDS,
  OTP_MAX_ATTEMPTS
} = require('../config/env');

function hashOtp(email, purpose, code) {
  return crypto
    .createHmac('sha256', JWT_SECRET)
    .update(`${email.toLowerCase()}:${purpose}:${code}`)
    .digest('hex');
}

function purgeStaleOtps(data) {
  const now = Date.now();
  const oneDayMs = 24 * 60 * 60 * 1000;
  data.otpRecords = (data.otpRecords || []).filter((rec) => {
    const exp = new Date(rec.expiresAt).getTime();
    const created = new Date(rec.createdAt).getTime();
    if (rec.used && now - created > oneDayMs) return false;
    if (!rec.used && exp + oneDayMs < now) return false;
    return true;
  });
}

/**
 * Generates a cryptographically random 6-digit OTP, invalidates prior unused
 * OTPs for the same (email, purpose), enforces resend cooldown, and persists.
 */
function createOtp(rawEmail, purpose = 'register') {
  const email = String(rawEmail || '').trim().toLowerCase();
  if (!email) {
    const err = new Error('Email is required');
    err.status = 400;
    throw err;
  }

  const data = db.getData();
  purgeStaleOtps(data);

  const now = Date.now();
  const existing = [...data.otpRecords]
    .reverse()
    .find((r) => r.email === email && r.purpose === purpose && !r.used);

  if (existing && existing.resendAvailableAt) {
    const availableAt = new Date(existing.resendAvailableAt).getTime();
    if (now < availableAt) {
      const waitSeconds = Math.ceil((availableAt - now) / 1000);
      const err = new Error(`Please wait ${waitSeconds}s before requesting a new verification code.`);
      err.status = 429;
      err.retryAfterSeconds = waitSeconds;
      throw err;
    }
  }

  // Invalidate any prior unused OTPs for this email + purpose
  data.otpRecords.forEach((rec) => {
    if (rec.email === email && rec.purpose === purpose && !rec.used) {
      rec.used = true;
      rec.invalidatedAt = new Date(now).toISOString();
    }
  });

  const code = crypto.randomInt(100000, 1000000).toString();
  const expiresAt = new Date(now + OTP_EXPIRY_MINUTES * 60 * 1000).toISOString();
  const resendAvailableAt = new Date(now + OTP_RESEND_COOLDOWN_SECONDS * 1000).toISOString();

  const record = {
    id: 'otp-' + crypto.randomUUID(),
    email,
    purpose,
    codeHash: hashOtp(email, purpose, code),
    createdAt: new Date(now).toISOString(),
    expiresAt,
    resendAvailableAt,
    attempts: 0,
    maxAttempts: OTP_MAX_ATTEMPTS,
    used: false
  };

  data.otpRecords.push(record);
  db.saveData(data);

  return {
    code,
    recordId: record.id,
    expiresAt,
    expiresInSeconds: OTP_EXPIRY_MINUTES * 60,
    resendCooldownSeconds: OTP_RESEND_COOLDOWN_SECONDS
  };
}

/**
 * Marks an OTP record invalidated (e.g. if SMTP send failed so user can retry immediately).
 */
function invalidateOtp(recordId) {
  if (!recordId) return;
  const data = db.getData();
  const rec = (data.otpRecords || []).find((r) => r.id === recordId);
  if (rec) {
    rec.used = true;
    rec.resendAvailableAt = new Date().toISOString();
    rec.invalidatedAt = new Date().toISOString();
    db.saveData(data);
  }
}

/**
 * Verifies a 6-digit OTP against the persisted hashed record.
 * Enforces expiration, attempt limits, and single-use consumption.
 */
function verifyOtp(rawEmail, purpose, rawCode) {
  const email = String(rawEmail || '').trim().toLowerCase();
  const code = String(rawCode || '').trim();

  if (!email) {
    const err = new Error('Email is required for verification.');
    err.status = 400;
    throw err;
  }
  if (!/^\d{6}$/.test(code)) {
    const err = new Error('Please enter a valid 6-digit verification code.');
    err.status = 400;
    throw err;
  }

  const data = db.getData();
  const record = [...(data.otpRecords || [])]
    .reverse()
    .find((r) => r.email === email && r.purpose === purpose && !r.used);

  if (!record) {
    const err = new Error('No active verification code found. Please request a new code.');
    err.status = 400;
    throw err;
  }

  const now = Date.now();
  if (now > new Date(record.expiresAt).getTime()) {
    record.used = true;
    db.saveData(data);
    const err = new Error('Verification code has expired. Please request a new code.');
    err.status = 400;
    throw err;
  }

  if (record.attempts >= record.maxAttempts) {
    record.used = true;
    db.saveData(data);
    const err = new Error('Maximum verification attempts exceeded. Please request a new code.');
    err.status = 429;
    throw err;
  }

  const expectedBuf = Buffer.from(record.codeHash, 'hex');
  const actualBuf = Buffer.from(hashOtp(email, purpose, code), 'hex');
  const isMatch =
    expectedBuf.length === actualBuf.length && crypto.timingSafeEqual(expectedBuf, actualBuf);

  if (!isMatch) {
    record.attempts += 1;
    const remaining = Math.max(0, record.maxAttempts - record.attempts);
    if (remaining === 0) {
      record.used = true;
    }
    db.saveData(data);

    const err = new Error(
      remaining > 0
        ? `Invalid verification code. ${remaining} attempt(s) remaining.`
        : 'Invalid verification code. Maximum attempts exceeded; please request a new code.'
    );
    err.status = remaining > 0 ? 400 : 429;
    throw err;
  }

  // Single-use consumption
  record.used = true;
  record.verifiedAt = new Date(now).toISOString();
  db.saveData(data);
  return true;
}

/**
 * Deletes all OTP records associated with a deleted user's email.
 */
function deleteOtpsForEmail(rawEmail) {
  const email = String(rawEmail || '').trim().toLowerCase();
  if (!email) return;
  const data = db.getData();
  data.otpRecords = (data.otpRecords || []).filter((r) => r.email !== email);
}

module.exports = {
  createOtp,
  invalidateOtp,
  verifyOtp,
  deleteOtpsForEmail
};
