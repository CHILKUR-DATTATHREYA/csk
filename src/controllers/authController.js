'use strict';

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('../db/database');
const otpService = require('../services/otpService');
const emailService = require('../services/emailService');
const notificationService = require('../services/notificationService');
const { sanitizeUser } = require('../middleware/auth');
const {
  JWT_SECRET,
  ALLOWED_EMAIL_DOMAINS,
  OTP_EXPIRY_MINUTES,
  getAppUrl
} = require('../config/env');
const firebaseConfig = require('../config/firebase');

function validateEmailDomain(email) {
  const parts = String(email || '').trim().split('@');
  if (parts.length !== 2 || !parts[0]) return false;
  const domain = parts[1].toLowerCase();
  return ALLOWED_EMAIL_DOMAINS.includes(domain);
}

function getAuthStatus(req, res) {
  res.json({
    useFirebase: firebaseConfig.useFirebase,
    firebaseAuthInitialized: Boolean(firebaseConfig.firebaseAuth),
    firebaseAdminInitialized: Boolean(firebaseConfig.firebaseAdmin),
    firebaseInitError: firebaseConfig.firebaseInitError,
    hasServiceAccountEnv: firebaseConfig.hasServiceAccountEnv,
    hasClientConfigEnv: firebaseConfig.hasClientConfigEnv,
    hasServiceAccountFile: firebaseConfig.hasServiceAccountFile,
    hasClientConfigFile: firebaseConfig.hasClientConfigFile
  });
}

function getMe(req, res) {
  res.json({ user: req.user });
}

async function sendVerification(req, res) {
  const rawEmail = req.body.email;
  const email = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : '';

  if (!email) {
    return res.status(400).json({ error: 'Email is required' });
  }
  if (!validateEmailDomain(email)) {
    return res.status(400).json({
      error: 'Email must use a supported domain (e.g. gmail.com, outlook.com, yahoo.com)'
    });
  }

  const data = db.getData();
  const existingUser = data.users.find((u) => u.email.toLowerCase() === email);
  if (existingUser) {
    return res.status(400).json({ error: 'Email is already registered. Please sign in.' });
  }

  const otpInfo = otpService.createOtp(email, 'register');

  const emailHtml = emailService.buildEmailTemplate({
    title: 'Verify Your Email Address',
    bodyHtml: `
      <p>Hello,</p>
      <p>Thank you for choosing <strong>CSK Electronics</strong>. Enter the following 6-digit verification code to complete your registration:</p>
      <div style="text-align: center; margin: 28px 0;">
        <span style="font-size: 32px; font-weight: 800; letter-spacing: 6px; padding: 12px 26px; background-color: #f1f5f9; border: 2px dashed #cbd5e1; border-radius: 8px; color: #1e3a8a; display: inline-block; font-family: monospace;">
          ${otpInfo.code}
        </span>
      </div>
      <p style="font-size: 13px; color: #64748b;">
        This code expires in <strong>${OTP_EXPIRY_MINUTES} minutes</strong>. Never share this code with anyone.
      </p>
    `
  });

  try {
    await emailService.sendMail({
      to: email,
      subject: 'CSK Electronics - Email Verification Code',
      html: emailHtml,
      eventType: 'OTP_REGISTER',
      recipientRole: 'customer'
    });

    return res.json({
      message: `Verification code sent to ${email}. Please check your inbox (and spam folder).`,
      expiresInSeconds: otpInfo.expiresInSeconds,
      resendCooldownSeconds: otpInfo.resendCooldownSeconds
    });
  } catch (err) {
    otpService.invalidateOtp(otpInfo.recordId);
    return res.status(503).json({
      error: `Failed to send verification email: ${err.message}`
    });
  }
}

