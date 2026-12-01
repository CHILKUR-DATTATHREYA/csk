// Customer Dashboard, Complaint Submission, Repair Tracker, Digital Signature & Invoice Printing

let signaturePadCanvas = null;
let signaturePadCtx = null;
let isDrawingSignature = false;
let currentSigningInvoiceId = null;
let currentSigningRequestId = null;

async function loadCustomerDashboard() {
  try {
    document.getElementById('customer-name-header').innerText = window.CSK.currentUser.name;
    const requests = await apiCall('/customer/requests');
    window.CSK.activeRequests = requests;

    const activeReq = requests.find((r) => r.status !== 'Closed');
    const trackerCard = document.getElementById('customer-active-repair-card');
    if (activeReq) {
      trackerCard.style.display = 'block';
      setupActiveRepairTracker(activeReq);
    } else {
      trackerCard.style.display = 'none';
    }

    renderCustomerRequestsTable();
  } catch (_) {}
}

function renderCustomerRequestsTable() {
  const tbody = document.querySelector('#customer-requests-table tbody');
  if (!tbody) return;

  const search = (document.getElementById('search-customer-requests')?.value || '').toLowerCase().trim();
  const requests = window.CSK.activeRequests.filter(
    (r) =>
      !search ||
      r.id.toLowerCase().includes(search) ||
      (r.tvBrand || '').toLowerCase().includes(search) ||
      (r.tvModel || '').toLowerCase().includes(search) ||
      (r.status || '').toLowerCase().includes(search)
  );

  if (requests.length === 0) {
    tbody.innerHTML = renderEmptyRow(
      6,
      'fa-tv',
      'No TV repair complaints yet',
      'Click "Register New TV Complaint" above to submit your first service request.'
    );
    return;
  }

  tbody.innerHTML = requests
    .map((req) => {
      const invoiceLink = req.invoice
        ? `<button class="btn-primary" style="padding: 0.35rem 0.75rem; font-size: 0.8rem; width: auto; background: var(--accent-success);" onclick="printInvoice('${escapeHtml(req.id)}')"><i class="fa-solid fa-file-pdf"></i> Download/Print</button>`
        : '<span style="color:var(--text-secondary); font-size:0.82rem;">Pending</span>';

      return `
        <tr>
          <td><strong>${escapeHtml(req.id)}</strong></td>
          <td>${escapeHtml(req.tvBrand)} - ${escapeHtml(req.tvModel)}</td>
          <td style="max-width: 240px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="${escapeHtml(req.problemDesc)}">${escapeHtml(req.problemDesc)}</td>
          <td>${escapeHtml(formatDateIST(req.createdAt))}</td>
          <td><span class="badge ${statusBadgeClass(req.status)}">${escapeHtml(req.status)}</span></td>
          <td>${invoiceLink}</td>
        </tr>
      `;
    })
    .join('');
}

function getTimelineNodeByStepName(stepName) {
  if (stepName === 'New') return document.getElementById('step-new');
  if (stepName === 'Assigned') return document.getElementById('step-assigned');
  if (stepName === 'Waiting Customer Approval') return document.getElementById('step-waiting');
  if (stepName === 'Repair In Progress' || stepName === 'Approved') {
    return document.getElementById('step-repair');
  }
  if (stepName === 'Repair Completed') return document.getElementById('step-completed');
  if (stepName === 'Invoice Generated') return document.getElementById('step-invoice');
  return null;
}

