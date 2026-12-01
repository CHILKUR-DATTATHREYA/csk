'use strict';

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const db = require('../db/database');
const otpService = require('../services/otpService');
const emailService = require('../services/emailService');
const notificationService = require('../services/notificationService');
const firebaseConfig = require('../config/firebase');
const { getAppUrl } = require('../config/env');
const { broadcast } = require('../utils/sse');
const { fmtDate } = require('../utils/date');

const ALLOWED_REQUEST_STATUSES = [
  'New',
  'Assigned',
  'Inspection Completed',
  'Waiting Customer Approval',
  'Approved',
  'Repair In Progress',
  'Repair Completed',
  'Invoice Generated',
  'Closed'
];

function verifyAdminPassword(req, res) {
  const { password } = req.body;
  if (!password) {
    return res.status(400).json({ error: 'Password is required' });
  }

  const data = db.getData();
  const user = data.users.find((u) => u.id === req.user.id);
  if (!user) return res.status(404).json({ error: 'User not found' });

  if (!bcrypt.compareSync(password, user.passwordHash)) {
    return res.status(400).json({ error: 'Incorrect password' });
  }

  return res.json({ success: true, message: 'Password verified successfully' });
}

function getStats(req, res) {
  const data = db.getData();
  const totalCustomers = data.users.filter((u) => u.role === 'customer').length;
  const totalTechnicians = data.users.filter((u) => u.role === 'technician').length;

  const activeRepairs = data.requests.filter((r) =>
    [
      'Assigned',
      'Inspection Completed',
      'Waiting Customer Approval',
      'Approved',
      'Repair In Progress'
    ].includes(r.status)
  ).length;

  const completedRepairs = data.requests.filter((r) =>
    ['Repair Completed', 'Invoice Generated', 'Closed'].includes(r.status)
  ).length;

  const pendingRepairs = data.requests.filter((r) => r.status === 'New').length;
  const totalRevenue = data.invoices.reduce((acc, curr) => acc + (curr.totalAmount || 0), 0);

  return res.json({
    totalCustomers,
    totalTechnicians,
    totalUsers: data.users.length,
    activeRepairs,
    completedRepairs,
    pendingRepairs,
    totalRevenue
  });
}

function getUsers(req, res) {
  const data = db.getData();
  const users = data.users.map((u) => {
    const { passwordHash, ...safeUser } = u;
    return safeUser;
  });
  return res.json(users);
}