async function register(req, res) {
  const {
    email: rawEmail,
    password,
    name: rawName,
    phone: rawPhone,
    address: rawAddress,
    code,
    isGoogle
  } = req.body;

  const email = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : '';
  const name = typeof rawName === 'string' ? rawName.trim() : '';
  const phone = typeof rawPhone === 'string' ? rawPhone.trim() : '';
  const address = typeof rawAddress === 'string' ? rawAddress.trim() : '';

  const needsPassword = !isGoogle;
  if (!email || (needsPassword && !password) || !name) {
    return res.status(400).json({ error: 'Name, email, and password are required' });
  }
  if (!validateEmailDomain(email)) {
    return res.status(400).json({ error: 'Email must use a supported domain' });
  }
  if (needsPassword && String(password).length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters long' });
  }
  if (phone && !/^[0-9]{10}$/.test(phone)) {
    return res.status(400).json({ error: 'Phone number must be exactly 10 digits' });
  }

  if (isGoogle) {
    if (!firebaseConfig.useFirebase || !firebaseConfig.firebaseAuth) {
      return res.status(403).json({
        error: 'Google Sign-In requires Firebase Authentication to be configured on the server.'
      });
    }
    const authHeader = req.headers.authorization;
    const idToken = authHeader && authHeader.split(' ')[1];
    if (!idToken) {
      return res.status(401).json({ error: 'Google verification token is missing.' });
    }
    try {
      const decodedGoogle = await firebaseConfig.firebaseAuth.verifyIdToken(idToken);
      if (!decodedGoogle.email || decodedGoogle.email.toLowerCase() !== email) {
        return res.status(403).json({ error: 'Google token email does not match registration email.' });
      }
      if (decodedGoogle.email_verified === false) {
        return res.status(403).json({ error: 'Google email is not verified.' });
      }
    } catch (_) {
      return res.status(401).json({ error: 'Invalid or expired Google session.' });
    }
  } else {
    otpService.verifyOtp(email, 'register', code);
  }

  const data = db.getData();
  if (data.users.find((u) => u.email.toLowerCase() === email)) {
    return res.status(400).json({ error: 'Email already registered' });
  }

  if (firebaseConfig.useFirebase && firebaseConfig.firebaseAuth && !isGoogle) {
    try {
      const createParams = { email, password, displayName: name };
      const cleanedPhone = phone.replace(/\D/g, '');
      if (cleanedPhone.length === 10) {
        createParams.phoneNumber = `+91${cleanedPhone}`;
      }
      await firebaseConfig.firebaseAuth.createUser(createParams);
    } catch (fbErr) {
      if (fbErr.code === 'auth/email-already-exists') {
        const fbUser = await firebaseConfig.firebaseAuth.getUserByEmail(email);
        await firebaseConfig.firebaseAuth.updateUser(fbUser.uid, { password, displayName: name });
      } else {
        return res.status(400).json({ error: 'Firebase registration failed: ' + fbErr.message });
      }
    }
  }

  const salt = bcrypt.genSaltSync(10);
  const newUser = {
    id: 'u-' + crypto.randomUUID().substring(0, 8),
    email,
    passwordHash: password ? bcrypt.hashSync(password, salt) : '',
    name,
    role: 'customer',
    phone: phone || '',
    address: address || '',
    createdAt: new Date().toISOString()
  };

  data.users.push(newUser);
  db.addRequestUpdate(
    data,
    'USER-MGMT',
    'User Registered',
    `New customer "${name}" (${email}) registered via verified email OTP.`,
    'Customer'
  );
  db.saveData(data);

  notificationService.notifyWelcomeCustomer(newUser).catch(() => {});

  return res.status(201).json({ message: 'Registration successful' });
}

async function sendLoginOtp(req, res) {
  const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  if (!email) {
    return res.status(400).json({ error: 'Email is required' });
  }

  const data = db.getData();
  const user = data.users.find((u) => u.email.toLowerCase() === email);
  if (!user) {
    return res.status(404).json({ error: 'No active account found with this email address.' });
  }

  const otpInfo = otpService.createOtp(user.email, 'login');

  const emailHtml = emailService.buildEmailTemplate({
    title: 'Your Sign-In Verification Code',
    bodyHtml: `
      <p>Hello <strong>${user.name}</strong>,</p>
      <p>Use the 6-digit verification code below to sign in to your <strong>CSK Electronics</strong> (${user.role}) account:</p>
      <div style="text-align: center; margin: 28px 0;">
        <span style="font-size: 32px; font-weight: 800; letter-spacing: 6px; padding: 12px 26px; background-color: #f1f5f9; border: 2px dashed #cbd5e1; border-radius: 8px; color: #1e3a8a; display: inline-block; font-family: monospace;">
          ${otpInfo.code}
        </span>
      </div>
      <p style="font-size: 13px; color: #64748b;">
        This code expires in <strong>${OTP_EXPIRY_MINUTES} minutes</strong>. If you did not attempt to sign in, please ignore this email.
      </p>
    `
  });

  try {
    await emailService.sendMail({
      to: user.email,
      subject: 'CSK Electronics - Sign-In OTP Code',
      html: emailHtml,
      eventType: 'OTP_LOGIN',
      recipientRole: user.role
    });

    return res.json({
      message: `One-time login code sent to ${user.email}.`,
      expiresInSeconds: otpInfo.expiresInSeconds,
      resendCooldownSeconds: otpInfo.resendCooldownSeconds
    });
  } catch (err) {
    otpService.invalidateOtp(otpInfo.recordId);
    return res.status(503).json({
      error: `Failed to send login OTP email: ${err.message}`
    });
  }
}

