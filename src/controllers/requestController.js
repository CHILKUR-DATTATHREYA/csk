'use strict';

const db = require('../db/database');
const notificationService = require('../services/notificationService');
const { broadcast } = require('../utils/sse');

function getRequestById(req, res) {
  const data = db.getData();
  const request = data.requests.find((r) => r.id === req.params.id);
  if (!request) return res.status(404).json({ error: 'Request not found' });

  if (req.user.role === 'customer' && request.customerId !== req.user.id) {
    return res.status(403).json({ error: 'Unauthorized access to this request' });
  }
  if (req.user.role === 'technician' && request.assignedTechId !== req.user.id) {
    return res.status(403).json({ error: 'Unauthorized access to this request' });
  }

  const customer = data.users.find((u) => u.id === request.customerId) || {};
  const technician = data.users.find((u) => u.id === request.assignedTechId) || null;
  const estimate = data.estimates.find((e) => e.requestId === request.id) || null;
  const invoice = data.invoices.find((i) => i.requestId === request.id) || null;
  const history = data.updates
    .filter((u) => u.requestId === request.id)
    .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));

  return res.json({
    ...request,
    customerName: customer.name || request.customerName || 'Unknown',
    customerPhone: customer.phone || request.customerPhone || '',
    customerAddress: customer.address || request.customerAddress || '',
    technicianName: technician
      ? technician.name
      : request.technicianNameSnapshot || 'Unassigned',
    technicianPhone: technician ? technician.phone : '',
    estimate,
    invoice,
    history
  });
}

function closeRequest(req, res) {
  const data = db.getData();
  const request = data.requests.find((r) => r.id === req.params.id);
  if (!request) return res.status(404).json({ error: 'Request not found' });

  if (req.user.role === 'customer' && request.customerId !== req.user.id) {
    return res.status(403).json({ error: 'Unauthorized access to this request' });
  }
  if (req.user.role === 'technician' && request.assignedTechId !== req.user.id) {
    return res.status(403).json({ error: 'Unauthorized access to this request' });
  }

  if (request.status === 'Closed') {
    return res.json({ message: 'Request is already closed', request });
  }

  request.status = 'Closed';
  request.updatedAt = new Date().toISOString();

  db.addRequestUpdate(
    data,
    request.id,
    'Closed',
    `TV Service Job marked completed and closed by ${req.user.name}.`,
    req.user.name
  );
  db.saveData(data);

  const customer = data.users.find((u) => u.id === request.customerId) || {};
  const technician = data.users.find((u) => u.id === request.assignedTechId) || null;

  notificationService
    .notifyRequestClosed({
      data,
      request,
      customer,
      technician,
      closedBy: req.user.name
    })
    .catch(() => {});

  broadcast('REQUEST_CLOSED', `Request ${request.id} has been closed.`, {
    requestId: request.id,
    customerId: request.customerId,
    assignedTechId: request.assignedTechId,
    status: 'Closed'
  });

  return res.json({ message: 'Request closed successfully', request });
}

function signInvoice(req, res) {
  const { signature } = req.body;
  if (!signature) return res.status(400).json({ error: 'Signature data is required' });

  const data = db.getData();
  const invoice = data.invoices.find((i) => i.id === req.params.id);
  if (!invoice) return res.status(404).json({ error: 'Invoice not found' });
  if (req.user.role !== 'admin' && invoice.customerId !== req.user.id) {
    return res.status(403).json({ error: 'Unauthorized' });
  }

  invoice.customerSignature = signature;
  invoice.signedAt = new Date().toISOString();
  db.saveData(data);

  const request = data.requests.find((r) => r.id === invoice.requestId) || {};
  const technician = data.users.find((u) => u.id === request.assignedTechId) || null;
  const customer = data.users.find((u) => u.id === invoice.customerId) || req.user;

  notificationService
    .notifyInvoiceSigned({ data, request, invoice, customer, technician })
    .catch(() => {});

  broadcast('INVOICE_SIGNED', `Customer ${req.user.name} digitally signed Invoice ${invoice.id}.`, {
    invoiceId: invoice.id,
    requestId: invoice.requestId,
    customerId: invoice.customerId,
    technicianId: invoice.technicianId
  });

  return res.json({ message: 'Signature saved successfully', invoice });
}

module.exports = {
  getRequestById,
  closeRequest,
  signInvoice
};
