'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

process.env.LOCAL_DB_ONLY = '1';
process.env.JWT_SECRET = 'test_jwt_secret_key_for_csk_electronics';
process.env.OTP_RESEND_COOLDOWN_SECONDS = '1';

const db = require('../src/db/database');
const emailService = require('../src/services/emailService');
const app = require('../src/app');

let server;
let baseUrl;
let tempDir;
let tempDbPath;
const sentEmails = [];

function createCaptureTransport() {
  return {
    name: 'TestCaptureTransport',
    version: '1.0.0',
    send(mail, callback) {
      const msg = mail.data;
      sentEmails.push({
        from: msg.from,
        to: msg.to,
        subject: msg.subject,
        html: msg.html,
        attachments: msg.attachments || []
      });
      callback(null, {
        envelope: mail.message.getEnvelope(),
        messageId: `<test-${sentEmails.length}@csk.local>`
      });
    },
    verify(callback) {
      callback(null, true);
    }
  };
}

async function api(route, method = 'GET', body = null, token = null) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(`${baseUrl}/api${route}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json();
  return { status: res.status, data };
}

function extractOtpFromHtml(html) {
  const match = String(html || '').match(/>\s*(\d{6})\s*</);
  return match ? match[1] : null;
}

async function waitForEmails(predicate, timeoutMs = 2000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate(sentEmails)) return;
    await new Promise((r) => setTimeout(r, 30));
  }
}

test.before(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'csk-test-'));
  tempDbPath = path.join(tempDir, 'db.json');
  db.setDbPathForTest(tempDbPath);

  await new Promise((resolve) => {
    server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

test.after(async () => {
  emailService.setTestTransport(null);
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('1. Real-Time Email OTP rejects unconfigured SMTP without exposing or auto-filling OTP', async () => {
  emailService.setTestTransport(null);
  const res = await api('/auth/send-verification', 'POST', {
    email: 'newcustomer@gmail.com'
  });

  assert.equal(res.status, 503);
  assert.equal(res.data.code, undefined);
  assert.equal(res.data.fallbackMode, undefined);
  assert.match(res.data.error, /not configured|Failed to send/i);
});

test('2. Real-Time Email OTP Registration, Validation, Resend Cooldown, Single-Use, and Expiry', async () => {
  sentEmails.length = 0;
  emailService.setTestTransport(createCaptureTransport());

  const email = 'alice.customer@gmail.com';
  const sendRes = await api('/auth/send-verification', 'POST', { email });
  assert.equal(sendRes.status, 200);
  assert.equal(sendRes.data.code, undefined);
  assert.equal(sendRes.data.fallbackMode, undefined);
  assert.equal(sentEmails.length, 1);
  assert.equal(sentEmails[0].to, email);

  const otp1 = extractOtpFromHtml(sentEmails[0].html);
  assert.match(otp1, /^\d{6}$/);

  // Wrong OTP attempt is rejected with attempts remaining
  const badReg = await api('/auth/register', 'POST', {
    name: 'Alice Customer',
    email,
    phone: '9876543210',
    address: 'Hyderabad',
    password: 'password123',
    code: '000000'
  });
  assert.equal(badReg.status, 400);
  assert.match(badReg.data.error, /attempt/i);

  // Correct OTP completes registration
  const okReg = await api('/auth/register', 'POST', {
    name: 'Alice Customer',
    email,
    phone: '9876543210',
    address: 'Hyderabad',
    password: 'password123',
    code: otp1
  });
  assert.equal(okReg.status, 201);

  // Verify user cannot re-register or reuse OTP
  const reuseRes = await api('/auth/send-verification', 'POST', { email });
  assert.equal(reuseRes.status, 400);

  // Wait out 1s cooldown and test OTP login & single-use
  await new Promise((r) => setTimeout(r, 1100));
  sentEmails.length = 0;

  const loginOtpReq = await api('/auth/send-login-otp', 'POST', { email });
  assert.equal(loginOtpReq.status, 200);
  assert.equal(sentEmails.length, 1);
  const loginOtp = extractOtpFromHtml(sentEmails[0].html);
  assert.match(loginOtp, /^\d{6}$/);

  // Immediate resend hits 429 cooldown
  const cooldownHit = await api('/auth/send-login-otp', 'POST', { email });
  assert.equal(cooldownHit.status, 429);

  // Verify login OTP succeeds
  const loginVerify = await api('/auth/verify-login-otp', 'POST', {
    email,
    code: loginOtp
  });
  assert.equal(loginVerify.status, 200);
  assert.ok(loginVerify.data.token);
  assert.equal(loginVerify.data.user.email, email);

  // Reusing same login OTP fails
  const replay = await api('/auth/verify-login-otp', 'POST', {
    email,
    code: loginOtp
  });
  assert.equal(replay.status, 400);

  // Expired OTP check
  await new Promise((r) => setTimeout(r, 1100));
  sentEmails.length = 0;
  const resetReq = await api('/auth/forgot-password', 'POST', { email });
  assert.equal(resetReq.status, 200);
  const resetOtp = extractOtpFromHtml(sentEmails[0].html);

  const rawDb = db.getData();
  const activeOtpRec = rawDb.otpRecords.find(
    (r) => r.email === email && r.purpose === 'reset-password' && !r.used
  );
  activeOtpRec.expiresAt = new Date(Date.now() - 5000).toISOString();
  db.saveData(rawDb);

  const expiredRes = await api('/auth/reset-password', 'POST', {
    email,
    code: resetOtp,
    newPassword: 'newpassword123'
  });
  assert.equal(expiredRes.status, 400);
  assert.match(expiredRes.data.error, /expired/i);

  // Request fresh reset OTP and complete reset
  await new Promise((r) => setTimeout(r, 1100));
  sentEmails.length = 0;
  const resetReq2 = await api('/auth/forgot-password', 'POST', { email });
  assert.equal(resetReq2.status, 200);
  const resetOtp2 = extractOtpFromHtml(sentEmails[0].html);

  const resetOk = await api('/auth/reset-password', 'POST', {
    email,
    code: resetOtp2,
    newPassword: 'newpassword123'
  });
  assert.equal(resetOk.status, 200);

  const passLogin = await api('/auth/login', 'POST', {
    email,
    password: 'newpassword123'
  });
  assert.equal(passLogin.status, 200);
});

test('3. Role-Based Real-Time Email Notifications Without Duplicates Across Full Lifecycle', async () => {
  emailService.setTestTransport(createCaptureTransport());
  sentEmails.length = 0;

  // Login as Admin
  const adminLogin = await api('/auth/login', 'POST', {
    email: 'cskelectronicservices@gmail.com',
    password: process.env.DEFAULT_ADMIN_PASSWORD || 'csk123'
  });
  assert.equal(adminLogin.status, 200);
  const adminToken = adminLogin.data.token;

  // Login as Customer (Alice)
  const custLogin = await api('/auth/login', 'POST', {
    email: 'alice.customer@gmail.com',
    password: 'newpassword123'
  });
  assert.equal(custLogin.status, 200);
  const custToken = custLogin.data.token;

  // Create Technician via Admin API (fresh DB seeds only Admin)
  const techCreate = await api(
    '/admin/users',
    'POST',
    {
      role: 'technician',
      name: 'KUMAR',
      email: 'dattathreyachilkur@gmail.com',
      phone: '7075750640',
      specialization: 'MOTHER BOARD',
      password: process.env.DEFAULT_TECH_PASSWORD || 'kumar123'
    },
    adminToken
  );
  assert.equal(techCreate.status, 201);

  // Login as Technician (Kumar)
  const techLogin = await api('/auth/login', 'POST', {
    email: 'dattathreyachilkur@gmail.com',
    password: process.env.DEFAULT_TECH_PASSWORD || 'kumar123'
  });
  assert.equal(techLogin.status, 200);
  const techToken = techLogin.data.token;
  const techId = techLogin.data.user.id;

  // Step A: Customer raises complaint -> Customer + Admin emails
  sentEmails.length = 0;
  const createReq = await api(
    '/customer/request',
    'POST',
    {
      tvBrand: 'LG',
      tvModel: 'OLED55C3',
      problemDesc: 'No picture, sound works'
    },
    custToken
  );
  assert.equal(createReq.status, 201);
  const requestId = createReq.data.request.id;

  await waitForEmails((list) => list.length >= 2);
  const createRecipients = sentEmails.map((m) => m.to);
  assert.ok(createRecipients.includes('alice.customer@gmail.com'));
  assert.ok(createRecipients.includes('cskelectronicservices@gmail.com'));
  assert.equal(new Set(createRecipients).size, createRecipients.length);
  const custConfirm = sentEmails.find((m) => m.to === 'alice.customer@gmail.com');
  assert.ok(custConfirm.html.includes(requestId));
  assert.ok(custConfirm.html.includes('No picture, sound works'));

  // Step B: Admin assigns Technician -> Customer + Technician + Admin emails (deduped)
  sentEmails.length = 0;
  const assignRes = await api(
    '/admin/assign',
    'POST',
    { requestId, technicianId: techId },
    adminToken
  );
  assert.equal(assignRes.status, 200);

  await waitForEmails((list) => list.length >= 3);
  const assignRecipients = sentEmails.map((m) => m.to);
  assert.ok(assignRecipients.includes('alice.customer@gmail.com'));
  assert.ok(assignRecipients.includes('dattathreyachilkur@gmail.com'));
  assert.ok(assignRecipients.includes('cskelectronicservices@gmail.com'));
  assert.equal(new Set(assignRecipients).size, 3);

  // Step C: Technician submits estimate -> Customer + Technician + Admin emails
  sentEmails.length = 0;
  const estRes = await api(
    '/technician/estimate',
    'POST',
    {
      requestId,
      inspectionCharge: 500,
      sparePartsCost: 1500,
      labourCharges: 800,
      additionalCharges: 0,
      notes: 'T-Con board replacement needed'
    },
    techToken
  );
  assert.equal(estRes.status, 200);
  await waitForEmails((list) => list.length >= 3);
  assert.equal(new Set(sentEmails.map((m) => m.to)).size, 3);

  // Step D: Customer approves estimate -> Customer + Technician + Admin emails
  sentEmails.length = 0;
  const approveRes = await api(
    '/customer/estimate/respond',
    'POST',
    { requestId, approve: true },
    custToken
  );
  assert.equal(approveRes.status, 200);
  assert.equal(approveRes.data.request.status, 'Repair In Progress');
  await waitForEmails((list) => list.length >= 3);
  assert.equal(new Set(sentEmails.map((m) => m.to)).size, 3);

  // Step E: Technician completes repair & generates invoice -> PDF + 3 role emails
  sentEmails.length = 0;
  const completeRes = await api(
    '/technician/complete',
    'POST',
    {
      requestId,
      finalInspectionCharge: 500,
      finalSparePartsCost: 1500,
      finalLabourCharges: 800,
      finalAdditionalCharges: 0,
      technicianNotes: 'T-Con board replaced and tested'
    },
    techToken
  );
  assert.equal(completeRes.status, 200);
  const invoiceId = completeRes.data.invoice.id;

  await waitForEmails((list) => list.length >= 3);
  assert.equal(new Set(sentEmails.map((m) => m.to)).size, 3);
  const custInvMail = sentEmails.find((m) => m.to === 'alice.customer@gmail.com');
  assert.equal(custInvMail.attachments.length, 1);
  assert.equal(custInvMail.attachments[0].filename, `${invoiceId}.pdf`);

  // Step F: Customer closes request -> Customer + Technician + Admin emails
  sentEmails.length = 0;
  const closeRes = await api(`/requests/${requestId}/close`, 'POST', {}, custToken);
  assert.equal(closeRes.status, 200);
  await waitForEmails((list) => list.length >= 3);
  assert.equal(new Set(sentEmails.map((m) => m.to)).size, 3);

  // Step G: Verify email delivery logs recorded in Admin API and non-admins blocked
  const nonAdminLogs = await api('/admin/email-logs', 'GET', null, custToken);
  assert.equal(nonAdminLogs.status, 403);

  const emailLogsRes = await api('/admin/email-logs', 'GET', null, adminToken);
  assert.equal(emailLogsRes.status, 200);
  assert.ok(emailLogsRes.data.length >= 10);
  assert.ok(emailLogsRes.data.some((l) => l.eventType === 'COMPLAINT_CREATED' && l.status === 'sent'));
});

test('4. Admin Permanent User Deletion Removes User, Related Records, and Revokes Access Across Reloads', async () => {
  emailService.setTestTransport(createCaptureTransport());

  const adminLogin = await api('/auth/login', 'POST', {
    email: 'cskelectronicservices@gmail.com',
    password: process.env.DEFAULT_ADMIN_PASSWORD || 'csk123'
  });
  const adminToken = adminLogin.data.token;

  const custLogin = await api('/auth/login', 'POST', {
    email: 'alice.customer@gmail.com',
    password: 'newpassword123'
  });
  const custToken = custLogin.data.token;
  const custId = custLogin.data.user.id;

  // Create a fresh complaint so we verify cascade cleanup too
  await api(
    '/customer/request',
    'POST',
    {
      tvBrand: 'Samsung',
      tvModel: 'Crystal 4K',
      problemDesc: 'HDMI port damaged'
    },
    custToken
  );

  // Admin permanently deletes Alice
  const delRes = await api(`/admin/users/${custId}`, 'DELETE', null, adminToken);
  assert.equal(delRes.status, 200);
  assert.equal(delRes.data.deletedUserId, custId);
  assert.ok(delRes.data.cleanedRecords.removedRequests >= 1);

  // Deleted user cannot access /auth/me or customer routes with existing JWT
  const meAfterDel = await api('/auth/me', 'GET', null, custToken);
  assert.equal(meAfterDel.status, 401);

  const reqsAfterDel = await api('/customer/requests', 'GET', null, custToken);
  assert.equal(reqsAfterDel.status, 401);

  // Deleted user cannot log in again
  const loginAfterDel = await api('/auth/login', 'POST', {
    email: 'alice.customer@gmail.com',
    password: 'newpassword123'
  });
  assert.equal(loginAfterDel.status, 404);

  // Simulate full server restart / cache flush from disk and confirm user stays gone
  db.setDbPathForTest(tempDbPath);
  const usersRes = await api('/admin/users', 'GET', null, adminToken);
  assert.equal(usersRes.status, 200);
  assert.equal(
    usersRes.data.some((u) => u.id === custId || u.email === 'alice.customer@gmail.com'),
    false
  );

  const statsRes = await api('/admin/stats', 'GET', null, adminToken);
  assert.equal(statsRes.status, 200);
  assert.equal(statsRes.data.totalCustomers, 0);
  assert.equal(statsRes.data.pendingRepairs, 0);
});

test('5. Admin Self-Assignment Deduplication, Manual Status Update, Invoice Signing & Technician Deletion', async () => {
  emailService.setTestTransport(createCaptureTransport());

  const adminLogin = await api('/auth/login', 'POST', {
    email: 'cskelectronicservices@gmail.com',
    password: process.env.DEFAULT_ADMIN_PASSWORD || 'csk123'
  });
  const adminToken = adminLogin.data.token;
  const adminId = adminLogin.data.user.id;

  // Create customer & technician via Admin API
  const custCreate = await api(
    '/admin/users',
    'POST',
    {
      role: 'customer',
      name: 'Bob Customer',
      email: 'bob.customer@gmail.com',
      phone: '9123456789',
      address: 'Kothapet, Hyderabad',
      password: 'password123'
    },
    adminToken
  );
  assert.equal(custCreate.status, 201);

  const techCreate = await api(
    '/admin/users',
    'POST',
    {
      role: 'technician',
      name: 'Temp Tech',
      email: 'temptech@gmail.com',
      phone: '9988776655',
      specialization: 'OLED Panels',
      password: 'password123'
    },
    adminToken
  );
  assert.equal(techCreate.status, 201);
  const tempTechId = techCreate.data.user.id;

  const bobLogin = await api('/auth/login', 'POST', {
    email: 'bob.customer@gmail.com',
    password: 'password123'
  });
  const bobToken = bobLogin.data.token;

  // Bob submits two requests
  const req1 = await api(
    '/customer/request',
    'POST',
    { tvBrand: 'Sony', tvModel: 'Bravia X90', problemDesc: 'Backlight issue' },
    bobToken
  );
  const req2 = await api(
    '/customer/request',
    'POST',
    { tvBrand: 'TCL', tvModel: 'C835', problemDesc: 'Power board failure' },
    bobToken
  );
  const req1Id = req1.data.request.id;
  const req2Id = req2.data.request.id;

  // Assign req1 to Admin themselves -> Admin email must receive only ONE email (deduplicated!)
  sentEmails.length = 0;
  const selfAssign = await api('/admin/assign', 'POST', { requestId: req1Id, technicianId: adminId }, adminToken);
  assert.equal(selfAssign.status, 200);
  await waitForEmails((list) => list.length >= 2);
  const adminMailsForSelfAssign = sentEmails.filter((m) => m.to === 'cskelectronicservices@gmail.com');
  assert.equal(adminMailsForSelfAssign.length, 1);

  // Admin manual status update notifies Customer + Admin
  sentEmails.length = 0;
  const statusUpdate = await api(
    `/admin/requests/${req1Id}/status`,
    'PATCH',
    { status: 'Inspection Completed', note: 'Panel check finished' },
    adminToken
  );
  assert.equal(statusUpdate.status, 200);
  await waitForEmails((list) => list.length >= 2);
  assert.ok(sentEmails.some((m) => m.to === 'bob.customer@gmail.com'));
  assert.ok(sentEmails.some((m) => m.to === 'cskelectronicservices@gmail.com'));

  // Complete req1 & sign invoice
  const invRes = await api(
    '/technician/complete',
    'POST',
    {
      requestId: req1Id,
      finalInspectionCharge: 500,
      finalSparePartsCost: 1000,
      finalLabourCharges: 500,
      finalAdditionalCharges: 0,
      technicianNotes: 'Replaced LED strips'
    },
    adminToken
  );
  assert.equal(invRes.status, 200);
  const invoiceId = invRes.data.invoice.id;

  sentEmails.length = 0;
  const signRes = await api(
    `/invoice/${invoiceId}/sign`,
    'POST',
    {
      signature:
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    },
    bobToken
  );
  assert.equal(signRes.status, 200);
  await waitForEmails((list) => list.length >= 2);
  const bobSignedMail = sentEmails.find((m) => m.to === 'bob.customer@gmail.com');
  assert.equal(bobSignedMail.attachments[0].filename, `${invoiceId}_Signed.pdf`);

  // Assign req2 to Temp Tech, then delete Temp Tech -> req2 reverts to New and unassigned
  await api('/admin/assign', 'POST', { requestId: req2Id, technicianId: tempTechId }, adminToken);
  const delTechRes = await api(`/admin/users/${tempTechId}`, 'DELETE', null, adminToken);
  assert.equal(delTechRes.status, 200);
  assert.equal(delTechRes.data.cleanedRecords.reassignedRequests, 1);

  const req2Detail = await api(`/requests/${req2Id}`, 'GET', null, adminToken);
  assert.equal(req2Detail.status, 200);
  assert.equal(req2Detail.data.status, 'New');
  assert.equal(req2Detail.data.assignedTechId, null);
});
