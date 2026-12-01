// Technician Dashboard, Inspection Estimate & Repair Completion

async function loadTechDashboard() {
  try {
    const requests = await apiCall('/technician/requests');
    window.CSK.activeRequests = requests;

    const total = requests.length;
    const completed = requests.filter((r) =>
      ['Repair Completed', 'Invoice Generated', 'Closed'].includes(r.status)
    ).length;
    const pending = total - completed;

    document.getElementById('stat-tech-assigned').innerText = total;
    document.getElementById('stat-tech-pending').innerText = pending;
    document.getElementById('stat-tech-completed').innerText = completed;

    renderTechRequestsTable();
  } catch (_) {}
}

function renderTechRequestsTable() {
  const tbody = document.querySelector('#tech-requests-table tbody');
  if (!tbody) return;

  const search = (document.getElementById('search-tech-requests')?.value || '').toLowerCase().trim();
  const requests = window.CSK.activeRequests.filter(
    (r) =>
      !search ||
      r.id.toLowerCase().includes(search) ||
      (r.customerName || '').toLowerCase().includes(search) ||
      (r.tvBrand || '').toLowerCase().includes(search) ||
      (r.tvModel || '').toLowerCase().includes(search) ||
      (r.status || '').toLowerCase().includes(search)
  );

  if (requests.length === 0) {
    tbody.innerHTML = renderEmptyRow(
      6,
      'fa-clipboard-check',
      'No assigned repair jobs',
      'Jobs assigned to you by Admin will appear here.'
    );
    return;
  }

  tbody.innerHTML = requests
    .map((req) => {
      let actionBtn = '';
      const st = req.status.trim();
      if (st === 'Assigned') {
        actionBtn = `<button class="btn-primary" style="padding: 0.4rem 0.8rem; font-size: 0.8rem; width: auto;" onclick="openEstimateModal('${escapeHtml(req.id)}')"><i class="fa-solid fa-file-invoice-dollar"></i> Inspect &amp; Estimate</button>`;
      } else if (st === 'Approved' || st === 'Repair In Progress') {
        actionBtn = `<button class="btn-primary" style="padding: 0.4rem 0.8rem; font-size: 0.8rem; width: auto; background: var(--accent-success);" onclick="openCompleteModal('${escapeHtml(req.id)}')"><i class="fa-solid fa-circle-check"></i> Complete Repair</button>`;
      } else {
        actionBtn = `<button class="btn-secondary" style="padding: 0.4rem 0.8rem; font-size: 0.8rem; width: auto;" onclick="viewRequestDetails('${escapeHtml(req.id)}')"><i class="fa-solid fa-folder-open"></i> Full Logs</button>`;
      }

      return `
        <tr>
          <td><strong>${escapeHtml(req.id)}</strong></td>
          <td><strong>${escapeHtml(req.customerName)}</strong><br><span style="font-size: 0.8rem; color: var(--text-secondary);">${escapeHtml(req.customerPhone)}</span></td>
          <td>${escapeHtml(req.tvBrand)} - ${escapeHtml(req.tvModel)}</td>
          <td style="max-width: 240px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="${escapeHtml(req.problemDesc)}">${escapeHtml(req.problemDesc)}</td>
          <td><span class="badge ${statusBadgeClass(req.status)}">${escapeHtml(req.status)}</span></td>
          <td>${actionBtn}</td>
        </tr>
      `;
    })
    .join('');
}

function openEstimateModal(requestId) {
  const req = window.CSK.activeRequests.find((r) => r.id === requestId);
  if (!req) return;
  document.getElementById('estimate-request-id').value = requestId;
  document.getElementById('est-info-customer').innerText = req.customerName || 'Customer';
  document.getElementById('est-info-tv').innerText = `${req.tvBrand} ${req.tvModel}`;
  document.getElementById('est-info-problem').innerText = req.problemDesc;

  document.getElementById('est-inspection').value = 500;
  document.getElementById('est-spare').value = 0;
  document.getElementById('est-labour').value = 0;
  document.getElementById('est-additional').value = 0;
  document.getElementById('est-total-calc').innerText = 500;
  document.getElementById('est-notes').value = '';

  openModal('modal-tech-estimate');
}

function calculateEstimateTotal() {
  const inspect = parseFloat(document.getElementById('est-inspection').value) || 0;
  const spares = parseFloat(document.getElementById('est-spare').value) || 0;
  const labour = parseFloat(document.getElementById('est-labour').value) || 0;
  const addl = parseFloat(document.getElementById('est-additional').value) || 0;
  document.getElementById('est-total-calc').innerText = inspect + spares + labour + addl;
}

