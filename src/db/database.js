'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const bcrypt = require('bcryptjs');
const { ROOT_DIR, getSmtpEnvDefaults } = require('../config/env');
const firebaseConfig = require('../config/firebase');

let mem = null;
let dirty = false;
let customDbPath = null;
let syncQueue = Promise.resolve();

/**
 * Allow tests to isolate database persistence to a temporary file.
 */
function setDbPathForTest(filePath) {
  customDbPath = filePath || null;
  mem = null;
  dirty = false;
}

/**
 * Resolves the absolute path to the database JSON file.
 */
function getDbPath() {
  if (customDbPath) return customDbPath;
  const dir = process.env.PERSISTENT_DIR || (process.env.VERCEL ? os.tmpdir() : ROOT_DIR);
  if (dir !== ROOT_DIR && !fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return path.join(dir, 'db.json');
}

/**
 * Ensures all required top-level collections and defaults exist in the DB object.
 */
function ensureStructure(data) {
  if (!data || typeof data !== 'object') return null;
  if (!Array.isArray(data.users)) return null;
  if (!data.emailConfig || typeof data.emailConfig !== 'object') data.emailConfig = {};
  if (!Array.isArray(data.requests)) data.requests = [];
  if (!Array.isArray(data.invoices)) data.invoices = [];
  if (!Array.isArray(data.estimates)) data.estimates = [];
  if (!Array.isArray(data.updates)) data.updates = [];
  if (!Array.isArray(data.otpRecords)) data.otpRecords = [];
  if (!Array.isArray(data.emailLogs)) data.emailLogs = [];
  if (!Array.isArray(data.auditLogs)) data.auditLogs = [];

  // Ensure default admin has a passwordHash if missing
  const admin = data.users.find((u) => u.email === 'cskelectronicservices@gmail.com');
  if (admin && !admin.passwordHash) {
    const salt = bcrypt.genSaltSync(10);
    const defaultPass = process.env.DEFAULT_ADMIN_PASSWORD || 'csk123';
    admin.passwordHash = bcrypt.hashSync(defaultPass, salt);
    dirty = true;
  }

  // Auto-correct Gmail port 465 to 587 STARTTLS
  if (
    data.emailConfig.smtpHost === 'smtp.gmail.com' &&
    parseInt(data.emailConfig.smtpPort, 10) === 465
  ) {
    data.emailConfig.smtpPort = 587;
    data.emailConfig.smtpSecure = false;
    dirty = true;
  }

  return data;
}

/**
 * Creates a clean seed DB object without hardcoded SMTP secrets.
 */
function createSeedData() {
  const salt = bcrypt.genSaltSync(10);
  const smtpDefaults = getSmtpEnvDefaults();
  const adminPassword = process.env.DEFAULT_ADMIN_PASSWORD || 'csk123';

  return {
    emailConfig: {
      smtpHost: smtpDefaults.smtpHost,
      smtpPort: smtpDefaults.smtpPort,
      smtpSecure: smtpDefaults.smtpSecure,
      smtpUser: smtpDefaults.smtpUser,
      smtpPass: '',
      defaultFrom: smtpDefaults.defaultFrom,
      defaultAdminEmail: smtpDefaults.defaultAdminEmail
    },
    users: [
      {
        id: 'u-admin',
        email: 'cskelectronicservices@gmail.com',
        passwordHash: bcrypt.hashSync(adminPassword, salt),
        name: 'TINKU',
        role: 'admin',
        phone: '7075750640, 7981785948',
        address: 'Service Center, Kothapet, Nagole, Hyderabad'
      }
    ],
    requests: [],
    estimates: [],
    invoices: [],
    updates: [],
    otpRecords: [],
    emailLogs: [],
    auditLogs: []
  };
}

/**
 * Initializes the persistent database file if not yet present.
 */
function initDb() {
  const targetPath = getDbPath();
  if (fs.existsSync(targetPath)) return;

  const dir = path.dirname(targetPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const bundleSeedPath = path.join(__dirname, '..', '..', 'db.json');
  if (!customDbPath && targetPath !== bundleSeedPath && fs.existsSync(bundleSeedPath)) {
    try {
      fs.copyFileSync(bundleSeedPath, targetPath);
      return;
    } catch (err) {
      console.error('[DB] Error copying seed db.json:', err.message);
    }
  }

  try {
    fs.writeFileSync(targetPath, JSON.stringify(createSeedData(), null, 2), 'utf8');
  } catch (err) {
    console.error('[DB] Error creating initial db.json:', err.message);
  }
}

/**
 * Atomically writes JSON data to disk using temp-file + rename so partial
 * writes or concurrent reads cannot corrupt the file.
 */
function writeAtomic(targetPath, payloadObj) {
  const serialized = JSON.stringify(payloadObj, null, 2);
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, serialized, 'utf8');
  fs.renameSync(tmpPath, targetPath);
}

function isLocalOnly() {
  return process.env.LOCAL_DB_ONLY === 'true' || process.env.LOCAL_DB_ONLY === '1';
}

function getFirestoreDoc() {
  if (isLocalOnly() || !firebaseConfig.firestoreDb) return null;
  return firebaseConfig.firestoreDb.collection('csk_system').doc('database');
}

function getCloudUrl() {
  if (isLocalOnly()) {
    return null;
  }
  return process.env.CLOUD_DB_URL || null;
}

function hasRemotePersistence() {
  return Boolean(getFirestoreDoc() || getCloudUrl());
}

function requestJson(urlStr, method = 'GET', payload = null) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const transport = parsed.protocol === 'https:' ? https : http;
    const headers = {};
    if (payload !== null) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }

    const req = transport.request(
      parsed,
      { method, timeout: 5000, headers },
      (res) => {
        let body = '';
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          resolve({ statusCode: res.statusCode, body });
        });
      }
    );

    req.on('timeout', () => req.destroy(new Error('Cloud DB request timed out')));
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

