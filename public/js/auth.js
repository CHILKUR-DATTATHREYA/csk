// Authentication: Password login, Real-Time Email OTP login, Registration OTP, Password Reset OTP, Google Sign-In

let googlePendingToken = null;
let googlePendingEmail = null;
let googlePendingName = null;

const otpTimers = {
  registerCooldown: null,
  registerExpiry: null,
  loginCooldown: null,
  loginExpiry: null,
  resetCooldown: null,
  resetExpiry: null
};

function clearOtpTimers(prefix) {
  if (otpTimers[`${prefix}Cooldown`]) {
    clearInterval(otpTimers[`${prefix}Cooldown`]);
    otpTimers[`${prefix}Cooldown`] = null;
  }
  if (otpTimers[`${prefix}Expiry`]) {
    clearInterval(otpTimers[`${prefix}Expiry`]);
    otpTimers[`${prefix}Expiry`] = null;
  }
}

function startCooldownTimer(prefix, seconds, linkId, baseText) {
  const link = document.getElementById(linkId);
  if (!link) return;
  let remaining = seconds;

  const update = () => {
    if (remaining > 0) {
      link.style.pointerEvents = 'none';
      link.style.opacity = '0.55';
      link.innerHTML = `<i class="fa-solid fa-clock"></i> Resend in ${remaining}s`;
    } else {
      link.style.pointerEvents = 'auto';
      link.style.opacity = '1';
      link.innerHTML = `<i class="fa-solid fa-rotate-right"></i> ${baseText}`;
      clearInterval(otpTimers[`${prefix}Cooldown`]);
      otpTimers[`${prefix}Cooldown`] = null;
    }
  };

  if (otpTimers[`${prefix}Cooldown`]) clearInterval(otpTimers[`${prefix}Cooldown`]);
  update();
  otpTimers[`${prefix}Cooldown`] = setInterval(() => {
    remaining -= 1;
    update();
  }, 1000);
}

function startExpiryTimer(prefix, seconds, targetId) {
  const el = document.getElementById(targetId);
  if (!el) return;
  let remaining = seconds;

  const formatMmSs = (sec) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  const update = () => {
    if (remaining > 0) {
      el.innerText = `Code expires in ${formatMmSs(remaining)}`;
      el.style.color = remaining <= 60 ? 'var(--accent-danger)' : 'var(--text-secondary)';
    } else {
      el.innerText = 'Verification code expired. Please request a new code.';
      el.style.color = 'var(--accent-danger)';
      clearInterval(otpTimers[`${prefix}Expiry`]);
      otpTimers[`${prefix}Expiry`] = null;
    }
  };

  if (otpTimers[`${prefix}Expiry`]) clearInterval(otpTimers[`${prefix}Expiry`]);
  update();
  otpTimers[`${prefix}Expiry`] = setInterval(() => {
    remaining -= 1;
    update();
  }, 1000);
}

function switchAuthTab(type) {
  document.querySelectorAll('.auth-tab').forEach((tab) => tab.classList.remove('active'));
  document.getElementById('login-form').style.display = 'none';
  document.getElementById('login-otp-form').style.display = 'none';
  document.getElementById('register-form').style.display = 'none';
  document.getElementById('forgot-password-form').style.display = 'none';
  document.getElementById('about-us-container').style.display = 'none';

  const authTabs = document.querySelector('.auth-tabs');
  if (authTabs) authTabs.style.display = 'flex';

  if (type === 'login') {
    document.getElementById('tab-login').classList.add('active');
    document.getElementById('login-form').style.display = 'block';
  } else if (type === 'register') {
    document.getElementById('tab-register').classList.add('active');
    document.getElementById('register-form').style.display = 'block';
  } else if (type === 'about') {
    document.getElementById('tab-about').classList.add('active');
    document.getElementById('about-us-container').style.display = 'block';
  }
}

