// Admin Dashboard, Users (with permanent deletion), Requests, Status Update, SMTP Config, Audit Logs, Email Logs

let pendingDeleteUserId = null;
let pendingDeleteUserName = null;
let pendingDeleteRequestId = null;
let pendingDeleteLogCreatedAt = null;

const adminPages = {
  requests: 1,
  users: 1,
  audit: 1,
  emailLogs: 1
};

async function loadAdminDashboard() {
  try {
    const stats = await apiCall('/admin/stats');
    document.getElementById('stat-admin-customers').innerText = stats.totalCustomers;
    document.getElementById('stat-admin-technicians').innerText = stats.totalTechnicians;
    document.getElementById('stat-admin-active').innerText = stats.activeRepairs;
    document.getElementById('stat-admin-completed').innerText = stats.completedRepairs;
    document.getElementById('stat-admin-pending').innerText = stats.pendingRepairs;
    document.getElementById('stat-admin-revenue').innerText = `₹${Number(stats.totalRevenue || 0).toLocaleString('en-IN')}`;
  } catch (_) {}
}

async function showDashboardStatDetails(type) {
  document.getElementById('dashboard-stats-loading').style.display = 'block';
  document.getElementById('dashboard-stats-content').style.display = 'none';
  document.getElementById('dashboard-stats-empty').style.display = 'none';
  openModal('modal-dashboard-stats');

  const configMap = {
    customers: { icon: 'fa-users', title: 'Total Customers' },
    technicians: { icon: 'fa-user-gear', title: 'Total Technicians' },
    active: { icon: 'fa-wrench', title: 'Active Repairs' },
    completed: { icon: 'fa-circle-check', title: 'Completed Repairs' },
    pending: { icon: 'fa-clock', title: 'Pending Repairs' },
    revenue: { icon: 'fa-indian-rupee-sign', title: 'Revenue Breakdown' }
  };

  const cfg = configMap[type] || { icon: 'fa-list', title: 'Records' };
  const titleEl = document.getElementById('dashboard-stats-modal-title');
  const iconEl = document.getElementById('dashboard-stats-modal-icon');
  iconEl.className = `fa-solid ${cfg.icon}`;
  titleEl.querySelector('span').innerText = cfg.title;

  try {
    const [users, requests] = await Promise.all([
      apiCall('/admin/users'),
      apiCall('/admin/requests')
    ]);

    let headers = [];
    let rows = [];
    let summaryRow = null;

    if (type === 'customers') {
      headers = ['#', 'Name', 'Email', 'Phone', 'Billing Address'];
      rows = users
        .filter((u) => u.role === 'customer')
        .map((u, i) => [
          `<span style="color:var(--text-secondary);font-size:0.8rem;">${i + 1}</span>`,
          `<strong>${escapeHtml(u.name)}</strong>`,
          `<a href="mailto:${escapeHtml(u.email)}" style="color:var(--accent-blue);text-decoration:none;">${escapeHtml(u.email)}</a>`,
          escapeHtml(u.phone) || '<span style="color:var(--text-secondary);">—</span>',
          escapeHtml(u.address) || '<span style="color:var(--text-secondary);">—</span>'
        ]);
    } else if (type === 'technicians') {
      headers = ['#', 'Name', 'Email', 'Phone', 'Specialization', 'Password'];
      rows = users
        .filter((u) => u.role === 'technician')
        .map((u, i) => [
          `<span style="color:var(--text-secondary);font-size:0.8rem;">${i + 1}</span>`,
          `<strong>${escapeHtml(u.name)}</strong>`,
          `<a href="mailto:${escapeHtml(u.email)}" style="color:var(--accent-blue);text-decoration:none;">${escapeHtml(u.email)}</a>`,
          escapeHtml(u.phone) || '<span style="color:var(--text-secondary);">—</span>',
          escapeHtml(u.specialization) || '<span style="color:var(--text-secondary);">General</span>',
          u.plainPassword
            ? `<code style="background:var(--bg-primary);padding:0.15rem 0.4rem;border-radius:4px;font-size:0.85rem;">${escapeHtml(u.plainPassword)}</code>`
            : '<span style="color:var(--text-secondary);">—</span>'
        ]);
    } else if (type === 'active') {
      headers = ['Request ID', 'Customer', 'Device', 'Assigned Tech', 'Status'];
      const activeStatuses = [
        'Assigned',
        'Inspection Completed',
        'Waiting Customer Approval',
        'Approved',
        'Repair In Progress'
      ];
      rows = requests
        .filter((r) => activeStatuses.includes(r.status))
        .map((r) => [
          `<strong style="color:var(--accent-blue);">${escapeHtml(r.id)}</strong>`,
          escapeHtml(r.customerName || '—'),
          `${escapeHtml(r.tvBrand)} - ${escapeHtml(r.tvModel)}`,
          escapeHtml(r.technicianName || 'Unassigned'),
          `<span class="badge ${statusBadgeClass(r.status)}">${escapeHtml(r.status)}</span>`
        ]);
    } else if (type === 'completed') {
      headers = ['Request ID', 'Customer', 'Device', 'Assigned Tech', 'Status'];
      rows = requests
        .filter((r) => ['Repair Completed', 'Invoice Generated', 'Closed'].includes(r.status))
        .map((r) => [
          `<strong style="color:var(--accent-blue);">${escapeHtml(r.id)}</strong>`,
          escapeHtml(r.customerName || '—'),
          `${escapeHtml(r.tvBrand)} - ${escapeHtml(r.tvModel)}`,
          escapeHtml(r.technicianName || '—'),
          `<span class="badge ${statusBadgeClass(r.status)}">${escapeHtml(r.status)}</span>`
        ]);
    } else if (type === 'pending') {
      headers = ['Request ID', 'Customer', 'Device', 'Registered On', 'Status'];
      rows = requests
        .filter((r) => r.status === 'New')
        .map((r) => [
          `<strong style="color:var(--accent-blue);">${escapeHtml(r.id)}</strong>`,
          escapeHtml(r.customerName || '—'),
          `${escapeHtml(r.tvBrand)} - ${escapeHtml(r.tvModel)}`,
          formatDateIST(r.createdAt),
          `<span class="badge badge-new">New</span>`
        ]);
    } else if (type === 'revenue') {
      headers = ['Invoice #', 'Request ID', 'Customer', 'Grand Total', 'Inspection', 'Parts', 'Labour', 'Additional'];
      const adminRequests = requests.filter((r) => r.invoice);
      let grandTotal = 0;
      rows = adminRequests.map((r) => {
        const inv = r.invoice;
        grandTotal += inv.totalAmount || 0;
        return [
          `<strong style="color:var(--accent-blue);">${escapeHtml(inv.id)}</strong>`,
          escapeHtml(r.id),
          escapeHtml(r.customerName || '—'),
          `<strong>₹${Number(inv.totalAmount || 0).toLocaleString('en-IN')}</strong>`,
          `₹${inv.inspectionCharge || 0}`,
          `₹${inv.sparePartsCost || 0}`,
          `₹${inv.labourCharges || 0}`,
          `₹${inv.additionalCharges || 0}`
        ];
      });
      if (rows.length > 0) {
        summaryRow = [
          '<strong>TOTAL</strong>',
          '—',
          '—',
          `<strong style="color:var(--accent-blue);">₹${grandTotal.toLocaleString('en-IN')}</strong>`,
          '—',
          '—',
          '—',
          '—'
        ];
      }
    }

    const thead = document.getElementById('dashboard-stats-thead');
    const tbody = document.getElementById('dashboard-stats-tbody');

    thead.innerHTML = '<tr>' + headers.map((h) => `<th>${escapeHtml(h)}</th>`).join('') + '</tr>';
    tbody.innerHTML = '';

    if (rows.length === 0) {
      document.getElementById('dashboard-stats-loading').style.display = 'none';
      document.getElementById('dashboard-stats-empty').style.display = 'block';
      return;
    }

    tbody.innerHTML = rows.map((cols) => '<tr>' + cols.map((c) => `<td>${c}</td>`).join('') + '</tr>').join('');
    if (summaryRow) {
      tbody.innerHTML += '<tr class="summary-row">' + summaryRow.map((c) => `<td>${c}</td>`).join('') + '</tr>';
    }

    document.getElementById('dashboard-stats-loading').style.display = 'none';
    document.getElementById('dashboard-stats-content').style.display = 'block';
  } catch (_) {
    document.getElementById('dashboard-stats-loading').style.display = 'none';
    document.getElementById('dashboard-stats-empty').style.display = 'block';
    showToast('Failed to load details', 'danger');
  }
}