async function verifyLoginOtp(req, res) {
  const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const code = typeof req.body.code === 'string' ? req.body.code.trim() : '';

  if (!email || !code) {
    return res.status(400).json({ error: 'Email and 6-digit OTP code are required' });
  }

  const data = db.getData();
  const user = data.users.find((u) => u.email.toLowerCase() === email);
  if (!user) {
    return res.status(404).json({ error: 'Account not found or has been removed.' });
  }

  otpService.verifyOtp(user.email, 'login', code);

  const localToken = jwt.sign(
    { id: user.id, email: user.email, name: user.name, role: user.role },
    JWT_SECRET,
    { expiresIn: '24h' }
  );

  return res.json({
    token: localToken,
    user: sanitizeUser(user)
  });
}

async function login(req, res) {
  const authHeader = req.headers.authorization;
  const token = authHeader && authHeader.split(' ')[1];

  if (token && (!firebaseConfig.useFirebase || !firebaseConfig.firebaseAuth)) {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({
        error: 'Firebase Auth is not active on this server.'
      });
    }
  }

  if (firebaseConfig.useFirebase && firebaseConfig.firebaseAuth && token) {
    try {
      const decodedToken = await firebaseConfig.firebaseAuth.verifyIdToken(token);
      if (!decodedToken.email) {
        return res.status(401).json({ error: 'Firebase token does not contain an email address.' });
      }
      const data = db.getData();
      const user = data.users.find(
        (u) => u.email.toLowerCase() === decodedToken.email.toLowerCase()
      );
      if (!user) {
        return res.status(404).json({ error: 'Email not registered' });
      }
      return res.json({ token, user: sanitizeUser(user) });
    } catch (err) {
      return res.status(401).json({ error: 'Invalid Firebase ID token: ' + err.message });
    }
  }

  const { email, password } = req.body;
  if (!email || !password) {
    return res.status(400).json({ error: 'Email and password are required' });
  }

  const data = db.getData();
  const loginEmail = email.trim().toLowerCase();
  const user = data.users.find((u) => u.email.toLowerCase() === loginEmail);

  if (!user) {
    return res.status(404).json({ error: 'Email not registered' });
  }

  if (!user.passwordHash) {
    return res.status(400).json({
      error: 'This account uses Google Sign-In or Email OTP. Please sign in with Google or OTP.'
    });
  }

  if (!bcrypt.compareSync(password, user.passwordHash)) {
    return res.status(400).json({ error: 'Invalid email or password' });
  }

  const localToken = jwt.sign(
    { id: user.id, email: user.email, name: user.name, role: user.role },
    JWT_SECRET,
    { expiresIn: '24h' }
  );

  return res.json({
    token: localToken,
    user: sanitizeUser(user)
  });
}

async function forgotPassword(req, res) {
  const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  if (!email) {
    return res.status(400).json({ error: 'Email is required' });
  }

  const data = db.getData();
  const user = data.users.find((u) => u.email.toLowerCase() === email);
  if (!user) {
    return res.status(404).json({ error: 'No account registered with this email address' });
  }

  const otpInfo = otpService.createOtp(user.email, 'reset-password');
  const emailHtml = emailService.buildEmailTemplate({
    title: 'Password Reset Verification Code',
    bodyHtml: `
      <p>Dear <strong>${user.name || 'Valued User'}</strong>,</p>
      <p>We received a request to reset the password for your CSK Electronics account. Enter this 6-digit verification code to set a new password:</p>
      <div style="text-align: center; margin: 28px 0;">
        <span style="font-size: 32px; font-weight: 800; letter-spacing: 6px; padding: 12px 26px; background-color: #f1f5f9; border: 2px dashed #cbd5e1; border-radius: 8px; color: #1e3a8a; display: inline-block; font-family: monospace;">
          ${otpInfo.code}
        </span>
      </div>
      <p style="font-size: 13px; color: #64748b;">
        This code expires in <strong>${OTP_EXPIRY_MINUTES} minutes</strong>. If you did not request a password reset, you can safely ignore this email.
      </p>
      <div style="text-align:center; margin:20px 0;">
        <a href="${getAppUrl()}" class="btn">Return to CSK Electronics</a>
      </div>
    `
  });

  try {
    await emailService.sendMail({
      to: user.email,
      subject: 'CSK Electronics - Password Reset OTP Code',
      html: emailHtml,
      eventType: 'OTP_RESET_PASSWORD',
      recipientRole: user.role
    });

    return res.json({
      message: `Password reset OTP sent to ${user.email}. Please check your inbox.`,
      expiresInSeconds: otpInfo.expiresInSeconds,
      resendCooldownSeconds: otpInfo.resendCooldownSeconds
    });
  } catch (err) {
    otpService.invalidateOtp(otpInfo.recordId);
    return res.status(503).json({
      error: `Failed to send password reset email: ${err.message}`
    });
  }
}