function completeLoginSession(res, welcomeMessage) {
  window.CSK.token = res.token;
  window.CSK.currentUser = res.user;

  localStorage.setItem('csk_token', res.token);
  localStorage.setItem('csk_user', JSON.stringify(res.user));

  closeModal('modal-auth');
  const overlay = document.getElementById('login-transition-overlay');
  if (overlay) overlay.classList.add('active');

  if (typeof window.setupHeader === 'function') window.setupHeader();
  connectSSE();

  setTimeout(() => {
    showToast(welcomeMessage || `Welcome back, ${res.user.name}!`, 'success');
    if (overlay) overlay.classList.remove('active');
    setTimeout(() => {
      if (typeof window.routeToDashboard === 'function') window.routeToDashboard();
    }, 350);
  }, 1400);
}

// Standard Password Login
function initAuthHandlers() {
  const loginForm = document.getElementById('login-form');
  if (loginForm) {
    loginForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = document.getElementById('login-email').value.trim();
      const password = document.getElementById('login-password').value.trim();
      const btn = document.getElementById('login-submit-btn');

      setButtonLoading(btn, true, 'Signing in...');
      await window.CSK.firebaseInitPromise;

      try {
        let idToken = null;
        if (window.CSK.firebaseAuthActive && window.CSK.auth) {
          try {
            const cred = await window.CSK.auth.signInWithEmailAndPassword(email, password);
            idToken = await cred.user.getIdToken();
          } catch (fbErr) {
            if (
              fbErr.code !== 'auth/user-not-found' &&
              fbErr.code !== 'auth/invalid-credential' &&
              fbErr.code !== 'auth/wrong-password'
            ) {
              showToast(fbErr.message, 'danger');
              return;
            }
          }
        }

        const res = await apiCall('/auth/login', 'POST', { email, password }, idToken, true);
        completeLoginSession(res, `Welcome back, ${res.user.name}!`);
      } catch (backendErr) {
        if (
          backendErr.status === 404 ||
          (backendErr.message && backendErr.message.toLowerCase().includes('not registered'))
        ) {
          showToast('This email is not registered. Please create an account.', 'warning');
          switchAuthTab('register');
          document.getElementById('reg-email').value = email;
        } else {
          showToast(backendErr.message || 'Sign in failed', 'danger');
        }
      } finally {
        setButtonLoading(btn, false);
      }
    });
  }

  const registerForm = document.getElementById('register-form');
  if (registerForm) {
    registerForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = document.getElementById('reg-name').value.trim();
      const email = document.getElementById('reg-email').value.trim();
      const phone = document.getElementById('reg-phone').value.trim();
      const address = document.getElementById('reg-address').value.trim();
      const password = document.getElementById('reg-password').value.trim();
      const code = document.getElementById('reg-otp').value.trim();

      if (!/^\d{6}$/.test(code)) {
        return showToast('Please enter the 6-digit verification code from your email.', 'warning');
      }

      const btn = document.getElementById('reg-verify-btn');
      setButtonLoading(btn, true, 'Verifying & Registering...');

      try {
        await window.CSK.firebaseInitPromise;
        await apiCall(
          '/auth/register',
          'POST',
          { name, email, phone, address, password, code, isGoogle: false },
          null,
          true
        );

        clearOtpTimers('register');
        showToast('Email verified and registration successful! Please sign in.', 'success');

        registerForm.reset();
        document.getElementById('register-step-details').style.display = 'block';
        document.getElementById('register-step-otp').style.display = 'none';

        switchAuthTab('login');
        document.getElementById('login-email').value = email;
      } catch (err) {
        if (err.message && err.message.toLowerCase().includes('already registered')) {
          showToast('Account already exists! Redirecting to login...', 'warning');
          switchAuthTab('login');
          document.getElementById('login-email').value = email;
        } else {
          showToast(err.message || 'OTP verification failed', 'danger');
        }
      } finally {
        setButtonLoading(btn, false);
      }
    });
  }

  const logoutBtn = document.getElementById('logout-btn');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', () => logout(false));
  }
}

