/**
 * db.js — Database storage module
 * 
 * Supports local development and persistent deployment environments (e.g. Railway).
 * If the environment variable PERSISTENT_DIR is set, the database file
 * will be stored and persisted in that directory (e.g. /data).
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');

// In-memory cache
let mem = null;
let dirty = false;

/**
 * Resolves the absolute path to the database file.
 * Uses PERSISTENT_DIR if configured, /tmp on Vercel (since bundle dir is read-only),
 * or __dirname locally.
 */
function getDbPath() {
  const dir = process.env.PERSISTENT_DIR || (process.env.VERCEL ? os.tmpdir() : __dirname);
  // If a custom directory is specified, ensure it exists
  if (dir !== __dirname && !fs.existsSync(dir)) {
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch (e) {
      console.error('Error creating directory for persistent database:', e.message);
    }
  }
  return path.join(dir, 'db.json');
}

/**
 * Self-heal: ensure all required keys exist in the database structure.
 */
function ensureStructure(data) {
  if (!data || typeof data !== 'object') return null;
  if (!Array.isArray(data.users)) return null;
  if (!data.emailConfig) data.emailConfig = {};
  if (!Array.isArray(data.requests))  data.requests  = [];
  if (!Array.isArray(data.invoices))  data.invoices  = [];
  if (!Array.isArray(data.estimates)) data.estimates = [];
  if (!Array.isArray(data.updates))   data.updates   = [];
  if (!Array.isArray(data.auditLogs)) data.auditLogs = [];

  // Self-heal: Ensure admin has a passwordHash if missing (without overwriting intentional password changes)
  const admin = data.users.find(u => u.email === 'cskelectronicservices@gmail.com');
  if (admin && !admin.passwordHash) {
    const bcrypt = require('bcryptjs');
    const salt = bcrypt.genSaltSync(10);
    admin.passwordHash = bcrypt.hashSync('csk123', salt);
    admin.plainPassword = 'csk123';
    dirty = true;
    console.log('🔄 [DB SELF-HEAL] Admin password initialized in database.');
  }

  // Self-heal: Clean up database if outdated test user 'chilkurkumar1437@gmail.com' exists
  const hasOutdatedUser = data.users.some(u => u.email === 'chilkurkumar1437@gmail.com');
  if (hasOutdatedUser) {
    data.users = data.users.filter(u => 
      u.email === 'cskelectronicservices@gmail.com' || 
      u.email === 'dattathreyachilkur@gmail.com'
    );
    data.requests = [];
    data.estimates = [];
    data.invoices = [];
    data.updates = [];
    dirty = true;
    console.log('🔄 [DB SELF-HEAL] Successfully wiped all old test records and users.');
  }

  // Self-heal: Force Gmail to port 587 if it is set to 465 (as 465 times out on Railway/Vercel)
  if (data.emailConfig && data.emailConfig.smtpHost === 'smtp.gmail.com' && parseInt(data.emailConfig.smtpPort) === 465) {
    data.emailConfig.smtpPort = 587;
    data.emailConfig.smtpSecure = false;
    dirty = true;
    console.log('🔄 [DB SELF-HEAL] Gmail SMTP port auto-updated to 587 (STARTTLS) to prevent connection timeout.');
  }

  return data;
}

/**
 * Initializes the database on persistent disk if not present,
 * seeding it from the template db.json file in the application bundle.
 */
function initDb() {
  const targetPath = getDbPath();
  if (!fs.existsSync(targetPath)) {
    const srcPath = path.join(__dirname, 'db.json');
    if (fs.existsSync(srcPath)) {
      try {
        fs.copyFileSync(srcPath, targetPath);
        console.log('✅ Initialized persistent db.json from bundle template at:', targetPath);
      } catch (e) {
        console.error('Error seeding persistent db.json:', e.message);
      }
    } else {
      // Create empty DB template if source doesn't exist
      const bcrypt = require('bcryptjs');
      const salt = bcrypt.genSaltSync(10);
      const initialData = {
        emailConfig: {
          smtpHost: "smtp.gmail.com",
          smtpPort: 587,
          smtpSecure: false,
          smtpUser: "cskelectronicservices@gmail.com",
          smtpPass: "nlgunutixumkpejc",
          defaultFrom: "CSK Electronics <cskelectronicservices@gmail.com>",
          defaultAdminEmail: "cskelectronicservices@gmail.com"
        },
        users: [
          {
            id: "u-admin",
            email: "cskelectronicservices@gmail.com",
            passwordHash: bcrypt.hashSync("csk123", salt),
            plainPassword: "csk123",
            name: "TINKU",
            role: "admin",
            phone: "7075750640",
            address: "Service Center, Kothapet, Nagole, Hyderabad"
          },
          {
            id: "u-0a7d3575",
            email: "dattathreyachilkur@gmail.com",
            passwordHash: bcrypt.hashSync("kumar123", salt),
            plainPassword: "kumar123",
            name: "KUMAR",
            role: "technician",
            phone: "7075750640",
            address: "",
            specialization: "MOTHER BOARD"
          }
        ],
        requests: [],
        invoices: [],
        estimates: [],
        updates: [],
        auditLogs: []
      };
      try {
        fs.writeFileSync(targetPath, JSON.stringify(initialData, null, 2), 'utf-8');
        console.log('✅ Created fresh fallback db.json at:', targetPath);
      } catch (e) {
        console.error('Error writing fallback db.json:', e.message);
      }
    }
  }
}

