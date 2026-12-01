'use strict';

const path = require('path');
const express = require('express');
const cors = require('cors');

const { ROOT_DIR } = require('./config/env');
const firebaseConfig = require('./config/firebase');
const db = require('./db/database');
const { registerClient } = require('./utils/sse');
const { errorHandler } = require('./middleware/errorHandler');

const authRoutes = require('./routes/authRoutes');
const adminRoutes = require('./routes/adminRoutes');
const customerRoutes = require('./routes/customerRoutes');
const technicianRoutes = require('./routes/technicianRoutes');
const requestRoutes = require('./routes/requestRoutes');

const app = express();

app.use(cors());
app.use(express.json({ limit: '5mb' }));

// Disable caching on all API routes to avoid stale frontend data
app.use('/api', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
});

// Serve Firebase client config only when Firebase Admin is active on server
function serveFirebaseConfig(req, res) {
  if (!firebaseConfig.useFirebase || !firebaseConfig.parsedClientConfig) {
    return res.status(404).json({ error: 'Firebase auth is not active on this server' });
  }
  return res.json(firebaseConfig.parsedClientConfig);
}
app.get('/api/firebase-config', serveFirebaseConfig);
app.get('/firebase-config.json', serveFirebaseConfig);

// Static frontend assets
app.use(express.static(path.join(ROOT_DIR, 'public')));

// Database synchronization middleware for serverless / optional cloud sync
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

  try {
    await db.pullLatest();
  } catch (err) {
    console.error('[DB SYNC] Pull failed:', err.message);
  }

  const origJson = res.json.bind(res);
  res.json = async function (payload) {
    if (db.isDirty()) {
      try {
        await db.pushLatest();
      } catch (err) {
        console.error('[DB SYNC] Push failed:', err.message);
      }
    }
    return origJson(payload);
  };

  return next();
});

// Version & Health endpoints
app.get('/api/version', (req, res) => {
  res.json({ version: 'v3-realtime-otp-notifications', status: 'ok' });
});

app.get('/api/health', (req, res) => {
  res.json({ status: 'healthy', timestamp: new Date().toISOString() });
});

// Server-Sent Events endpoint
app.get('/api/notifications/sse', registerClient);

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/customer', customerRoutes);
app.use('/api/technician', technicianRoutes);
app.use('/api', requestRoutes);

// API 404 handler
app.use('/api', (req, res) => {
  res.status(404).json({ error: `API route not found: ${req.method} ${req.originalUrl}` });
});

// Centralized Error Handler
app.use(errorHandler);

// SPA Fallback
app.get('*', (req, res) => {
  res.sendFile(path.join(ROOT_DIR, 'public', 'index.html'));
});

module.exports = app;
