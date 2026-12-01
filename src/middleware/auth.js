'use strict';

const jwt = require('jsonwebtoken');
const db = require('../db/database');
const { JWT_SECRET } = require('../config/env');
const { useFirebase, firebaseAuth } = require('../config/firebase');

function sanitizeUser(user) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    phone: user.phone || '',
    address: user.address || '',
    specialization: user.specialization
  };
}

/**
 * Authenticates incoming requests via Firebase ID token or local JWT,
 * and always verifies that the user still exists in the live database.
 */
async function authenticateToken(req, res, next) {
  const authHeader = req.headers.authorization;
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ error: 'Access token missing' });
  }

  if (useFirebase && firebaseAuth) {
    try {
      const decodedToken = await firebaseAuth.verifyIdToken(token);
      const data = db.getData();
      const user = data.users.find(
        (u) => u.email.toLowerCase() === (decodedToken.email || '').toLowerCase()
      );

      if (!user) {
        return res.status(401).json({
          error: 'User account no longer exists or has been removed.'
        });
      }

      req.user = sanitizeUser(user);
      return next();
    } catch (_) {
      // Fall through to local JWT verification
    }
  }

  jwt.verify(token, JWT_SECRET, (err, decoded) => {
    if (err) {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }
    const data = db.getData();
    const user = data.users.find((u) => u.id === decoded.id);
    if (!user) {
      return res.status(401).json({
        error: 'User account no longer exists or has been removed.'
      });
    }
    req.user = sanitizeUser(user);
    return next();
  });
}

function requireRole(roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Access denied: Insufficient privileges' });
    }
    return next();
  };
}

module.exports = {
  authenticateToken,
  requireRole,
  sanitizeUser
};
