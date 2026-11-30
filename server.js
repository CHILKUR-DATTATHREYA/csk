const express = require('express');
const cors = require('cors');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// Load local .env file if present (without overriding platform env vars on Vercel/Railway)
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  try {
    const envLines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
    for (const line of envLines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx === -1) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      let val = trimmed.slice(eqIdx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (key && process.env[key] === undefined) {
        process.env[key] = val;
      }
    }
  } catch (envErr) {
    console.warn('⚠️ [ENV] Could not parse .env file:', envErr.message);
  }
}

const db = require('./db');
const mailService = require('./mailService');

// Firebase Admin SDK Configuration (Auto-detects credentials file or env variables)
const serviceAccountPath = path.join(__dirname, 'firebase-service-account.json');
const clientConfigPath = path.join(__dirname, 'public', 'firebase-config.json');
let firebaseAdmin = null;
let firebaseAuth = null;
let useFirebase = false;
let firebaseInitError = null;

function parseJsonEnv(raw) {
  if (!raw || typeof raw !== 'string') return null;
  let str = raw.trim();
  if ((str.startsWith("'") && str.endsWith("'")) || (str.startsWith('"') && str.endsWith('"'))) {
    const inner = str.slice(1, -1).trim();
    if (inner.startsWith('{')) str = inner;
  }
  try {
    return JSON.parse(str);
  } catch (e) {
    const sanitized = str.replace(/\r?\n/g, '\\n');
    return JSON.parse(sanitized);
  }
}

const hasServiceAccount = fs.existsSync(serviceAccountPath) || process.env.FIREBASE_SERVICE_ACCOUNT;
const hasClientConfig = fs.existsSync(clientConfigPath) || process.env.FIREBASE_CONFIG;

let parsedClientConfig = null;
if (fs.existsSync(clientConfigPath)) {
  try {
    parsedClientConfig = JSON.parse(fs.readFileSync(clientConfigPath, 'utf8'));
  } catch (err) {
    firebaseInitError = 'Invalid public/firebase-config.json: ' + err.message;
    console.error('❌ [FIREBASE]', firebaseInitError);
  }
} else if (process.env.FIREBASE_CONFIG) {
  try {
    parsedClientConfig = parseJsonEnv(process.env.FIREBASE_CONFIG);
  } catch (err) {
    firebaseInitError = 'Invalid FIREBASE_CONFIG env variable: ' + err.message;
    console.error('❌ [FIREBASE]', firebaseInitError);
  }
}

