// UI helpers: modals, toasts, theme toggle, loading states, empty states, pagination

function openModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.add('active');
}

function closeModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.remove('active');
}

function showToast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;

  let icon = 'fa-circle-info';
  if (type === 'success') icon = 'fa-circle-check';
  if (type === 'warning') icon = 'fa-triangle-exclamation';
  if (type === 'danger') icon = 'fa-circle-xmark';

  const titles = {
    success: 'Success',
    warning: 'Attention',
    danger: 'Error',
    info: 'System Update'
  };

  toast.innerHTML = `
    <div class="toast-icon"><i class="fa-solid ${icon}"></i></div>
    <div class="toast-content">
      <h5>${titles[type] || 'System Update'}</h5>
      <p>${escapeHtml(message)}</p>
    </div>
  `;
  container.appendChild(toast);

  setTimeout(() => {
    toast.style.transition = 'opacity 0.35s ease-out, transform 0.35s ease-out';
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(16px)';
    setTimeout(() => toast.remove(), 350);
  }, 4500);
}

function setButtonLoading(btn, isLoading, loadingText = 'Please wait...') {
  if (!btn) return;
  if (isLoading) {
    if (!btn.dataset.origHtml) {
      btn.dataset.origHtml = btn.innerHTML;
    }
    btn.disabled = true;
    btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> ${escapeHtml(loadingText)}`;
  } else {
    btn.disabled = false;
    if (btn.dataset.origHtml) {
      btn.innerHTML = btn.dataset.origHtml;
      delete btn.dataset.origHtml;
    }
  }
}

function renderEmptyRow(colspan, icon, title, subtitle = '') {
  return `
    <tr>
      <td colspan="${colspan}" class="empty-state-cell">
        <div class="empty-state">
          <i class="fa-solid ${icon}"></i>
          <div class="empty-state-title">${escapeHtml(title)}</div>
          ${subtitle ? `<div class="empty-state-sub">${escapeHtml(subtitle)}</div>` : ''}
        </div>
      </td>
    </tr>
  `;
}

function paginateItems(items, page, pageSize = 8) {
  const totalItems = items.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const start = (safePage - 1) * pageSize;
  return {
    slice: items.slice(start, start + pageSize),
    page: safePage,
    totalPages,
    totalItems
  };
}

function renderPaginationControls(containerId, page, totalPages, totalItems, onPageChangeFnName) {
  const container = document.getElementById(containerId);
  if (!container) return;

  if (totalItems === 0 || totalPages <= 1) {
    container.innerHTML = totalItems > 0
      ? `<span class="pagination-info">Showing ${totalItems} record${totalItems === 1 ? '' : 's'}</span>`
      : '';
    return;
  }

  container.innerHTML = `
    <span class="pagination-info">Page ${page} of ${totalPages} (${totalItems} total)</span>
    <div class="pagination-buttons">
      <button type="button" class="btn-page" ${page <= 1 ? 'disabled' : ''} onclick="${onPageChangeFnName}(${page - 1})">
        <i class="fa-solid fa-chevron-left"></i> Prev
      </button>
      <button type="button" class="btn-page" ${page >= totalPages ? 'disabled' : ''} onclick="${onPageChangeFnName}(${page + 1})">
        Next <i class="fa-solid fa-chevron-right"></i>
      </button>
    </div>
  `;
}

function updateThemeIcon(theme) {
  const themeToggleBtn = document.getElementById('theme-toggle');
  if (!themeToggleBtn) return;
  const iconNode = themeToggleBtn.querySelector('i');
  if (!iconNode) return;
  iconNode.className = theme === 'dark' ? 'fa-solid fa-sun' : 'fa-solid fa-moon';
}

function initThemeToggle() {
  const savedTheme = localStorage.getItem('csk_theme') || 'light';
  document.documentElement.setAttribute('data-theme', savedTheme);
  updateThemeIcon(savedTheme);

  const btn = document.getElementById('theme-toggle');
  if (btn) {
    btn.addEventListener('click', () => {
      const current = document.documentElement.getAttribute('data-theme');
      const next = current === 'light' ? 'dark' : 'light';
      document.documentElement.setAttribute('data-theme', next);
      localStorage.setItem('csk_theme', next);
      updateThemeIcon(next);
      showToast(`Switched to ${next === 'light' ? 'Light' : 'Dark'} Mode`, 'info');
    });
  }
}

window.openModal = openModal;
window.closeModal = closeModal;
window.showToast = showToast;
window.setButtonLoading = setButtonLoading;
window.renderEmptyRow = renderEmptyRow;
window.paginateItems = paginateItems;
window.renderPaginationControls = renderPaginationControls;
window.initThemeToggle = initThemeToggle;
