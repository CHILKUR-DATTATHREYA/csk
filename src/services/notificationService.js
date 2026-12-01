'use strict';

const emailService = require('./emailService');
const { getAppUrl } = require('../config/env');
const { fmtDate } = require('../utils/date');

// Short-window in-memory deduplication map to prevent accidental duplicate dispatches
const recentDispatchKeys = new Map();
const DEDUP_WINDOW_MS = 10000;

function shouldSkipDuplicate(dedupKey) {
  if (!dedupKey) return false;
  const now = Date.now();
  for (const [key, ts] of recentDispatchKeys.entries()) {
    if (now - ts > DEDUP_WINDOW_MS) {
      recentDispatchKeys.delete(key);
    }
  }
  if (recentDispatchKeys.has(dedupKey)) {
    return true;
  }
  recentDispatchKeys.set(dedupKey, now);
  return false;
}

function getAdminEmails(data) {
  const emails = new Set();
  const cfg = emailService.getEffectiveEmailConfig();
  if (emailService.isValidEmail(cfg.defaultAdminEmail)) {
    emails.add(cfg.defaultAdminEmail.trim().toLowerCase());
  }
  (data.users || [])
    .filter((u) => u.role === 'admin' && emailService.isValidEmail(u.email))
    .forEach((u) => emails.add(u.email.trim().toLowerCase()));
  return Array.from(emails);
}

/**
 * Dispatches emails to multiple role recipients with per-event recipient
 * deduplication (same email address never receives two emails for one event).
 */
async function dispatchRoleEmails(eventType, requestId, messages) {
  const seenEmails = new Set();
  const tasks = [];

  for (const msg of messages) {
    if (!msg || !emailService.isValidEmail(msg.to)) continue;
    const normalized = msg.to.trim().toLowerCase();
    if (seenEmails.has(normalized)) continue;

    const dedupKey = `${eventType}:${requestId || 'none'}:${normalized}:${msg.dedupTag || ''}`;
    if (shouldSkipDuplicate(dedupKey)) continue;

    seenEmails.add(normalized);
    tasks.push(
      emailService
        .sendMail({
          to: normalized,
          subject: msg.subject,
          html: msg.html,
          attachments: msg.attachments,
          eventType,
          recipientRole: msg.role || 'user',
          requestId
        })
        .catch((err) => {
          console.error(`[NOTIFY ERROR] ${eventType} -> ${normalized}:`, err.message);
        })
    );
  }

  return Promise.allSettled(tasks);
}

function formatStatusBadge(status) {
  if (['Repair Completed', 'Invoice Generated', 'Approved', 'Closed'].includes(status)) {
    return `<span class="badge badge-success">${status}</span>`;
  }
  if (['New', 'Waiting Customer Approval'].includes(status)) {
    return `<span class="badge badge-warning">${status}</span>`;
  }
  return `<span class="badge badge-primary">${status}</span>`;
}

async function notifyWelcomeCustomer(user) {
  const regDate = fmtDate(new Date());
  const html = emailService.buildEmailTemplate({
    title: 'Welcome to CSK Electronics!',
    bodyHtml: `
      <p>Dear <strong>${user.name}</strong>,</p>
      <p>Your customer account has been created successfully. You can now submit TV repair complaints, approve estimates, and track repair progress in real time.</p>
      <div class="notice-box">
        <h4>Important Notice: Independent Multi-Brand Service Center</h4>
        <p>CSK Electronics is an independent repair center specializing in all major TV brands (Samsung, Sony, LG, Panasonic, TCL, Mi, Hisense, Philips, OnePlus).</p>
      </div>
      <p class="section-title">Account Summary</p>
      <table class="details-table">
        <tr><td class="label">Full Name</td><td class="value"><strong>${user.name}</strong></td></tr>
        <tr><td class="label">Email Address</td><td class="value">${user.email}</td></tr>
        <tr><td class="label">Phone Number</td><td class="value">${user.phone || 'N/A'}</td></tr>
        <tr><td class="label">Address</td><td class="value">${user.address || 'N/A'}</td></tr>
        <tr><td class="label">Registered On</td><td class="value">${regDate}</td></tr>
      </table>
      <div style="text-align: center; margin: 24px 0;">
        <a href="${getAppUrl()}" class="btn">Open Customer Dashboard</a>
      </div>
    `
  });

  await dispatchRoleEmails('USER_WELCOME', null, [
    {
      role: 'customer',
      to: user.email,
      subject: 'CSK Electronics - Welcome & Registration Successful',
      html
    }
  ]);
}