// Service Requests Management
async function loadAdminRequests() {
  try {
    window.CSK.activeRequests = await apiCall('/admin/requests');
    adminPages.requests = 1;
    filterAdminRequests();
  } catch (_) {}
}

function getFilteredAdminRequests() {
  const search = (document.getElementById('search-admin-requests')?.value || '').toLowerCase().trim();
  const statusFilter = document.getElementById('filter-admin-request-status')?.value || 'all';

  return window.CSK.activeRequests.filter((req) => {
    const matchesSearch =
      !search ||
      req.id.toLowerCase().includes(search) ||
      (req.customerName || '').toLowerCase().includes(search) ||
      (req.tvBrand || '').toLowerCase().includes(search) ||
      (req.tvModel || '').toLowerCase().includes(search) ||
      (req.problemDesc || '').toLowerCase().includes(search) ||
      (req.status || '').toLowerCase().includes(search);

    const matchesStatus = statusFilter === 'all' || req.status === statusFilter;
    return matchesSearch && matchesStatus;
  });
}

function renderAdminRequestsTable(requests) {
  const tbody = document.querySelector('#admin-requests-table tbody');
  if (!tbody) return;

  const { slice, page, totalPages, totalItems } = paginateItems(requests, adminPages.requests, 8);
  adminPages.requests = page;

  if (slice.length === 0) {
    tbody.innerHTML = renderEmptyRow(
      7,
      'fa-screwdriver-wrench',
      'No repair requests found',
      'Matching complaints will appear here as customers submit requests.'
    );
    renderPaginationControls('admin-requests-pagination', page, totalPages, 0, 'changeAdminRequestsPage');
    return;
  }

  tbody.innerHTML = slice
    .map((req) => {
      const isAssigned = Boolean(req.assignedTechId);
      const assignLabel = isAssigned ? 'Re-assign' : 'Assign Tech';
      const assignIcon = isAssigned ? 'fa-user-pen' : 'fa-user-plus';
      const assignBtnClass = isAssigned ? 'btn-assign btn-assign-secondary' : 'btn-assign btn-assign-primary';

      return `
        <tr>
          <td><strong>${escapeHtml(req.id)}</strong></td>
          <td>${escapeHtml(req.customerName)}</td>
          <td>${escapeHtml(req.tvBrand)} - ${escapeHtml(req.tvModel)}</td>
          <td style="max-width: 220px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="${escapeHtml(req.problemDesc)}">${escapeHtml(req.problemDesc)}</td>
          <td><span style="font-weight: 600;">${escapeHtml(req.technicianName)}</span></td>
          <td><span class="badge ${statusBadgeClass(req.status)}">${escapeHtml(req.status)}</span></td>
          <td>
            <div class="admin-actions-cell">
              <button class="${assignBtnClass}" onclick="openAssignModal('${escapeHtml(req.id)}')">
                <i class="fa-solid ${assignIcon}"></i> ${assignLabel}
              </button>
              <button class="btn-assign btn-assign-logs" onclick="openStatusUpdateModal('${escapeHtml(req.id)}')">
                <i class="fa-solid fa-pen-to-square"></i> Status
              </button>
              <button class="btn-assign btn-assign-logs" onclick="viewRequestDetails('${escapeHtml(req.id)}')">
                <i class="fa-solid fa-folder-open"></i> Logs
              </button>
              <button class="btn-danger-sm" onclick="deleteRequest('${escapeHtml(req.id)}')">
                <i class="fa-solid fa-trash-can"></i> Remove
              </button>
            </div>
          </td>
        </tr>
      `;
    })
    .join('');

  renderPaginationControls(
    'admin-requests-pagination',
    page,
    totalPages,
    totalItems,
    'changeAdminRequestsPage'
  );
}

