/**
 * SARVAM 2027 — Student Portal Privacy & Security Controller (Phase 04–09)
 * Exclusive operational home for authenticated student Change Password:
 *   Student Dashboard -> Profile -> Privacy & Security.
 * Verifies current password server-side via `auth-service`, rotates active sessions,
 * updates `min_valid_token_iat`, and dispatches a Brevo password change confirmation email.
 * AI assistant remains disabled on this sensitive security page.
 */

import {
  clearAuthAlert,
  clearFieldError,
  initPasswordStrengthUI,
  initPasswordToggles,
  renderAuthAlert,
  setFieldError,
  setFormSubmitting,
  validateNewPasswordPair,
  validateRequiredPassword,
} from '../auth-utils.js';
import {
  clearCachedStudentProfile,
  fetchStudentProfileData,
} from '../student-data.js';
import { applyStudentIdentity, initStudentShell } from '../student-shell.js';
import {
  getCurrentSession,
  getSupabaseClient,
  invokeEdgeFunction,
} from '../supabase-client.js';

async function initPrivacySecurityPage() {
  initStudentShell({ showAssistant: false });
  initPasswordToggles(document);

  const { student } = await fetchStudentProfileData();
  applyStudentIdentity(student);

  const emailStatusEl = document.getElementById('sec-email-status');
  if (emailStatusEl) {
    emailStatusEl.textContent = student.authenticated
      ? student.emailVerified
        ? 'Verified'
        : 'Verification Required'
      : 'Pending Authentication';
  }

  const form = document.getElementById('portal-change-password-form');
  const fieldset = document.getElementById('portal-sec-fieldset');
  const gateSlot = document.getElementById('portal-sec-gate');
  const alertSlot = document.getElementById('portal-sec-alert');
  const currentInput = document.getElementById('sec-current-password');
  const newInput = document.getElementById('sec-new-password');
  const confirmInput = document.getElementById('sec-confirm-password');
  const currentError = document.getElementById('sec-current-error');
  const newError = document.getElementById('sec-new-error');
  const confirmError = document.getElementById('sec-confirm-error');
  const submitBtn = document.getElementById('sec-submit-btn');

  if (fieldset) fieldset.disabled = !student.authenticated;
  if (!student.authenticated) {
    renderAuthAlert(gateSlot, 'session-required', {
      title: 'Authenticated Student Session Required',
      message:
        'Password updates require an active authenticated student session and server-side verification of your current password. Without a verified session, password modification is disabled.',
      actions: [{ label: 'Sign In via Student Login', href: 'login.html', variant: 'primary' }],
    });
  } else {
    clearAuthAlert(gateSlot);
  }

  if (!form || !currentInput || !newInput || !confirmInput) return;

  initPasswordStrengthUI({
    passwordInput: newInput,
    confirmInput,
    barsEl: document.getElementById('sec-strength-bars'),
    labelEl: document.getElementById('sec-strength-label'),
    ruleElements: {
      minLength: document.getElementById('sec-rule-length'),
      variety: document.getElementById('sec-rule-variety'),
      passphrase: document.getElementById('sec-rule-passphrase'),
      match: document.getElementById('sec-rule-match'),
    },
  });

  currentInput.addEventListener('input', () => {
    clearFieldError(currentInput, currentError);
    clearAuthAlert(alertSlot);
  });

  newInput.addEventListener('input', () => {
    clearFieldError(newInput, newError);
    clearAuthAlert(alertSlot);
  });

  confirmInput.addEventListener('input', () => {
    clearFieldError(confirmInput, confirmError);
    clearAuthAlert(alertSlot);
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (fieldset?.disabled || form.dataset.submitting === 'true') return;

    clearAuthAlert(alertSlot);
    clearFieldError(currentInput, currentError);
    clearFieldError(newInput, newError);
    clearFieldError(confirmInput, confirmError);

    const curCheck = validateRequiredPassword(currentInput.value, 'current password');
    if (!curCheck.valid) {
      setFieldError(currentInput, currentError, curCheck.message);
      currentInput.focus();
      return;
    }

    const pair = validateNewPasswordPair(newInput.value, confirmInput.value, currentInput.value);
    if (!pair.valid) {
      if (pair.newError) {
        setFieldError(newInput, newError, pair.newError);
        newInput.focus();
      } else if (pair.confirmError) {
        setFieldError(confirmInput, confirmError, pair.confirmError);
        confirmInput.focus();
      }
      if (pair.alertState) renderAuthAlert(alertSlot, pair.alertState);
      return;
    }

    const activeSession = await getCurrentSession();
    if (!activeSession?.access_token) {
      window.location.replace('login.html?reason=auth_required&redirect=privacy-security.html');
      return;
    }

    setFormSubmitting(form, submitBtn, true, 'Updating password...');

    const changeRes = await invokeEdgeFunction(
      'auth-service',
      {
        action: 'change-password',
        currentPassword: currentInput.value,
        newPassword: newInput.value,
        confirmPassword: confirmInput.value,
      },
      { accessToken: activeSession.access_token }
    );

    setFormSubmitting(form, submitBtn, false);

    if (!changeRes.ok) {
      if (changeRes.code === 'INVALID_CURRENT_PASSWORD') {
        setFieldError(currentInput, currentError, 'Incorrect current password.');
        renderAuthAlert(alertSlot, 'invalid-current-password', { message: changeRes.message });
        currentInput.value = '';
        currentInput.focus();
      } else if (changeRes.code === 'SESSION_REQUIRED' || changeRes.code === 'ACCESS_DENIED') {
        window.location.replace('login.html?reason=auth_required&redirect=privacy-security.html');
      } else if (changeRes.code === 'RATE_LIMITED') {
        renderAuthAlert(alertSlot, 'rate-limited', { message: changeRes.message });
      } else {
        renderAuthAlert(alertSlot, 'service-unavailable', { message: changeRes.message });
      }
      return;
    }

    currentInput.value = '';
    newInput.value = '';
    confirmInput.value = '';
    newInput.dispatchEvent(new Event('input'));
    clearCachedStudentProfile();

    if (changeRes.data?.status === 'PASSWORD_CHANGED_RELOGIN_REQUIRED') {
      window.location.replace('login.html?reason=password_reset');
      return;
    }

    if (changeRes.data?.session?.access_token) {
      const client = await getSupabaseClient();
      if (client) {
        await client.auth.setSession({
          access_token: changeRes.data.session.access_token,
          refresh_token: changeRes.data.session.refresh_token,
        });
      }
    }

    renderAuthAlert(alertSlot, 'password-updated', {
      verifiedBackendResponse: true,
      title: 'Personal Password Updated',
      message: changeRes.data?.confirmationEmailSent
        ? 'Your personal password was updated, other sessions were signed out, and a security confirmation email was sent to your registered email address.'
        : 'Your personal password was updated and other active sessions were signed out.',
    });
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initPrivacySecurityPage, { once: true });
} else {
  initPrivacySecurityPage();
}