function openCompleteModal(requestId) {
  const req = window.CSK.activeRequests.find((r) => r.id === requestId);
  if (!req) return;
  const estimatedAmt = req.estimate?.totalEstimate || 0;
  document.getElementById('complete-request-id').value = requestId;
  document.getElementById('comp-info-customer').innerText = req.customerName || 'Customer';
  document.getElementById('comp-info-tv').innerText = `${req.tvBrand} ${req.tvModel}`;
  document.getElementById('comp-info-estimate').innerText = estimatedAmt;

  if (estimatedAmt > 0) {
    document.getElementById('comp-inspection').value = req.estimate.inspectionCharge || 500;
    document.getElementById('comp-spare').value = req.estimate.sparePartsCost || 0;
    document.getElementById('comp-labour').value = req.estimate.labourCharges || 0;
    document.getElementById('comp-additional').value = req.estimate.additionalCharges || 0;
    document.getElementById('comp-total-calc').innerText = estimatedAmt;
  } else {
    document.getElementById('comp-inspection').value = 500;
    document.getElementById('comp-spare').value = 0;
    document.getElementById('comp-labour').value = 0;
    document.getElementById('comp-additional').value = 0;
    document.getElementById('comp-total-calc').innerText = 500;
  }
  document.getElementById('comp-notes').value = '';

  openModal('modal-tech-complete');
}

function calculateCompleteTotal() {
  const inspect = parseFloat(document.getElementById('comp-inspection').value) || 0;
  const spares = parseFloat(document.getElementById('comp-spare').value) || 0;
  const labour = parseFloat(document.getElementById('comp-labour').value) || 0;
  const addl = parseFloat(document.getElementById('comp-additional').value) || 0;
  document.getElementById('comp-total-calc').innerText = inspect + spares + labour + addl;
}

function initTechnicianHandlers() {
  const estForm = document.getElementById('tech-estimate-form');
  if (estForm) {
    estForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const requestId = document.getElementById('estimate-request-id').value;
      const inspectionCharge = document.getElementById('est-inspection').value;
      const sparePartsCost = document.getElementById('est-spare').value;
      const labourCharges = document.getElementById('est-labour').value;
      const additionalCharges = document.getElementById('est-additional').value;
      const notes = document.getElementById('est-notes').value.trim();

      const btn = estForm.querySelector('button[type="submit"]');
      setButtonLoading(btn, true, 'Submitting...');
      try {
        await apiCall('/technician/estimate', 'POST', {
          requestId,
          inspectionCharge,
          sparePartsCost,
          labourCharges,
          additionalCharges,
          notes
        });
        showToast(`Repair Estimate submitted for Request ${requestId}.`, 'success');
        closeModal('modal-tech-estimate');
        estForm.reset();
        if (window.CSK.currentActiveView === 'admin-tech-jobs') {
          await window.loadAdminTechJobs();
        } else {
          await loadTechDashboard();
        }
      } catch (_) {
      } finally {
        setButtonLoading(btn, false);
      }
    });
  }

  const compForm = document.getElementById('tech-complete-form');
  if (compForm) {
    compForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const requestId = document.getElementById('complete-request-id').value;
      const finalInspectionCharge = document.getElementById('comp-inspection').value;
      const finalSparePartsCost = document.getElementById('comp-spare').value;
      const finalLabourCharges = document.getElementById('comp-labour').value;
      const finalAdditionalCharges = document.getElementById('comp-additional').value;
      const technicianNotes = document.getElementById('comp-notes').value.trim();

      const btn = compForm.querySelector('button[type="submit"]');
      setButtonLoading(btn, true, 'Generating Bill...');
      try {
        await apiCall('/technician/complete', 'POST', {
          requestId,
          finalInspectionCharge,
          finalSparePartsCost,
          finalLabourCharges,
          finalAdditionalCharges,
          technicianNotes
        });
        showToast('Repair completed and invoice generated!', 'success');
        closeModal('modal-tech-complete');
        compForm.reset();
        if (window.CSK.currentActiveView === 'admin-tech-jobs') {
          await window.loadAdminTechJobs();
        } else {
          await loadTechDashboard();
        }
      } catch (_) {
      } finally {
        setButtonLoading(btn, false);
      }
    });
  }
}

window.initTechnicianHandlers = initTechnicianHandlers;
window.loadTechDashboard = loadTechDashboard;
window.renderTechRequestsTable = renderTechRequestsTable;
window.openEstimateModal = openEstimateModal;
window.calculateEstimateTotal = calculateEstimateTotal;
window.openCompleteModal = openCompleteModal;
window.calculateCompleteTotal = calculateCompleteTotal;
