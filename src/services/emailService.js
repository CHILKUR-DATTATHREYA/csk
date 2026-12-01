'use strict';

const dns = require('dns');
const crypto = require('crypto');
const nodemailer = require('nodemailer');
const PDFDocument = require('pdfkit');
const db = require('../db/database');
const { getSmtpEnvDefaults } = require('../config/env');
const { fmtDate } = require('../utils/date');

let testTransportOverride = null;

/**
 * Allows automated tests to inject an in-memory Nodemailer transport.
 */
function setTestTransport(transport) {
  testTransportOverride = transport || null;
}

/**
 * Resolves effective SMTP config from persisted DB settings and .env defaults.
 */
function getEffectiveEmailConfig() {
  const data = db.getData();
  const saved = data.emailConfig || {};
  const defaults = getSmtpEnvDefaults();

  const smtpHost = saved.smtpHost || defaults.smtpHost;
  const smtpPort = parseInt(saved.smtpPort || defaults.smtpPort, 10) || 587;
  const smtpSecure = smtpPort === 465;
  const smtpUser = saved.smtpUser || defaults.smtpUser;
  const smtpPass = saved.smtpPass || defaults.smtpPass;
  const defaultFrom = saved.defaultFrom || defaults.defaultFrom;
  const defaultAdminEmail = saved.defaultAdminEmail || defaults.defaultAdminEmail;

  return {
    smtpHost,
    smtpPort,
    smtpSecure,
    smtpUser,
    smtpPass,
    defaultFrom,
    defaultAdminEmail
  };
}