async function notifyAccountCreatedByAdmin(user, rawPassword) {
  const roleLabel = user.role.charAt(0).toUpperCase() + user.role.slice(1);
  const html = emailService.buildEmailTemplate({
    title: `Your CSK Electronics ${roleLabel} Account is Ready`,
    bodyHtml: `
      <p>Dear <strong>${user.name}</strong>,</p>
      <p>An administrator has created your <strong>CSK Electronics</strong> account as a <strong>${roleLabel}</strong>.</p>
      <table class="details-table">
        <tr><td class="label">Role</td><td class="value"><strong>${roleLabel}</strong></td></tr>
        <tr><td class="label">Email Address</td><td class="value">${user.email}</td></tr>
        <tr><td class="label">Temporary Password</td><td class="value"><code>${rawPassword}</code></td></tr>
        <tr><td class="label">Phone Number</td><td class="value">${user.phone || 'N/A'}</td></tr>
        ${
          user.role === 'technician'
            ? `<tr><td class="label">Specialization</td><td class="value">${user.specialization || 'General TV Repair'}</td></tr>`
            : `<tr><td class="label">Address</td><td class="value">${user.address || 'N/A'}</td></tr>`
        }
      </table>
      <div style="text-align: center; margin: 24px 0;">
        <a href="${getAppUrl()}" class="btn">Sign In to Dashboard</a>
      </div>
    `
  });

  await dispatchRoleEmails('ADMIN_USER_CREATED', null, [
    {
      role: user.role,
      to: user.email,
      subject: `CSK Electronics - Your ${roleLabel} Account is Ready`,
      html
    }
  ]);
}

async function notifyComplaintRegistered({ data, request, customer }) {
  const submissionDate = fmtDate(request.createdAt);
  const adminEmails = getAdminEmails(data);

  const customerHtml = emailService.buildEmailTemplate({
    title: 'Repair Request Registered Successfully',
    bodyHtml: `
      <p>Dear <strong>${customer.name || 'Valued Customer'}</strong>,</p>
      <p>Your TV repair complaint has been registered with CSK Electronics. Our admin team will assign a technician shortly.</p>
      <p class="section-title">Complaint Details</p>
      <table class="details-table">
        <tr><td class="label">Complaint ID</td><td class="value"><strong>${request.id}</strong></td></tr>
        <tr><td class="label">TV Brand &amp; Model</td><td class="value">${request.tvBrand} — ${request.tvModel}</td></tr>
        <tr><td class="label">Description</td><td class="value">${request.problemDesc}</td></tr>
        <tr><td class="label">Submission Date</td><td class="value">${submissionDate}</td></tr>
        <tr><td class="label">Current Status</td><td class="value">${formatStatusBadge(request.status)}</td></tr>
      </table>
      <div style="text-align:center; margin:24px 0;">
        <a href="${getAppUrl()}" class="btn">Track My Request</a>
      </div>
    `
  });

  const adminHtml = emailService.buildEmailTemplate({
    title: `New Complaint Registered: ${request.id}`,
    bodyHtml: `
      <p>A new TV repair complaint has been submitted and requires technician assignment.</p>
      <p class="section-title">Complaint Details</p>
      <table class="details-table">
        <tr><td class="label">Complaint ID</td><td class="value"><strong>${request.id}</strong></td></tr>
        <tr><td class="label">TV Brand &amp; Model</td><td class="value">${request.tvBrand} — ${request.tvModel}</td></tr>
        <tr><td class="label">Description</td><td class="value">${request.problemDesc}</td></tr>
        <tr><td class="label">Submission Date</td><td class="value">${submissionDate}</td></tr>
        <tr><td class="label">Current Status</td><td class="value">${formatStatusBadge(request.status)}</td></tr>
      </table>
      <p class="section-title">Customer Details</p>
      <table class="details-table">
        <tr><td class="label">Name</td><td class="value">${customer.name || 'N/A'}</td></tr>
        <tr><td class="label">Email</td><td class="value">${customer.email || 'N/A'}</td></tr>
        <tr><td class="label">Phone</td><td class="value">${customer.phone || 'N/A'}</td></tr>
        <tr><td class="label">Address</td><td class="value">${customer.address || 'N/A'}</td></tr>
      </table>
      <div style="text-align:center; margin:24px 0;">
        <a href="${getAppUrl()}" class="btn">Assign Technician</a>
      </div>
    `
  });

  const messages = [
    {
      role: 'customer',
      to: customer.email,
      subject: `CSK Electronics - Complaint Confirmation (${request.id})`,
      html: customerHtml
    },
    ...adminEmails.map((email) => ({
      role: 'admin',
      to: email,
      subject: `CSK Electronics - New Complaint ${request.id} (${request.tvBrand} ${request.tvModel})`,
      html: adminHtml
    }))
  ];

  await dispatchRoleEmails('COMPLAINT_CREATED', request.id, messages);
}

