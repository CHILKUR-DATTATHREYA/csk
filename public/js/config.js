// Shared application state, constants, and validation utilities

window.CSK = {
  API_BASE: '/api',
  ALLOWED_EMAIL_DOMAINS: [
    'gmail.com',
    'outlook.com',
    'yahoo.com',
    'hotmail.com',
    'icloud.com',
    'csk.com',
    'live.com',
    'msn.com',
    'aol.com',
    'zoho.com',
    'protonmail.com',
    'proton.me'
  ],
  token: localStorage.getItem('csk_token') || null,
  currentUser: (() => {
    try {
      return JSON.parse(localStorage.getItem('csk_user')) || null;
    } catch (_) {
      return null;
    }
  })(),
  activeRequests: [],
  allUsers: [],
  auditLogs: [],
  emailLogs: [],
  eventSource: null,
  currentActiveView: 'auth',
  firebaseAuthActive: false,
  auth: null,
  firebaseInitPromise: null
};

function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function validateEmailDomain(email) {
  const parts = String(email || '').trim().split('@');
  if (parts.length !== 2 || !parts[0]) return false;
  return window.CSK.ALLOWED_EMAIL_DOMAINS.includes(parts[1].toLowerCase());
}

function validatePhoneNumber(phone) {
  return /^[0-9]{10}$/.test(String(phone || '').trim());
}

function formatDateTimeIST(isoString) {
  if (!isoString) return 'N/A';
  return new Date(isoString).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'short'
  });
}

function formatDateIST(isoString) {
  if (!isoString) return 'N/A';
  return new Date(isoString).toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    year: 'numeric'
  });
}

function statusBadgeClass(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'new') return 'badge-new';
  if (s === 'assigned') return 'badge-assigned';
  if (s.includes('inspection')) return 'badge-inspection';
  if (s.includes('waiting')) return 'badge-waiting';
  if (s === 'approved') return 'badge-approved';
  if (s.includes('progress')) return 'badge-progress';
  if (s.includes('completed')) return 'badge-completed';
  if (s.includes('invoice')) return 'badge-invoice';
  if (s === 'closed') return 'badge-closed';
  return 'badge-assigned';
}

window.escapeHtml = escapeHtml;
window.validateEmailDomain = validateEmailDomain;
window.validatePhoneNumber = validatePhoneNumber;
window.formatDateTimeIST = formatDateTimeIST;
window.formatDateIST = formatDateIST;
window.statusBadgeClass = statusBadgeClass;
