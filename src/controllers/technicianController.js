'use strict';

const db = require('../db/database');
const notificationService = require('../services/notificationService');
const { broadcast } = require('../utils/sse');

function getRequests(req, res) {
  const data = db.getData();
  const techRequests = data.requests.filter((r) => r.assignedTechId === req.user.id);

  const enriched = techRequests.map((reqItem) => {
    const customer = data.users.find((u) => u.id === reqItem.customerId) || {};
    const estimate = data.estimates.find((e) => e.requestId === reqItem.id) || null;
    const invoice = data.invoices.find((i) => i.requestId === reqItem.id) || null;
    const history = data.updates
      .filter((u) => u.requestId === reqItem.id)
      .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));

    return {
      ...reqItem,
      customerName: customer.name || reqItem.customerName || 'Unknown',
      customerPhone: customer.phone || reqItem.customerPhone || '',
      customerAddress: customer.address || reqItem.customerAddress || '',
      estimate,
      invoice,
      history
    };
  });

  return res.json(enriched);
}

function submitEstimate(req, res) {
  const {
    requestId,
    inspectionCharge,
    sparePartsCost,
    labourCharges,
    additionalCharges,
    notes
  } = req.body;

  if (!requestId) {
    return res.status(400).json({ error: 'Request ID is required' });
  }

  const data = db.getData();
  const request = data.requests.find(
    (r) => r.id === requestId && r.assignedTechId === req.user.id
  );
  if (!request) {
    return res.status(404).json({ error: 'Service request not found or not assigned to you' });
  }

  const inspect = Math.max(0, parseFloat(inspectionCharge) || 0);
  const spares = Math.max(0, parseFloat(sparePartsCost) || 0);
  const labour = Math.max(0, parseFloat(labourCharges) || 0);
  const additional = Math.max(0, parseFloat(additionalCharges) || 0);
  const total = inspect + spares + labour + additional;

  let estimate = data.estimates.find((e) => e.requestId === requestId);
  if (estimate) {
    estimate.inspectionCharge = inspect;
    estimate.sparePartsCost = spares;
    estimate.labourCharges = labour;
    estimate.additionalCharges = additional;
    estimate.totalEstimate = total;
    estimate.notes = notes ? String(notes).trim() : '';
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
      notes: notes ? String(notes).trim() : '',
      status: 'Pending',
      updatedAt: new Date().toISOString()
    };
    data.estimates.push(estimate);
  }

  request.status = 'Waiting Customer Approval';
  request.updatedAt = new Date().toISOString();

  db.addRequestUpdate(
    data,
    requestId,
    'Waiting Customer Approval',
    'Technician completed inspection and uploaded service estimate.',
    req.user.role === 'admin' ? 'Admin' : 'Technician'
  );
  db.saveData(data);

  const customer = data.users.find((u) => u.id === request.customerId) || {};
  const technician = data.users.find((u) => u.id === request.assignedTechId) || req.user;

  notificationService
    .notifyEstimateSubmitted({ data, request, estimate, customer, technician })
    .catch(() => {});

  broadcast(
    'ESTIMATE_UPLOADED',
    `Estimate uploaded for Request ${requestId} by ${req.user.name}. Total: Rs. ${total}`,
    {
      requestId,
      customerId: request.customerId,
      assignedTechId: request.assignedTechId,
      totalEstimate: total
    }
  );

  return res.json({ message: 'Estimate submitted successfully', estimate });
}

function completeRepair(req, res) {
  const {
    requestId,
    finalInspectionCharge,
    finalSparePartsCost,
    finalLabourCharges,
    finalAdditionalCharges,
    technicianNotes
  } = req.body;

  if (!requestId) {
    return res.status(400).json({ error: 'Request ID is required' });
  }

  const data = db.getData();
  const request = data.requests.find(
    (r) => r.id === requestId && r.assignedTechId === req.user.id
  );
  if (!request) {
    return res.status(404).json({ error: 'Service request not found or not assigned to you' });
  }

  const existingInvoice = data.invoices.find((i) => i.requestId === requestId);
  if (existingInvoice) {
    return res.status(400).json({ error: 'Invoice already generated for this request' });
  }

  const inspect = Math.max(0, parseFloat(finalInspectionCharge) || 0);
  const spares = Math.max(0, parseFloat(finalSparePartsCost) || 0);
  const labour = Math.max(0, parseFloat(finalLabourCharges) || 0);
  const additional = Math.max(0, parseFloat(finalAdditionalCharges) || 0);
  const total = inspect + spares + labour + additional;

  request.status = 'Invoice Generated';
  request.updatedAt = new Date().toISOString();

  const maxInvNum = data.invoices.reduce((max, inv) => {
    const match = inv.id && inv.id.match(/^INV-(\d+)$/);
    return match ? Math.max(max, parseInt(match[1], 10)) : max;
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
    notes: technicianNotes ? String(technicianNotes).trim() : 'TV repaired successfully.',
    customerSignature: null,
    signedAt: null,
    createdAt: new Date().toISOString()
  };

  data.invoices.push(newInvoice);

  db.addRequestUpdate(data, requestId, 'Repair Completed', 'Repair completed successfully.', req.user.name);
  db.addRequestUpdate(
    data,
    requestId,
    'Invoice Generated',
    `Invoice ${invoiceNum} generated with total bill of Rs. ${total}.`,
    'System'
  );
  db.saveData(data);

  const customer = data.users.find((u) => u.id === request.customerId) || {};
  const technician = data.users.find((u) => u.id === request.assignedTechId) || req.user;

  notificationService
    .notifyRepairCompleted({ data, request, invoice: newInvoice, customer, technician })
    .catch(() => {});

  broadcast(
    'REPAIR_COMPLETED',
    `Repair completed and Invoice ${invoiceNum} generated for Request ${requestId}.`,
    {
      requestId,
      customerId: request.customerId,
      assignedTechId: request.assignedTechId,
      invoiceId: invoiceNum,
      totalAmount: total
    }
  );

  return res.json({
    message: 'Repair marked completed and invoice generated successfully',
    invoice: newInvoice
  });
}

module.exports = {
  getRequests,
  submitEstimate,
  completeRepair
};
