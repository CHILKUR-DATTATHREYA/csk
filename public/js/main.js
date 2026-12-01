// App Bootstrap, Live Session Validation, Routing & Sidebar Navigation

function showView(viewId) {
  window.CSK.currentActiveView = viewId;
  document.querySelectorAll('.view-section').forEach((view) => view.classList.remove('active'));

  const targetView = document.getElementById(`view-${viewId}`);
  if (targetView) targetView.classList.add('active');

  document.querySelectorAll('.menu-item').forEach((item) => {
    item.classList.remove('active');
    if (item.getAttribute('onclick')?.includes(`'${viewId}'`)) {
      item.classList.add('active');
    }
  });
}

function setupHeader() {
  const userInfo = document.getElementById('header-user-info');
  const signinBtn = document.getElementById('header-signin-btn');
  const user = window.CSK.currentUser;

  if (user) {
    userInfo.style.display = 'flex';
    if (signinBtn) signinBtn.style.display = 'none';
    document.getElementById('user-display-name').innerText = user.name;
    document.getElementById('user-display-role').innerText = user.role;

    const adminSettingsBtn = document.getElementById('admin-settings-btn');
    if (adminSettingsBtn) {
      adminSettingsBtn.style.display = user.role === 'admin' ? 'inline-flex' : 'none';
    }
  } else {
    userInfo.style.display = 'none';
    if (signinBtn) signinBtn.style.display = 'inline-flex';
  }
}

function updateSidebar(role) {
  const menuLinks = document.getElementById('sidebar-menu-links');
  let html = '';

  if (role === 'admin') {
    html = `
      <a class="menu-item active" onclick="showView('admin-dashboard'); loadAdminDashboard();">
        <i class="fa-solid fa-chart-line"></i> Dashboard Stats
      </a>
      <a class="menu-item" onclick="showView('admin-requests'); loadAdminRequests();">
        <i class="fa-solid fa-wrench"></i> Service Requests
      </a>
      <a class="menu-item" onclick="showView('admin-users'); loadAdminUsers();">
        <i class="fa-solid fa-users-gear"></i> Manage Users
      </a>
      <a class="menu-item" onclick="showView('admin-tech-jobs'); loadAdminTechJobs();">
        <i class="fa-solid fa-toolbox"></i> My Tech Jobs
      </a>
      <a class="menu-item" onclick="showView('admin-email-logs'); loadAdminEmailLogs();">
        <i class="fa-solid fa-envelope-circle-check"></i> Email Logs
      </a>
      <a class="menu-item" onclick="showView('admin-audit-report'); loadAdminAuditReport();">
        <i class="fa-solid fa-clock-rotate-left"></i> Audit Report
      </a>
    `;
  } else if (role === 'technician') {
    html = `
      <a class="menu-item active" onclick="showView('tech-dashboard'); loadTechDashboard();">
        <i class="fa-solid fa-list-check"></i> Assigned Jobs
      </a>
    `;
  } else if (role === 'customer') {
    html = `
      <a class="menu-item active" onclick="showView('customer-dashboard'); loadCustomerDashboard();">
        <i class="fa-solid fa-house-user"></i> My Dashboard
      </a>
    `;
  }

  menuLinks.innerHTML = html;
}

function routeToDashboard() {
  const user = window.CSK.currentUser;
  if (!user) return showView('auth');

  document.getElementById('app-sidebar').style.display = 'flex';
  updateSidebar(user.role);

  if (user.role === 'admin') {
    showView('admin-dashboard');
    loadAdminDashboard();
  } else if (user.role === 'technician') {
    showView('tech-dashboard');
    loadTechDashboard();
  } else if (user.role === 'customer') {
    showView('customer-dashboard');
    loadCustomerDashboard();
  }
}

function refreshActiveDashboard() {
  const user = window.CSK.currentUser;
  if (!user) return;
  const view = window.CSK.currentActiveView;

  if (user.role === 'admin') {
    if (view === 'admin-dashboard') loadAdminDashboard();
    if (view === 'admin-requests') loadAdminRequests();
    if (view === 'admin-users') loadAdminUsers();
    if (view === 'admin-email-logs') loadAdminEmailLogs();
    if (view === 'admin-tech-jobs') loadAdminTechJobs();
    if (view === 'admin-audit-report') loadAdminAuditReport();
  } else if (user.role === 'technician') {
    loadTechDashboard();
  } else if (user.role === 'customer') {
    loadCustomerDashboard();
  }
}

async function verifyPersistedSession() {
  if (!window.CSK.token || !window.CSK.currentUser) return false;
  try {
    const res = await apiCall('/auth/me', 'GET', null, null, true);
    if (res && res.user) {
      window.CSK.currentUser = res.user;
      localStorage.setItem('csk_user', JSON.stringify(res.user));
      return true;
    }
  } catch (_) {
    // Deleted or expired account is cleared by apiCall/logout
  }
  logout(true);
  return false;
}

window.addEventListener('DOMContentLoaded', () => {
  initThemeToggle();
  initAuthHandlers();
  initAdminHandlers();
  initTechnicianHandlers();
  initCustomerHandlers();

  const hasSavedSession = Boolean(window.CSK.token && window.CSK.currentUser);
  const introDuration = hasSavedSession ? 700 : 1800;

  const sessionCheckPromise = hasSavedSession ? verifyPersistedSession() : Promise.resolve(false);

  setTimeout(async () => {
    const intro = document.getElementById('intro-screen');
    const appContainer = document.getElementById('app-container');
    const isValidSession = await sessionCheckPromise;

    intro.style.transition = 'opacity 0.4s ease-out';
    intro.style.opacity = '0';

    setTimeout(() => {
      intro.style.display = 'none';
      appContainer.classList.add('active');

      if (isValidSession && window.CSK.currentUser) {
        setupHeader();
        connectSSE();
        routeToDashboard();
      } else {
        setupHeader();
        showView('auth');
      }
    }, 400);
  }, introDuration);
});

window.showView = showView;
window.setupHeader = setupHeader;
window.routeToDashboard = routeToDashboard;
window.refreshActiveDashboard = refreshActiveDashboard;