function setupActiveRepairTracker(req) {
  document.getElementById('track-request-id').innerText = req.id;

  const statusBadge = document.getElementById('track-request-status-badge');
  statusBadge.innerText = req.status;
  statusBadge.className = `badge ${statusBadgeClass(req.status)}`;

  document.getElementById('track-tv-brand').innerText = req.tvBrand;
  document.getElementById('track-tv-model').innerText = req.tvModel;
  document.getElementById('track-tv-problem').innerText = req.problemDesc;
  document.getElementById('track-tech-name').innerText = req.technicianName || 'Unassigned';
  document.getElementById('track-tech-phone').innerText = req.technicianPhone || 'Assigning...';

  const steps = [
    'New',
    'Assigned',
    'Waiting Customer Approval',
    'Repair In Progress',
    'Repair Completed',
    'Invoice Generated'
  ];
  const currentIdx = steps.indexOf(req.status);

  document.querySelectorAll('.timeline-step').forEach((stepNode) => {
    stepNode.className = 'timeline-step';
  });

  if (req.status === 'Closed') {
    document.querySelectorAll('.timeline-step').forEach((stepNode) => {
      stepNode.classList.add('completed');
    });
  } else {
    steps.forEach((stepName, idx) => {
      const node = getTimelineNodeByStepName(stepName);
      if (node) {
        if (idx < currentIdx) node.classList.add('completed');
        else if (idx === currentIdx) node.classList.add('active');
      }
    });
  }

  const actionBox = document.getElementById('customer-action-box');
  actionBox.innerHTML = '';

  if (req.status === 'Waiting Customer Approval' && req.estimate) {
    document.getElementById('track-estimate-remarks').innerText =
      `"${req.estimate.notes}"\n\nCharges Quote:\nInspection: ₹${req.estimate.inspectionCharge} | Parts: ₹${req.estimate.sparePartsCost} | Labour: ₹${req.estimate.labourCharges} | Addl: ₹${req.estimate.additionalCharges}`;

    actionBox.innerHTML = `
      <div style="background-color: var(--accent-warning-light); padding: 1rem; border-radius: 8px; border: 1.5px dashed var(--accent-warning); margin-bottom: 0.75rem;">
        <h5 style="color: var(--accent-warning); font-weight: 700;">Total Estimate Quote: ₹${req.estimate.totalEstimate}</h5>
        <p style="font-size: 0.8rem; margin-top: 0.25rem;">Do you approve of these repair findings and service charges estimate?</p>
      </div>
      <div style="display: flex; gap: 0.5rem;">
        <button class="btn-primary" style="flex: 1; background: var(--accent-success); box-shadow: none;" onclick="respondToEstimate('${escapeHtml(req.id)}', true)">Approve Quote</button>
        <button class="btn-secondary" style="flex: 1; border-color: var(--accent-danger); color: var(--accent-danger);" onclick="respondToEstimate('${escapeHtml(req.id)}', false)">Reject Quote</button>
      </div>
    `;
  } else if (req.status === 'Invoice Generated' || req.status === 'Repair Completed' || req.invoice) {
    document.getElementById('track-estimate-remarks').innerText = req.invoice
      ? `"${req.invoice.notes}"`
      : 'Inspection approved. Repair complete. Final bill calculated.';

    actionBox.innerHTML = `
      <div style="background-color: var(--accent-success-light); padding: 1rem; border-radius: 8px; border: 1.5px dashed var(--accent-success); margin-bottom: 0.75rem;">
        <h5 style="color: var(--accent-success); font-weight: 700;">Total Invoice Bill: ₹${req.invoice ? req.invoice.totalAmount : 'Loading...'}</h5>
      </div>
      <button class="btn-primary" style="background: var(--accent-success);" onclick="printInvoice('${escapeHtml(req.id)}')"><i class="fa-solid fa-file-pdf"></i> Download &amp; Print Invoice</button>
      <button class="btn-secondary" style="margin-top: 0.5rem; width: 100%;" onclick="closeServiceRequest('${escapeHtml(req.id)}')">Close Job Request</button>
    `;
  } else {
    document.getElementById('track-estimate-remarks').innerText =
      req.status === 'New'
        ? 'Awaiting technician assignment. Inspection details will appear here.'
        : 'Technician is diagnosing the TV screen/boards. Repair quote will follow.';
    actionBox.innerHTML =
      '<p style="text-align: center; color: var(--text-secondary); font-size: 0.85rem;"><i class="fa-solid fa-spinner fa-spin"></i> Awaiting technician update</p>';
  }

  const logBox = document.getElementById('track-activity-logs');
  logBox.innerHTML = '';

  if (req.history && req.history.length > 0) {
    logBox.innerHTML = req.history
      .map((h, idx) => {
        const isLatest = idx === req.history.length - 1;
        return `
          <div class="update-item ${isLatest ? 'highlight' : ''}">
            <div class="time">${escapeHtml(formatDateTimeIST(h.createdAt))}</div>
            <div class="content">
              <h5>${escapeHtml(h.status)}</h5>
              <p>${escapeHtml(h.note)} (Updated by: ${escapeHtml(h.updatedBy)})</p>
            </div>
          </div>
        `;
      })
      .join('');
  }
}