async function notifyTechnicianAssigned({
  data,
  request,
  customer,
  technician,
  previousTechnician,
  isReassign
}) {
  const assignedAt = fmtDate(new Date());
  const submittedAt = fmtDate(request.createdAt);
  const adminEmails = getAdminEmails(data);

  const customerHtml = emailService.buildEmailTemplate({
    title: isReassign ? 'Technician Reassigned to Your Request' : 'Technician Assigned to Your Request',
    bodyHtml: `
      <p>Dear <strong>${customer.name || 'Valued Customer'}</strong>,</p>
      <p>Technician <strong>${technician.name}</strong> has been assigned to your TV repair request and will contact you shortly.</p>
      <table class="details-table">
        <tr><td class="label">Complaint ID</td><td class="value"><strong>${request.id}</strong></td></tr>
        <tr><td class="label">TV Brand &amp; Model</td><td class="value">${request.tvBrand} — ${request.tvModel}</td></tr>
        <tr><td class="label">Description</td><td class="value">${request.problemDesc}</td></tr>
        <tr><td class="label">Submission Date</td><td class="value">${submittedAt}</td></tr>
        <tr><td class="label">Assigned Technician</td><td class="value"><strong>${technician.name}</strong> (${technician.phone || 'N/A'})</td></tr>
        <tr><td class="label">Current Status</td><td class="value">${formatStatusBadge(request.status)}</td></tr>
      </table>
    `
  });

  const techHtml = emailService.buildEmailTemplate({
    title: isReassign ? `Job Reassigned to You: ${request.id}` : `New Repair Job Assigned: ${request.id}`,
    bodyHtml: `
      <p>Hello <strong>${technician.name}</strong>,</p>
      <p>You have been assigned to service request <strong>${request.id}</strong>. Please review the details and contact the customer.</p>
      <p class="section-title">Complaint &amp; Assignment Details</p>
      <table class="details-table">
        <tr><td class="label">Complaint ID</td><td class="value"><strong>${request.id}</strong></td></tr>
        <tr><td class="label">TV Brand &amp; Model</td><td class="value">${request.tvBrand} — ${request.tvModel}</td></tr>
        <tr><td class="label">Description</td><td class="value">${request.problemDesc}</td></tr>
        <tr><td class="label">Submission Date</td><td class="value">${submittedAt}</td></tr>
        <tr><td class="label">Assigned On</td><td class="value">${assignedAt}</td></tr>
        <tr><td class="label">Current Status</td><td class="value">${formatStatusBadge(request.status)}</td></tr>
      </table>
      <p class="section-title">Customer Information</p>
      <table class="details-table">
        <tr><td class="label">Customer Name</td><td class="value"><strong>${customer.name || 'N/A'}</strong></td></tr>
        <tr><td class="label">Phone</td><td class="value">${customer.phone || 'N/A'}</td></tr>
        <tr><td class="label">Email</td><td class="value">${customer.email || 'N/A'}</td></tr>
        <tr><td class="label">Address</td><td class="value">${customer.address || 'N/A'}</td></tr>
      </table>
    `
  });

  const adminHtml = emailService.buildEmailTemplate({
    title: `Technician ${isReassign ? 'Reassigned' : 'Assigned'}: ${request.id}`,
    bodyHtml: `
      <p>Complaint <strong>${request.id}</strong> has been ${isReassign ? 'reassigned' : 'assigned'} to <strong>${technician.name}</strong>.</p>
      <table class="details-table">
        <tr><td class="label">Complaint ID</td><td class="value"><strong>${request.id}</strong></td></tr>
        <tr><td class="label">Customer</td><td class="value">${customer.name || 'N/A'}</td></tr>
        <tr><td class="label">Technician</td><td class="value">${technician.name} (${technician.email})</td></tr>
        <tr><td class="label">Status</td><td class="value">${formatStatusBadge(request.status)}</td></tr>
        <tr><td class="label">Updated On</td><td class="value">${assignedAt}</td></tr>
      </table>
    `
  });

  const messages = [
    {
      role: 'customer',
      to: customer.email,
      subject: `CSK Electronics - Technician Assigned (${request.id})`,
      html: customerHtml,
      dedupTag: technician.id
    },
    {
      role: 'technician',
      to: technician.email,
      subject: `CSK Electronics - Job Assigned to You (${request.id})`,
      html: techHtml,
      dedupTag: technician.id
    },
    ...adminEmails.map((email) => ({
      role: 'admin',
      to: email,
      subject: `CSK Electronics - Assignment Update (${request.id} -> ${technician.name})`,
      html: adminHtml,
      dedupTag: technician.id
    }))
  ];

  if (previousTechnician && previousTechnician.id !== technician.id && previousTechnician.email) {
    messages.push({
      role: 'technician',
      to: previousTechnician.email,
      subject: `CSK Electronics - Job Reassigned (${request.id})`,
      dedupTag: `prev-${previousTechnician.id}`,
      html: emailService.buildEmailTemplate({
        title: `Assignment Changed: ${request.id}`,
        bodyHtml: `
          <p>Hello <strong>${previousTechnician.name}</strong>,</p>
          <p>Service request <strong>${request.id}</strong> (${request.tvBrand} ${request.tvModel}) has been reassigned to <strong>${technician.name}</strong> by Admin.</p>
        `
      })
    });
  }

  await dispatchRoleEmails('TECHNICIAN_ASSIGNED', request.id, messages);
}

