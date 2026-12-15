/**
 * SARVAM 2027 — Reset Password Page Controller (Phase 09 Supabase Auth Integration)
 * Requires a backend-verified Supabase recovery session (`amr: recovery/otp`) AND an
 * already-activated student account. Direct URL access or expired links remain strictly locked,
 * and recovery can never bypass mandatory first-time account activation.
 */

import {
  clearAuthAlert,
  clearFieldError,
  initAuthShell,
  initPasswordStrengthUI,
  renderAuthAlert,
  setFieldError,
  setFormSubmitting,
  validateNewPasswordPair,
} from '../auth-utils.js';
import {
  getCurrentSession,
  getSupabaseClient,
  invokeEdgeFunction,
  isSupabaseConfigured,
  signOutCurrentSession,
} from '../supabase-client.js';

async function initResetPasswordPage() {
  initAuthShell();

  const form = document.getElementById('reset-password-form');
  const fieldset = document.getElementById('reset-form-fieldset');
  const newInput = document.getElementById('reset-new-password');
  const confirmInput = document.getElementById('reset-confirm-password');
  const newError = document.getElementById('reset-new-error');
  const confirmError = document.getElementById('reset-confirm-error');
  const linkStateSlot = document.getElementById('reset-link-state');
  const alertSlot = document.getElementById('reset-alert');
  const submitBtn = document.getElementById('reset-submit-btn');

  function lockWithExpiredRecovery(customMessage) {
    if (fieldset) fieldset.disabled = true;
    renderAuthAlert(linkStateSlot, 'expired-recovery-link', {
      message:
        customMessage ||
        'No backend-verified password recovery session was found, or this recovery link has expired. Password modification is blocked without a valid email recovery session.',
      actions: [
        { label: 'Request New Link', href: 'forgot-password.html', variant: 'primary' },
        { label: 'Return to Login', href: 'login.html', variant: 'outline' },
      ],
    });
  }

  if (fieldset) fieldset.disabled = true;

  if (!form || !newInput || !confirmInput) {
    lockWithExpiredRecovery();
    return;
  }

  initPasswordStrengthUI({
    passwordInput: newInput,
    confirmInput,
    barsEl: document.getElementById('reset-strength-bars'),
    labelEl: document.getElementById('reset-strength-label'),
    ruleElements: {
      minLength: document.getElementById('reset-rule-length'),
      variety: document.getElementById('reset-rule-variety'),
      passphrase: document.getElementById('reset-rule-passphrase'),
      match: document.getElementById('reset-rule-match'),
    },
  });

  if (!isSupabaseConfigured()) {
    lockWithExpiredRecovery();
    return;
  }

  // Extract optional ?token_hash=...&type=recovery or #type=recovery parameters, then scrub URL
  let tokenHash = '';
  let linkType = '';
  let hadRecoveryIndicatorInUrl = false;

  try {
    const searchParams = new URLSearchParams(window.location.search);
    tokenHash = (searchParams.get('token_hash') || '').trim();
    linkType = (searchParams.get('type') || '').trim();
    const hashRaw = window.location.hash ? window.location.hash.slice(1) : '';
    const hashParams = new URLSearchParams(hashRaw);
    if (!linkType && hashParams.get('type')) {
      linkType = hashParams.get('type') || '';
    }
    hadRecoveryIndicatorInUrl =
      (Boolean(tokenHash) && linkType === 'recovery') ||
      (hashParams.has('access_token') && hashParams.get('type') === 'recovery');
  } catch {
    hadRecoveryIndicatorInUrl = false;
  }

  const client = await getSupabaseClient();
  if (!client || !hadRecoveryIndicatorInUrl) {
    if (window.location.search || window.location.hash) {
      window.history.replaceState({}, document.title, window.location.pathname);
    }
    lockWithExpiredRecovery();
    return;
  }

  // Exchange single-use `token_hash` with Supabase Auth before scrubbing the URL
  if (tokenHash && linkType === 'recovery') {
    window.history.replaceState({}, document.title, window.location.pathname);
    const { error: otpErr } = await client.auth.verifyOtp({
      token_hash: tokenHash,
      type: 'recovery',
    });
    if (otpErr) {
      lockWithExpiredRecovery('This password recovery link is invalid, already used, or has expired.');
      return;
    }
  } else {
    // Allow GoTrue URL hash parser a microtask to consume `#access_token=...&type=recovery`, then scrub URL
    await client.auth.getSession();
    window.history.replaceState({}, document.title, window.location.pathname);
  }

  const recoverySession = await getCurrentSession();
  if (!recoverySession?.access_token) {
    lockWithExpiredRecovery();
    return;
  }

  // Verify recovery session authenticity (`amr: recovery/otp`) AND activated account status on the backend
  const validateRes = await invokeEdgeFunction(
    'auth-service',
    { action: 'validate-recovery-session' },
    { accessToken: recoverySession.access_token }
  );

  if (!validateRes.ok || !validateRes.data?.valid) {
    await signOutCurrentSession();
    lockWithExpiredRecovery(validateRes.message);
    return;
  }

  clearAuthAlert(linkStateSlot);
  if (fieldset) fieldset.disabled = false;
  newInput.focus();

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
    clearFieldError(newInput, newError);
    clearFieldError(confirmInput, confirmError);

    const validation = validateNewPasswordPair(newInput.value, confirmInput.value);

    if (!validation.valid) {
      if (validation.newError) {
        setFieldError(newInput, newError, validation.newError);
        newInput.focus();
      } else if (validation.confirmError) {
        setFieldError(confirmInput, confirmError, validation.confirmError);
        confirmInput.focus();
      }
      if (validation.alertState) {
        renderAuthAlert(alertSlot, validation.alertState);
      }
      return;
    }

    const activeSession = await getCurrentSession();
    if (!activeSession?.access_token) {
      lockWithExpiredRecovery();
      return;
    }

    setFormSubmitting(form, submitBtn, true, 'Updating password...');

    const resetRes = await invokeEdgeFunction(
      'auth-service',
      {
        action: 'complete-password-reset',
        newPassword: newInput.value,
        confirmPassword: confirmInput.value,
      },
      { accessToken: activeSession.access_token }
    );

    setFormSubmitting(form, submitBtn, false);

    if (!resetRes.ok) {
      if (resetRes.code === 'RECOVERY_SESSION_INVALID' || resetRes.code === 'ACTIVATION_BYPASS_BLOCKED') {
        await signOutCurrentSession();
        lockWithExpiredRecovery(resetRes.message);
      } else if (resetRes.code === 'RATE_LIMITED') {
        renderAuthAlert(alertSlot, 'rate-limited', { message: resetRes.message });
      } else {
        renderAuthAlert(alertSlot, 'service-unavailable', { message: resetRes.message });
      }
      return;
    }

    newInput.value = '';
    confirmInput.value = '';
    await signOutCurrentSession();
    if (fieldset) fieldset.disabled = true;

    renderAuthAlert(alertSlot, 'password-updated', {
      verifiedBackendResponse: true,
      title: 'Password Reset Successful',
      message:
        'Your personal password has been updated and all previous sessions were signed out. You can now sign in with your new password.',
      actions: [{ label: 'Sign In Now', href: 'login.html?reason=password_reset', variant: 'primary' }],
    });
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initResetPasswordPage, { once: true });
} else {
  initResetPasswordPage();
}
