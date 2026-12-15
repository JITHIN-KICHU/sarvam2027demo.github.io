/**
 * SARVAM 2027 — Student Login Page Controller (Phase 09 Supabase Auth Integration)
 * Resolves PRN server-side via `auth-service` Edge Function without exposing any
 * public PRN-to-email directory, enforces mandatory first-time account activation,
 * blocks inactive accounts, and establishes genuine Supabase Auth sessions.
 */

import {
  clearActivationContext,
  clearAuthAlert,
  clearFieldError,
  initAuthShell,
  renderAuthAlert,
  saveActivationContext,
  setFieldError,
  setFormSubmitting,
  validatePRN,
  validateRequiredPassword,
} from '../auth-utils.js';
import { getAuthenticatedStudentProfile } from '../student-data.js';
import {
  getSupabaseClient,
  invokeEdgeFunction,
  isSupabaseConfigured,
} from '../supabase-client.js';

const ALLOWED_PORTAL_REDIRECTS = new Set([
  'dashboard.html',
  'programmes.html',
  'participation.html',
  'schedule.html',
  'scores.html',
  'certificates.html',
  'notifications.html',
  'profile.html',
  'privacy-security.html',
]);

function resolveSafeStudentRedirect() {
  try {
    const params = new URLSearchParams(window.location.search);
    const candidate = (params.get('redirect') || '').trim();
    if (ALLOWED_PORTAL_REDIRECTS.has(candidate)) {
      return candidate;
    }
  } catch {
    // Ignore malformed query string
  }
  return 'dashboard.html';
}

async function initStudentLoginPage() {
  initAuthShell();

  const form = document.getElementById('student-login-form');
  const prnInput = document.getElementById('student-prn');
  const prnError = document.getElementById('prn-error');
  const passwordInput = document.getElementById('student-password');
  const passwordError = document.getElementById('password-error');
  const submitBtn = document.getElementById('login-submit-btn');
  const alertSlot = document.getElementById('login-alert');

  if (!form || !prnInput || !passwordInput) return;

  // Render contextual security notices when redirected from protected pages or reset completion
  try {
    const params = new URLSearchParams(window.location.search);
    const reason = params.get('reason');
    if (reason === 'auth_required') {
      renderAuthAlert(alertSlot, 'session-required', {
        title: 'Sign-In Required',
        message: 'Please sign in with your Permanent Register Number and password to access your private Student Portal.',
      });
    } else if (reason === 'password_reset') {
      renderAuthAlert(alertSlot, 'password-updated', {
        verifiedBackendResponse: true,
        title: 'Password Reset Complete',
        message: 'Your personal password has been updated and prior sessions were signed out. Please sign in with your new password.',
      });
    } else if (reason === 'inactive') {
      renderAuthAlert(alertSlot, 'account-unavailable');
    } else if (reason === 'student_only') {
      renderAuthAlert(alertSlot, 'session-required', {
        title: 'Student Account Required',
        message: 'The Student Portal is restricted to active student accounts.',
      });
    }
  } catch {
    // Ignore query parse failures
  }

  prnInput.addEventListener('input', () => {
    clearFieldError(prnInput, prnError);
    clearAuthAlert(alertSlot);
  });

  passwordInput.addEventListener('input', () => {
    clearFieldError(passwordInput, passwordError);
    clearAuthAlert(alertSlot);
  });

  // Check in background whether an already-authenticated activated student session exists
  if (isSupabaseConfigured()) {
    getAuthenticatedStudentProfile()
      .then((existing) => {
        if (existing.authenticated) {
          window.location.replace(resolveSafeStudentRedirect());
        }
      })
      .catch(() => {});
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (form.dataset.submitting === 'true') return;

    clearAuthAlert(alertSlot);

    // Preserve PRN as raw text (keeps leading zeros; does not assume fixed length).
    const prnResult = validatePRN(prnInput.value);
    const pwResult = validateRequiredPassword(passwordInput.value, 'password');

    let firstInvalid = null;

    if (!prnResult.valid) {
      setFieldError(prnInput, prnError, prnResult.message);
      firstInvalid = firstInvalid || prnInput;
    } else {
      clearFieldError(prnInput, prnError);
    }

    if (!pwResult.valid) {
      setFieldError(passwordInput, passwordError, pwResult.message);
      firstInvalid = firstInvalid || passwordInput;
    } else {
      clearFieldError(passwordInput, passwordError);
    }

    if (firstInvalid) {
      firstInvalid.focus();
      return;
    }

    if (!isSupabaseConfigured()) {
      renderAuthAlert(alertSlot, 'service-unavailable', {
        title: 'Supabase Connection Not Configured',
        message:
          'Public Supabase project configuration is missing. No credentials were stored or transmitted.',
      });
      return;
    }

    setFormSubmitting(form, submitBtn, true, 'Signing in...');

    const res = await invokeEdgeFunction('auth-service', {
      action: 'login',
      prn: prnResult.value,
      password: passwordInput.value,
    });

    if (!res.ok) {
      setFormSubmitting(form, submitBtn, false);
      if (res.code === 'INVALID_CREDENTIALS') {
        renderAuthAlert(alertSlot, 'invalid-credentials');
      } else if (res.code === 'ACCOUNT_INACTIVE') {
        renderAuthAlert(alertSlot, 'account-unavailable', { message: res.message });
      } else if (res.code === 'RATE_LIMITED' || res.code === 'COOLDOWN_ACTIVE') {
        renderAuthAlert(alertSlot, 'rate-limited', { message: res.message });
      } else if (res.code === 'NETWORK_ERROR' || res.code === 'REQUEST_TIMEOUT') {
        renderAuthAlert(alertSlot, 'network-error', { message: res.message });
      } else {
        renderAuthAlert(alertSlot, 'service-unavailable', { message: res.message });
      }
      return;
    }

    // First-time unactivated student -> bound OTP stage (ZERO Supabase JWT returned yet)
    if (res.data?.status === 'ACTIVATION_REQUIRED') {
      passwordInput.value = '';
      saveActivationContext({
        activationTxId: res.data.activationTxId,
        stage: 'otp',
        token: res.data.activationToken,
        maskedEmail: res.data.maskedEmail,
        expiresAt: res.data.expiresAt,
        resendAvailableAt: res.data.resendAvailableAt,
      });
      window.location.href = 'verify-otp.html';
      return;
    }

    // Activated & active student -> persist genuine Supabase Auth session
    if (res.data?.status === 'AUTHENTICATED' && res.data.session?.access_token) {
      passwordInput.value = '';
      clearActivationContext();
      try {
        const client = await getSupabaseClient();
        if (!client) throw new Error('Supabase client unavailable');
        const { error } = await client.auth.setSession({
          access_token: res.data.session.access_token,
          refresh_token: res.data.session.refresh_token,
        });
        if (error) throw error;
        window.location.replace(resolveSafeStudentRedirect());
        return;
      } catch {
        setFormSubmitting(form, submitBtn, false);
        renderAuthAlert(alertSlot, 'service-unavailable', {
          message: 'Unable to initialize your authenticated browser session. Please try again.',
        });
        return;
      }
    }

    setFormSubmitting(form, submitBtn, false);
    renderAuthAlert(alertSlot, 'service-unavailable');
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initStudentLoginPage, { once: true });
} else {
  initStudentLoginPage();
}