async function notifyEstimateSubmitted({ data, request, estimate, customer, technician }) {
  const adminEmails = getAdminEmails(data);
  const submittedAt = fmtDate(request.createdAt);

  const breakdownRows = `
    <tr><td class="label">Complaint ID</td><td class="value"><strong>${request.id}</strong></td></tr>
    <tr><td class="label">TV Brand &amp; Model</td><td class="value">${request.tvBrand} — ${request.tvModel}</td></tr>
    <tr><td class="label">Description</td><td class="value">${request.problemDesc}</td></tr>
    <tr><td class="label">Submission Date</td><td class="value">${submittedAt}</td></tr>
    <tr><td class="label">Current Status</td><td class="value">${formatStatusBadge(request.status)}</td></tr>
    <tr><td class="label">Inspection Charge</td><td class="value">Rs. ${estimate.inspectionCharge.toFixed(2)}</td></tr>
    <tr><td class="label">Spare Parts</td><td class="value">Rs. ${estimate.sparePartsCost.toFixed(2)}</td></tr>
    <tr><td class="label">Labour Charges</td><td class="value">Rs. ${estimate.labourCharges.toFixed(2)}</td></tr>
    <tr><td class="label">Additional Charges</td><td class="value">Rs. ${estimate.additionalCharges.toFixed(2)}</td></tr>
    <tr><td class="label">Total Estimate</td><td class="value"><strong>Rs. ${estimate.totalEstimate.toFixed(2)}</strong></td></tr>
    <tr><td class="label">Technician Notes</td><td class="value">${estimate.notes || 'N/A'}</td></tr>
  `;

  await dispatchRoleEmails('ESTIMATE_SUBMITTED', request.id, [
    {
      role: 'customer',
      to: customer.email,
      subject: `CSK Electronics - Repair Estimate Ready (${request.id})`,
      html: emailService.buildEmailTemplate({
        title: 'Repair Estimate Uploaded for Your Approval',
        bodyHtml: `
          <p>Dear <strong>${customer.name || 'Valued Customer'}</strong>,</p>
          <p>Technician <strong>${technician.name}</strong> has inspected your TV and submitted the estimate below. Please log in to approve or reject it.</p>
          <table class="details-table">${breakdownRows}</table>
          <div style="text-align:center; margin:24px 0;">
            <a href="${getAppUrl()}" class="btn">Review &amp; Approve Estimate</a>
          </div>
        `
      })
    },
    {
      role: 'technician',
      to: technician.email,
      subject: `CSK Electronics - Estimate Submitted (${request.id})`,
      html: emailService.buildEmailTemplate({
        title: `Estimate Sent to Customer: ${request.id}`,
        bodyHtml: `
          <p>Hello <strong>${technician.name}</strong>,</p>
          <p>Your repair estimate for <strong>${request.id}</strong> has been sent to the customer for approval.</p>
          <table class="details-table">${breakdownRows}</table>
        `
      })
    },
    ...adminEmails.map((email) => ({
      role: 'admin',
      to: email,
      subject: `CSK Electronics - Status Update: ${request.id} (Waiting Customer Approval)`,
      html: emailService.buildEmailTemplate({
        title: `Estimate Submitted for ${request.id}`,
        bodyHtml: `
          <p>Technician <strong>${technician.name}</strong> submitted an estimate of <strong>Rs. ${estimate.totalEstimate.toFixed(2)}</strong> for ${request.id}.</p>
          <table class="details-table">${breakdownRows}</table>
        `
      })
    }))
  ]);
}