async function respondToEstimate(requestId, approve) {
  try {
    await apiCall('/customer/estimate/respond', 'POST', { requestId, approve });
    showToast(`Estimate ${approve ? 'approved' : 'rejected'} successfully.`, 'success');
    await loadCustomerDashboard();
  } catch (_) {}
}

async function closeServiceRequest(requestId) {
  try {
    await apiCall(`/requests/${requestId}/close`, 'POST');
    showToast('Service request completed and closed successfully.', 'success');
    await loadCustomerDashboard();
  } catch (_) {}
}

function openComplaintModal() {
  openModal('modal-complaint');
}

async function printInvoice(requestId) {
  try {
    const req = await apiCall(`/requests/${requestId}`);
    if (!req.invoice) {
      return showToast('Invoice is not generated yet for this repair request.', 'warning');
    }

    if (
      window.CSK.currentUser &&
      window.CSK.currentUser.role === 'customer' &&
      !req.invoice.customerSignature
    ) {
      openSignaturePad(req.invoice.id, req.id);
      return;
    }

    document.getElementById('print-area').classList.add('active');
    document.getElementById('prt-invoice-number').innerText = req.invoice.id;
    document.getElementById('prt-invoice-date').innerText = formatDateIST(req.invoice.createdAt);
    document.getElementById('prt-cust-name').innerText = req.customerName;
    document.getElementById('prt-cust-phone').innerText = req.customerPhone;
    document.getElementById('prt-cust-address').innerText = req.customerAddress;
    document.getElementById('prt-request-id').innerText = req.id;
    document.getElementById('prt-tv-model').innerText = `${req.tvBrand} - ${req.tvModel}`;
    document.getElementById('prt-problem').innerText = req.problemDesc;
    document.getElementById('prt-tech-name').innerText = req.technicianName;
    document.getElementById('prt-tech-notes').innerText = req.invoice.notes;

    document.getElementById('prt-charge-inspect').innerText = `₹${req.invoice.inspectionCharge.toFixed(2)}`;
    document.getElementById('prt-charge-spares').innerText = `₹${req.invoice.sparePartsCost.toFixed(2)}`;
    document.getElementById('prt-charge-labour').innerText = `₹${req.invoice.labourCharges.toFixed(2)}`;
    document.getElementById('prt-charge-addl').innerText = `₹${req.invoice.additionalCharges.toFixed(2)}`;
    document.getElementById('prt-total').innerText = `₹${req.invoice.totalAmount.toFixed(2)}`;

    const sigImg = document.getElementById('prt-customer-signature');
    const sigPlaceholder = document.getElementById('prt-customer-sig-placeholder');
    if (req.invoice.customerSignature) {
      sigImg.src = req.invoice.customerSignature;
      sigImg.style.display = 'block';
      sigPlaceholder.style.display = 'none';
    } else {
      sigImg.src = '';
      sigImg.style.display = 'none';
      sigPlaceholder.style.display = 'block';
    }

    const actionBar = document.getElementById('invoice-action-bar');
    if (actionBar) actionBar.style.display = 'flex';
  } catch (_) {}
}

