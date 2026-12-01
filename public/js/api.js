// API request helper, Firebase initialization, and real-time SSE client

window.CSK.firebaseInitPromise = fetch(`${window.CSK.API_BASE}/firebase-config`, { cache: 'no-store' })
  .then((res) => {
    if (res.ok) return res.json();
    throw new Error('Firebase config not active');
  })
  .then(async (config) => {
    if (typeof firebase !== 'undefined' && config && config.apiKey) {
      firebase.initializeApp(config);
      window.CSK.auth = firebase.auth();
      window.CSK.firebaseAuthActive = true;

      try {
        const redirectResult = await window.CSK.auth.getRedirectResult();
        if (redirectResult && redirectResult.user && typeof window.processGoogleFirebaseUser === 'function') {
          await window.processGoogleFirebaseUser(redirectResult.user);
        }
      } catch (redirectErr) {
        console.error('Firebase redirect sign-in error:', redirectErr);
        showToast(redirectErr.message || 'Google Sign-In redirect failed', 'danger');
      }
    }
  })
  .catch(() => {
    window.CSK.firebaseAuthActive = false;
  });

async function apiCall(
  endpoint,
  method = 'GET',
  body = null,
  customToken = null,
  suppressToast = false,
  isRetry = false
) {
  const headers = {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-cache'
  };

  const activeToken = customToken || window.CSK.token;
  if (activeToken) {
    headers.Authorization = `Bearer ${activeToken}`;
  }

  const config = {
    method,
    headers,
    cache: 'no-store'
  };

  if (body !== null && body !== undefined) {
    config.body = JSON.stringify(body);
  }

  try {
    const response = await fetch(`${window.CSK.API_BASE}${endpoint}`, config);
    const rawText = await response.text();
    let data = {};
    if (rawText) {
      try {
        data = JSON.parse(rawText);
      } catch (_) {
        data = {
          error: response.ok ? 'Invalid server response' : `Server error (${response.status})`
        };
      }
    }

    if (!response.ok) {
      if (
        response.status === 401 &&
        !isRetry &&
        !customToken &&
        window.CSK.token &&
        window.CSK.firebaseAuthActive &&
        window.CSK.auth &&
        window.CSK.auth.currentUser
      ) {
        try {
          const freshToken = await window.CSK.auth.currentUser.getIdToken(true);
          window.CSK.token = freshToken;
          localStorage.setItem('csk_token', freshToken);
          return await apiCall(endpoint, method, body, freshToken, suppressToast, true);
        } catch (_) {
          // Fall through to logout
        }
      }

      if (
        response.status === 401 &&
        window.CSK.token &&
        !endpoint.startsWith('/auth/login') &&
        !endpoint.startsWith('/auth/register') &&
        !endpoint.startsWith('/auth/verify-login-otp')
      ) {
        if (typeof window.logout === 'function') {
          window.logout(true);
        }
      }

      const err = new Error(data.error || `Request failed (${response.status})`);
      err.status = response.status;
      err.retryAfterSeconds = data.retryAfterSeconds;
      throw err;
    }

    return data;
  } catch (error) {
    if (!suppressToast) {
      showToast(error.message || 'Network request failed', 'danger');
    }
    throw error;
  }
}

function connectSSE() {
  if (window.CSK.eventSource) {
    window.CSK.eventSource.close();
  }

  const es = new EventSource(`${window.CSK.API_BASE}/notifications/sse`);
  window.CSK.eventSource = es;

  es.onmessage = (event) => {
    try {
      const payload = JSON.parse(event.data);
      const { type, message, details = {} } = payload;
      const user = window.CSK.currentUser;
      if (!user) return;

      // Immediately revoke active browser session if this user was permanently deleted
      if (type === 'USER_DELETED' && details.userId === user.id) {
        showToast('Your account has been removed by an administrator.', 'danger');
        if (typeof window.logout === 'function') {
          window.logout(true);
        }
        return;
      }

      let shouldAlert = false;
      if (user.role === 'admin') {
        shouldAlert = true;
      } else if (user.role === 'technician') {
        if (details.assignedTechId === user.id || details.technicianId === user.id) {
          shouldAlert = true;
        }
      } else if (user.role === 'customer') {
        if (details.customerId === user.id) {
          shouldAlert = true;
        }
      }

      if (shouldAlert) {
        let alertType = 'info';
        if (type.includes('COMPLETED') || type.includes('APPROVED')) alertType = 'success';
        if (type.includes('NEW') || type.includes('UPLOADED')) alertType = 'warning';
        if (type.includes('DELETED')) alertType = 'warning';

        showToast(message, alertType);
        if (typeof window.refreshActiveDashboard === 'function') {
          window.refreshActiveDashboard();
        }
      }
    } catch (_) {
      // Ignore malformed SSE message
    }
  };

  es.onerror = () => {
    // Browser EventSource automatically retries
  };
}

window.apiCall = apiCall;
window.connectSSE = connectSSE;