async function notifyEstimateResponded({ data, request, estimate, customer, technician, approved }) {
  const adminEmails = getAdminEmails(data);
  const submittedAt = fmtDate(request.createdAt);
  const actionLabel = approved ? 'Approved' : 'Rejected';

  const summaryTable = `
    <table class="details-table">
      <tr><td class="label">Complaint ID</td><td class="value"><strong>${request.id}</strong></td></tr>
      <tr><td class="label">TV Brand &amp; Model</td><td class="value">${request.tvBrand} — ${request.tvModel}</td></tr>
      <tr><td class="label">Description</td><td class="value">${request.problemDesc}</td></tr>
      <tr><td class="label">Submission Date</td><td class="value">${submittedAt}</td></tr>
      <tr><td class="label">Customer Decision</td><td class="value"><strong>${actionLabel}</strong></td></tr>
      <tr><td class="label">Estimate Total</td><td class="value">Rs. ${estimate.totalEstimate.toFixed(2)}</td></tr>
      <tr><td class="label">Current Status</td><td class="value">${formatStatusBadge(request.status)}</td></tr>
    </table>
  `;

  const messages = [
    {
      role: 'customer',
      to: customer.email,
      subject: `CSK Electronics - Estimate ${actionLabel} (${request.id})`,
      dedupTag: actionLabel,
      html: emailService.buildEmailTemplate({
        title: `Estimate ${actionLabel} — ${request.id}`,
        bodyHtml: `
          <p>Dear <strong>${customer.name || 'Valued Customer'}</strong>,</p>
          <p>${
            approved
              ? 'Thank you for approving the repair estimate. Your repair is now in progress.'
              : 'You have rejected the repair estimate and this service request has been closed.'
          }</p>
          ${summaryTable}
        `
      })
    },
    ...adminEmails.map((email) => ({
      role: 'admin',
      to: email,
      subject: `CSK Electronics - Estimate ${actionLabel} by Customer (${request.id})`,
      dedupTag: actionLabel,
      html: emailService.buildEmailTemplate({
        title: `Customer ${actionLabel} Estimate: ${request.id}`,
        bodyHtml: `
          <p>Customer <strong>${customer.name || 'N/A'}</strong> ${actionLabel.toLowerCase()} the estimate for <strong>${request.id}</strong>.</p>
          ${summaryTable}
        `
      })
    }))
  ];

  if (technician && technician.email) {
    messages.push({
      role: 'technician',
      to: technician.email,
      subject: `CSK Electronics - Estimate ${actionLabel} for Your Job (${request.id})`,
      dedupTag: actionLabel,
      html: emailService.buildEmailTemplate({
        title: `Customer ${actionLabel} Estimate: ${request.id}`,
        bodyHtml: `
          <p>Hello <strong>${technician.name}</strong>,</p>
          <p>${
            approved
              ? 'The customer approved your estimate. Please proceed with the repair and mark it complete once finished.'
              : 'The customer rejected the estimate. The repair request has been closed.'
          }</p>
          ${summaryTable}
        `
      })
    });
  }

  await dispatchRoleEmails('ESTIMATE_RESPONDED', request.id, messages);
}