const EXTENDSCLASS_BIN = 'https://extendsclass.com/api/json-storage/bin/cadceef';

/**
 * Pulls the latest database from the cloud (skipped when LOCAL_DB_ONLY=true/1).
 */
async function pullLatest() {
  initDb();
  if (process.env.LOCAL_DB_ONLY === 'true' || process.env.LOCAL_DB_ONLY === '1') {
    return getData();
  }
  const targetPath = getDbPath();
  return new Promise((resolve) => {
    const req = https.get(EXTENDSCLASS_BIN, { timeout: 5000 }, res => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => {
        if (res.statusCode !== 200) {
          console.error('Cloud DB pull returned status:', res.statusCode);
          return resolve(mem);
        }
        try {
          const parsed = JSON.parse(body);
          const valid = ensureStructure(parsed);
          if (valid) {
            mem = valid;
            dirty = false;
            try {
              fs.writeFileSync(targetPath, JSON.stringify(valid, null, 2), 'utf8');
            } catch (writeErr) {
              console.warn('Could not cache pulled DB to disk:', writeErr.message);
            }
            resolve(mem);
          } else {
            resolve(mem);
          }
        } catch (e) {
          resolve(mem);
        }
      });
    });
    req.on('timeout', () => {
      req.destroy(new Error('Cloud DB pull timed out'));
    });
    req.on('error', err => {
      console.error('Failed to pull from cloud database, using local file:', err.message);
      resolve(mem);
    });
  });
}

/**
 * Pushes in-memory cache changes to the cloud.
 */
async function pushLatest() {
  if (mem && dirty) {
    const targetPath = getDbPath();
    try {
      fs.writeFileSync(targetPath, JSON.stringify(mem, null, 2), 'utf8');
    } catch (err) {
      console.error('Error writing database to disk:', err.message);
    }

    if (process.env.LOCAL_DB_ONLY === 'true' || process.env.LOCAL_DB_ONLY === '1') {
      dirty = false;
      return mem;
    }

    return new Promise((resolve) => {
      const payload = JSON.stringify(mem);
      const req = https.request(EXTENDSCLASS_BIN, {
        method: 'PUT',
        timeout: 5000,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload)
        }
      }, res => {
        res.on('data', () => {});
        res.on('end', () => {
          if (res.statusCode >= 200 && res.statusCode < 300) {
            dirty = false;
            console.log('✅ Cloud DB push successful.');
          } else {
            console.error('❌ Cloud DB push failed:', res.statusCode);
          }
          resolve(mem);
        });
      });
      req.on('timeout', () => {
        req.destroy(new Error('Cloud DB push timed out'));
      });
      req.on('error', err => {
        console.error('Cloud DB push socket error:', err.message);
        resolve(mem);
      });
      req.write(payload);
      req.end();
    });
  }
  return mem;
}

/**
 * Gets the current in-memory database.
 */
function getData() {
  if (!mem) {
    initDb();
    const targetPath = getDbPath();
    try {
      const raw = fs.readFileSync(targetPath, 'utf8');
      mem = ensureStructure(JSON.parse(raw));
    } catch (err) {
      mem = { emailConfig: {}, users: [], requests: [], invoices: [], estimates: [], updates: [], auditLogs: [] };
    }
  }
  return mem;
}

/**
 * Updates the database cache, writes to disk if writable, and keeps dirty=true
 * so the API response middleware pushes the change to cloud storage.
 */
function saveData(data) {
  mem = ensureStructure(data) || data;
  dirty = true;
  const targetPath = getDbPath();
  try {
    fs.writeFileSync(targetPath, JSON.stringify(mem, null, 2), 'utf8');
  } catch (err) {
    console.error('Error writing database to disk:', err.message);
  }
}

function isDirty() {
  return dirty;
}

module.exports = {
  getData,
  saveData,
  pullLatest,
  pushLatest,
  isDirty,
  getDbPath
};