function filterAdminRequests() {
  adminPages.requests = 1;
  renderAdminRequestsTable(getFilteredAdminRequests());
}

function changeAdminRequestsPage(nextPage) {
  adminPages.requests = nextPage;
  renderAdminRequestsTable(getFilteredAdminRequests());
}

// Users Management (Permanent Delete + Immediate Sync)
async function loadAdminUsers() {
  try {
    window.CSK.allUsers = await apiCall('/admin/users');
    const countBadge = document.getElementById('admin-users-total-count');
    if (countBadge) {
      countBadge.innerText = `${window.CSK.allUsers.length} Users`;
    }
    filterAdminUsers();
  } catch (_) {}
}

function getFilteredAdminUsers() {
  const search = (document.getElementById('search-admin-users')?.value || '').toLowerCase().trim();
  const roleFilter = document.getElementById('filter-admin-user-role')?.value || 'all';

  return window.CSK.allUsers.filter((u) => {
    const matchesSearch =
      !search ||
      (u.name || '').toLowerCase().includes(search) ||
      (u.email || '').toLowerCase().includes(search) ||
      (u.phone || '').toLowerCase().includes(search) ||
      (u.id || '').toLowerCase().includes(search);
    const matchesRole = roleFilter === 'all' || u.role === roleFilter;
    return matchesSearch && matchesRole;
  });
}