async function notifyRepairCompleted({ data, request, invoice, customer, technician }) {
  const adminEmails = getAdminEmails(data);
  const completedAt = fmtDate(invoice.createdAt);
  const submittedAt = fmtDate(request.createdAt);
  const pdfBuffer = await emailService.generateInvoicePDF(request, invoice, customer, technician);

  const invoiceSummaryTable = `
    <table class="details-table">
      <tr><td class="label">Invoice Number</td><td class="value"><strong>${invoice.id}</strong></td></tr>
      <tr><td class="label">Complaint ID</td><td class="value"><strong>${request.id}</strong></td></tr>
      <tr><td class="label">TV Brand &amp; Model</td><td class="value">${request.tvBrand} — ${request.tvModel}</td></tr>
      <tr><td class="label">Description</td><td class="value">${request.problemDesc}</td></tr>
      <tr><td class="label">Submission Date</td><td class="value">${submittedAt}</td></tr>
      <tr><td class="label">Completed On</td><td class="value">${completedAt}</td></tr>
      <tr><td class="label">Current Status</td><td class="value">${formatStatusBadge(request.status)}</td></tr>
      <tr><td class="label">Technician</td><td class="value">${technician ? technician.name : 'CSK Admin'}</td></tr>
      <tr><td class="label">Final Total</td><td class="value"><span class="amount-highlight">Rs. ${invoice.totalAmount.toFixed(2)}</span></td></tr>
      <tr><td class="label">Repair Notes</td><td class="value">${invoice.notes}</td></tr>
    </table>
  `;

  const attachments = [
    {
      filename: `${invoice.id}.pdf`,
      content: pdfBuffer,
      contentType: 'application/pdf'
    }
  ];

  const messages = [
    {
      role: 'customer',
      to: customer.email,
      subject: `CSK Electronics - Repair Completed & Invoice ${invoice.id} (${request.id})`,
      attachments,
      html: emailService.buildEmailTemplate({
        title: 'TV Repair Completed — Invoice Ready',
        bodyHtml: `
          <p>Dear <strong>${customer.name || 'Valued Customer'}</strong>,</p>
          <p>Your TV repair has been completed and your invoice PDF is attached. Please sign in to digitally sign and close your service request.</p>
          ${invoiceSummaryTable}
          <div style="text-align:center; margin:24px 0;">
            <a href="${getAppUrl()}" class="btn">Sign &amp; Download Invoice</a>
          </div>
        `
      })
    },
    ...adminEmails.map((email) => ({
      role: 'admin',
      to: email,
      subject: `CSK Electronics - Repair Completed: ${request.id} (Invoice ${invoice.id})`,
      html: emailService.buildEmailTemplate({
        title: `Repair Completed & Invoice Generated: ${request.id}`,
        bodyHtml: `
          <p>Technician <strong>${technician ? technician.name : 'Admin'}</strong> has completed the repair for <strong>${request.id}</strong>.</p>
          ${invoiceSummaryTable}
        `
      })
    }))
  ];

  if (technician && technician.email) {
    messages.push({
      role: 'technician',
      to: technician.email,
      subject: `CSK Electronics - Job Completed Confirmation (${request.id})`,
      html: emailService.buildEmailTemplate({
        title: `Job Marked Completed: ${request.id}`,
        bodyHtml: `
          <p>Hello <strong>${technician.name}</strong>,</p>
          <p>Your completion report and invoice <strong>${invoice.id}</strong> for request <strong>${request.id}</strong> have been recorded and sent to the customer.</p>
          ${invoiceSummaryTable}
        `
      })
    });
  }

  await dispatchRoleEmails('REPAIR_COMPLETED', request.id, messages);
}