function isValidEmail(email) {
  return typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

function logEmailDelivery({
  eventType = 'SYSTEM',
  recipientEmail,
  recipientRole = 'user',
  subject,
  requestId = null,
  status,
  messageId = null,
  error = null
}) {
  try {
    const data = db.getData();
    if (!Array.isArray(data.emailLogs)) data.emailLogs = [];
    data.emailLogs.unshift({
      id: 'mail-' + crypto.randomUUID().slice(0, 8),
      timestamp: new Date().toISOString(),
      eventType,
      recipientEmail: recipientEmail || 'N/A',
      recipientRole,
      subject,
      requestId,
      status,
      messageId,
      error
    });
    if (data.emailLogs.length > 500) {
      data.emailLogs = data.emailLogs.slice(0, 500);
    }
    db.saveData(data);
  } catch (logErr) {
    console.error('[EMAIL LOG ERROR]', logErr.message);
  }
}

async function resolveSmtpHost(host) {
  if (!host || !host.toLowerCase().includes('gmail')) return host;
  try {
    const addresses = await new Promise((resolve) => {
      dns.resolve4(host, (err, addrs) => {
        if (err || !addrs || addrs.length === 0) resolve([]);
        else resolve(addrs);
      });
    });
    if (addresses.length > 0) {
      return addresses[Math.floor(Math.random() * addresses.length)];
    }
  } catch (_) {
    // Fallback to hostname
  }
  return host;
}

function createTransporter(config, resolvedHost) {
  if (testTransportOverride) {
    return nodemailer.createTransport(testTransportOverride);
  }

  const host = resolvedHost || config.smtpHost || 'smtp.gmail.com';
  const port = parseInt(config.smtpPort, 10) || 587;
  const secure = port === 465;

  return nodemailer.createTransport({
    host,
    port,
    secure,
    auth: {
      user: config.smtpUser,
      pass: config.smtpPass
    },
    connectionTimeout: 10000,
    greetingTimeout: 8000,
    socketTimeout: 12000,
    family: 4,
    tls: {
      servername: config.smtpHost || 'smtp.gmail.com',
      rejectUnauthorized: process.env.SMTP_TLS_REJECT_UNAUTHORIZED !== 'false'
    }
  });
}

function formatSmtpError(err) {
  const msg = err && err.message ? err.message : 'Unknown SMTP error';
  if (msg.includes('535') || msg.includes('Username and Password not accepted')) {
    return `SMTP authentication failed: Invalid SMTP username or App Password.`;
  }
  if (msg.includes('534') || msg.includes('Application-specific password required')) {
    return `Gmail requires 2-Step Verification and an App Password.`;
  }
  if (msg.includes('ECONNREFUSED')) {
    return `SMTP connection refused. Confirm host and port (587 STARTTLS or 465 SSL).`;
  }
  if (msg.includes('ETIMEDOUT') || msg.includes('ECONNRESET')) {
    return `SMTP connection timed out. Verify network/outbound port access.`;
  }
  return msg;
}

async function verifySmtpConnection() {
  const config = getEffectiveEmailConfig();
  if (!testTransportOverride && (!config.smtpUser || !config.smtpPass)) {
    throw new Error(
      'SMTP credentials are missing. Configure SMTP_USER and SMTP_PASS in .env or Admin Email Settings.'
    );
  }
  const resolvedHost = await resolveSmtpHost(config.smtpHost);
  const transporter = createTransporter(config, resolvedHost);
  try {
    await transporter.verify();
    return true;
  } catch (err) {
    throw new Error(formatSmtpError(err));
  }
}

function htmlToPlainText(html) {
  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|h[1-6]|li)>/gi, '\n')
    .replace(/<\/td>/gi, ' | ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Sends a real email via Nodemailer and logs delivery status in emailLogs.
 * Throws if SMTP is unconfigured or delivery fails (never mocks OTPs).
 */
async function sendMail({
  to,
  subject,
  html,
  attachments,
  eventType = 'SYSTEM',
  recipientRole = 'user',
  requestId = null
}) {
  if (!isValidEmail(to)) {
    const errMsg = `Invalid recipient email address: "${to}"`;
    logEmailDelivery({
      eventType,
      recipientEmail: to,
      recipientRole,
      subject,
      requestId,
      status: 'failed',
      error: errMsg
    });
    throw new Error(errMsg);
  }

  const config = getEffectiveEmailConfig();
  if (!testTransportOverride && (!config.smtpUser || !config.smtpPass)) {
    const errMsg =
      'Real-time email service is not configured. Please set SMTP_USER and SMTP_PASS in .env or Admin > Email Settings.';
    logEmailDelivery({
      eventType,
      recipientEmail: to,
      recipientRole,
      subject,
      requestId,
      status: 'failed',
      error: errMsg
    });
    throw new Error(errMsg);
  }

  const isGmail = (config.smtpHost || '').toLowerCase().includes('gmail');
  const from = isGmail && config.smtpUser
    ? `CSK Electronics <${config.smtpUser}>`
    : config.defaultFrom || `CSK Electronics <${config.smtpUser}>`;

  try {
    const resolvedHost = testTransportOverride
      ? config.smtpHost
      : await resolveSmtpHost(config.smtpHost);
    const transporter = createTransporter(config, resolvedHost);
    const text = htmlToPlainText(html);

    const info = await transporter.sendMail({
      from,
      replyTo: config.smtpUser || undefined,
      to: to.trim(),
      subject,
      text,
      html,
      attachments
    });

    logEmailDelivery({
      eventType,
      recipientEmail: to.trim(),
      recipientRole,
      subject,
      requestId,
      status: 'sent',
      messageId: info.messageId || null
    });

    console.log(`[EMAIL SENT] (${eventType}) To: ${to} | Subject: ${subject}`);
    return info;
  } catch (err) {
    const formatted = formatSmtpError(err);
    logEmailDelivery({
      eventType,
      recipientEmail: to.trim(),
      recipientRole,
      subject,
      requestId,
      status: 'failed',
      error: formatted
    });
    console.error(`[EMAIL FAILED] (${eventType}) To: ${to} | Error: ${formatted}`);
    throw new Error(formatted);
  }
}

/**
 * Generates an official PDF invoice buffer using PDFKit.
 */
function generateInvoicePDF(request, invoice, customer, technician) {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ margin: 50 });
      const buffers = [];
      doc.on('data', (chunk) => buffers.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(buffers)));

      doc.fontSize(22).fillColor('#1e3a8a').text('CSK ELECTRONICS SERVICES', { align: 'center' });
      doc.fontSize(10).fillColor('#475569').text('Expert TV Repair, Spares & Board Services', { align: 'center' });
      doc.text('7075750640, 7981785948 | cskelectronicservices@gmail.com', { align: 'center' });
      doc.text('Service Center, Kothapet, Nagole, Hyderabad', { align: 'center' });
      doc.moveDown(1.5);

      doc.moveTo(50, doc.y).lineTo(562, doc.y).strokeColor('#cbd5e1').stroke();
      doc.moveDown(1.5);

      doc.fontSize(14).fillColor('#0f172a').text(`TAX INVOICE: ${invoice.id}`, { underline: true });
      doc.fontSize(10).fillColor('#334155');
      doc.text(`Date: ${fmtDate(invoice.createdAt)}`);
      doc.text(`Request ID: ${request.id}`);
      doc.text('Status: Repair Completed & Closed');
      doc.moveDown(1);

      const yPos = doc.y;
      doc.fontSize(12).fillColor('#1e3a8a').text('Customer Information', 50, yPos);
      doc.fontSize(10).fillColor('#334155');
      doc.text(`Name: ${customer.name || 'Unknown'}`);
      doc.text(`Phone: ${customer.phone || 'N/A'}`);
      doc.text(`Address: ${customer.address || 'N/A'}`);

      doc.fontSize(12).fillColor('#1e3a8a').text('Technician Information', 320, yPos);
      doc.fontSize(10).fillColor('#334155');
      doc.text(`Name: ${technician ? technician.name : request.technicianNameSnapshot || 'CSK Admin'}`);
      doc.text(`Phone: ${technician ? technician.phone : '7075750640, 7981785948'}`);
      doc.text(`Email: ${technician ? technician.email : 'cskelectronicservices@gmail.com'}`);
      doc.moveDown(2);

      doc.fontSize(12).fillColor('#1e3a8a').text('Hardware / Repair Information', 50);
      doc.fontSize(10).fillColor('#334155');
      doc.text(`TV Model/Brand: ${request.tvBrand} - ${request.tvModel}`);
      doc.text(`Reported Defect: ${request.problemDesc}`);
      doc.text(`Technical Notes: ${invoice.notes}`);
      doc.moveDown(1.5);

      doc.fontSize(12).fillColor('#1e3a8a').text('Billing Breakdown', 50);
      doc.moveDown(0.5);

      const tableTop = doc.y;
      doc.fontSize(10).fillColor('#0f172a');
      doc.text('Description', 50, tableTop);
      doc.text('Amount (INR)', 450, tableTop, { align: 'right' });

      doc.moveTo(50, doc.y + 2).lineTo(562, doc.y + 2).strokeColor('#cbd5e1').stroke();
      doc.moveDown(0.8);

      const items = [
        { desc: 'Panel / Board Inspection Fee', amt: invoice.inspectionCharge },
        { desc: 'Spare Parts / Semiconductors', amt: invoice.sparePartsCost },
        { desc: 'Labour (Soldering & Fitting)', amt: invoice.labourCharges },
        { desc: 'Additional / Transport Charges', amt: invoice.additionalCharges }
      ];

      items.forEach((item) => {
        const itemY = doc.y;
        doc.fillColor('#475569').text(item.desc, 50, itemY);
        doc.fillColor('#0f172a').text(`Rs. ${(item.amt || 0).toFixed(2)}`, 450, itemY, { align: 'right' });
        doc.moveDown(0.8);
      });

      doc.moveTo(50, doc.y).lineTo(562, doc.y).strokeColor('#cbd5e1').stroke();
      doc.moveDown(0.8);

      const totalY = doc.y;
      doc.fontSize(12).fillColor('#0f172a').text('Grand Total Amount', 50, totalY);
      doc.fontSize(12).fillColor('#10b981').text(`Rs. ${(invoice.totalAmount || 0).toFixed(2)}`, 450, totalY, { align: 'right' });
      doc.moveDown(1.5);

      if (invoice.customerSignature && invoice.customerSignature.startsWith('data:image/png;base64,')) {
        try {
          const base64Data = invoice.customerSignature.replace(/^data:image\/png;base64,/, '');
          const signatureBuffer = Buffer.from(base64Data, 'base64');
          doc.fontSize(10).fillColor('#1e3a8a').text('Digitally Signed By Customer:', 50);
          if (invoice.signedAt) {
            doc.fontSize(8).fillColor('#64748b').text(`Signed at: ${fmtDate(invoice.signedAt)}`, 50);
          }
          doc.image(signatureBuffer, 50, doc.y + 5, { width: 120, height: 40 });
          doc.moveDown(3.5);
        } catch (sigErr) {
          console.error('Error embedding signature in PDF:', sigErr.message);
        }
      } else {
        doc.moveDown(1.5);
      }

      doc
        .fontSize(9)
        .fillColor('#64748b')
        .text('Thank you for choosing CSK Electronics. Replaced components carry a 90-day warranty.', 50, doc.y)
        .text('This is an officially generated electronic invoice.', 50, doc.y + 12);

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