// Digital Signature Pad
function initSignaturePad() {
  signaturePadCanvas = document.getElementById('signature-canvas');
  if (!signaturePadCanvas) return;
  signaturePadCtx = signaturePadCanvas.getContext('2d');
  signaturePadCtx.strokeStyle = '#1e3a8a';
  signaturePadCtx.lineWidth = 3;
  signaturePadCtx.lineCap = 'round';
  signaturePadCtx.lineJoin = 'round';

  signaturePadCanvas.addEventListener('mousedown', (e) => {
    isDrawingSignature = true;
    const rect = signaturePadCanvas.getBoundingClientRect();
    signaturePadCtx.beginPath();
    signaturePadCtx.moveTo(e.clientX - rect.left, e.clientY - rect.top);
  });
  signaturePadCanvas.addEventListener('mousemove', (e) => {
    if (!isDrawingSignature) return;
    const rect = signaturePadCanvas.getBoundingClientRect();
    signaturePadCtx.lineTo(e.clientX - rect.left, e.clientY - rect.top);
    signaturePadCtx.stroke();
  });
  signaturePadCanvas.addEventListener('mouseup', () => {
    isDrawingSignature = false;
  });
  signaturePadCanvas.addEventListener('mouseleave', () => {
    isDrawingSignature = false;
  });

  signaturePadCanvas.addEventListener(
    'touchstart',
    (e) => {
      e.preventDefault();
      if (e.touches.length > 0) {
        const touch = e.touches[0];
        const rect = signaturePadCanvas.getBoundingClientRect();
        signaturePadCtx.beginPath();
        signaturePadCtx.moveTo(touch.clientX - rect.left, touch.clientY - rect.top);
        isDrawingSignature = true;
      }
    },
    { passive: false }
  );
  signaturePadCanvas.addEventListener(
    'touchmove',
    (e) => {
      e.preventDefault();
      if (!isDrawingSignature || e.touches.length === 0) return;
      const touch = e.touches[0];
      const rect = signaturePadCanvas.getBoundingClientRect();
      signaturePadCtx.lineTo(touch.clientX - rect.left, touch.clientY - rect.top);
      signaturePadCtx.stroke();
    },
    { passive: false }
  );
  signaturePadCanvas.addEventListener(
    'touchend',
    (e) => {
      e.preventDefault();
      isDrawingSignature = false;
    },
    { passive: false }
  );
}

function clearSignaturePad() {
  if (!signaturePadCanvas || !signaturePadCtx) return;
  signaturePadCtx.clearRect(0, 0, signaturePadCanvas.width, signaturePadCanvas.height);
}

function openSignaturePad(invoiceId, requestId) {
  currentSigningInvoiceId = invoiceId;
  currentSigningRequestId = requestId;
  openModal('modal-signature-pad');
  if (!signaturePadCanvas) initSignaturePad();
  clearSignaturePad();
}

function isCanvasBlank(canvas) {
  const blank = document.createElement('canvas');
  blank.width = canvas.width;
  blank.height = canvas.height;
  return canvas.toDataURL() === blank.toDataURL();
}

async function saveCustomerSignature() {
  if (!signaturePadCanvas || !currentSigningInvoiceId) return;
  if (isCanvasBlank(signaturePadCanvas)) {
    return showToast('Please draw your signature before saving.', 'warning');
  }

  const signatureDataUrl = signaturePadCanvas.toDataURL('image/png');
  try {
    await apiCall(`/invoice/${currentSigningInvoiceId}/sign`, 'POST', { signature: signatureDataUrl }, null, true);
    showToast('Invoice signed successfully!', 'success');
    closeModal('modal-signature-pad');
    if (window.CSK.currentUser.role === 'customer') {
      await loadCustomerDashboard();
    }
    await printInvoice(currentSigningRequestId);
  } catch (_) {
    showToast('Failed to save signature. Please try again.', 'danger');
  }
}