// Registration OTP — Real-Time Email Only (NO auto-fill!)
async function sendVerificationCode() {
  const name = document.getElementById('reg-name').value.trim();
  const email = document.getElementById('reg-email').value.trim();
  const phone = document.getElementById('reg-phone').value.trim();
  const address = document.getElementById('reg-address').value.trim();
  const password = document.getElementById('reg-password').value.trim();

  if (!name || !email || !phone || !address || !password) {
    return showToast('All registration fields are required.', 'warning');
  }
  if (!validateEmailDomain(email)) {
    return showToast(
      `Supported email domains: ${window.CSK.ALLOWED_EMAIL_DOMAINS.map((d) => '@' + d).join(', ')}`,
      'warning'
    );
  }
  if (!validatePhoneNumber(phone)) {
    return showToast('Phone number must be exactly 10 digits.', 'warning');
  }
  if (password.length < 6) {
    return showToast('Password must be at least 6 characters long.', 'warning');
  }

  const btn = document.getElementById('reg-send-code-btn');
  setButtonLoading(btn, true, 'Sending Email OTP...');

  try {
    const res = await apiCall('/auth/send-verification', 'POST', { email }, null, true);

    document.getElementById('verification-email-target').innerText = email;
    document.getElementById('reg-otp').value = '';
    document.getElementById('register-step-details').style.display = 'none';
    document.getElementById('register-step-otp').style.display = 'block';
    document.getElementById('reg-otp').focus();

    startExpiryTimer('register', res.expiresInSeconds || 600, 'reg-otp-expiry');
    startCooldownTimer(
      'register',
      res.resendCooldownSeconds || 30,
      'reg-resend-link',
      'Resend Code'
    );
    showToast(res.message || 'Verification code sent to your email!', 'success');
  } catch (err) {
    if (err.retryAfterSeconds) {
      startCooldownTimer('register', err.retryAfterSeconds, 'reg-resend-link', 'Resend Code');
    }
    showToast(err.message || 'Failed to send verification email', 'danger');
  } finally {
    setButtonLoading(btn, false);
  }
}

function backToRegDetails(e) {
  if (e) e.preventDefault();
  clearOtpTimers('register');
  document.getElementById('register-step-otp').style.display = 'none';
  document.getElementById('register-step-details').style.display = 'block';
}

function resendVerificationCode(e) {
  if (e) e.preventDefault();
  sendVerificationCode();
}

// Passwordless Email OTP Login Flow
function showOtpLoginForm(e) {
  if (e) e.preventDefault();
  document.querySelector('.auth-tabs').style.display = 'none';
  document.getElementById('login-form').style.display = 'none';
  document.getElementById('register-form').style.display = 'none';
  document.getElementById('forgot-password-form').style.display = 'none';
  document.getElementById('login-otp-form').style.display = 'block';
  document.getElementById('login-otp-step-email').style.display = 'block';
  document.getElementById('login-otp-step-verify').style.display = 'none';
  document.getElementById('login-otp-email').value =
    document.getElementById('login-email').value.trim();
}

function cancelOtpLogin(e) {
  if (e) e.preventDefault();
  clearOtpTimers('login');
  document.getElementById('login-otp-form').style.display = 'none';
  document.getElementById('login-otp-form').reset();
  switchAuthTab('login');
}

async function sendLoginOtpCode() {
  const email = document.getElementById('login-otp-email').value.trim();
  if (!email) return showToast('Please enter your registered email address.', 'warning');

  const btn = document.getElementById('login-otp-send-btn');
  setButtonLoading(btn, true, 'Sending OTP...');

  try {
    const res = await apiCall('/auth/send-login-otp', 'POST', { email }, null, true);
    document.getElementById('login-otp-email-target').innerText = email;
    document.getElementById('login-otp-code').value = '';
    document.getElementById('login-otp-step-email').style.display = 'none';
    document.getElementById('login-otp-step-verify').style.display = 'block';
    document.getElementById('login-otp-code').focus();

    startExpiryTimer('login', res.expiresInSeconds || 600, 'login-otp-expiry');
    startCooldownTimer('login', res.resendCooldownSeconds || 30, 'login-otp-resend-link', 'Resend OTP');
    showToast(res.message || 'Login OTP sent to your email.', 'success');
  } catch (err) {
    if (err.retryAfterSeconds) {
      startCooldownTimer('login', err.retryAfterSeconds, 'login-otp-resend-link', 'Resend OTP');
    }
    showToast(err.message || 'Unable to send login OTP', 'danger');
  } finally {
    setButtonLoading(btn, false);
  }
}