function renderAdminUsersTable(users) {
  const tbody = document.querySelector('#admin-users-table tbody');
  if (!tbody) return;

  const { slice, page, totalPages, totalItems } = paginateItems(users, adminPages.users, 8);
  adminPages.users = page;

  if (slice.length === 0) {
    tbody.innerHTML = renderEmptyRow(
      8,
      'fa-users-slash',
      'No users found',
      'Try clearing your search or role filter.'
    );
    renderPaginationControls('admin-users-pagination', page, totalPages, 0, 'changeAdminUsersPage');
    return;
  }

  tbody.innerHTML = slice
    .map((u) => {
      let extra = '';
      if (u.role === 'customer') extra = escapeHtml(u.address || '—');
      if (u.role === 'technician') {
        extra = `Specialization: <strong>${escapeHtml(u.specialization || 'General')}</strong>`;
      }
      if (u.role === 'admin') extra = escapeHtml(u.address || 'Service Center Admin');

      const pwdVal =
        u.role === 'technician' && u.plainPassword
          ? `<code>${escapeHtml(u.plainPassword)}</code>`
          : '<span style="color: var(--text-secondary); font-size: 0.85rem;">Protected</span>';

      const safeId = escapeHtml(u.id);
      const safeName = escapeHtml(u.name).replace(/'/g, '&#39;');
      const actionsHtml =
        u.role !== 'admin'
          ? `<button class="btn-danger-sm" onclick="deleteUser('${safeId}', '${safeName}')">
               <i class="fa-solid fa-trash-can"></i> Remove
             </button>`
          : '<span style="color: var(--text-secondary); font-size: 0.75rem;">Protected</span>';

      return `
        <tr>
          <td><code>${escapeHtml(u.id)}</code></td>
          <td><strong>${escapeHtml(u.name)}</strong></td>
          <td>${escapeHtml(u.email)}</td>
          <td>${escapeHtml(u.phone || '—')}</td>
          <td><span class="role-pill role-${escapeHtml(u.role)}">${escapeHtml(u.role)}</span></td>
          <td>${pwdVal}</td>
          <td style="max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${extra}</td>
          <td>${actionsHtml}</td>
        </tr>
      `;
    })
    .join('');

  renderPaginationControls('admin-users-pagination', page, totalPages, totalItems, 'changeAdminUsersPage');
}

function filterAdminUsers() {
  adminPages.users = 1;
  renderAdminUsersTable(getFilteredAdminUsers());
}

function changeAdminUsersPage(nextPage) {
  adminPages.users = nextPage;
  renderAdminUsersTable(getFilteredAdminUsers());
}

function deleteUser(id, name) {
  pendingDeleteUserId = id;
  pendingDeleteUserName = name;
  const msgNode = document.getElementById('confirm-delete-message');
  if (msgNode) {
    msgNode.innerHTML = `Are you sure you want to permanently remove <strong>${escapeHtml(name)}</strong>?`;
  }
  openModal('modal-confirm-delete');
}

function deleteRequest(id) {
  pendingDeleteRequestId = id;
  const msgNode = document.getElementById('confirm-delete-request-message');
  if (msgNode) {
    msgNode.innerHTML = `Are you sure you want to remove service request <strong>${escapeHtml(id)}</strong>?`;
  }
  openModal('modal-confirm-delete-request');
}

function deleteAuditLog(createdAt) {
  pendingDeleteLogCreatedAt = createdAt;
  const istTime = formatDateTimeIST(createdAt);
  const msgNode = document.getElementById('confirm-delete-log-message');
  if (msgNode) {
    msgNode.innerHTML = `Are you sure you want to remove the audit log entry from <strong>${escapeHtml(istTime)}</strong>?`;
  }
  openModal('modal-confirm-delete-log');
}

function openStatusUpdateModal(requestId) {
  const req = window.CSK.activeRequests.find((r) => r.id === requestId);
  if (!req) return;
  document.getElementById('status-update-request-id').value = requestId;
  document.getElementById('status-update-info-id').innerText = requestId;
  document.getElementById('status-update-select').value = req.status;
  document.getElementById('status-update-note').value = '';
  openModal('modal-admin-status');
}

async function openAssignModal(requestId) {
  const req = window.CSK.activeRequests.find((r) => r.id === requestId);
  if (!req) return;

  const isReassign = Boolean(req.assignedTechId);
  document.getElementById('assign-modal-title').innerText = isReassign
    ? 'Re-Assign Technician'
    : 'Assign Technician to Request';
  document.getElementById('assign-confirm-btn').innerText = isReassign
    ? 'Confirm Re-Assignment'
    : 'Confirm Assignment';

  document.getElementById('assign-request-id').value = requestId;
  document.getElementById('assign-info-request').innerText = requestId;
  document.getElementById('assign-info-tv').innerText = `${req.tvBrand} ${req.tvModel}`;
  document.getElementById('assign-info-problem').innerText = req.problemDesc;
  document.getElementById('assign-info-customer').innerText = req.customerName || '—';

  const currentTechBox = document.getElementById('assign-current-tech-box');
  if (isReassign) {
    currentTechBox.style.display = 'block';
    document.getElementById('assign-current-tech-name').innerText = req.technicianName || 'Unknown';
  } else {
    currentTechBox.style.display = 'none';
  }

  try {
    const users = await apiCall('/admin/users');
    const technicians = users.filter((u) => u.role === 'technician' || u.role === 'admin');
    const select = document.getElementById('select-technician');
    select.innerHTML = '<option value="">-- Select a Technician --</option>';

    technicians.forEach((tech) => {
      const isCurr = tech.id === req.assignedTechId;
      const roleLabel = tech.role === 'admin' ? 'Admin' : tech.specialization || 'LED TV';
      select.innerHTML += `<option value="${escapeHtml(tech.id)}" ${isCurr ? 'selected' : ''}>${escapeHtml(tech.name)} (${escapeHtml(roleLabel)})${isCurr ? ' — Currently Assigned' : ''}</option>`;
    });

    openModal('modal-assign-tech');
  } catch (_) {}
}

function openCreateUserModal() {
  openModal('modal-create-user');
  toggleSpecializationField();
}

function toggleSpecializationField() {
  const role = document.getElementById('user-role').value;
  const spec = document.getElementById('field-user-specialization');
  const addr = document.getElementById('field-user-address');

  if (role === 'technician') {
    spec.style.display = 'block';
    addr.style.display = 'none';
    document.getElementById('user-address').required = false;
    document.getElementById('user-specialization').required = true;
  } else {
    spec.style.display = 'none';
    addr.style.display = 'block';
    document.getElementById('user-address').required = true;
    document.getElementById('user-specialization').required = false;
  }
}

// Email Config & Email Logs
async function loadEmailConfig() {
  try {
    const config = await apiCall('/admin/email-config');
    document.getElementById('smtp-host').value = config.smtpHost || '';
    document.getElementById('smtp-port').value = config.smtpPort || 587;
    document.getElementById('smtp-secure').checked = Boolean(config.smtpSecure);
    document.getElementById('smtp-user').value = config.smtpUser || '';
    document.getElementById('smtp-pass').value = config.smtpPass ? '\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022' : '';
    document.getElementById('default-from').value = config.defaultFrom || '';
    document.getElementById('default-admin-email').value = config.defaultAdminEmail || '';

    const hostWarning = document.getElementById('smtp-host-warning');
    if (hostWarning) {
      hostWarning.style.display = (config.smtpHost || '').includes('ethereal') ? 'flex' : 'none';
    }
  } catch (_) {}
}

async function testMailConnection() {
  const btn = document.getElementById('test-mail-btn');
  setButtonLoading(btn, true, 'Sending...');
  try {
    const res = await apiCall('/admin/email-config/test', 'POST');
    showToast(res.message || 'Test email sent successfully!', 'success');
  } catch (_) {
    // Error toast handled by apiCall
  } finally {
    setButtonLoading(btn, false);
  }
}

async function loadAdminEmailLogs() {
  try {
    window.CSK.emailLogs = await apiCall('/admin/email-logs');
    adminPages.emailLogs = 1;
    filterEmailLogs();
  } catch (_) {
    showToast('Failed to load email delivery logs', 'danger');
  }
}

function filterEmailLogs() {
  const statusFilter = document.getElementById('filter-email-status')?.value || 'all';
  const roleFilter = document.getElementById('filter-email-role')?.value || 'all';
  const search = (document.getElementById('search-email-logs')?.value || '').toLowerCase().trim();

  const filtered = window.CSK.emailLogs.filter((log) => {
    const matchStatus = statusFilter === 'all' || log.status === statusFilter;
    const matchRole = roleFilter === 'all' || log.recipientRole === roleFilter;
    const matchSearch =
      !search ||
      (log.recipientEmail || '').toLowerCase().includes(search) ||
      (log.subject || '').toLowerCase().includes(search) ||
      (log.eventType || '').toLowerCase().includes(search) ||
      (log.requestId || '').toLowerCase().includes(search);
    return matchStatus && matchRole && matchSearch;
  });

  renderEmailLogsTable(filtered);
}

function renderEmailLogsTable(logs) {
  const tbody = document.querySelector('#admin-email-logs-table tbody');
  if (!tbody) return;

  const { slice, page, totalPages, totalItems } = paginateItems(logs, adminPages.emailLogs, 10);
  adminPages.emailLogs = page;

  if (slice.length === 0) {
    tbody.innerHTML = renderEmptyRow(
      6,
      'fa-envelope-open-text',
      'No email delivery logs yet',
      'Email OTPs and automated role notifications will appear here.'
    );
    renderPaginationControls('admin-email-logs-pagination', page, totalPages, 0, 'changeEmailLogsPage');
    return;
  }

  tbody.innerHTML = slice
    .map((log) => {
      const statusBadge =
        log.status === 'sent'
          ? '<span class="badge badge-completed">Sent</span>'
          : '<span class="badge badge-danger-solid">Failed</span>';

      return `
        <tr>
          <td style="font-family: monospace; font-size: 0.8rem;">${escapeHtml(formatDateTimeIST(log.timestamp))}</td>
          <td><code>${escapeHtml(log.eventType)}</code>${log.requestId ? `<br><small>${escapeHtml(log.requestId)}</small>` : ''}</td>
          <td>${escapeHtml(log.recipientEmail)}</td>
          <td><span class="role-pill role-${escapeHtml(log.recipientRole)}">${escapeHtml(log.recipientRole)}</span></td>
          <td style="max-width: 260px;">
            <div>${escapeHtml(log.subject)}</div>
            ${log.error ? `<small style="color: var(--accent-danger);">${escapeHtml(log.error)}</small>` : ''}
          </td>
          <td>${statusBadge}</td>
        </tr>
      `;
    })
    .join('');

  renderPaginationControls('admin-email-logs-pagination', page, totalPages, totalItems, 'changeEmailLogsPage');
}

function changeEmailLogsPage(nextPage) {
  adminPages.emailLogs = nextPage;
  filterEmailLogs();
}

// Admin My Tech Jobs
async function loadAdminTechJobs() {
  try {
    const requests = await apiCall('/technician/requests');
    window.CSK.activeRequests = requests;

    const total = requests.length;
    const completed = requests.filter((r) =>
      ['Repair Completed', 'Invoice Generated', 'Closed'].includes(r.status)
    ).length;
    const pending = total - completed;

    document.getElementById('stat-admin-tech-assigned').innerText = total;
    document.getElementById('stat-admin-tech-pending').innerText = pending;
    document.getElementById('stat-admin-tech-completed').innerText = completed;

    const tbody = document.querySelector('#admin-tech-requests-table tbody');
    if (!tbody) return;

    if (requests.length === 0) {
      tbody.innerHTML = renderEmptyRow(
        6,
        'fa-toolbox',
        'No repair jobs assigned to you',
        'Jobs assigned to your admin technician profile will appear here.'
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
            <td style="max-width: 240px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${escapeHtml(req.problemDesc)}</td>
            <td><span class="badge ${statusBadgeClass(req.status)}">${escapeHtml(req.status)}</span></td>
            <td>${actionBtn}</td>
          </tr>
        `;
      })
      .join('');
  } catch (_) {}
}

// Audit Logs Report
async function loadAdminAuditReport() {
  try {
    window.CSK.auditLogs = await apiCall('/admin/audit-logs');
    adminPages.audit = 1;
    filterAuditLogs();
  } catch (_) {
    showToast('Failed to load audit logs', 'danger');
  }
}

function getFilteredAuditLogs() {
  const searchQuery = (document.getElementById('search-audit-logs')?.value || '').toLowerCase().trim();
  const roleFilter = document.getElementById('filter-audit-role')?.value || 'all';

  return window.CSK.auditLogs.filter((log) => {
    const matchesSearch =
      !searchQuery ||
      (log.requestId || '').toLowerCase().includes(searchQuery) ||
      (log.updatedBy || '').toLowerCase().includes(searchQuery) ||
      (log.note || '').toLowerCase().includes(searchQuery) ||
      (log.status || '').toLowerCase().includes(searchQuery);

    let matchesRole = true;
    if (roleFilter !== 'all') {
      matchesRole = (log.updatedBy || '').toLowerCase() === roleFilter.toLowerCase();
    }
    return matchesSearch && matchesRole;
  });
}

function renderAuditLogsTable(logs) {
  const tbody = document.querySelector('#admin-audit-table tbody');
  if (!tbody) return;

  const { slice, page, totalPages, totalItems } = paginateItems(logs, adminPages.audit, 10);
  adminPages.audit = page;

  if (slice.length === 0) {
    tbody.innerHTML = renderEmptyRow(
      6,
      'fa-clock-rotate-left',
      'No audit logs found',
      'Adjust your filter or search query to see matching records.'
    );
    renderPaginationControls('admin-audit-pagination', page, totalPages, 0, 'changeAuditLogsPage');
    return;
  }

  tbody.innerHTML = slice
    .map((log) => {
      const istTime = formatDateTimeIST(log.createdAt);
      const actor = log.updatedBy || 'System';
      let badgeColor = '#475569';
      let badgeBg = '#e2e8f0';

      if (actor === 'Admin') {
        badgeColor = '#1e3a8a';
        badgeBg = '#dbeafe';
      } else if (actor === 'Technician') {
        badgeColor = '#0f766e';
        badgeBg = '#ccfbf1';
      } else if (actor === 'Customer') {
        badgeColor = '#b45309';
        badgeBg = '#fef3c7';
      }

      return `
        <tr>
          <td style="font-family: monospace; font-size: 0.82rem;">${escapeHtml(istTime)}</td>
          <td><strong style="color: var(--accent-blue);">${escapeHtml(log.requestId)}</strong></td>
          <td><span class="role" style="background-color: var(--accent-blue-light); color: var(--accent-blue); padding: 0.15rem 0.5rem; border-radius: 5px; font-size: 0.75rem; text-transform: uppercase; font-weight: 600;">${escapeHtml(log.status)}</span></td>
          <td><span class="role" style="background: ${badgeBg}; color: ${badgeColor}; padding: 0.15rem 0.5rem; border-radius: 5px; font-size: 0.75rem; font-weight: 600;">${escapeHtml(actor)}</span></td>
          <td style="max-width: 480px; word-wrap: break-word; white-space: normal; line-height: 1.4;">${escapeHtml(log.note)}</td>
          <td style="text-align: center;">
            <button class="btn-danger-sm" onclick="deleteAuditLog('${escapeHtml(log.createdAt)}')" title="Delete Log Entry">
              <i class="fa-solid fa-trash-can"></i>
            </button>
          </td>
        </tr>
      `;
    })
    .join('');

  renderPaginationControls('admin-audit-pagination', page, totalPages, totalItems, 'changeAuditLogsPage');
}

function filterAuditLogs() {
  adminPages.audit = 1;
  renderAuditLogsTable(getFilteredAuditLogs());
}

function changeAuditLogsPage(nextPage) {
  adminPages.audit = nextPage;
  renderAuditLogsTable(getFilteredAuditLogs());
}

// Settings Password Modal
function openSettingsPasswordModal() {
  document.getElementById('settings-admin-password').value = '';
  openModal('modal-settings-password');
}

async function handleConfirmSettingsPassword(e) {
  e.preventDefault();
  const password = document.getElementById('settings-admin-password').value;
  if (!password) return showToast('Password is required', 'warning');

  const btn = document.querySelector('#settings-password-form button[type="submit"]');
  setButtonLoading(btn, true, 'Verifying...');

  try {
    let isVerified = false;
    if (window.CSK.firebaseAuthActive && window.CSK.auth && window.CSK.auth.currentUser) {
      const user = window.CSK.auth.currentUser;
      const cred = firebase.auth.EmailAuthProvider.credential(user.email, password);
      await user.reauthenticateWithCredential(cred);
      isVerified = true;
    } else {
      const result = await apiCall('/admin/verify-password', 'POST', { password }, null, true);
      isVerified = result.success;
    }

    if (isVerified) {
      closeModal('modal-settings-password');
      document.getElementById('settings-password-form').reset();
      showToast('Verification successful!', 'success');
      window.showView('admin-email-settings');
      loadEmailConfig();
    }
  } catch (err) {
    showToast(err.message || 'Incorrect password', 'danger');
  } finally {
    setButtonLoading(btn, false);
  }
}

function initAdminHandlers() {
  const confirmDeleteBtn = document.getElementById('confirm-delete-btn');
  if (confirmDeleteBtn) {
    confirmDeleteBtn.addEventListener('click', async () => {
      if (!pendingDeleteUserId) return;
      setButtonLoading(confirmDeleteBtn, true, 'Deleting...');
      try {
        await apiCall(`/admin/users/${pendingDeleteUserId}`, 'DELETE');
        showToast(`User "${pendingDeleteUserName}" permanently deleted!`, 'success');
        closeModal('modal-confirm-delete');
        pendingDeleteUserId = null;
        pendingDeleteUserName = null;
        await Promise.all([
          loadAdminUsers(),
          loadAdminDashboard(),
          loadAdminRequests(),
          loadAdminAuditReport()
        ]);
      } catch (_) {
      } finally {
        setButtonLoading(confirmDeleteBtn, false);
      }
    });
  }

  const confirmDeleteRequestBtn = document.getElementById('confirm-delete-request-btn');
  if (confirmDeleteRequestBtn) {
    confirmDeleteRequestBtn.addEventListener('click', async () => {
      if (!pendingDeleteRequestId) return;
      setButtonLoading(confirmDeleteRequestBtn, true, 'Removing...');
      try {
        await apiCall(`/admin/requests/${pendingDeleteRequestId}`, 'DELETE');
        showToast(`Request "${pendingDeleteRequestId}" removed!`, 'success');
        closeModal('modal-confirm-delete-request');
        pendingDeleteRequestId = null;
        await Promise.all([loadAdminRequests(), loadAdminDashboard(), loadAdminAuditReport()]);
      } catch (_) {
      } finally {
        setButtonLoading(confirmDeleteRequestBtn, false);
      }
    });
  }

  const confirmDeleteLogBtn = document.getElementById('confirm-delete-log-btn');
  if (confirmDeleteLogBtn) {
    confirmDeleteLogBtn.addEventListener('click', async () => {
      if (!pendingDeleteLogCreatedAt) return;
      setButtonLoading(confirmDeleteLogBtn, true, 'Removing...');
      try {
        await apiCall(`/admin/audit-logs/${encodeURIComponent(pendingDeleteLogCreatedAt)}`, 'DELETE');
        showToast('Audit log entry removed!', 'success');
        closeModal('modal-confirm-delete-log');
        pendingDeleteLogCreatedAt = null;
        await loadAdminAuditReport();
      } catch (_) {
      } finally {
        setButtonLoading(confirmDeleteLogBtn, false);
      }
    });
  }

  const assignForm = document.getElementById('admin-assign-form');
  if (assignForm) {
    assignForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const requestId = document.getElementById('assign-request-id').value;
      const technicianId = document.getElementById('select-technician').value;
      const btn = document.getElementById('assign-confirm-btn');
      setButtonLoading(btn, true, 'Assigning...');
      try {
        await apiCall('/admin/assign', 'POST', { requestId, technicianId });
        showToast(`Technician assigned to Request ${requestId}!`, 'success');
        closeModal('modal-assign-tech');
        await Promise.all([loadAdminRequests(), loadAdminDashboard()]);
      } catch (_) {
      } finally {
        setButtonLoading(btn, false);
      }
    });
  }

  const statusForm = document.getElementById('admin-status-form');
  if (statusForm) {
    statusForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const requestId = document.getElementById('status-update-request-id').value;
      const status = document.getElementById('status-update-select').value;
      const note = document.getElementById('status-update-note').value.trim();
      const btn = statusForm.querySelector('button[type="submit"]');
      setButtonLoading(btn, true, 'Updating...');
      try {
        await apiCall(`/admin/requests/${requestId}/status`, 'PATCH', { status, note });
        showToast(`Status updated to "${status}" for ${requestId}.`, 'success');
        closeModal('modal-admin-status');
        await Promise.all([loadAdminRequests(), loadAdminDashboard()]);
      } catch (_) {
      } finally {
        setButtonLoading(btn, false);
      }
    });
  }

  const createUserForm = document.getElementById('admin-create-user-form');
  if (createUserForm) {
    createUserForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const role = document.getElementById('user-role').value;
      const name = document.getElementById('user-name').value.trim();
      const email = document.getElementById('user-email').value.trim();
      const phone = document.getElementById('user-phone').value.trim();
      const address = document.getElementById('user-address').value.trim();
      const specialization = document.getElementById('user-specialization').value.trim();
      const password = document.getElementById('user-password').value.trim();
      const btn = createUserForm.querySelector('button[type="submit"]');

      setButtonLoading(btn, true, 'Creating User...');
      try {
        await apiCall('/admin/users', 'POST', {
          role,
          name,
          email,
          phone,
          address,
          specialization,
          password
        });
        showToast(`Successfully created new ${role} profile!`, 'success');
        closeModal('modal-create-user');
        createUserForm.reset();
        await Promise.all([loadAdminUsers(), loadAdminDashboard()]);
      } catch (_) {
      } finally {
        setButtonLoading(btn, false);
      }
    });
  }

  const smtpUserInput = document.getElementById('smtp-user');
  if (smtpUserInput) {
    smtpUserInput.addEventListener('blur', function () {
      const email = this.value.trim().toLowerCase();
      const hostField = document.getElementById('smtp-host');
      const portField = document.getElementById('smtp-port');
      const secureField = document.getElementById('smtp-secure');

      if (email.endsWith('@gmail.com')) {
        hostField.value = 'smtp.gmail.com';
        portField.value = '587';
        secureField.checked = false;
      } else if (
        email.endsWith('@outlook.com') ||
        email.endsWith('@hotmail.com') ||
        email.endsWith('@live.com')
      ) {
        hostField.value = 'smtp-mail.outlook.com';
        portField.value = '587';
        secureField.checked = false;
      } else if (email.endsWith('@yahoo.com')) {
        hostField.value = 'smtp.mail.yahoo.com';
        portField.value = '587';
        secureField.checked = false;
      }
    });
  }

  const emailConfigForm = document.getElementById('email-config-form');
  if (emailConfigForm) {
    emailConfigForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const smtpHost = document.getElementById('smtp-host').value.trim();
      const smtpPort = parseInt(document.getElementById('smtp-port').value, 10) || 587;
      const smtpUser = document.getElementById('smtp-user').value.trim();
      const smtpPass = document.getElementById('smtp-pass').value;
      const defaultFrom = document.getElementById('default-from').value.trim();
      const defaultAdminEmail = document.getElementById('default-admin-email').value.trim();
      const smtpSecure = smtpPort === 465;

      if (!smtpHost || smtpHost.includes('ethereal')) {
        return showToast('Please enter a valid SMTP host (e.g. smtp.gmail.com)', 'warning');
      }
      if (!smtpUser) {
        return showToast('SMTP Username / Email is required', 'warning');
      }

      const btn = emailConfigForm.querySelector('button[type="submit"]');
      setButtonLoading(btn, true, 'Saving...');
      try {
        await apiCall('/admin/email-config', 'POST', {
          smtpHost,
          smtpPort,
          smtpSecure,
          smtpUser,
          smtpPass,
          defaultFrom,
          defaultAdminEmail
        });
        showToast('SMTP settings saved! Click "Send Test Email" to verify.', 'success');
        loadEmailConfig();
      } catch (_) {
      } finally {
        setButtonLoading(btn, false);
      }
    });
  }
}

window.initAdminHandlers = initAdminHandlers;
window.loadAdminDashboard = loadAdminDashboard;
window.showDashboardStatDetails = showDashboardStatDetails;
window.loadAdminRequests = loadAdminRequests;
window.filterAdminRequests = filterAdminRequests;
window.changeAdminRequestsPage = changeAdminRequestsPage;
window.loadAdminUsers = loadAdminUsers;
window.filterAdminUsers = filterAdminUsers;
window.changeAdminUsersPage = changeAdminUsersPage;
window.deleteUser = deleteUser;
window.deleteRequest = deleteRequest;
window.deleteAuditLog = deleteAuditLog;
window.openStatusUpdateModal = openStatusUpdateModal;
window.openAssignModal = openAssignModal;
window.openCreateUserModal = openCreateUserModal;
window.toggleSpecializationField = toggleSpecializationField;
window.loadEmailConfig = loadEmailConfig;
window.testMailConnection = testMailConnection;
window.loadAdminEmailLogs = loadAdminEmailLogs;
window.filterEmailLogs = filterEmailLogs;
window.changeEmailLogsPage = changeEmailLogsPage;
window.loadAdminTechJobs = loadAdminTechJobs;
window.loadAdminAuditReport = loadAdminAuditReport;
window.filterAuditLogs = filterAuditLogs;
window.changeAuditLogsPage = changeAuditLogsPage;
window.openSettingsPasswordModal = openSettingsPasswordModal;
window.handleConfirmSettingsPassword = handleConfirmSettingsPassword;