async function notifyRequestClosed({ data, request, customer, technician, closedBy }) {
  const adminEmails = getAdminEmails(data);
  const closedAt = fmtDate(request.updatedAt);
  const submittedAt = fmtDate(request.createdAt);

  const tableHtml = `
    <table class="details-table">
      <tr><td class="label">Complaint ID</td><td class="value"><strong>${request.id}</strong></td></tr>
      <tr><td class="label">TV Brand &amp; Model</td><td class="value">${request.tvBrand} — ${request.tvModel}</td></tr>
      <tr><td class="label">Description</td><td class="value">${request.problemDesc}</td></tr>
      <tr><td class="label">Submission Date</td><td class="value">${submittedAt}</td></tr>
      <tr><td class="label">Resolved / Closed On</td><td class="value">${closedAt}</td></tr>
      <tr><td class="label">Closed By</td><td class="value">${closedBy}</td></tr>
      <tr><td class="label">Current Status</td><td class="value">${formatStatusBadge('Closed')}</td></tr>
    </table>
  `;

  const messages = [
    {
      role: 'customer',
      to: customer.email,
      subject: `CSK Electronics - Request Resolved & Closed (${request.id})`,
      html: emailService.buildEmailTemplate({
        title: `Service Request Closed: ${request.id}`,
        bodyHtml: `
          <p>Dear <strong>${customer.name || 'Valued Customer'}</strong>,</p>
          <p>Your TV service request <strong>${request.id}</strong> has been marked as resolved and closed. Thank you for choosing CSK Electronics!</p>
          ${tableHtml}
        `
      })
    },
    ...adminEmails.map((email) => ({
      role: 'admin',
      to: email,
      subject: `CSK Electronics - Request Resolved & Closed (${request.id})`,
      html: emailService.buildEmailTemplate({
        title: `Request Closed: ${request.id}`,
        bodyHtml: `
          <p>Service request <strong>${request.id}</strong> has been closed by <strong>${closedBy}</strong>.</p>
          ${tableHtml}
        `
      })
    }))
  ];

  if (technician && technician.email) {
    messages.push({
      role: 'technician',
      to: technician.email,
      subject: `CSK Electronics - Assigned Job Closed (${request.id})`,
      html: emailService.buildEmailTemplate({
        title: `Assigned Job Closed: ${request.id}`,
        bodyHtml: `
          <p>Hello <strong>${technician.name}</strong>,</p>
          <p>Service request <strong>${request.id}</strong> assigned to you has been closed.</p>
          ${tableHtml}
        `
      })
    });
  }

  await dispatchRoleEmails('REQUEST_CLOSED', request.id, messages);
}

async function notifyInvoiceSigned({ data, request, invoice, customer, technician }) {
  const adminEmails = getAdminEmails(data);
  const pdfBuffer = await emailService.generateInvoicePDF(request, invoice, customer, technician);

  const tableHtml = `
    <table class="details-table">
      <tr><td class="label">Invoice Number</td><td class="value"><strong>${invoice.id}</strong></td></tr>
      <tr><td class="label">Complaint ID</td><td class="value">${invoice.requestId}</td></tr>
      <tr><td class="label">TV Details</td><td class="value">${request.tvBrand || 'N/A'} — ${request.tvModel || 'N/A'}</td></tr>
      <tr><td class="label">Total Billed</td><td class="value"><strong>Rs. ${(invoice.totalAmount || 0).toFixed(2)}</strong></td></tr>
      <tr><td class="label">Signed At</td><td class="value">${fmtDate(invoice.signedAt)}</td></tr>
    </table>
  `;

  const messages = [
    {
      role: 'customer',
      to: customer.email,
      subject: `CSK Electronics - Digitally Signed Invoice ${invoice.id}`,
      attachments: [
        {
          filename: `${invoice.id}_Signed.pdf`,
          content: pdfBuffer,
          contentType: 'application/pdf'
        }
      ],
      html: emailService.buildEmailTemplate({
        title: 'Digitally Signed Invoice Attached',
        bodyHtml: `
          <p>Dear <strong>${customer.name || 'Valued Customer'}</strong>,</p>
          <p>Thank you for digitally signing your invoice. A signed copy of your Tax Invoice PDF is attached.</p>
          ${tableHtml}
        `
      })
    },
    ...adminEmails.map((email) => ({
      role: 'admin',
      to: email,
      subject: `CSK Electronics - Invoice ${invoice.id} Signed by Customer`,
      html: emailService.buildEmailTemplate({
        title: `Invoice Digitally Signed: ${invoice.id}`,
        bodyHtml: `
          <p>Customer <strong>${customer.name || 'N/A'}</strong> has digitally signed invoice <strong>${invoice.id}</strong>.</p>
          ${tableHtml}
        `
      })
    }))
  ];

  if (technician && technician.email) {
    messages.push({
      role: 'technician',
      to: technician.email,
      subject: `CSK Electronics - Customer Signed Invoice ${invoice.id}`,
      html: emailService.buildEmailTemplate({
        title: `Customer Signed Invoice: ${invoice.id}`,
        bodyHtml: `
          <p>Hello <strong>${technician.name}</strong>,</p>
          <p>Customer <strong>${customer.name || 'N/A'}</strong> has signed off on invoice <strong>${invoice.id}</strong> for request <strong>${invoice.requestId}</strong>.</p>
          ${tableHtml}
        `
      })
    });
  }

  await dispatchRoleEmails('INVOICE_SIGNED', invoice.requestId, messages);
}