async function handleVerifyLoginOtp(e) {
  if (e) e.preventDefault();
  const email = document.getElementById('login-otp-email').value.trim();
  const code = document.getElementById('login-otp-code').value.trim();

  if (!/^\d{6}$/.test(code)) {
    return showToast('Please enter the 6-digit OTP sent to your email.', 'warning');
  }

  const btn = document.getElementById('login-otp-verify-btn');
  setButtonLoading(btn, true, 'Verifying OTP...');

  try {
    const res = await apiCall('/auth/verify-login-otp', 'POST', { email, code }, null, true);
    clearOtpTimers('login');
    document.getElementById('login-otp-form').reset();
    document.getElementById('login-otp-form').style.display = 'none';
    completeLoginSession(res, `Welcome back, ${res.user.name}!`);
  } catch (err) {
    showToast(err.message || 'OTP verification failed', 'danger');
  } finally {
    setButtonLoading(btn, false);
  }
}

// Forgot Password / OTP Reset Flow
function showForgotPasswordForm(e) {
  if (e) e.preventDefault();
  document.querySelector('.auth-tabs').style.display = 'none';
  document.getElementById('login-form').style.display = 'none';
  document.getElementById('login-otp-form').style.display = 'none';
  document.getElementById('register-form').style.display = 'none';
  document.getElementById('forgot-password-form').style.display = 'block';
  document.getElementById('forgot-step-email').style.display = 'block';
  document.getElementById('forgot-step-verify').style.display = 'none';
  document.getElementById('forgot-email').value = document.getElementById('login-email').value.trim();
}

function cancelForgotPassword(e) {
  if (e) e.preventDefault();
  clearOtpTimers('reset');
  document.getElementById('forgot-password-form').style.display = 'none';
  document.getElementById('forgot-password-form').reset();
  switchAuthTab('login');
}

async function sendPasswordResetOtp() {
  const email = document.getElementById('forgot-email').value.trim();
  if (!email) return showToast('Email address is required.', 'warning');

  const btn = document.getElementById('forgot-send-btn');
  setButtonLoading(btn, true, 'Sending OTP...');

  try {
    const res = await apiCall('/auth/forgot-password', 'POST', { email }, null, true);
    document.getElementById('forgot-email-target').innerText = email;
    document.getElementById('forgot-otp-code').value = '';
    document.getElementById('forgot-new-password').value = '';
    document.getElementById('forgot-step-email').style.display = 'none';
    document.getElementById('forgot-step-verify').style.display = 'block';

    startExpiryTimer('reset', res.expiresInSeconds || 600, 'forgot-otp-expiry');
    startCooldownTimer('reset', res.resendCooldownSeconds || 30, 'forgot-resend-link', 'Resend OTP');
    showToast(res.message || 'Password reset OTP sent to your email.', 'success');
  } catch (err) {
    if (err.retryAfterSeconds) {
      startCooldownTimer('reset', err.retryAfterSeconds, 'forgot-resend-link', 'Resend OTP');
    }
    showToast(err.message || 'Failed to send reset OTP', 'danger');
  } finally {
    setButtonLoading(btn, false);
  }
}

async function handleForgotPassword(e) {
  if (e) e.preventDefault();
  const email = document.getElementById('forgot-email').value.trim();
  const code = document.getElementById('forgot-otp-code').value.trim();
  const newPassword = document.getElementById('forgot-new-password').value.trim();

  if (!/^\d{6}$/.test(code)) {
    return showToast('Please enter the 6-digit OTP code from your email.', 'warning');
  }
  if (newPassword.length < 6) {
    return showToast('New password must be at least 6 characters long.', 'warning');
  }

  const btn = document.getElementById('forgot-reset-btn');
  setButtonLoading(btn, true, 'Updating Password...');

  try {
    const res = await apiCall('/auth/reset-password', 'POST', { email, code, newPassword }, null, true);
    clearOtpTimers('reset');
    showToast(res.message || 'Password reset successfully!', 'success');
    cancelForgotPassword();
    document.getElementById('login-email').value = email;
  } catch (err) {
    showToast(err.message || 'Password reset failed', 'danger');
  } finally {
    setButtonLoading(btn, false);
  }
}