async function viewRequestDetails(requestId) {
  try {
    const req = await apiCall(`/requests/${requestId}`);
    document.getElementById('det-req-id').innerText = req.id;
    document.getElementById('det-req-status').innerText = req.status;
    document.getElementById('det-req-status').className = `badge ${statusBadgeClass(req.status)}`;
    document.getElementById('det-req-date').innerText = formatDateTimeIST(req.createdAt);
    document.getElementById('det-req-tv').innerText = `${req.tvBrand} - ${req.tvModel}`;
    document.getElementById('det-req-problem').innerText = req.problemDesc;
    document.getElementById('det-cust-name').innerText = req.customerName;
    document.getElementById('det-cust-phone').innerText = req.customerPhone;
    document.getElementById('det-cust-address').innerText = req.customerAddress;
    document.getElementById('det-tech-name').innerText = req.technicianName;

    const estBox = document.getElementById('det-estimate-box');
    if (req.estimate) {
      estBox.style.display = 'block';
      document.getElementById('det-est-status').innerText = req.estimate.status;
      document.getElementById('det-est-status').className = `badge ${statusBadgeClass(req.estimate.status)}`;
      document.getElementById('det-est-inspection').innerText = req.estimate.inspectionCharge;
      document.getElementById('det-est-spares').innerText = req.estimate.sparePartsCost;
      document.getElementById('det-est-labour').innerText = req.estimate.labourCharges;
      document.getElementById('det-est-addl').innerText = req.estimate.additionalCharges;
      document.getElementById('det-est-total').innerText = req.estimate.totalEstimate;
      document.getElementById('det-est-notes').innerText = req.estimate.notes;
    } else {
      estBox.style.display = 'none';
    }

    const invBox = document.getElementById('det-invoice-box');
    if (req.invoice) {
      invBox.style.display = 'block';
      document.getElementById('det-inv-num').innerText = req.invoice.id;
      document.getElementById('det-inv-total').innerText = req.invoice.totalAmount;
      document.getElementById('det-inv-notes').innerText = req.invoice.notes;
      invBox.setAttribute('data-request-id', req.id);
    } else {
      invBox.style.display = 'none';
    }

    const historyLogs = document.getElementById('det-history-logs');
    historyLogs.innerHTML = (req.history || [])
      .map((h, idx) => {
        const isLatest = idx === req.history.length - 1;
        return `
          <div class="update-item ${isLatest ? 'highlight' : ''}">
            <div class="time">${escapeHtml(formatDateTimeIST(h.createdAt))}</div>
            <div class="content">
              <h5>${escapeHtml(h.status)}</h5>
              <p>${escapeHtml(h.note)} (By: ${escapeHtml(h.updatedBy)})</p>
            </div>
          </div>
        `;
      })
      .join('');

    openModal('modal-request-details');
  } catch (_) {}
}

function printInvoiceFromDetails() {
  const reqId = document.getElementById('det-invoice-box').getAttribute('data-request-id');
  if (reqId) {
    closeModal('modal-request-details');
    printInvoice(reqId);
  }
}

function initCustomerHandlers() {
  const complaintForm = document.getElementById('complaint-form');
  if (complaintForm) {
    complaintForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const tvBrand = document.getElementById('tv-brand').value.trim();
      const tvModel = document.getElementById('tv-model').value.trim();
      const problemDesc = document.getElementById('tv-problem').value.trim();

      const btn = complaintForm.querySelector('button[type="submit"]');
      setButtonLoading(btn, true, 'Submitting...');
      try {
        const res = await apiCall('/customer/request', 'POST', { tvBrand, tvModel, problemDesc });
        showToast(`TV repair request created! ID: ${res.request.id}`, 'success');
        closeModal('modal-complaint');
        complaintForm.reset();
        await loadCustomerDashboard();
      } catch (_) {
      } finally {
        setButtonLoading(btn, false);
      }
    });
  }
}

window.initCustomerHandlers = initCustomerHandlers;
window.loadCustomerDashboard = loadCustomerDashboard;
window.renderCustomerRequestsTable = renderCustomerRequestsTable;
window.respondToEstimate = respondToEstimate;
window.closeServiceRequest = closeServiceRequest;
window.openComplaintModal = openComplaintModal;
window.printInvoice = printInvoice;
window.clearSignaturePad = clearSignaturePad;
window.saveCustomerSignature = saveCustomerSignature;
window.viewRequestDetails = viewRequestDetails;
window.printInvoiceFromDetails = printInvoiceFromDetails;