/**
 * Pulls latest state from Firestore, optional CLOUD_DB_URL, or local disk.
 */
function pullLatest() {
  syncQueue = syncQueue.then(async () => {
    initDb();
    if (dirty || isLocalOnly()) {
      return getData();
    }

    const fsDoc = getFirestoreDoc();
    if (fsDoc) {
      try {
        const snap = await fsDoc.get();
        if (snap.exists) {
          const valid = ensureStructure(snap.data());
          if (valid) {
            mem = valid;
            dirty = false;
            writeAtomic(getDbPath(), valid);
            return mem;
          }
        } else {
          // First-time seed into Firestore from local db.json
          const seed = getData();
          await fsDoc.set(JSON.parse(JSON.stringify(seed)));
          dirty = false;
          return mem;
        }
      } catch (err) {
        console.warn('[DB] Firestore pull skipped, using local storage:', err.message);
      }
    }

    const cloudUrl = getCloudUrl();
    if (!cloudUrl) {
      return getData();
    }

    try {
      const { statusCode, body } = await requestJson(cloudUrl, 'GET');
      if (statusCode === 200) {
        const valid = ensureStructure(JSON.parse(body));
        if (valid) {
          mem = valid;
          dirty = false;
          writeAtomic(getDbPath(), valid);
          return mem;
        }
      }
    } catch (err) {
      console.warn('[DB] Cloud pull skipped, using local storage:', err.message);
    }

    return getData();
  });
  return syncQueue;
}

/**
 * Flushes dirty state to disk and Firestore / optional CLOUD_DB_URL.
 */
function pushLatest() {
  syncQueue = syncQueue.then(async () => {
    if (!mem || !dirty) return mem;

    writeAtomic(getDbPath(), mem);

    if (isLocalOnly()) {
      dirty = false;
      return mem;
    }

    const fsDoc = getFirestoreDoc();
    if (fsDoc) {
      try {
        await fsDoc.set(JSON.parse(JSON.stringify(mem)));
        dirty = false;
        return mem;
      } catch (err) {
        console.error('[DB] Firestore push failed:', err.message);
      }
    }

    const cloudUrl = getCloudUrl();
    if (!cloudUrl) {
      dirty = false;
      return mem;
    }

    try {
      const { statusCode } = await requestJson(cloudUrl, 'PUT', JSON.stringify(mem));
      if (statusCode >= 200 && statusCode < 300) {
        dirty = false;
      } else {
        console.error('[DB] Cloud push returned status:', statusCode);
      }
    } catch (err) {
      console.error('[DB] Cloud push failed:', err.message);
    }

    return mem;
  });
  return syncQueue;
}

/**
 * Returns the in-memory database, loading from disk on first access.
 */
function getData() {
  if (!mem) {
    initDb();
    const targetPath = getDbPath();
    try {
      const raw = fs.readFileSync(targetPath, 'utf8');
      mem = ensureStructure(JSON.parse(raw)) || createSeedData();
    } catch (err) {
      console.error('[DB] Failed reading db.json, using clean seed:', err.message);
      mem = createSeedData();
    }
  }
  return mem;
}

/**
 * Persists mutated database state immediately and atomically to disk.
 */
function saveData(data) {
  mem = ensureStructure(data) || data;
  dirty = true;
  try {
    writeAtomic(getDbPath(), mem);
    if (!hasRemotePersistence()) {
      dirty = false;
    }
  } catch (err) {
    console.error('[DB] Error saving database to disk:', err.message);
  }
}

function isDirty() {
  return dirty;
}

function addRequestUpdate(data, requestId, status, note, updatedBy) {
  if (!Array.isArray(data.updates)) data.updates = [];
  data.updates.push({
    requestId,
    status,
    note,
    updatedBy,
    createdAt: new Date().toISOString()
  });
}

module.exports = {
  getData,
  saveData,
  pullLatest,
  pushLatest,
  isDirty,
  getDbPath,
  setDbPathForTest,
  addRequestUpdate
};