// Google Authentication
async function processGoogleFirebaseUser(googleUser) {
  const idToken = await googleUser.getIdToken();
  try {
    const res = await apiCall('/auth/login', 'POST', {}, idToken, true);
    completeLoginSession(res, `Welcome back, ${res.user.name}!`);
  } catch (backendErr) {
    if (
      backendErr.status === 404 ||
      (backendErr.message && backendErr.message.toLowerCase().includes('not registered'))
    ) {
      googlePendingToken = idToken;
      googlePendingEmail = googleUser.email;
      googlePendingName = googleUser.displayName || googleUser.email;
      openModal('modal-auth');
      showGoogleRegistration();
    } else {
      showToast(backendErr.message, 'danger');
    }
  }
}

async function handleGoogleSignIn() {
  await window.CSK.firebaseInitPromise;

  if (!window.CSK.firebaseAuthActive || !window.CSK.auth) {
    showToast('Google Sign-In requires Firebase credentials to be configured on the server.', 'warning');
    return;
  }

  const provider = new firebase.auth.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });

  const btn = document.getElementById('google-signin-btn');
  setButtonLoading(btn, true, 'Connecting...');

  try {
    const cred = await window.CSK.auth.signInWithPopup(provider);
    await processGoogleFirebaseUser(cred.user);
  } catch (fbErr) {
    if (fbErr.code === 'auth/popup-blocked') {
      showToast('Popup blocked. Redirecting to Google Sign-In...', 'info');
      await window.CSK.auth.signInWithRedirect(provider);
      return;
    }
    if (fbErr.code === 'auth/popup-closed-by-user' || fbErr.code === 'auth/cancelled-popup-request') {
      showToast('Google Sign-In was cancelled.', 'info');
    } else {
      showToast(fbErr.message || 'Google Authentication failed', 'danger');
    }
  } finally {
    setButtonLoading(btn, false);
  }
}

function showGoogleRegistration() {
  const authTabs = document.querySelector('.auth-tabs');
  if (authTabs) authTabs.style.display = 'none';

  document.getElementById('login-form').style.display = 'none';
  document.getElementById('login-otp-form').style.display = 'none';
  document.getElementById('register-form').style.display = 'none';
  document.getElementById('forgot-password-form').style.display = 'none';
  document.getElementById('about-us-container').style.display = 'none';

  document.getElementById('google-register-form').style.display = 'block';
  document.getElementById('google-reg-name-display').innerText = googlePendingName;
  document.getElementById('google-reg-phone').value = '';
  document.getElementById('google-reg-address').value = '';
}

function cancelGoogleRegister(e) {
  if (e) e.preventDefault();
  googlePendingToken = null;
  googlePendingEmail = null;
  googlePendingName = null;

  if (window.CSK.firebaseAuthActive && window.CSK.auth) {
    window.CSK.auth.signOut().catch(() => {});
  }

  document.getElementById('google-register-form').style.display = 'none';
  switchAuthTab('login');
}

async function handleGoogleRegisterSubmit(e) {
  e.preventDefault();
  const phone = document.getElementById('google-reg-phone').value.trim();
  const address = document.getElementById('google-reg-address').value.trim();

  if (!validatePhoneNumber(phone)) {
    return showToast('Phone number must be exactly 10 digits.', 'warning');
  }

  const btn = document.querySelector('#google-register-form button[type="submit"]');
  setButtonLoading(btn, true, 'Completing Registration...');

  try {
    await window.CSK.firebaseInitPromise;
    if (!window.CSK.firebaseAuthActive || !window.CSK.auth || !googlePendingToken) {
      throw new Error('Google authentication session is missing.');
    }

    const activeToken = window.CSK.auth.currentUser
      ? await window.CSK.auth.currentUser.getIdToken()
      : googlePendingToken;

    await apiCall(
      '/auth/register',
      'POST',
      { name: googlePendingName, email: googlePendingEmail, phone, address, isGoogle: true },
      activeToken,
      true
    );

    const res = await apiCall('/auth/login', 'POST', {}, activeToken, true);
    document.getElementById('google-register-form').style.display = 'none';
    switchAuthTab('login');
    completeLoginSession(res, `Welcome, ${res.user.name}!`);
  } catch (err) {
    showToast(err.message || 'Failed to complete registration', 'danger');
  } finally {
    setButtonLoading(btn, false);
  }
}

