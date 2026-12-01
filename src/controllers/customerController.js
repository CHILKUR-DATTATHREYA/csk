'use strict';

const db = require('../db/database');
const notificationService = require('../services/notificationService');
const { broadcast } = require('../utils/sse');

function createRequest(req, res) {
  const { tvBrand, tvModel, problemDesc } = req.body;
  if (!tvBrand || !tvModel || !problemDesc) {
    return res
      .status(400)
      .json({ error: 'TV Brand, Model, and Problem Description are required' });
  }

  const data = db.getData();
  let maxIdNum = 1000;
  data.requests.forEach((r) => {
    const match = r.id.match(/^REQ-(\d+)$/);
    if (match) {
      const num = parseInt(match[1], 10);
      if (num > maxIdNum) maxIdNum = num;
    }
  });

  const customer = data.users.find((u) => u.id === req.user.id);
  if (!customer) {
    return res.status(401).json({ error: 'User account no longer exists' });
  }

  const requestId = 'REQ-' + (maxIdNum + 1);
  const now = new Date().toISOString();

  const newRequest = {
    id: requestId,
    customerId: req.user.id,
    customerName: customer.name || req.user.name || 'Customer',
    customerPhone: customer.phone || '',
    customerAddress: customer.address || '',
    tvBrand: String(tvBrand).trim(),
    tvModel: String(tvModel).trim(),
    problemDesc: String(problemDesc).trim(),
    status: 'New',
    assignedTechId: null,
    technicianName: null,
    createdAt: now,
    updatedAt: now
  };

  data.requests.push(newRequest);
  db.addRequestUpdate(
    data,
    requestId,
    'New',
    'Service complaint registered successfully. Awaiting Admin to assign technician.',
    'System'
  );
  db.saveData(data);

  notificationService
    .notifyComplaintRegistered({ data, request: newRequest, customer })
    .catch(() => {});

  broadcast('NEW_COMPLAINT', `New complaint ${requestId} registered by ${customer.name}.`, {
    requestId,
    customerId: req.user.id,
    assignedTechId: null,
    status: 'New'
  });

  return res.status(201).json({ message: 'Complaint registered successfully', request: newRequest });
}

function getRequests(req, res) {
  const data = db.getData();
  const customerRequests = data.requests.filter((r) => r.customerId === req.user.id);

  const enriched = customerRequests.map((reqItem) => {
    const technician = data.users.find((u) => u.id === reqItem.assignedTechId) || null;
    const estimate = data.estimates.find((e) => e.requestId === reqItem.id) || null;
    const invoice = data.invoices.find((i) => i.requestId === reqItem.id) || null;
    const history = data.updates
      .filter((u) => u.requestId === reqItem.id)
      .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));

    return {
      ...reqItem,
      technicianName: technician
        ? technician.name
        : reqItem.technicianNameSnapshot || 'Unassigned',
      technicianPhone: technician ? technician.phone : '',
      estimate,
      invoice,
      history
    };
  });

  return res.json(enriched);
}

function respondToEstimate(req, res) {
  const { requestId, approve } = req.body;
  if (!requestId || approve === undefined) {
    return res.status(400).json({ error: 'Request ID and approval response are required' });
  }

  const data = db.getData();
  const request = data.requests.find((r) => r.id === requestId && r.customerId === req.user.id);
  const estimate = data.estimates.find((e) => e.requestId === requestId);

  if (!request) return res.status(404).json({ error: 'Service request not found' });
  if (!estimate) return res.status(404).json({ error: 'Estimate not found' });

  const isApproved = Boolean(approve);
  if (isApproved) {
    estimate.status = 'Approved';
    request.status = 'Approved';
    request.updatedAt = new Date().toISOString();
    db.addRequestUpdate(data, requestId, 'Approved', 'Estimate approved by customer.', 'Customer');

    request.status = 'Repair In Progress';
    db.addRequestUpdate(
      data,
      requestId,
      'Repair In Progress',
      'Repair process started automatically after customer approval.',
      'System'
    );
  } else {
    estimate.status = 'Rejected';
    request.status = 'Closed';
    request.updatedAt = new Date().toISOString();
    db.addRequestUpdate(
      data,
      requestId,
      'Closed',
      'Estimate rejected by customer. Repair request cancelled.',
      'Customer'
    );
  }

  db.saveData(data);

  const customer = data.users.find((u) => u.id === request.customerId) || req.user;
  const technician = data.users.find((u) => u.id === request.assignedTechId) || null;

  notificationService
    .notifyEstimateResponded({
      data,
      request,
      estimate,
      customer,
      technician,
      approved: isApproved
    })
    .catch(() => {});

  broadcast(
    'ESTIMATE_RESPONSE',
    `Customer ${req.user.name} has ${isApproved ? 'APPROVED' : 'REJECTED'} the estimate for ${requestId}`,
    {
      requestId,
      customerId: request.customerId,
      assignedTechId: request.assignedTechId,
      approved: isApproved,
      status: request.status
    }
  );

  return res.json({
    message: `Estimate response saved successfully. Status is now ${request.status}`,
    request
  });
}

module.exports = {
  createRequest,
  getRequests,
  respondToEstimate
};