async function notifyStatusUpdatedByAdmin({
  data,
  request,
  customer,
  technician,
  oldStatus,
  newStatus,
  note
}) {
  const adminEmails = getAdminEmails(data);
  const tableHtml = `
    <table class="details-table">
      <tr><td class="label">Complaint ID</td><td class="value"><strong>${request.id}</strong></td></tr>
      <tr><td class="label">TV Brand &amp; Model</td><td class="value">${request.tvBrand} — ${request.tvModel}</td></tr>
      <tr><td class="label">Description</td><td class="value">${request.problemDesc}</td></tr>
      <tr><td class="label">Submission Date</td><td class="value">${fmtDate(request.createdAt)}</td></tr>
      <tr><td class="label">Previous Status</td><td class="value">${oldStatus}</td></tr>
      <tr><td class="label">Current Status</td><td class="value">${formatStatusBadge(newStatus)}</td></tr>
      ${note ? `<tr><td class="label">Admin Note</td><td class="value">${note}</td></tr>` : ''}
    </table>
  `;

  const messages = [
    {
      role: 'customer',
      to: customer.email,
      subject: `CSK Electronics - Status Update for ${request.id} (${newStatus})`,
      dedupTag: newStatus,
      html: emailService.buildEmailTemplate({
        title: `Complaint Status Updated: ${request.id}`,
        bodyHtml: `<p>Dear <strong>${customer.name || 'Valued Customer'}</strong>,</p><p>The status of your repair request has been updated.</p>${tableHtml}`
      })
    },
    ...adminEmails.map((email) => ({
      role: 'admin',
      to: email,
      subject: `CSK Electronics - Admin Status Update (${request.id}: ${newStatus})`,
      dedupTag: newStatus,
      html: emailService.buildEmailTemplate({
        title: `Status Updated: ${request.id}`,
        bodyHtml: `<p>Request <strong>${request.id}</strong> status changed from <strong>${oldStatus}</strong> to <strong>${newStatus}</strong>.</p>${tableHtml}`
      })
    }))
  ];

  if (technician && technician.email) {
    messages.push({
      role: 'technician',
      to: technician.email,
      subject: `CSK Electronics - Assigned Job Status Update (${request.id}: ${newStatus})`,
      dedupTag: newStatus,
      html: emailService.buildEmailTemplate({
        title: `Job Status Updated: ${request.id}`,
        bodyHtml: `<p>Hello <strong>${technician.name}</strong>,</p><p>An assigned service request has been updated.</p>${tableHtml}`
      })
    });
  }

  await dispatchRoleEmails('STATUS_UPDATED', request.id, messages);
}

module.exports = {
  notifyWelcomeCustomer,
  notifyAccountCreatedByAdmin,
  notifyComplaintRegistered,
  notifyTechnicianAssigned,
  notifyEstimateSubmitted,
  notifyEstimateResponded,
  notifyRepairCompleted,
  notifyRequestClosed,
  notifyInvoiceSigned,
  notifyStatusUpdatedByAdmin
};