async function handleChangePassword(e) {
  if (e) e.preventDefault();
  const oldPassword = document.getElementById('chg-old-password').value.trim();
  const newPassword = document.getElementById('chg-new-password').value.trim();
  const confirmPassword = document.getElementById('chg-confirm-password').value.trim();

  if (!oldPassword || !newPassword || !confirmPassword) {
    return showToast('All fields are required.', 'warning');
  }
  if (newPassword.length < 6) {
    return showToast('New password must be at least 6 characters long.', 'warning');
  }
  if (newPassword !== confirmPassword) {
    return showToast('New passwords do not match.', 'warning');
  }

  const btn = document.querySelector('#change-password-form button[type="submit"]');
  setButtonLoading(btn, true, 'Updating...');

  try {
    const result = await apiCall('/auth/change-password', 'POST', { oldPassword, newPassword });
    showToast(result.message || 'Password changed successfully!', 'success');
    closeModal('modal-change-password');
    document.getElementById('change-password-form').reset();
  } catch (_) {
    // Error toast handled by apiCall
  } finally {
    setButtonLoading(btn, false);
  }
}

function logout(silent = false) {
  window.CSK.token = null;
  window.CSK.currentUser = null;
  window.CSK.activeRequests = [];
  window.CSK.allUsers = [];
  localStorage.removeItem('csk_token');
  localStorage.removeItem('csk_user');

  clearOtpTimers('register');
  clearOtpTimers('login');
  clearOtpTimers('reset');

  if (window.CSK.firebaseAuthActive && window.CSK.auth) {
    window.CSK.auth.signOut().catch(() => {});
  }

  if (window.CSK.eventSource) {
    window.CSK.eventSource.close();
    window.CSK.eventSource = null;
  }

  const userInfo = document.getElementById('header-user-info');
  const sidebar = document.getElementById('app-sidebar');
  const signinBtn = document.getElementById('header-signin-btn');

  if (userInfo) userInfo.style.display = 'none';
  if (sidebar) sidebar.style.display = 'none';
  if (signinBtn) signinBtn.style.display = 'inline-flex';

  ['login-form', 'login-otp-form', 'register-form', 'forgot-password-form'].forEach((id) => {
    const form = document.getElementById(id);
    if (form) form.reset();
  });

  const detailsStep = document.getElementById('register-step-details');
  const otpStep = document.getElementById('register-step-otp');
  const googleRegForm = document.getElementById('google-register-form');

  if (detailsStep) detailsStep.style.display = 'block';
  if (otpStep) otpStep.style.display = 'none';
  if (googleRegForm) googleRegForm.style.display = 'none';

  switchAuthTab('login');
  closeModal('modal-auth');
  if (typeof window.showView === 'function') window.showView('auth');
  if (!silent) showToast('Logged out successfully', 'info');
}

window.initAuthHandlers = initAuthHandlers;
window.switchAuthTab = switchAuthTab;
window.sendVerificationCode = sendVerificationCode;
window.backToRegDetails = backToRegDetails;
window.resendVerificationCode = resendVerificationCode;
window.showOtpLoginForm = showOtpLoginForm;
window.cancelOtpLogin = cancelOtpLogin;
window.sendLoginOtpCode = sendLoginOtpCode;
window.handleVerifyLoginOtp = handleVerifyLoginOtp;
window.showForgotPasswordForm = showForgotPasswordForm;
window.cancelForgotPassword = cancelForgotPassword;
window.sendPasswordResetOtp = sendPasswordResetOtp;
window.handleForgotPassword = handleForgotPassword;
window.processGoogleFirebaseUser = processGoogleFirebaseUser;
window.handleGoogleSignIn = handleGoogleSignIn;
window.cancelGoogleRegister = cancelGoogleRegister;
window.handleGoogleRegisterSubmit = handleGoogleRegisterSubmit;
window.handleChangePassword = handleChangePassword;
window.logout = logout;
