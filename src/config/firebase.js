'use strict';

const fs = require('fs');
const path = require('path');
const { ROOT_DIR } = require('./env');

const serviceAccountPath = path.join(ROOT_DIR, 'firebase-service-account.json');
const clientConfigPath = path.join(ROOT_DIR, 'public', 'firebase-config.json');

let firebaseAdmin = null;
let firebaseAuth = null;
let firestoreDb = null;
let useFirebase = false;
let firebaseInitError = null;
let parsedClientConfig = null;

function parseJsonEnv(raw) {
  if (!raw || typeof raw !== 'string') return null;
  let str = raw.trim();
  if (
    (str.startsWith("'") && str.endsWith("'")) ||
    (str.startsWith('"') && str.endsWith('"'))
  ) {
    const inner = str.slice(1, -1).trim();
    if (inner.startsWith('{')) str = inner;
  }
  try {
    return JSON.parse(str);
  } catch (e) {
    return JSON.parse(str.replace(/\r?\n/g, '\\n'));
  }
}

const hasServiceAccount =
  fs.existsSync(serviceAccountPath) || Boolean(process.env.FIREBASE_SERVICE_ACCOUNT);

if (fs.existsSync(clientConfigPath)) {
  try {
    parsedClientConfig = JSON.parse(fs.readFileSync(clientConfigPath, 'utf8'));
  } catch (err) {
    firebaseInitError = 'Invalid public/firebase-config.json: ' + err.message;
    console.error('[FIREBASE]', firebaseInitError);
  }
} else if (process.env.FIREBASE_CONFIG) {
  try {
    parsedClientConfig = parseJsonEnv(process.env.FIREBASE_CONFIG);
  } catch (err) {
    firebaseInitError = 'Invalid FIREBASE_CONFIG env variable: ' + err.message;
    console.error('[FIREBASE]', firebaseInitError);
  }
}

if (hasServiceAccount && parsedClientConfig) {
  try {
    firebaseAdmin = require('firebase-admin/app');
    const { initializeApp, cert, getApps, getApp } = firebaseAdmin;
    const { getAuth } = require('firebase-admin/auth');
    const { getFirestore } = require('firebase-admin/firestore');

    const serviceAccount = fs.existsSync(serviceAccountPath)
      ? JSON.parse(fs.readFileSync(serviceAccountPath, 'utf8'))
      : parseJsonEnv(process.env.FIREBASE_SERVICE_ACCOUNT);

    if (serviceAccount && typeof serviceAccount.private_key === 'string') {
      serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, '\n');
    }

    const appInstance =
      getApps().length > 0 ? getApp() : initializeApp({ credential: cert(serviceAccount) });

    firebaseAuth = getAuth(appInstance);
    firestoreDb = getFirestore(appInstance);
    useFirebase = true;
    console.log('[FIREBASE] Admin SDK initialized and active.');
  } catch (err) {
    firebaseInitError = err.message;
    console.error('[FIREBASE] Initialization error:', err.message);
  }
} else {
  console.log('[AUTH] Running in local JWT + Email OTP auth mode.');
}

module.exports = {
  useFirebase,
  firebaseAuth,
  firestoreDb,
  firebaseAdmin,
  firebaseInitError,
  parsedClientConfig,
  hasServiceAccountEnv: Boolean(process.env.FIREBASE_SERVICE_ACCOUNT),
  hasClientConfigEnv: Boolean(process.env.FIREBASE_CONFIG),
  hasServiceAccountFile: fs.existsSync(serviceAccountPath),
  hasClientConfigFile: fs.existsSync(clientConfigPath)
};