async function resetPassword(req, res) {
  const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const code = typeof req.body.code === 'string' ? req.body.code.trim() : '';
  const newPassword = typeof req.body.newPassword === 'string' ? req.body.newPassword : '';

  if (!email || !code || !newPassword) {
    return res.status(400).json({ error: 'Email, OTP code, and new password are required' });
  }
  if (newPassword.length < 6) {
    return res.status(400).json({ error: 'New password must be at least 6 characters long' });
  }

  const data = db.getData();
  const user = data.users.find((u) => u.email.toLowerCase() === email);
  if (!user) {
    return res.status(404).json({ error: 'No account registered with this email address' });
  }

  otpService.verifyOtp(user.email, 'reset-password', code);

  if (firebaseConfig.useFirebase && firebaseConfig.firebaseAuth) {
    try {
      const fbUser = await firebaseConfig.firebaseAuth.getUserByEmail(user.email);
      await firebaseConfig.firebaseAuth.updateUser(fbUser.uid, { password: newPassword });
    } catch (fbErr) {
      if (fbErr.code !== 'auth/user-not-found') {
        return res.status(400).json({ error: 'Failed to sync Firebase password: ' + fbErr.message });
      }
    }
  }

  const salt = bcrypt.genSaltSync(10);
  user.passwordHash = bcrypt.hashSync(newPassword, salt);
  if (user.plainPassword !== undefined) {
    user.plainPassword = newPassword;
  }
  db.addRequestUpdate(
    data,
    'USER-MGMT',
    'Password Reset',
    `Password reset completed via email OTP for ${user.email}.`,
    user.name
  );
  db.saveData(data);

  return res.json({ message: 'Password reset successfully! You can now sign in.' });
}

async function changePassword(req, res) {
  const { oldPassword, newPassword } = req.body;
  if (!oldPassword || !newPassword) {
    return res.status(400).json({ error: 'Current and new passwords are required' });
  }
  if (String(newPassword).length < 6) {
    return res.status(400).json({ error: 'New password must be at least 6 characters long' });
  }

  const data = db.getData();
  const user = data.users.find((u) => u.id === req.user.id);
  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }
  if (!user.passwordHash || !bcrypt.compareSync(oldPassword, user.passwordHash)) {
    return res.status(400).json({ error: 'Incorrect current password' });
  }

  if (firebaseConfig.useFirebase && firebaseConfig.firebaseAuth) {
    try {
      const fbUser = await firebaseConfig.firebaseAuth.getUserByEmail(user.email);
      await firebaseConfig.firebaseAuth.updateUser(fbUser.uid, { password: newPassword });
    } catch (fbErr) {
      if (fbErr.code !== 'auth/user-not-found') {
        return res.status(400).json({ error: 'Failed to update Firebase password: ' + fbErr.message });
      }
    }
  }

  const salt = bcrypt.genSaltSync(10);
  user.passwordHash = bcrypt.hashSync(newPassword, salt);
  if (user.plainPassword !== undefined) {
    user.plainPassword = newPassword;
  }
  db.saveData(data);

  return res.json({ message: 'Password updated successfully!' });
}

module.exports = {
  getAuthStatus,
  getMe,
  sendVerification,
  register,
  sendLoginOtp,
  verifyLoginOtp,
  login,
  forgotPassword,
  resetPassword,
  changePassword
};