function buildEmailTemplate({ title, bodyHtml }) {
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; background-color: #f4f6f8; color: #333333; margin: 0; padding: 0; }
    .wrapper { width: 100%; background-color: #f4f6f8; padding: 28px 0; }
    .container { max-width: 620px; margin: 0 auto; background-color: #ffffff; border-radius: 12px; box-shadow: 0 4px 12px rgba(0,0,0,0.07); overflow: hidden; border: 1px solid #e2e8f0; }
    .header { background: linear-gradient(135deg, #0f172a 0%, #1e3a8a 100%); padding: 28px 24px; text-align: center; color: #ffffff; }
    .header-logo { font-size: 24px; font-weight: 800; letter-spacing: -0.5px; margin-bottom: 4px; }
    .header-tagline { font-size: 11px; color: #93c5fd; text-transform: uppercase; letter-spacing: 1.5px; }
    .header-subtitle { font-size: 12px; color: #bfdbfe; margin-top: 6px; }
    .body { padding: 32px 28px; line-height: 1.65; color: #334155; }
    .body h2 { font-size: 19px; font-weight: 700; color: #0f172a; margin-top: 0; margin-bottom: 16px; }
    .body p { font-size: 14px; margin-bottom: 14px; color: #475569; }
    .details-table { width: 100%; border-collapse: collapse; margin: 16px 0; background-color: #f8fafc; border-radius: 8px; overflow: hidden; border: 1px solid #e2e8f0; }
    .details-table tr:nth-child(even) { background-color: #f1f5f9; }
    .details-table td { padding: 10px 14px; font-size: 13.5px; border-bottom: 1px solid #e2e8f0; }
    .details-table td.label { font-weight: 600; color: #475569; width: 165px; white-space: nowrap; }
    .details-table td.value { color: #0f172a; }
    .section-title { font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.8px; color: #64748b; margin: 22px 0 8px 0; border-bottom: 1px solid #e2e8f0; padding-bottom: 6px; }
    .footer { background-color: #f8fafc; padding: 24px 28px; text-align: center; font-size: 12px; color: #64748b; border-top: 1px solid #cbd5e1; }
    .footer p { margin: 4px 0; }
    .badge { display: inline-block; padding: 3px 10px; font-size: 11px; font-weight: 700; border-radius: 20px; text-transform: uppercase; letter-spacing: 0.4px; }
    .badge-success { background-color: #dcfce7; color: #166534; }
    .badge-primary { background-color: #dbeafe; color: #1e40af; }
    .badge-warning { background-color: #fef9c3; color: #854d0e; }
    .badge-danger  { background-color: #fee2e2; color: #991b1b; }
    .badge-info    { background-color: #e0f2fe; color: #0369a1; }
    .notice-box { background-color: #fff1f2; border: 1.5px solid #f43f5e; padding: 14px 18px; border-radius: 10px; margin: 18px 0; }
    .notice-box h4 { margin: 0 0 6px 0; font-size: 13px; color: #e11d48; font-weight: 700; text-transform: uppercase; }
    .notice-box p { margin: 0; font-size: 13px; line-height: 1.55; color: #9f1239; font-weight: 500; }
    .btn { display: inline-block; padding: 12px 26px; background: linear-gradient(135deg, #1e3a8a, #2563eb); color: #ffffff !important; text-decoration: none; font-weight: 700; border-radius: 8px; font-size: 14px; }
    .amount-highlight { font-size: 18px; font-weight: 800; color: #10b981; }
  </style>
</head>
<body>
  <div class="wrapper">
    <div class="container">
      <div class="header">
        <div class="header-logo">CSK Electronics</div>
        <div class="header-tagline">Precision TV Service &amp; Diagnostics</div>
        <div class="header-subtitle">7075750640 &nbsp;|&nbsp; 7981785948 &nbsp;|&nbsp; Kothapet, Hyderabad</div>
      </div>
      <div class="body">
        <h2>${title}</h2>
        ${bodyHtml}
      </div>
      <div class="footer">
        <p><strong>CSK Electronics Services</strong> &bull; 7075750640 / 7981785948</p>
        <p>cskelectronicservices@gmail.com &bull; Kothapet, Nagole, Hyderabad</p>
        <p style="margin-top:12px; font-size:11px; color:#94a3b8;">
          This is an automated notification from CSK Electronics Service System.
        </p>
      </div>
    </div>
  </div>
</body>
</html>`;
}

module.exports = {
  sendMail,
  verifySmtpConnection,
  getEffectiveEmailConfig,
  generateInvoicePDF,
  buildEmailTemplate,
  setTestTransport,
  isValidEmail,
  fmtDate
};