async function createUser(req, res) {
  const { email: rawEmail, password, name: rawName, role, phone, address, specialization } = req.body;
  const email = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : '';
  const name = typeof rawName === 'string' ? rawName.trim() : '';

  if (!email || !password || !name || !role) {
    return res.status(400).json({ error: 'Email, password, name, and role are required' });
  }
  if (!['customer', 'technician'].includes(role)) {
    return res.status(400).json({ error: 'Role must be customer or technician' });
  }
  if (String(password).length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters long' });
  }

  const data = db.getData();
  if (data.users.find((u) => u.email.toLowerCase() === email)) {
    return res.status(400).json({ error: 'Email already registered' });
  }

  if (firebaseConfig.useFirebase && firebaseConfig.firebaseAuth) {
    try {
      await firebaseConfig.firebaseAuth.createUser({
        email,
        password,
        displayName: name
      });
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
    passwordHash: bcrypt.hashSync(password, salt),
    plainPassword: role === 'technician' ? password : undefined,
    name,
    role,
    phone: phone ? String(phone).trim() : '',
    address: address ? String(address).trim() : '',
    specialization: role === 'technician' ? specialization || 'General TV Repair' : undefined,
    createdAt: new Date().toISOString()
  };

  data.users.push(newUser);
  db.addRequestUpdate(
    data,
    'USER-MGMT',
    'User Created',
    `New ${role} "${name}" (${email}) registered by Admin.`,
    'Admin'
  );
  db.saveData(data);

  notificationService.notifyAccountCreatedByAdmin(newUser, password).catch(() => {});

  const { passwordHash, ...safeUser } = newUser;
  return res.status(201).json({
    message: `${role.charAt(0).toUpperCase() + role.slice(1)} created successfully`,
    user: safeUser
  });
}

async function deleteUser(req, res) {
  const { id } = req.params;
  const data = db.getData();

  const userIndex = data.users.findIndex((u) => u.id === id);
  if (userIndex === -1) {
    return res.status(404).json({ error: 'User not found' });
  }

  const user = data.users[userIndex];
  if (user.id === req.user.id) {
    return res.status(400).json({ error: 'You cannot delete your own admin account' });
  }
  if (user.role === 'admin') {
    const adminCount = data.users.filter((u) => u.role === 'admin').length;
    if (adminCount <= 1) {
      return res.status(400).json({ error: 'Cannot delete the last remaining administrator' });
    }
  }

  if (firebaseConfig.useFirebase && firebaseConfig.firebaseAuth) {
    try {
      const fbUser = await firebaseConfig.firebaseAuth.getUserByEmail(user.email);
      if (fbUser) {
        await firebaseConfig.firebaseAuth.deleteUser(fbUser.uid);
      }
    } catch (fbErr) {
      if (fbErr.code !== 'auth/user-not-found') {
        console.error('[DELETE USER FIREBASE ERROR]', fbErr.message);
        return res.status(500).json({
          error: `Failed to delete user from Firebase Auth: ${fbErr.message}`
        });
      }
    }
  }

  // Clean up OTP records for this user's email
  otpService.deleteOtpsForEmail(user.email);

  const cleanedRecords = {
    reassignedRequests: 0,
    removedRequests: 0,
    removedEstimates: 0,
    removedInvoices: 0
  };

  if (user.role === 'technician') {
    (data.requests || []).forEach((reqItem) => {
      if (reqItem.assignedTechId === id) {
        const isTerminal = ['Repair Completed', 'Invoice Generated', 'Closed'].includes(reqItem.status);
        if (isTerminal) {
          reqItem.technicianNameSnapshot = user.name;
          reqItem.assignedTechId = null;
        } else {
          reqItem.assignedTechId = null;
          reqItem.technicianName = null;
          reqItem.status = 'New';
          reqItem.updatedAt = new Date().toISOString();
          cleanedRecords.reassignedRequests += 1;
          db.addRequestUpdate(
            data,
            reqItem.id,
            'New',
            `Technician "${user.name}" was permanently removed; request reset to New for reassignment.`,
            'System'
          );
        }
      }
    });

    (data.invoices || []).forEach((inv) => {
      if (inv.technicianId === id) {
        inv.technicianNameSnapshot = user.name;
        inv.technicianId = null;
      }
    });
  } else if (user.role === 'customer') {
    const ownedRequestIds = new Set(
      (data.requests || []).filter((r) => r.customerId === id).map((r) => r.id)
    );

    const prevReqLen = data.requests.length;
    data.requests = data.requests.filter((r) => r.customerId !== id);
    cleanedRecords.removedRequests = prevReqLen - data.requests.length;

    const prevEstLen = data.estimates.length;
    data.estimates = data.estimates.filter((e) => !ownedRequestIds.has(e.requestId));
    cleanedRecords.removedEstimates = prevEstLen - data.estimates.length;

    const prevInvLen = data.invoices.length;
    data.invoices = data.invoices.filter(
      (i) => i.customerId !== id && !ownedRequestIds.has(i.requestId)
    );
    cleanedRecords.removedInvoices = prevInvLen - data.invoices.length;

    // Remove request-specific timeline entries for deleted requests
    data.updates = data.updates.filter((u) => !ownedRequestIds.has(u.requestId));
  }

  data.users.splice(userIndex, 1);

  db.addRequestUpdate(
    data,
    'USER-MGMT',
    'User Removed',
    `User "${user.name}" (${user.email}, role: ${user.role}) was permanently deleted by Admin.`,
    'Admin'
  );
  db.saveData(data);
  await db.pushLatest();

  broadcast('USER_DELETED', `User ${user.name} was permanently removed.`, {
    userId: user.id,
    email: user.email,
    role: user.role
  });

  return res.json({
    message: 'User permanently deleted from database and Firebase',
    deletedUserId: id,
    cleanedRecords
  });
}

async function purgeNonAdminData(req, res) {
  const data = db.getData();
  const adminUser =
    data.users.find((u) => u.id === req.user.id && u.role === 'admin') ||
    data.users.find((u) => u.role === 'admin');

  if (!adminUser) {
    return res.status(400).json({ error: 'Admin account not found' });
  }

  let deletedFirebaseUsers = 0;
  if (firebaseConfig.useFirebase && firebaseConfig.firebaseAuth) {
    const adminEmailLower = adminUser.email.toLowerCase();
    let nextPageToken;
    do {
      const listResult = await firebaseConfig.firebaseAuth.listUsers(1000, nextPageToken);
      const uidsToDelete = listResult.users
        .filter((fbUser) => (fbUser.email || '').toLowerCase() !== adminEmailLower)
        .map((fbUser) => fbUser.uid);

      if (uidsToDelete.length > 0) {
        await firebaseConfig.firebaseAuth.deleteUsers(uidsToDelete);
        deletedFirebaseUsers += uidsToDelete.length;
      }
      nextPageToken = listResult.pageToken;
    } while (nextPageToken);
  }

  const removedUsersCount = data.users.filter((u) => u.id !== adminUser.id).length;
  data.users = [adminUser];
  data.requests = [];
  data.estimates = [];
  data.invoices = [];
  data.updates = [];
  data.otpRecords = [];
  data.emailLogs = [];
  data.auditLogs = [];

  db.saveData(data);
  await db.pushLatest();

  return res.json({
    message: 'All non-admin data and Firebase accounts permanently removed',
    removedUsersCount,
    deletedFirebaseUsers
  });
}

function deleteRequest(req, res) {
  const { id } = req.params;
  const data = db.getData();

  const reqIndex = data.requests.findIndex((r) => r.id === id);
  if (reqIndex === -1) {
    return res.status(404).json({ error: 'Request not found' });
  }

  const request = data.requests[reqIndex];
  data.requests.splice(reqIndex, 1);
  data.estimates = (data.estimates || []).filter((e) => e.requestId !== id);
  data.invoices = (data.invoices || []).filter((i) => i.requestId !== id);

  db.addRequestUpdate(
    data,
    id,
    'Request Removed',
    `Service request "${id}" (${request.tvBrand} ${request.tvModel}) was permanently removed by Admin.`,
    'Admin'
  );
  db.saveData(data);

  broadcast('REQUEST_DELETED', `Service request ${id} removed by Admin.`, { requestId: id });
  return res.json({ message: 'Request and associated details deleted successfully' });
}

function updateRequestStatus(req, res) {
  const { id } = req.params;
  const { status, note } = req.body;

  if (!status || !ALLOWED_REQUEST_STATUSES.includes(status)) {
    return res.status(400).json({
      error: `Invalid status. Allowed values: ${ALLOWED_REQUEST_STATUSES.join(', ')}`
    });
  }

  const data = db.getData();
  const request = data.requests.find((r) => r.id === id);
  if (!request) {
    return res.status(404).json({ error: 'Service request not found' });
  }

  const oldStatus = request.status;
  if (oldStatus === status && !note) {
    return res.json({ message: 'Status is already up to date', request });
  }

  request.status = status;
  request.updatedAt = new Date().toISOString();
  db.addRequestUpdate(
    data,
    id,
    status,
    note || `Status updated from "${oldStatus}" to "${status}" by Admin.`,
    'Admin'
  );
  db.saveData(data);

  const customer = data.users.find((u) => u.id === request.customerId) || {};
  const technician = data.users.find((u) => u.id === request.assignedTechId) || null;

  notificationService
    .notifyStatusUpdatedByAdmin({
      data,
      request,
      customer,
      technician,
      oldStatus,
      newStatus: status,
      note
    })
    .catch(() => {});

  broadcast('STATUS_UPDATED', `Request ${id} status updated to ${status}`, {
    requestId: id,
    customerId: request.customerId,
    assignedTechId: request.assignedTechId,
    status
  });

  return res.json({ message: `Request status updated to ${status}`, request });
}

function getAuditLogs(req, res) {
  const data = db.getData();
  const sortedLogs = [...(data.updates || [])].sort(
    (a, b) => new Date(b.createdAt) - new Date(a.createdAt)
  );
  return res.json(sortedLogs);
}

function deleteAuditLog(req, res) {
  const { createdAt } = req.params;
  const data = db.getData();
  const logIndex = data.updates.findIndex((u) => u.createdAt === createdAt);
  if (logIndex === -1) {
    return res.status(404).json({ error: 'Audit log entry not found' });
  }

  data.updates.splice(logIndex, 1);
  db.saveData(data);
  return res.json({ message: 'Audit log entry deleted successfully' });
}

function getEmailLogs(req, res) {
  const data = db.getData();
  const { status, role } = req.query;
  let logs = [...(data.emailLogs || [])];
  if (status && status !== 'all') {
    logs = logs.filter((l) => l.status === status);
  }
  if (role && role !== 'all') {
    logs = logs.filter((l) => l.recipientRole === role);
  }
  return res.json(logs);
}

function getRequests(req, res) {
  const data = db.getData();
  const enrichedRequests = data.requests.map((reqItem) => {
    const customer = data.users.find((u) => u.id === reqItem.customerId) || {};
    const technician = data.users.find((u) => u.id === reqItem.assignedTechId) || null;
    const estimate = data.estimates.find((e) => e.requestId === reqItem.id) || null;
    const invoice = data.invoices.find((i) => i.requestId === reqItem.id) || null;

    return {
      ...reqItem,
      customerName: customer.name || reqItem.customerName || 'Unknown',
      customerPhone: customer.phone || reqItem.customerPhone || '',
      customerAddress: customer.address || reqItem.customerAddress || '',
      technicianName: technician
        ? technician.name
        : reqItem.technicianNameSnapshot || 'Unassigned',
      estimate,
      invoice
    };
  });

  return res.json(enrichedRequests);
}

function getEmailConfig(req, res) {
  const config = emailService.getEffectiveEmailConfig();
  return res.json({
    ...config,
    smtpPass: config.smtpPass ? '••••••••' : ''
  });
}

function updateEmailConfig(req, res) {
  const { smtpHost, smtpPort, smtpUser, smtpPass, defaultFrom, defaultAdminEmail } = req.body;
  const data = db.getData();
  const prevConfig = emailService.getEffectiveEmailConfig();

  const port = parseInt(smtpPort, 10) || 587;
  const secure = port === 465;
  const MASK = '\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022';
  const passwordChanged = smtpPass && smtpPass !== MASK && String(smtpPass).trim() !== '';
  const finalPass = passwordChanged ? smtpPass : prevConfig.smtpPass || '';

  data.emailConfig = {
    smtpHost: smtpHost || 'smtp.gmail.com',
    smtpPort: port,
    smtpSecure: secure,
    smtpUser: smtpUser || '',
    smtpPass: finalPass,
    defaultFrom: defaultFrom || '',
    defaultAdminEmail: defaultAdminEmail || ''
  };

  db.saveData(data);
  return res.json({ message: 'Email configuration updated successfully' });
}

async function testEmailConfig(req, res) {
  const config = emailService.getEffectiveEmailConfig();
  await emailService.verifySmtpConnection();

  const testTarget = config.defaultAdminEmail || req.user.email;
  const sentAt = fmtDate(new Date());

  const testHtml = emailService.buildEmailTemplate({
    title: 'SMTP Connection Test — Success',
    bodyHtml: `
      <p>Your SMTP settings in the <strong>CSK Electronics Service System</strong> are configured properly and sending real-time emails.</p>
      <table class="details-table">
        <tr><td class="label">SMTP Host</td><td class="value">${config.smtpHost}</td></tr>
        <tr><td class="label">SMTP Port</td><td class="value">${config.smtpPort}</td></tr>
        <tr><td class="label">SMTP User</td><td class="value">${config.smtpUser}</td></tr>
        <tr><td class="label">Recipient</td><td class="value">${testTarget}</td></tr>
        <tr><td class="label">Sent At</td><td class="value">${sentAt}</td></tr>
        <tr><td class="label">Server URL</td><td class="value">${getAppUrl()}</td></tr>
      </table>
    `
  });

  await emailService.sendMail({
    to: testTarget,
    subject: 'CSK Electronics - SMTP Test Successful',
    html: testHtml,
    eventType: 'SMTP_TEST',
    recipientRole: 'admin'
  });

  return res.json({
    message: `Test email sent successfully to ${testTarget}! Check your inbox.`
  });
}

function assignTechnician(req, res) {
  const { requestId, technicianId } = req.body;
  if (!requestId || !technicianId) {
    return res.status(400).json({ error: 'Request ID and Technician ID are required' });
  }

  const data = db.getData();
  const request = data.requests.find((r) => r.id === requestId);
  const technician = data.users.find(
    (u) => u.id === technicianId && (u.role === 'technician' || u.role === 'admin')
  );

  if (!request) return res.status(404).json({ error: 'Service request not found' });
  if (!technician) return res.status(404).json({ error: 'Technician/Admin not found' });

  const previousTechnician =
    request.assignedTechId && request.assignedTechId !== technicianId
      ? data.users.find((u) => u.id === request.assignedTechId) || null
      : null;
  const isReassign = Boolean(request.assignedTechId);
  const isSameTechnician = request.assignedTechId === technicianId && request.status === 'Assigned';

  request.assignedTechId = technicianId;
  request.technicianName = technician.name;
  request.status = 'Assigned';
  request.updatedAt = new Date().toISOString();

  db.addRequestUpdate(
    data,
    requestId,
    'Assigned',
    `Technician ${technician.name} ${isReassign ? 'reassigned' : 'assigned'} by Admin.`,
    'Admin'
  );
  db.saveData(data);

  const customer = data.users.find((u) => u.id === request.customerId) || {};

  if (!isSameTechnician) {
    notificationService
      .notifyTechnicianAssigned({
        data,
        request,
        customer,
        technician,
        previousTechnician,
        isReassign
      })
      .catch(() => {});
  }

  broadcast('TECHNICIAN_ASSIGNED', `Technician ${technician.name} assigned to Request ${requestId}`, {
    requestId,
    customerId: request.customerId,
    technicianId
  });

  return res.json({ message: 'Technician assigned successfully', request });
}

module.exports = {
  verifyAdminPassword,
  getStats,
  getUsers,
  createUser,
  deleteUser,
  purgeNonAdminData,
  deleteRequest,
  updateRequestStatus,
  getAuditLogs,
  deleteAuditLog,
  getEmailLogs,
  getRequests,
  getEmailConfig,
  updateEmailConfig,
  testEmailConfig,
  assignTechnician
};