if (hasServiceAccount && parsedClientConfig) {
  try {
    firebaseAdmin = require('firebase-admin/app');
    const { initializeApp, cert, getApps, getApp } = firebaseAdmin;
    const { getAuth } = require('firebase-admin/auth');

    let serviceAccount;
    if (fs.existsSync(serviceAccountPath)) {
      serviceAccount = require('./firebase-service-account.json');
    } else {
      serviceAccount = parseJsonEnv(process.env.FIREBASE_SERVICE_ACCOUNT);
    }

    if (serviceAccount && typeof serviceAccount.private_key === 'string') {
      serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, '\n');
    }

    const appInstance = getApps().length > 0
          ? getApp()
          : initializeApp({
            credential: cert(serviceAccount)
          });
        firebaseAuth = getAuth(appInstance);
        useFirebase = true;
        console.log('🔥 [FIREBASE] Successfully initialized and activated Firebase Auth verification mode.');
      } catch (err) {
        firebaseInitError = err.message;
        console.error('❌ [FIREBASE] Error initializing firebase-admin SDK:', err.message);
      }
  } else {
    console.log('🔐 [AUTH] Running in local JWT Auth mode. (Add firebase-service-account.json to root directory or set FIREBASE_SERVICE_ACCOUNT/FIREBASE_CONFIG env variables to enable Firebase)');
  }

  const app = express();
  const PORT = process.env.PORT || 3000;
  const JWT_SECRET = process.env.JWT_SECRET || 'csk_super_secret_key_2026';

  const getAppUrl = () => {
    if (process.env.APP_URL) return process.env.APP_URL;
    if (process.env.VERCEL_PROJECT_PRODUCTION_URL) return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
    if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;
    if (process.env.RAILWAY_STATIC_URL) return `https://${process.env.RAILWAY_STATIC_URL}`;
    if (process.env.RAILWAY_PUBLIC_DOMAIN) return `https://${process.env.RAILWAY_PUBLIC_DOMAIN}`;
    return `http://localhost:${PORT}`;
  };

  app.use(cors());
  app.use(express.json());

  // Serve Firebase client config via both /api/firebase-config (works with Vercel /api rewrite)
  // and /firebase-config.json (for local dev), ONLY when server Firebase Admin is also active.
  function serveFirebaseConfig(req, res) {
    if (!useFirebase || !parsedClientConfig) {
      return res.status(404).json({ error: 'Firebase auth is not active on this server' });
    }
    return res.json(parsedClientConfig);
  }
  app.get('/api/firebase-config', serveFirebaseConfig);
  app.get('/firebase-config.json', serveFirebaseConfig);

  app.use(express.static(path.join(__dirname, 'public')));

  // Database Synchronization Middleware for Serverless Environment
  // Strategy: pull fresh data BEFORE every API request, push changes BEFORE sending response.
  // Skip external DB sync on lightweight config/status/SSE routes.
  app.use(async (req, res, next) => {
    if (!req.path.startsWith('/api')) return next();
    if (
      req.path === '/api/firebase-config' ||
      req.path === '/api/auth/status' ||
      req.path === '/api/version' ||
      req.path === '/api/notifications/sse'
    ) {
      return next();
    }

    // Always pull latest from cloud before handling the request
    try {
      await db.pullLatest();
    } catch (err) {
      console.error('📧 [DB SYNC] Pull failed:', err.message);
    }

    // Wrap res.json so we can push dirty data to cloud BEFORE the response bytes go out
    const _json = res.json.bind(res);
    res.json = async function (payload) {
      if (db.isDirty()) {
        try {
          await db.pushLatest();
          console.log('📧 [DB SYNC] Pushed to cloud successfully.');
        } catch (err) {
          console.error('📧 [DB SYNC] Push failed:', err.message);
        }
      }
      // Now actually send the response
      _json(payload);
    };

    // Also wrap res.status(...).json(...) pattern — handled by the above since
    // res.status returns res and json is already patched.
    next();
  });

  // Server-Sent Events clients
  let sseClients = [];

  // Version check endpoint to verify deployments
  app.get('/api/version', (req, res) => {
    res.json({ version: "v2-clean-db" });
  });

  // SSE Registration Endpoint
  app.get('/api/notifications/sse', (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'Access-Control-Allow-Origin': '*'
    });
    res.write('\n');
    sseClients.push(res);

    req.on('close', () => {
      sseClients = sseClients.filter(client => client !== res);
    });
  });

  // Helper to broadcast notification to all clients
  function broadcast(type, message, details = {}) {
    const payload = JSON.stringify({ type, message, details, timestamp: new Date().toISOString() });
    sseClients.forEach(client => {
      client.write(`data: ${payload}\n\n`);
    });
  }

  // Authentication Middleware
  async function authenticateToken(req, res, next) {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    if (!token) return res.status(401).json({ error: 'Access token missing' });

    // 1. Try Firebase ID token verification if Firebase Admin is active
    if (useFirebase && firebaseAuth) {
      try {
        const decodedToken = await firebaseAuth.verifyIdToken(token);
        const data = db.getData();
        const user = data.users.find(u => u.email.toLowerCase() === decodedToken.email.toLowerCase());

        if (!user) {
          return res.status(401).json({ error: 'Firebase credentials valid, but user is not registered in CSK local database.' });
        }

        req.user = {
          id: user.id,
          email: user.email,
          name: user.name,
          role: user.role,
          phone: user.phone,
          address: user.address,
          specialization: user.specialization
        };
        return next();
      } catch (fbErr) {
        // Fall through to local JWT verification (supports seeded/local users even when Firebase is enabled)
      }
    }

    // 2. Local JWT verification
    jwt.verify(token, JWT_SECRET, (err, decoded) => {
      if (err) {
        return res.status(401).json({ error: 'Invalid or expired token' });
      }
      const data = db.getData();
      const user = data.users.find(u => u.id === decoded.id);
      if (!user) {
        return res.status(401).json({ error: 'User account no longer exists' });
      }
      req.user = {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        phone: user.phone,
        address: user.address,
        specialization: user.specialization
      };
      next();
    });
  }

  // Authorization Middleware
  function requireRole(roles) {
    return (req, res, next) => {
      if (!roles.includes(req.user.role)) {
        return res.status(403).json({ error: 'Access denied: Insufficient privileges' });
      }
      next();
    };
  }

  // Helper to log requests updates
  function addRequestUpdate(data, requestId, status, note, updatedBy) {
    const newUpdate = {
      requestId,
      status,
      note,
      updatedBy,
      createdAt: new Date().toISOString()
    };
    data.updates.push(newUpdate);
  }

  // AUTHENTICATION ENDPOINTS
  // NOTE: OTP verification codes are stored in db.json (not in-memory) so they
  // persist across serverless function restarts on Vercel/Railway.

  app.get('/api/auth/status', (req, res) => {
    res.json({
      useFirebase,
      firebaseAuthInitialized: !!firebaseAuth,
      firebaseAdminInitialized: !!firebaseAdmin,
      firebaseInitError,
      hasServiceAccountEnv: !!process.env.FIREBASE_SERVICE_ACCOUNT,
      hasClientConfigEnv: !!process.env.FIREBASE_CONFIG,
      hasServiceAccountFile: fs.existsSync(serviceAccountPath),
      hasClientConfigFile: fs.existsSync(clientConfigPath)
    });
  });

  app.post('/api/auth/send-verification', async (req, res) => {
    const { email } = req.body;
    if (!email) {
      return res.status(400).json({ error: 'Email is required' });
    }

    // Validate email domain
    const allowedDomains = ['gmail.com', 'outlook.com', 'yahoo.com', 'hotmail.com', 'icloud.com', 'csk.com', 'live.com', 'msn.com', 'aol.com', 'zoho.com', 'protonmail.com', 'proton.me'];
    const emailParts = email.split('@');
    if (emailParts.length < 2) {
      return res.status(400).json({ error: 'Invalid email format' });
    }
    const domain = emailParts[emailParts.length - 1].toLowerCase();
    if (!allowedDomains.includes(domain)) {
      return res.status(400).json({ error: 'Email must use a supported domain (e.g. gmail.com, outlook.com)' });
    }

    const data = db.getData();
    const existingUser = data.users.find(u => u.email.toLowerCase() === email.toLowerCase());
    if (existingUser) {
      return res.status(400).json({ error: 'Email already registered' });
    }

    // Generate 6-digit verification code
    const code = Math.floor(100000 + Math.random() * 900000).toString();

    // Create a secure stateless verification token containing hashed code and email
    // Signed using JWT_SECRET. This works 100% across serverless containers on Vercel.
    const verificationToken = jwt.sign(
      {
        email: email.toLowerCase(),
        codeHash: crypto.createHash('sha256').update(code).digest('hex')
      },
      JWT_SECRET,
      { expiresIn: '10m' }
    );


    // Send verification email
    const verificationEmailHtml = mailService.buildEmailTemplate({
      title: 'Verify Your Email Address 🔑',
      bodyHtml: `
      <p>Hello,</p>
      <p>Thank you for choosing <strong>CSK Electronics</strong>. To complete your registration, please use the following 6-digit verification code:</p>
      <div style="text-align: center; margin: 30px 0;">
        <span style="font-size: 32px; font-weight: 800; letter-spacing: 6px; padding: 10px 24px; background-color: #f1f5f9; border: 2px dashed #cbd5e1; border-radius: 8px; color: #1e3a8a; display: inline-block;">
          ${code}
        </span>
      </div>
      <p style="font-size: 13px; color: #64748b;">This code is valid for 10 minutes. If you did not request this code, please ignore this email.</p>
    `
    });

    try {
      // Race SMTP against a 6s timeout so Vercel serverless functions don't hit 504 before returning fallbackMode
      const mailPromise = mailService.sendMail({
        to: email,
        subject: 'CSK Electronics - Verify Your Email Address 🔑',
        html: verificationEmailHtml
      });
      const timeoutPromise = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('SMTP connection timed out')), 6000)
      );
      const info = await Promise.race([mailPromise, timeoutPromise]);

      let responseMsg = 'Verification code sent to your email.';
      if (info && info.mock) {
        console.log(`🔑 [MOCK] Verification code for ${email} is: ${code}`);
        responseMsg = `[MOCK] Verification code: ${code} (SMTP not configured, checked logs)`;
        return res.json({ message: responseMsg, verificationToken, fallbackMode: true, code });
      }

      res.json({ message: responseMsg, verificationToken });
    } catch (err) {
      console.error('⚠️ [SMTP FAIL] Could not connect to SMTP server, falling back to return code directly:', err.message);
      const fallbackMsg = `[MOCK] Verification code: ${code} (SMTP failed: ${err.message})`;
      res.json({
        message: fallbackMsg,
        verificationToken,
        fallbackMode: true,
        code
      });
    }
  });

  app.post('/api/auth/register', async (req, res) => {
    const { email: rawEmail, password, name: rawName, phone: rawPhone, address: rawAddress, code, verificationToken, isGoogle } = req.body;
    const email = typeof rawEmail === 'string' ? rawEmail.trim() : '';
    const name = typeof rawName === 'string' ? rawName.trim() : '';
    const phone = typeof rawPhone === 'string' ? rawPhone.trim() : '';
    const address = typeof rawAddress === 'string' ? rawAddress.trim() : '';

    // In Google sign-in mode, password is optional in Firebase mode (managed by Google).
    // For regular email registration, require password so local fallback & Firebase both stay in sync.
    const needsPassword = !isGoogle;
    if (!email || (needsPassword && !password) || !name) {
      return res.status(400).json({ error: 'Name, email, and password are required' });
    }

    // Validate email domain
    const allowedDomains = ['gmail.com', 'outlook.com', 'yahoo.com', 'hotmail.com', 'icloud.com', 'csk.com', 'live.com', 'msn.com', 'aol.com', 'zoho.com', 'protonmail.com', 'proton.me'];
    const emailParts = email.split('@');
    if (emailParts.length < 2) {
      return res.status(400).json({ error: 'Invalid email format' });
    }
    const domain = emailParts[emailParts.length - 1].toLowerCase();
    if (!allowedDomains.includes(domain)) {
      return res.status(400).json({ error: 'Email must use a supported domain (e.g. gmail.com, outlook.com)' });
    }

    // Validate phone number (10 digits)
    if (phone) {
      const phoneRegex = /^[0-9]{10}$/;
      if (!phoneRegex.test(phone)) {
        return res.status(400).json({ error: 'Phone number must be exactly 10 digits' });
      }
    }

    // Google registration requires active Firebase Auth and a verified Google Firebase ID token
    if (isGoogle) {
      if (!useFirebase || !firebaseAuth) {
        return res.status(403).json({ error: 'Google Sign-In requires Firebase Authentication to be configured on the server.' });
      }
      const authHeader = req.headers['authorization'];
      const idToken = authHeader && authHeader.split(' ')[1];
      if (!idToken) {
        return res.status(401).json({ error: 'Google verification token is missing. Please sign in with Google again.' });
      }
      try {
        const decodedGoogle = await firebaseAuth.verifyIdToken(idToken);
        if (!decodedGoogle.email || decodedGoogle.email.toLowerCase() !== email.toLowerCase()) {
          return res.status(403).json({ error: 'Google token email does not match registration email.' });
        }
        if (decodedGoogle.email_verified === false) {
          return res.status(403).json({ error: 'Google email is not verified.' });
        }
      } catch (fbErr) {
        return res.status(401).json({ error: 'Invalid or expired Google session. Please sign in with Google again.' });
      }
    }

    // Verification code check (for normal email/password registration)
    if (!isGoogle) {
      if (!verificationToken) {
        return res.status(400).json({ error: 'Missing verification token. Please request a new code.' });
      }
      if (!code || typeof code !== 'string') {
        return res.status(400).json({ error: 'Verification code is required.' });
      }
      try {
        const decoded = jwt.verify(verificationToken, JWT_SECRET);

        // Verify email matches the token
        if (decoded.email !== email.toLowerCase()) {
          return res.status(400).json({ error: 'Verification token does not match the registration email.' });
        }

        // Verify code matches
        const codeHash = crypto.createHash('sha256').update(code.trim()).digest('hex');
        if (decoded.codeHash !== codeHash) {
          return res.status(400).json({ error: 'Invalid verification code.' });
        }
      } catch (err) {
        if (err.name === 'TokenExpiredError') {
          return res.status(400).json({ error: 'Verification code expired. Please request a new one.' });
        }
        return res.status(400).json({ error: 'Invalid or expired verification token.' });
      }
    }

    const data = db.getData();
    const existingUser = data.users.find(u => u.email.toLowerCase() === email.toLowerCase());
    if (existingUser) {
      return res.status(400).json({ error: 'Email already registered' });
    }

    // In Firebase mode (non-Google), create or sync the Firebase Auth user atomically AFTER OTP verification passes
    if (useFirebase && firebaseAuth && !isGoogle) {
      try {
        const createParams = {
          email,
          password,
          displayName: name
        };
        const cleanedPhone = phone.replace(/\D/g, '');
        if (cleanedPhone.length === 10) {
          createParams.phoneNumber = `+91${cleanedPhone}`;
        }
        await firebaseAuth.createUser(createParams);
      } catch (fbErr) {
        if (fbErr.code === 'auth/email-already-exists') {
          // User existed in Firebase from a prior failed/wiped registration; update password since OTP proved email ownership
          try {
            const fbUser = await firebaseAuth.getUserByEmail(email);
            await firebaseAuth.updateUser(fbUser.uid, { password, displayName: name });
          } catch (updateErr) {
            return res.status(400).json({ error: 'Firebase registration sync failed: ' + updateErr.message });
          }
        } else {
          return res.status(400).json({ error: 'Firebase registration failed: ' + fbErr.message });
        }
      }
    }

    const salt = bcrypt.genSaltSync(10);
    const passwordHash = password ? bcrypt.hashSync(password, salt) : '';

    const newUser = {
      id: 'u-' + crypto.randomUUID().substring(0, 8),
      email,
      passwordHash,
      name,
      role: 'customer',
      phone: phone || '',
      address: address || ''
    };

    data.users.push(newUser);
    db.saveData(data);

    // Send Welcome Email
    const regDate = mailService.fmtDate(new Date());
    const welcomeEmailHtml = mailService.buildEmailTemplate({
      title: 'Welcome to CSK Electronics! 🎉',
      bodyHtml: `
      <p>Dear <strong>${name}</strong>,</p>
      <p>Thank you for registering with <strong>CSK Electronics</strong>. Your customer account has been created successfully and you can now login to track your TV repair jobs.</p>

      <div class="notice-box">
        <h4>⚠️ Important: Independent Multi-Brand Service Center</h4>
        <p>This is <strong>not an Authorized Brand Service Center</strong>. CSK Electronics is an independent repair center specializing in <strong>all brands of TVs</strong> (Samsung, Sony, LG, Panasonic, TCL, Mi, Hisense, Philips, OnePlus &amp; more). We offer competitive pricing and flexible repair timelines.</p>
      </div>

      <p class="section-title">📋 Your Account Details</p>
      <table class="details-table">
        <tr><td class="label">Full Name</td><td class="value"><strong>${name}</strong></td></tr>
        <tr><td class="label">Email Address</td><td class="value">${email}</td></tr>
        <tr><td class="label">Phone Number</td><td class="value">${phone || 'N/A'}</td></tr>
        <tr><td class="label">Address</td><td class="value">${address || 'N/A'}</td></tr>
        <tr><td class="label">Registered On</td><td class="value">${regDate}</td></tr>
        <tr><td class="label">Account Role</td><td class="value"><span class="badge badge-info">Customer</span></td></tr>
      </table>

      <p>Through your customer dashboard you can:</p>
      <ul style="color:#475569; font-size:14px; line-height:2;">
        <li>📝 Register TV repair complaints</li>
        <li>🔍 Track repair status in real-time</li>
        <li>✅ Approve/reject service estimates</li>
        <li>🖊️ Sign invoices digitally</li>
      </ul>

      <div style="text-align: center; margin: 28px 0;">
        <a href="${getAppUrl()}" class="btn">🚀 Go to My Dashboard</a>
      </div>
    `
    });

    mailService.sendMail({
      to: email,
      subject: 'CSK Electronics - Welcome & Registration Successful ✅',
      html: welcomeEmailHtml
    }).catch(err => console.error('Error sending welcome email:', err.message));

    // Send Welcome SMS
    const welcomeSmsMessage = `Welcome to CSK Electronics, ${name}!\nYour account has been registered successfully.\nYou can now login using your email: ${email}\nLogin: ${getAppUrl()}`;
    mailService.sendSimulatedSMS(phone || 'N/A', welcomeSmsMessage);

    res.status(201).json({ message: 'Registration successful' });
  });

  app.post('/api/auth/login', async (req, res) => {
    // If authorization header is present and Firebase mode is active, handle token login
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    if (token && (!useFirebase || !firebaseAuth)) {
      const { email, password } = req.body;
      if (email && password) {
        console.log(`ℹ️ [AUTH] Client sent token, but Firebase is inactive. Falling back to local auth for ${email}`);
      } else {
        return res.status(400).json({
          error: 'Firebase Auth is not active on this server. Please ensure the FIREBASE_SERVICE_ACCOUNT environment variable is set correctly.'
        });
      }
    }

    if (useFirebase && firebaseAuth && token) {
      try {
        const decodedToken = await firebaseAuth.verifyIdToken(token);
        if (!decodedToken.email) {
          return res.status(401).json({ error: 'Firebase token does not contain an email address.' });
        }
        const data = db.getData();
        const user = data.users.find(u => u.email.toLowerCase() === decodedToken.email.toLowerCase());

        if (!user) {
          return res.status(404).json({ error: 'Email not registered' });
        }

        return res.json({
          token,
          user: {
            id: user.id,
            email: user.email,
            name: user.name,
            role: user.role,
            phone: user.phone,
            address: user.address,
            specialization: user.specialization
          }
        });
      } catch (err) {
        return res.status(401).json({ error: 'Invalid Firebase ID token: ' + err.message });
      }
    }

    // Fallback to standard email/password credentials login (also handles seeded local users when Firebase is active)
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    const data = db.getData();
    const loginEmail = email.trim().toLowerCase();

    // Allow login using registered email OR admin fallback if u-admin
    let user = data.users.find(u => u.email.toLowerCase() === loginEmail);
    if (!user && loginEmail === 'cskelectronicservices@gmail.com') {
      user = data.users.find(u => u.role === 'admin');
    }

    if (!user) {
      return res.status(404).json({ error: 'Email not registered' });
    }

    if (!user.passwordHash) {
      return res.status(400).json({ error: 'This account uses Google Sign-In. Please sign in with Google or reset your password.' });
    }

    if (!bcrypt.compareSync(password, user.passwordHash)) {
      return res.status(400).json({ error: 'Invalid email or password' });
    }

    const localToken = jwt.sign(
      { id: user.id, email: user.email, name: user.name, role: user.role },
      JWT_SECRET,
      { expiresIn: '24h' }
    );

    res.json({
      token: localToken,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        phone: user.phone,
        address: user.address,
        specialization: user.specialization
      }
    });
  });

  app.post('/api/auth/forgot-password', async (req, res) => {
    const { email } = req.body;
    if (!email) {
      return res.status(400).json({ error: 'Email is required' });
    }

    const data = db.getData();
    const user = data.users.find(u => u.email.toLowerCase() === email.trim().toLowerCase());

    if (!user) {
      return res.status(404).json({ error: 'No account registered with this email address' });
    }

    // Generate a random temporary password
    const tempPassword = 'CSK-' + Math.random().toString(36).substring(2, 8).toUpperCase();

    // Sync temporary password to Firebase Auth if active
    if (useFirebase && firebaseAuth) {
      try {
        const fbUser = await firebaseAuth.getUserByEmail(user.email);
        await firebaseAuth.updateUser(fbUser.uid, { password: tempPassword });
      } catch (fbErr) {
        if (fbErr.code !== 'auth/user-not-found') {
          console.error('[FORGOT PASSWORD FIREBASE SYNC ERROR]', fbErr.message);
        }
      }
    }

    // Hash and save the temporary password
    const salt = bcrypt.genSaltSync(10);
    user.passwordHash = bcrypt.hashSync(tempPassword, salt);
    if (user.plainPassword !== undefined) {
      user.plainPassword = tempPassword;
    }
    db.saveData(data);

    // Build the reset email
    const resetDate = mailService.fmtDate(new Date());
    const emailHtml = mailService.buildEmailTemplate({
      title: '🔐 Password Reset — Temporary Password',
      bodyHtml: `
      <p>Dear <strong>${user.name || 'Valued Customer'}</strong>,</p>
      <p>We received a password reset request for your CSK Electronics account. A temporary password has been generated for you.</p>

      <p class="section-title">🔑 Your Temporary Password</p>
      <div style="background: linear-gradient(135deg, #1e3a8a, #2563eb); border-radius: 10px; padding: 24px; text-align: center; margin: 20px 0;">
        <div style="font-size: 28px; font-weight: 900; letter-spacing: 4px; color: #ffffff; font-family: monospace;">${tempPassword}</div>
        <div style="font-size: 12px; color: #bfdbfe; margin-top: 8px; text-transform: uppercase; letter-spacing: 1px;">Tap to copy and use at login</div>
      </div>

      <table class="details-table">
        <tr><td class="label">Account Email</td><td class="value">${user.email}</td></tr>
        <tr><td class="label">Account Name</td><td class="value">${user.name || 'N/A'}</td></tr>
        <tr><td class="label">Requested At</td><td class="value">${resetDate}</td></tr>
      </table>

      <p>Use this temporary password to log into your account. After logging in, you can update your password from your profile settings.</p>

      <p style="background-color:#fef2f2; border-left:4px solid #ef4444; padding:12px 16px; border-radius:6px; font-size:14px; color:#991b1b;">
        <strong>⚠️ Security Notice:</strong> If you did not request this password reset, please ignore this email. Your account remains secure.
      </p>

      <div style="text-align:center; margin:24px 0;">
        <a href="${getAppUrl()}" class="btn">🔓 Login with Temporary Password</a>
      </div>
    `
    });

    // AWAIT the email — return real error if it fails (instead of false "success" popup)
    try {
      await mailService.sendMail({
        to: user.email,
        subject: '🔐 CSK Electronics - Password Reset — Temporary Password Inside',
        html: emailHtml
      });
      // Send SMS notification
      const smsMessage = `CSK Electronics:\nPassword reset requested.\nTemp password: ${tempPassword}\nLogin: ${getAppUrl()}`;
      mailService.sendSimulatedSMS(user.phone || 'N/A', smsMessage);
      res.json({ message: `✅ Temporary password sent to ${user.email}. Please check your inbox (also check Spam folder).` });
    } catch (err) {
      console.error('[FORGOT PASSWORD EMAIL ERROR]', err.message);
      // Password was already changed — inform user so they can contact admin
      res.status(500).json({
        error: `❌ Email delivery failed: ${err.message}. Your password has been reset — please contact admin at 7075750640 for the temporary password.`
      });
    }
  });

  app.post('/api/auth/change-password', authenticateToken, async (req, res) => {
    const { oldPassword, newPassword } = req.body;
    if (!oldPassword || !newPassword) {
      return res.status(400).json({ error: 'Current and new passwords are required' });
    }

    const data = db.getData();
    const user = data.users.find(u => u.id === req.user.id);

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    if (!user.passwordHash || !bcrypt.compareSync(oldPassword, user.passwordHash)) {
      return res.status(400).json({ error: 'Incorrect current password' });
    }

    if (useFirebase && firebaseAuth) {
      try {
        const fbUser = await firebaseAuth.getUserByEmail(user.email);
        await firebaseAuth.updateUser(fbUser.uid, { password: newPassword });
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

    res.json({ message: 'Password updated successfully!' });
  });

  // VERIFY ADMIN PASSWORD (FOR SETTINGS PROTECTION)
  app.post('/api/admin/verify-password', authenticateToken, requireRole(['admin']), (req, res) => {
    const { password } = req.body;
    if (!password) {
      return res.status(400).json({ error: 'Password is required' });
    }

    const data = db.getData();
    const user = data.users.find(u => u.id === req.user.id);

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    if (!bcrypt.compareSync(password, user.passwordHash)) {
      return res.status(400).json({ error: 'Incorrect password' });
    }

    res.json({ success: true, message: 'Password verified successfully' });
  });

  // ADMIN DASHBOARD STATS
  app.get('/api/admin/stats', authenticateToken, requireRole(['admin']), (req, res) => {
    const data = db.getData();
    const customers = data.users.filter(u => u.role === 'customer');
    const technicians = data.users.filter(u => u.role === 'technician');

    const totalCustomers = customers.length;
    const totalTechnicians = technicians.length;

    const activeRepairs = data.requests.filter(r => ['Assigned', 'Inspection Completed', 'Waiting Customer Approval', 'Approved', 'Repair In Progress'].includes(r.status)).length;
    const completedRepairs = data.requests.filter(r => r.status === 'Repair Completed' || r.status === 'Invoice Generated').length;
    const pendingRepairs = data.requests.filter(r => r.status === 'New').length;

    // Calculate revenue from invoices
    const totalRevenue = data.invoices.reduce((acc, curr) => acc + (curr.totalAmount || 0), 0);

    res.json({
      totalCustomers,
      totalTechnicians,
      activeRepairs,
      completedRepairs,
      pendingRepairs,
      totalRevenue
    });
  });

  // ADMIN MANAGE USERS
  app.get('/api/admin/users', authenticateToken, requireRole(['admin']), (req, res) => {
    const data = db.getData();
    const users = data.users.map(u => {
      const { passwordHash, ...safeUser } = u;
      return safeUser;
    });
    res.json(users);
  });

  app.post('/api/admin/users', authenticateToken, requireRole(['admin']), async (req, res) => {
    const { email, password, name, role, phone, address, specialization } = req.body;
    if (!email || !password || !name || !role) {
      return res.status(400).json({ error: 'Email, password, name, and role are required' });
    }

    const data = db.getData();
    if (data.users.find(u => u.email.toLowerCase() === email.toLowerCase())) {
      return res.status(400).json({ error: 'Email already registered' });
    }

    // Create Firebase Auth user if active
    if (useFirebase && firebaseAuth) {
      try {
        const createParams = {
          email,
          password,
          displayName: name
        };
        const cleanedPhone = (phone || '').replace(/\D/g, '');
        if (cleanedPhone.length === 10) {
          createParams.phoneNumber = `+91${cleanedPhone}`;
        }
        await firebaseAuth.createUser(createParams);
      } catch (fbErr) {
        return res.status(400).json({ error: 'Firebase registration failed: ' + fbErr.message });
      }
    }

    const salt = bcrypt.genSaltSync(10);
    const newUser = {
      id: 'u-' + crypto.randomUUID().substring(0, 8),
      email,
      passwordHash: bcrypt.hashSync(password, salt),
      plainPassword: password,
      name,
      role,
      phone: phone || '',
      address: address || '',
      specialization: role === 'technician' ? (specialization || 'General TV Repair') : undefined
    };

    data.users.push(newUser);
    addRequestUpdate(data, 'USER-MGMT', 'User Created', `New ${role} "${name}" (${email}) registered by Admin.`, 'Admin');
    db.saveData(data);

    // Send credentials email
    const userRoleLabel = role.charAt(0).toUpperCase() + role.slice(1);
    const credentialsEmailHtml = mailService.buildEmailTemplate({
      title: 'Your CSK Electronics Account is Ready!',
      bodyHtml: `
      <p>Dear ${name},</p>
      <p>An administrator has created your <strong>CSK Electronics</strong> account profile as a <strong>${userRoleLabel}</strong>. You can now log in to the platform using the credentials below.</p>
      
      ${role === 'customer' ? `
      <div style="background-color: #fff1f2; border: 1.5px solid #f43f5e; padding: 20px; border-radius: 10px; margin-bottom: 25px;">
        <h4 style="margin: 0 0 8px 0; font-size: 15px; color: #e11d48; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px;">
          ⚠️ Important Notice: Independent Multi-Brand Service
        </h4>
        <p style="margin: 0; font-size: 14px; line-height: 1.6; color: #9f1239; font-weight: 500;">
          Please note: <strong>This is not an Authorized TV Service Center</strong>. CSK Electronics is an independent service center specializing in repairs of <strong>all types and brands of TVs</strong> (Samsung, Sony, LG, Panasonic, TCL, etc.).
        </p>
      </div>
      ` : ''}

      <p>Here are your login credentials:</p>
      <table class="details-table">
        <tr>
          <td class="label">System Role</td>
          <td class="value"><strong>${userRoleLabel}</strong></td>
        </tr>
        <tr>
          <td class="label">Email Address</td>
          <td class="value">${email}</td>
        </tr>
        <tr>
          <td class="label">Security Password</td>
          <td class="value"><code>${password}</code></td>
        </tr>
        <tr>
          <td class="label">Phone Number</td>
          <td class="value">${phone || 'N/A'}</td>
        </tr>
        ${role === 'technician' ? `
        <tr>
          <td class="label">Specialization</td>
          <td class="value">${specialization || 'General TV Repair'}</td>
        </tr>
        ` : `
        <tr>
          <td class="label">Billing Address</td>
          <td class="value">${address || 'N/A'}</td>
        </tr>
        `}
      </table>

      ${role === 'customer' ? `
      <h3 style="font-size: 15px; font-weight: 700; color: #0f172a; margin-top: 25px; margin-bottom: 10px;">We Repair and Service All Major Brands</h3>
      <table style="width: 100%; border-collapse: collapse; margin-bottom: 25px;">
        <tr>
          <td style="width: 33%; text-align: center; padding: 8px; font-weight: bold; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 4px; font-size: 12px; color: #475569;">Samsung</td>
          <td style="width: 33%; text-align: center; padding: 8px; font-weight: bold; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 4px; font-size: 12px; color: #475569;">Sony</td>
          <td style="width: 33%; text-align: center; padding: 8px; font-weight: bold; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 4px; font-size: 12px; color: #475569;">LG</td>
        </tr>
        <tr>
          <td style="width: 33%; text-align: center; padding: 8px; font-weight: bold; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 4px; font-size: 12px; color: #475569;">Panasonic</td>
          <td style="width: 33%; text-align: center; padding: 8px; font-weight: bold; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 4px; font-size: 12px; color: #475569;">TCL</td>
          <td style="width: 33%; text-align: center; padding: 8px; font-weight: bold; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 4px; font-size: 12px; color: #475569;">OnePlus</td>
        </tr>
      </table>
      ` : ''}

      <div style="text-align: center; margin: 30px 0;">
        <a href="${getAppUrl()}" style="display: inline-block; padding: 12px 28px; background-color: #1e3a8a; color: #ffffff; text-decoration: none; font-weight: bold; border-radius: 8px; font-size: 15px; box-shadow: 0 4px 12px rgba(30, 58, 138, 0.25);">Log In to Dashboard</a>
      </div>
    `
    });

    mailService.sendMail({
      to: email,
      subject: `CSK Electronics - Your ${userRoleLabel} Account is Ready`,
      html: credentialsEmailHtml
    }).catch(err => console.error("Error sending user credentials email:", err.message));

    res.status(201).json({ message: `${role.charAt(0).toUpperCase() + role.slice(1)} created successfully` });
  });

  app.delete('/api/admin/users/:id', authenticateToken, requireRole(['admin']), async (req, res) => {
    const { id } = req.params;
    const data = db.getData();

    const userIndex = data.users.findIndex(u => u.id === id);
    if (userIndex === -1) {
      return res.status(404).json({ error: 'User not found' });
    }

    const user = data.users[userIndex];

    // Prevent deleting oneself
    if (user.id === req.user.id) {
      return res.status(400).json({ error: 'You cannot delete your own admin account' });
    }

    // If Firebase is active, delete the user from Firebase Auth
    if (useFirebase && firebaseAuth) {
      try {
        const fbUser = await firebaseAuth.getUserByEmail(user.email);
        if (fbUser) {
          await firebaseAuth.deleteUser(fbUser.uid);
          console.log(`Successfully deleted Firebase user: ${user.email}`);
        }
      } catch (fbErr) {
        console.error(`Error deleting user from Firebase:`, fbErr.message);
      }
    }
    // If technician, unassign from active requests and revert status to New
    if (user.role === 'technician') {
      (data.requests || []).forEach(reqItem => {
        if (reqItem.assignedTechId === id && reqItem.status !== 'Closed') {
          reqItem.assignedTechId = null;
          reqItem.status = 'New';
          reqItem.updatedAt = new Date().toISOString();
          addRequestUpdate(data, reqItem.id, 'New', `Technician "${user.name}" was removed; request reset to New status automatically.`, 'System');
        }
      });
    }

    // Remove from local database
    data.users.splice(userIndex, 1);
    addRequestUpdate(data, 'USER-MGMT', 'User Removed', `User "${user.name}" (${user.email}, role: ${user.role}) was removed by Admin.`, 'Admin');
    db.saveData(data);

    res.json({ message: 'User deleted successfully' });
  });

  // ADMIN DELETE SERVICE REQUEST
  app.delete('/api/admin/requests/:id', authenticateToken, requireRole(['admin']), async (req, res) => {
    const { id } = req.params;
    const data = db.getData();

    const reqIndex = data.requests.findIndex(r => r.id === id);
    if (reqIndex === -1) {
      return res.status(404).json({ error: 'Request not found' });
    }

    const request = data.requests[reqIndex];

    // Remove request from local database
    data.requests.splice(reqIndex, 1);

    // Remove associated estimates
    data.estimates = (data.estimates || []).filter(e => e.requestId !== id);

    // Remove associated invoices
    data.invoices = (data.invoices || []).filter(i => i.requestId !== id);

    // Log request deletion in updates
    addRequestUpdate(data, id, 'Request Removed', `Service request "${id}" (brand: ${request.tvBrand}, model: ${request.tvModel}) was removed by Admin.`, 'Admin');

    db.saveData(data);
    res.json({ message: 'Request and associated details deleted successfully' });
  });

  // ADMIN DELETE AUDIT LOG ENTRY
  app.delete('/api/admin/audit-logs/:createdAt', authenticateToken, requireRole(['admin']), async (req, res) => {
    const { createdAt } = req.params;
    const data = db.getData();

    const logIndex = data.updates.findIndex(u => u.createdAt === createdAt);
    if (logIndex === -1) {
      return res.status(404).json({ error: 'Audit log entry not found' });
    }

    data.updates.splice(logIndex, 1);
    db.saveData(data);

    res.json({ message: 'Audit log entry deleted successfully' });
  });

  // ADMIN AUDIT LOGS / COMPREHENSIVE INTERACTION REPORT
  app.get('/api/admin/audit-logs', authenticateToken, requireRole(['admin']), (req, res) => {
    const data = db.getData();
    const sortedLogs = [...(data.updates || [])].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    res.json(sortedLogs);
  });

  // ADMIN SERVICE REQUESTS
  app.get('/api/admin/requests', authenticateToken, requireRole(['admin']), (req, res) => {
    const data = db.getData();

    const enrichedRequests = data.requests.map(reqItem => {
      const customer = data.users.find(u => u.id === reqItem.customerId) || {};
      const technician = data.users.find(u => u.id === reqItem.assignedTechId) || null;
      const estimate = data.estimates.find(e => e.requestId === reqItem.id) || null;
      const invoice = data.invoices.find(i => i.requestId === reqItem.id) || null;

      return {
        ...reqItem,
        customerName: customer.name || 'Unknown',
        customerPhone: customer.phone || '',
        customerAddress: customer.address || '',
        technicianName: technician ? technician.name : 'Unassigned',
        estimate,
        invoice
      };
    });

    res.json(enrichedRequests);
  });

  // ADMIN EMAIL CONFIGURATION ENDPOINTS
  app.get('/api/admin/email-config', authenticateToken, requireRole(['admin']), (req, res) => {
    const data = db.getData();
    const config = { ...data.emailConfig };
    if (config.smtpPass) {
      config.smtpPass = '••••••••';
    }
    res.json(config);
  });

  app.post('/api/admin/email-config', authenticateToken, requireRole(['admin']), (req, res) => {
    const { smtpHost, smtpPort, smtpSecure, smtpUser, smtpPass, defaultFrom, defaultAdminEmail } = req.body;
    const data = db.getData();
    const prevConfig = data.emailConfig || {};

    const port = parseInt(smtpPort) || 587;
    // Auto-correct secure flag: port 465 = SSL, everything else = STARTTLS
    const secure = port === 465 ? true : false;

    // Keep the previously stored password if:
    // 1. The incoming value is the masked placeholder '••••••••', OR
    // 2. The incoming value is empty/undefined (user didn't change it)
    const MASK = '\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022'; // ••••••••
    const passwordChanged = smtpPass && smtpPass !== MASK && smtpPass.trim() !== '';
    const finalPass = passwordChanged ? smtpPass : (prevConfig.smtpPass || '');

    data.emailConfig = {
      smtpHost: smtpHost || 'smtp.gmail.com',
      smtpPort: port,
      smtpSecure: secure,
      smtpUser,
      smtpPass: finalPass,
      defaultFrom,
      defaultAdminEmail
    };

    db.saveData(data);
    console.log(`📧 [EMAIL CONFIG] Updated: host=${data.emailConfig.smtpHost}, port=${port}, secure=${secure}, user=${smtpUser}, hasPass=${!!finalPass}`);
    res.json({ message: 'Email configuration updated successfully' });
  });


  app.post('/api/admin/email-config/test', authenticateToken, requireRole(['admin']), async (req, res) => {
    try {
      const data = db.getData();
      const config = data.emailConfig || {};

      if (!config.smtpUser || !config.smtpPass) {
        return res.status(400).json({ error: 'SMTP credentials are missing. Please fill in SMTP Username and App Password, then click Save Mail Settings before testing.' });
      }

      const testTarget = config.defaultAdminEmail || req.user.email;
      const sentAt = mailService.fmtDate(new Date());
      const testHtml = mailService.buildEmailTemplate({
        title: '✅ SMTP Connection Test — Success!',
        bodyHtml: `
        <p>This email confirms that your SMTP settings in the <strong>CSK Electronics Service System</strong> are configured correctly and sending emails successfully.</p>
        <p class="section-title">📡 SMTP Configuration</p>
        <table class="details-table">
          <tr><td class="label">SMTP Host</td><td class="value">${config.smtpHost}</td></tr>
          <tr><td class="label">SMTP Port</td><td class="value">${config.smtpPort}</td></tr>
          <tr><td class="label">Connection</td><td class="value">${config.smtpPort === 465 ? 'SSL/TLS (Port 465)' : 'STARTTLS (Port 587)'}</td></tr>
          <tr><td class="label">SMTP Account</td><td class="value">${config.smtpUser}</td></tr>
          <tr><td class="label">Sent To</td><td class="value">${testTarget}</td></tr>
          <tr><td class="label">Sent At</td><td class="value">${sentAt}</td></tr>
          <tr><td class="label">Server</td><td class="value">${getAppUrl()}</td></tr>
        </table>
        <p style="color:#16a34a; font-weight:600;">✅ All email notifications (registration, assignment, estimates, invoices) will now be delivered to customers and technicians automatically.</p>
        <div style="text-align:center; margin: 24px 0;">
          <a href="${getAppUrl()}" class="btn">Go to Admin Dashboard</a>
        </div>
      `
      });
      await mailService.sendMail({
        to: testTarget,
        subject: '✅ CSK Electronics - SMTP Test Successful',
        html: testHtml
      });
      res.json({ message: `✅ Test email sent successfully to ${testTarget}! Check your inbox (also check Spam folder).` });
    } catch (err) {
      console.error('[TEST EMAIL ERROR]', err.message);
      res.status(500).json({ error: `❌ Connection failed: ${err.message}` });
    }
  });


  // ADMIN ASSIGN TECHNICIAN
  app.post('/api/admin/assign', authenticateToken, requireRole(['admin']), (req, res) => {
    const { requestId, technicianId } = req.body;
    if (!requestId || !technicianId) {
      return res.status(400).json({ error: 'Request ID and Technician ID are required' });
    }

    const data = db.getData();
    const request = data.requests.find(r => r.id === requestId);
    const technician = data.users.find(u => u.id === technicianId && (u.role === 'technician' || u.role === 'admin'));

    if (!request) return res.status(404).json({ error: 'Service request not found' });
    if (!technician) return res.status(404).json({ error: 'Technician/Admin not found' });

    request.assignedTechId = technicianId;
    request.status = 'Assigned';
    request.updatedAt = new Date().toISOString();

    addRequestUpdate(data, requestId, 'Assigned', `Technician ${technician.name} manually assigned by Admin.`, 'Admin');
    db.saveData(data);

    // Send notifications to Customer
    const customer = data.users.find(u => u.id === request.customerId) || {};
    const customerPhone = customer.phone || 'N/A';
    const customerEmail = customer.email || 'N/A';

    // Send Customer SMS
    const customerSmsMessage = `CSK Electronics Alert:\nTechnician ${technician.name} (Ph: ${technician.phone || 'N/A'}) has been assigned to your request ${requestId}.\nThey will contact you shortly.\nDetails: ${getAppUrl()}`;
    mailService.sendSimulatedSMS(customerPhone, customerSmsMessage);

    // Send Customer Email
    const assignDate = mailService.fmtDate(new Date());
    const customerMailHtml = mailService.buildEmailTemplate({
      title: '🔧 Technician Assigned to Your Repair Request',
      bodyHtml: `
      <p>Dear <strong>${customer.name || 'Valued Customer'}</strong>,</p>
      <p>Great news! A qualified engineer has been assigned to diagnose and repair your TV. Please expect a call to schedule the visit.</p>

      <p class="section-title">📋 Request Details</p>
      <table class="details-table">
        <tr><td class="label">Request ID</td><td class="value"><strong>${requestId}</strong></td></tr>
        <tr><td class="label">TV Brand &amp; Model</td><td class="value">${request.tvBrand} — ${request.tvModel}</td></tr>
        <tr><td class="label">Reported Problem</td><td class="value">${request.problemDesc}</td></tr>
        <tr><td class="label">Request Date</td><td class="value">${mailService.fmtDate(request.createdAt)}</td></tr>
        <tr><td class="label">Assigned On</td><td class="value">${assignDate}</td></tr>
        <tr><td class="label">Status</td><td class="value"><span class="badge badge-primary">Assigned</span></td></tr>
      </table>

      <p class="section-title">👨‍🔧 Assigned Technician</p>
      <table class="details-table">
        <tr><td class="label">Technician Name</td><td class="value"><strong>${technician.name}</strong></td></tr>
        <tr><td class="label">Contact Number</td><td class="value">${technician.phone || '7075750640, 7981785948'}</td></tr>
        <tr><td class="label">Specialization</td><td class="value">${technician.specialization || 'General TV Repair'}</td></tr>
      </table>

      <p class="section-title">🏠 Your Contact Details on File</p>
      <table class="details-table">
        <tr><td class="label">Your Name</td><td class="value">${customer.name || 'N/A'}</td></tr>
        <tr><td class="label">Your Phone</td><td class="value">${customerPhone}</td></tr>
        <tr><td class="label">Your Address</td><td class="value">${customer.address || 'N/A'}</td></tr>
      </table>

      <p style="color:#475569;">The technician will contact you at <strong>${customerPhone}</strong> to schedule the inspection. Please keep your phone accessible.</p>
      <div style="text-align:center; margin:24px 0;">
        <a href="${getAppUrl()}" class="btn">📱 Track Your Request</a>
      </div>
    `
    });

    mailService.sendMail({
      to: customerEmail,
      subject: `CSK Electronics - Technician Assigned ✅ — Request: ${requestId}`,
      html: customerMailHtml
    }).catch(err => console.error('Error sending assignment email to customer:', err.message));

    // Send Technician Email
    const technicianMailHtml = mailService.buildEmailTemplate({
      title: '🛠️ New Service Job Assigned to You',
      bodyHtml: `
      <p>Hello <strong>${technician.name}</strong>,</p>
      <p>A new TV repair request has been assigned to you by Admin. Please contact the customer as soon as possible to schedule an inspection visit.</p>

      <p class="section-title">📋 Job Details</p>
      <table class="details-table">
        <tr><td class="label">Request ID</td><td class="value"><strong>${requestId}</strong></td></tr>
        <tr><td class="label">TV Brand &amp; Model</td><td class="value">${request.tvBrand} — ${request.tvModel}</td></tr>
        <tr><td class="label">Reported Defect</td><td class="value">${request.problemDesc}</td></tr>
        <tr><td class="label">Request Raised On</td><td class="value">${mailService.fmtDate(request.createdAt)}</td></tr>
        <tr><td class="label">Assigned On</td><td class="value">${assignDate}</td></tr>
        <tr><td class="label">Status</td><td class="value"><span class="badge badge-primary">Assigned</span></td></tr>
      </table>

      <p class="section-title">👤 Customer Contact Information</p>
      <table class="details-table">
        <tr><td class="label">Customer Name</td><td class="value"><strong>${customer.name || 'N/A'}</strong></td></tr>
        <tr><td class="label">Phone Number</td><td class="value"><strong>${customerPhone}</strong></td></tr>
        <tr><td class="label">Address</td><td class="value">${customer.address || 'N/A'}</td></tr>
        <tr><td class="label">Email</td><td class="value">${customerEmail}</td></tr>
      </table>

      <p style="color:#dc2626; font-weight:600;">⚡ Please call the customer immediately to confirm the appointment.</p>
      <div style="text-align:center; margin:24px 0;">
        <a href="${getAppUrl()}" class="btn">📂 View My Jobs</a>
      </div>
    `
    });

    mailService.sendMail({
      to: technician.email || 'tech@csk.com',
      subject: `CSK Electronics - New Job Assigned 🛠️ — ${requestId}`,
      html: technicianMailHtml
    }).catch(err => console.error('Error sending job assignment email to technician:', err.message));

    // Send Technician SMS
    const techSmsMessage = `CSK Electronics Job Alert:\nYou have been assigned to repair request ${requestId}.\nCustomer: ${customer.name || 'N/A'} (${customerPhone})\nTV: ${request.tvBrand} - ${request.tvModel}\nView: ${getAppUrl()}`;
    mailService.sendSimulatedSMS(technician.phone || 'N/A', techSmsMessage);

    broadcast('TECHNICIAN_ASSIGNED', `Technician ${technician.name} assigned to Request ${requestId}`, {
      requestId,
      customerId: request.customerId,
      technicianId
    });

    res.json({ message: 'Technician assigned successfully', request });
  });

  // CUSTOMER COMPLAINTS / REQUESTS
  app.post('/api/customer/request', authenticateToken, requireRole(['customer']), (req, res) => {
    const { tvBrand, tvModel, problemDesc } = req.body;
    if (!tvBrand || !tvModel || !problemDesc) {
      return res.status(400).json({ error: 'TV Brand, Model, and Problem Description are required' });
    }

    const data = db.getData();
    let maxIdNum = 1000;
    data.requests.forEach(r => {
      const match = r.id.match(/^REQ-(\d+)$/);
      if (match) {
        const num = parseInt(match[1], 10);
        if (num > maxIdNum) maxIdNum = num;
      }
    });
    const customer = data.users.find(u => u.id === req.user.id) || {};
    const requestId = 'REQ-' + (maxIdNum + 1);

    // No automatic assignment: complaints are registered as 'New' and assignedTechId = null. Only Admin manually assigns.
    let assignedTechId = null;
    let status = 'New';
    let logNote = 'Service complaint registered successfully. Awaiting Admin to assign technician.';

    const newRequest = {
      id: requestId,
      customerId: req.user.id,
      customerName: customer.name || req.user.name || 'Customer',
      customerPhone: customer.phone || 'N/A',
      customerAddress: customer.address || 'N/A',
      tvBrand,
      tvModel,
      problemDesc,
      status,
      assignedTechId,
      technicianName: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    data.requests.push(newRequest);
    addRequestUpdate(data, requestId, status, logNote, 'System');

    db.saveData(data);

    // Trigger real email notifications immediately
    const customerPhone = customer.phone || 'N/A';
    const customerEmail = customer.email || req.user.email;
    const adminEmail = (data.emailConfig && data.emailConfig.defaultAdminEmail) || 'cskelectronicservices@gmail.com';

    // Send Simulated SMS
    const smsMessage = `CSK Electronics Alert:\nYour complaint ${requestId} has been registered.\nTV: ${tvBrand} - ${tvModel}\nProblem: ${problemDesc}\nStatus: ${status}\nTrack: ${getAppUrl()}`;
    mailService.sendSimulatedSMS(customerPhone, smsMessage);

    const complaintDate = mailService.fmtDate(new Date());

    // Send Customer Confirmation Email
    const customerMailHtml = mailService.buildEmailTemplate({
      title: '📝 Repair Request Registered Successfully',
      bodyHtml: `
      <p>Dear <strong>${customer.name || 'Valued Customer'}</strong>,</p>
      <p>Your TV repair service request has been <strong>successfully registered</strong> with CSK Electronics. Our team will assign a technician shortly and contact you to schedule an inspection.</p>

      <p class="section-title">📋 Complaint Details</p>
      <table class="details-table">
        <tr><td class="label">Request ID</td><td class="value"><strong>${requestId}</strong></td></tr>
        <tr><td class="label">TV Brand</td><td class="value">${tvBrand}</td></tr>
        <tr><td class="label">TV Model</td><td class="value">${tvModel}</td></tr>
        <tr><td class="label">Reported Problem</td><td class="value">${problemDesc}</td></tr>
        <tr><td class="label">Registered On</td><td class="value">${complaintDate}</td></tr>
        <tr><td class="label">Current Status</td><td class="value"><span class="badge badge-warning">New — Awaiting Assignment</span></td></tr>
      </table>

      <p class="section-title">🏠 Your Contact Details on File</p>
      <table class="details-table">
        <tr><td class="label">Your Name</td><td class="value">${customer.name || 'N/A'}</td></tr>
        <tr><td class="label">Your Phone</td><td class="value">${customerPhone}</td></tr>
        <tr><td class="label">Your Address</td><td class="value">${customer.address || 'N/A'}</td></tr>
      </table>

      <p>You will receive another email once a technician is assigned. You can also track the status of your request live from your customer dashboard.</p>
      <div style="text-align:center; margin:24px 0;">
        <a href="${getAppUrl()}" class="btn">📱 Track My Request</a>
      </div>
    `
    });

    mailService.sendMail({
      to: customerEmail,
      subject: `CSK Electronics - Request Registered ✅ — ${requestId} (${tvBrand} ${tvModel})`,
      html: customerMailHtml
    }).catch(err => console.error('Error sending customer complaint email:', err.message));

    // Send Admin Alert Email
    const adminMailHtml = mailService.buildEmailTemplate({
      title: `🚨 New Service Request: ${requestId}`,
      bodyHtml: `
      <p>A new TV repair request has been submitted by a customer. Please log in to assign a technician.</p>

      <p class="section-title">👤 Customer Information</p>
      <table class="details-table">
        <tr><td class="label">Customer Name</td><td class="value"><strong>${customer.name || 'N/A'}</strong></td></tr>
        <tr><td class="label">Phone Number</td><td class="value"><strong>${customerPhone}</strong></td></tr>
        <tr><td class="label">Email</td><td class="value">${customerEmail}</td></tr>
        <tr><td class="label">Address</td><td class="value">${customer.address || 'N/A'}</td></tr>
      </table>

      <p class="section-title">📺 Device &amp; Problem Details</p>
      <table class="details-table">
        <tr><td class="label">Request ID</td><td class="value"><strong>${requestId}</strong></td></tr>
        <tr><td class="label">TV Brand</td><td class="value">${tvBrand}</td></tr>
        <tr><td class="label">TV Model</td><td class="value">${tvModel}</td></tr>
        <tr><td class="label">Reported Problem</td><td class="value">${problemDesc}</td></tr>
        <tr><td class="label">Submitted On</td><td class="value">${complaintDate}</td></tr>
        <tr><td class="label">Status</td><td class="value"><span class="badge badge-danger">New — Needs Technician</span></td></tr>
      </table>

      <div style="text-align:center; margin:24px 0;">
        <a href="${getAppUrl()}" class="btn">🔧 Assign Technician Now</a>
      </div>
    `
    });

    mailService.sendMail({
      to: adminEmail,
      subject: `🚨 CSK Electronics - New Request: ${requestId} — ${tvBrand} ${tvModel}`,
      html: adminMailHtml
    }).catch(err => console.error('Error sending admin alert email:', err.message));

    // Broadcast
    broadcast('NEW_COMPLAINT', `New complaint ${requestId} registered by ${req.user.name}.`, {
      requestId,
      customerId: req.user.id,
      assignedTechId,
      status
    });

    res.status(201).json({ message: 'Complaint registered successfully', request: newRequest });
  });

  app.get('/api/customer/requests', authenticateToken, requireRole(['customer']), (req, res) => {
    const data = db.getData();
    const customerRequests = data.requests.filter(r => r.customerId === req.user.id);

    const enriched = customerRequests.map(reqItem => {
      const technician = data.users.find(u => u.id === reqItem.assignedTechId) || null;
      const estimate = data.estimates.find(e => e.requestId === reqItem.id) || null;
      const invoice = data.invoices.find(i => i.requestId === reqItem.id) || null;
      const history = data.updates.filter(u => u.requestId === reqItem.id).sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));

      return {
        ...reqItem,
        technicianName: technician ? technician.name : 'Unassigned',
        technicianPhone: technician ? technician.phone : '',
        estimate,
        invoice,
        history
      };
    });

    res.json(enriched);
  });

  // CUSTOMER ESTIMATE RESPONSE
  app.post('/api/customer/estimate/respond', authenticateToken, requireRole(['customer']), (req, res) => {
    const { requestId, approve } = req.body;
    if (!requestId || approve === undefined) {
      return res.status(400).json({ error: 'Request ID and approval response are required' });
    }

    const data = db.getData();
    const request = data.requests.find(r => r.id === requestId && r.customerId === req.user.id);
    const estimate = data.estimates.find(e => e.requestId === requestId);

    if (!request) return res.status(404).json({ error: 'Service request not found' });
    if (!estimate) return res.status(404).json({ error: 'Estimate not found' });

    if (approve) {
      estimate.status = 'Approved';
      request.status = 'Approved';
      request.updatedAt = new Date().toISOString();

      addRequestUpdate(data, requestId, 'Approved', 'Estimate approved by customer.', 'Customer');

      // Automatically transition to Repair In Progress
      request.status = 'Repair In Progress';
      addRequestUpdate(data, requestId, 'Repair In Progress', 'Repair process started automatically after customer approval.', 'System');
    } else {
      estimate.status = 'Rejected';
      request.status = 'Closed';
      request.updatedAt = new Date().toISOString();

      addRequestUpdate(data, requestId, 'Closed', 'Estimate rejected by customer. Repair request cancelled.', 'Customer');
    }

    db.saveData(data);

    broadcast('ESTIMATE_RESPONSE', `Customer ${req.user.name} has ${approve ? 'APPROVED' : 'REJECTED'} the estimate for ${requestId}`, {
      requestId,
      approved: approve,
      status: request.status
    });

    res.json({ message: `Estimate response saved successfully. Status is now ${request.status}`, request });
  });

  // TECHNICIAN ENDPOINTS
  app.get('/api/technician/requests', authenticateToken, requireRole(['technician', 'admin']), (req, res) => {
    const data = db.getData();
    const techRequests = data.requests.filter(r => r.assignedTechId === req.user.id);

    const enriched = techRequests.map(reqItem => {
      const customer = data.users.find(u => u.id === reqItem.customerId) || {};
      const estimate = data.estimates.find(e => e.requestId === reqItem.id) || null;
      const invoice = data.invoices.find(i => i.requestId === reqItem.id) || null;
      const history = data.updates.filter(u => u.requestId === reqItem.id).sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));

      return {
        ...reqItem,
        customerName: customer.name || 'Unknown',
        customerPhone: customer.phone || '',
        customerAddress: customer.address || '',
        estimate,
        invoice,
        history
      };
    });

    res.json(enriched);
  });

  // TECHNICIAN SUBMIT ESTIMATE
  app.post('/api/technician/estimate', authenticateToken, requireRole(['technician', 'admin']), (req, res) => {
    const { requestId, inspectionCharge, sparePartsCost, labourCharges, additionalCharges, notes } = req.body;

    if (!requestId) return res.status(400).json({ error: 'Request ID is required' });

    const data = db.getData();
    const request = data.requests.find(r => r.id === requestId && r.assignedTechId === req.user.id);
    if (!request) return res.status(404).json({ error: 'Service request not found or not assigned to you' });

    const inspect = parseFloat(inspectionCharge) || 0;
    const spares = parseFloat(sparePartsCost) || 0;
    const labour = parseFloat(labourCharges) || 0;
    const additional = parseFloat(additionalCharges) || 0;
    const total = inspect + spares + labour + additional;

    // Find or create estimate
    let estimate = data.estimates.find(e => e.requestId === requestId);
    if (estimate) {
      estimate.inspectionCharge = inspect;
      estimate.sparePartsCost = spares;
      estimate.labourCharges = labour;
      estimate.additionalCharges = additional;
      estimate.totalEstimate = total;
      estimate.notes = notes || '';
      estimate.status = 'Pending';
      estimate.updatedAt = new Date().toISOString();
    } else {
      estimate = {
        requestId,
        inspectionCharge: inspect,
        sparePartsCost: spares,
        labourCharges: labour,
        additionalCharges: additional,
        totalEstimate: total,
        notes: notes || '',
        status: 'Pending',
        updatedAt: new Date().toISOString()
      };
      data.estimates.push(estimate);
    }

    request.status = 'Waiting Customer Approval';
    request.updatedAt = new Date().toISOString();

    addRequestUpdate(data, requestId, 'Waiting Customer Approval', 'Technician completed inspection and uploaded service estimate.', 'Technician');

    db.saveData(data);

    // Send notifications to Customer
    const customer = data.users.find(u => u.id === request.customerId) || {};
    const customerPhone = customer.phone || 'N/A';
    const customerEmail = customer.email || 'N/A';

    // Send Customer Email
    const estimateMailHtml = mailService.buildEmailTemplate({
      title: 'Repair Service Estimate Uploaded',
      bodyHtml: `
      <p>Dear ${customer.name || 'Valued Customer'},</p>
      <p>The technician has completed the inspection of your TV and uploaded the service estimate for your approval:</p>
      <table class="details-table">
        <tr>
          <td class="label">Request ID</td>
          <td class="value">${requestId}</td>
        </tr>
        <tr>
          <td class="label">TV Details</td>
          <td class="value">${request.tvBrand} - ${request.tvModel}</td>
        </tr>
        <tr>
          <td class="label">Inspection Charge</td>
          <td class="value">₹${inspect.toFixed(2)}</td>
        </tr>
        <tr>
          <td class="label">Spare Parts Cost</td>
          <td class="value">₹${spares.toFixed(2)}</td>
        </tr>
        <tr>
          <td class="label">Labour Charges</td>
          <td class="value">₹${labour.toFixed(2)}</td>
        </tr>
        <tr>
          <td class="label">Additional Charges</td>
          <td class="value">₹${additional.toFixed(2)}</td>
        </tr>
        <tr>
          <td class="label">Total Estimate</td>
          <td class="value" style="font-weight: bold; color: #1e3a8a;">₹${total.toFixed(2)}</td>
        </tr>
        <tr>
          <td class="label">Technician Notes</td>
          <td class="value">${notes || 'N/A'}</td>
        </tr>
      </table>
      <p>Please log in to your customer dashboard to review and approve or reject this estimate so that the repair process can proceed.</p>
    `
    });

    mailService.sendMail({
      to: customerEmail,
      subject: `CSK Electronics - Service Estimate Uploaded for Request: ${requestId}`,
      html: estimateMailHtml
    }).catch(err => console.error("Error sending estimate email to customer:", err.message));

    // Send Customer SMS
    const estimateSmsMessage = `CSK Electronics Alert:\nAn estimate has been uploaded for request ${requestId}.\nTotal: Rs. ${total.toFixed(2)}.\nApprove: ${getAppUrl()}`;
    mailService.sendSimulatedSMS(customerPhone, estimateSmsMessage);

    broadcast('ESTIMATE_UPLOADED', `Estimate uploaded for Request ${requestId} by Technician ${req.user.name}. Total: Rs. ${total}`, {
      requestId,
      customerId: request.customerId,
      totalEstimate: total
    });

    res.json({ message: 'Estimate submitted successfully', estimate });
  });

  // TECHNICIAN MARK REPAIR COMPLETED & GENERATE BILL
  app.post('/api/technician/complete', authenticateToken, requireRole(['technician', 'admin']), (req, res) => {
    const { requestId, finalInspectionCharge, finalSparePartsCost, finalLabourCharges, finalAdditionalCharges, technicianNotes } = req.body;
    if (!requestId) return res.status(400).json({ error: 'Request ID is required' });

    const data = db.getData();
    const request = data.requests.find(r => r.id === requestId && r.assignedTechId === req.user.id);
    if (!request) return res.status(404).json({ error: 'Service request not found or not assigned to you' });

    const inspect = parseFloat(finalInspectionCharge) || 0;
    const spares = parseFloat(finalSparePartsCost) || 0;
    const labour = parseFloat(finalLabourCharges) || 0;
    const additional = parseFloat(finalAdditionalCharges) || 0;
    const total = inspect + spares + labour + additional;

    // Set statuses
    request.status = 'Invoice Generated';
    request.updatedAt = new Date().toISOString();

    // Generate invoice number using max existing ID to prevent duplicates
    const maxInvNum = data.invoices.reduce((max, inv) => {
      const match = inv.id && inv.id.match(/^INV-(\d+)$/);
      return match ? Math.max(max, parseInt(match[1])) : max;
    }, 10000);
    const invoiceNum = 'INV-' + (maxInvNum + 1);

    const newInvoice = {
      id: invoiceNum,
      requestId,
      customerId: request.customerId,
      technicianId: req.user.id,
      inspectionCharge: inspect,
      sparePartsCost: spares,
      labourCharges: labour,
      additionalCharges: additional,
      totalAmount: total,
      notes: technicianNotes || 'TV repaired successfully.',
      customerSignature: null,   // filled when customer signs digitally
      signedAt: null,
      createdAt: new Date().toISOString()
    };

    data.invoices.push(newInvoice);

    addRequestUpdate(data, requestId, 'Repair Completed', 'Repair completed successfully.', req.user.name);
    addRequestUpdate(data, requestId, 'Invoice Generated', `Invoice ${invoiceNum} generated with total bill of Rs. ${total}.`, 'System');

    db.saveData(data);

    // Trigger invoice PDF generation and send email
    const customer = data.users.find(u => u.id === request.customerId) || {};
    const technician = data.users.find(u => u.id === request.assignedTechId) || null;
    const customerEmail = customer.email || 'cust1@csk.com';

    // Send Simulated SMS
    const smsMessage = `CSK Electronics Update:\nRepair for request ${requestId} has been completed.\nInvoice ${invoiceNum} generated (Total: Rs. ${total.toFixed(2)}).\nPlease sign digitally: ${getAppUrl()}`;
    mailService.sendSimulatedSMS(customer.phone || 'N/A', smsMessage);

    const repairDate = mailService.fmtDate(new Date());
    mailService.generateInvoicePDF(request, newInvoice, customer, technician).then(pdfBuffer => {
      const invoiceMailHtml = mailService.buildEmailTemplate({
        title: '🎉 TV Repair Completed — Invoice Ready',
        bodyHtml: `
        <p>Dear <strong>${customer.name || 'Valued Customer'}</strong>,</p>
        <p>Your TV repair has been <strong>successfully completed</strong>! The official Tax Invoice PDF is attached to this email for your records.</p>

        <p class="section-title">🧾 Invoice Summary</p>
        <table class="details-table">
          <tr><td class="label">Invoice Number</td><td class="value"><strong>${invoiceNum}</strong></td></tr>
          <tr><td class="label">Request ID</td><td class="value">${requestId}</td></tr>
          <tr><td class="label">TV Brand &amp; Model</td><td class="value">${request.tvBrand} — ${request.tvModel}</td></tr>
          <tr><td class="label">Reported Problem</td><td class="value">${request.problemDesc}</td></tr>
          <tr><td class="label">Repaired On</td><td class="value">${repairDate}</td></tr>
          <tr><td class="label">Technician</td><td class="value">${technician ? technician.name : 'CSK Admin'}</td></tr>
        </table>

        <p class="section-title">💰 Billing Breakdown</p>
        <table class="details-table">
          <tr><td class="label">Inspection Charge</td><td class="value">₹${inspect.toFixed(2)}</td></tr>
          <tr><td class="label">Spare Parts</td><td class="value">₹${spares.toFixed(2)}</td></tr>
          <tr><td class="label">Labour Charges</td><td class="value">₹${labour.toFixed(2)}</td></tr>
          <tr><td class="label">Additional Charges</td><td class="value">₹${additional.toFixed(2)}</td></tr>
          <tr><td class="label">Technical Notes</td><td class="value">${technicianNotes || 'TV repaired successfully.'}</td></tr>
          <tr><td class="label" style="font-size:15px;">💰 Grand Total</td><td class="value"><span class="amount-highlight">₹${total.toFixed(2)}</span></td></tr>
        </table>

        <p>The PDF invoice is attached to this email. You can also log into your dashboard to sign the invoice digitally and download a copy.</p>
        <p style="font-size:13px; color:#64748b;">🛡️ Warranty: Replaced components carry a <strong>90-day warranty</strong> from repair date.</p>

        <div style="text-align:center; margin:24px 0;">
          <a href="${getAppUrl()}" class="btn">🖊️ Sign &amp; Download Invoice</a>
        </div>
      `
      });

      return mailService.sendMail({
        to: customerEmail,
        subject: `CSK Electronics - Invoice ${invoiceNum} Ready 🧾 — ₹${total.toFixed(2)} (${request.tvBrand} ${request.tvModel})`,
        html: invoiceMailHtml,
        attachments: [
          {
            filename: `${invoiceNum}.pdf`,
            content: pdfBuffer,
            contentType: 'application/pdf'
          }
        ]
      });
    }).catch(err => {
      console.error('Error generating or sending completion invoice mail:', err.message);
    });

    broadcast('REPAIR_COMPLETED', `Repair completed and Invoice ${invoiceNum} generated for Request ${requestId}.`, {
      requestId,
      customerId: request.customerId,
      invoiceId: invoiceNum,
      totalAmount: total
    });

    res.json({ message: 'Repair marked completed and invoice generated successfully', invoice: newInvoice });
  });

  // GET SINGLE REQUEST FULL DETAIL (FOR INVOICES / REPORTS)
  app.get('/api/requests/:id', authenticateToken, (req, res) => {
    const data = db.getData();
    const request = data.requests.find(r => r.id === req.params.id);
    if (!request) return res.status(404).json({ error: 'Request not found' });

    // Check authorization (Admin can see all, Customer only their own, Tech only their assigned)
    if (req.user.role === 'customer' && request.customerId !== req.user.id) {
      return res.status(403).json({ error: 'Unauthorized access to this request' });
    }
    if (req.user.role === 'technician' && request.assignedTechId !== req.user.id) {
      return res.status(403).json({ error: 'Unauthorized access to this request' });
    }

    const customer = data.users.find(u => u.id === request.customerId) || {};
    const technician = data.users.find(u => u.id === request.assignedTechId) || null;
    const estimate = data.estimates.find(e => e.requestId === request.id) || null;
    const invoice = data.invoices.find(i => i.requestId === request.id) || null;
    const history = data.updates.filter(u => u.requestId === request.id).sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));

    res.json({
      ...request,
      customerName: customer.name || 'Unknown',
      customerPhone: customer.phone || '',
      customerAddress: customer.address || '',
      technicianName: technician ? technician.name : 'Unassigned',
      technicianPhone: technician ? technician.phone : '',
      estimate,
      invoice,
      history
    });
  });

  // CLOSE SERVICE REQUEST
  app.post('/api/requests/:id/close', authenticateToken, (req, res) => {
    const data = db.getData();
    const request = data.requests.find(r => r.id === req.params.id);
    if (!request) return res.status(404).json({ error: 'Request not found' });

    // Check authorization (Admin can close all, Customer only their own request)
    if (req.user.role === 'customer' && request.customerId !== req.user.id) {
      return res.status(403).json({ error: 'Unauthorized access to this request' });
    }

    request.status = 'Closed';
    request.updatedAt = new Date().toISOString();

    addRequestUpdate(data, request.id, 'Closed', 'TV Service Job marked completed and closed by Customer.', req.user.name);
    db.saveData(data);

    broadcast('REQUEST_CLOSED', `Request ${request.id} has been closed by customer.`, {
      requestId: request.id,
      customerId: request.customerId,
      assignedTechId: request.assignedTechId,
      status: 'Closed'
    });

    res.json({ message: 'Request closed successfully', request });
  });

  // CUSTOMER DIGITAL SIGNATURE ON INVOICE
  app.post('/api/invoice/:id/sign', authenticateToken, requireRole(['customer', 'admin']), (req, res) => {
    const { signature } = req.body;
    if (!signature) return res.status(400).json({ error: 'Signature data is required' });

    const data = db.getData();
    const invoice = data.invoices.find(i => i.id === req.params.id);
    if (!invoice) return res.status(404).json({ error: 'Invoice not found' });
    if (req.user.role !== 'admin' && invoice.customerId !== req.user.id) return res.status(403).json({ error: 'Unauthorized' });

    invoice.customerSignature = signature;  // base64 PNG data URL
    invoice.signedAt = new Date().toISOString();
    db.saveData(data);

    // Send the signed invoice PDF to the customer
    const request = data.requests.find(r => r.id === invoice.requestId) || {};
    const technician = data.users.find(u => u.id === request.assignedTechId) || null;
    const customer = data.users.find(u => u.id === invoice.customerId) || req.user;

    mailService.generateInvoicePDF(request, invoice, customer, technician).then(pdfBuffer => {
      const signedInvoiceMailHtml = mailService.buildEmailTemplate({
        title: 'Digitally Signed Invoice Received',
        bodyHtml: `
        <p>Dear ${customer.name || 'Valued Customer'},</p>
        <p>Thank you for digitally signing the TV service invoice. We have attached the signed copy of your Tax Invoice PDF for your records.</p>
        <table class="details-table">
          <tr>
            <td class="label">Invoice Number</td>
            <td class="value" style="font-weight: bold;">${invoice.id}</td>
          </tr>
          <tr>
            <td class="label">Request ID</td>
            <td class="value">${invoice.requestId}</td>
          </tr>
          <tr>
            <td class="label">TV Details</td>
            <td class="value">${request.tvBrand || 'N/A'} - ${request.tvModel || 'N/A'}</td>
          </tr>
          <tr>
            <td class="label">Total Billed</td>
            <td class="value" style="font-weight: bold; color: #10b981;">₹${invoice.totalAmount.toFixed(2)}</td>
          </tr>
          <tr>
            <td class="label">Signed At</td>
            <td class="value">${new Date(invoice.signedAt).toLocaleString('en-IN')}</td>
          </tr>
        </table>
        <p>If you have any further questions or require additional support, feel free to contact us.</p>
      `
      });

      return mailService.sendMail({
        to: customer.email || 'cust@csk.com',
        subject: `CSK Electronics - Digitally Signed Invoice ${invoice.id}`,
        html: signedInvoiceMailHtml,
        attachments: [
          {
            filename: `${invoice.id}_Signed.pdf`,
            content: pdfBuffer,
            contentType: 'application/pdf'
          }
        ]
      });
    }).catch(err => {
      console.error("Error generating or sending signed invoice email:", err.message);
    });

    broadcast('INVOICE_SIGNED', `Customer ${req.user.name} has digitally signed Invoice ${invoice.id}.`, {
      invoiceId: invoice.id,
      requestId: invoice.requestId,
      customerId: invoice.customerId,
      technicianId: invoice.technicianId
    });

    res.json({ message: 'Signature saved successfully', invoice });
  });

  // Fallback catch-all route for Single Page Application
  app.get('*', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
  });

  // DB initializes lazily on first getData() call

  // START SERVER
  if (process.env.NODE_ENV !== 'production' || !process.env.VERCEL) {
    app.listen(PORT, () => {
      console.log(`🚀 CSK Electronics backend running on http://localhost:${PORT}`);
    });
  }

  module.exports = app;
