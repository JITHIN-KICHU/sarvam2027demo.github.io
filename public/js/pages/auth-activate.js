/**
 * SARVAM 2027 — First-Time Account Activation Controller (Phase 09 Supabase Auth Integration)
 * Enforces backend-verified OTP completion token, mandatory 12+ character personal password,
 * server-side rejection of the shared temporary password, global revocation of temporary
 * sessions, and authenticated transition to the Student Dashboard.
 */

import {
  clearActivationContext,
  clearAuthAlert,
  clearFieldError,
  initAuthShell,
  initPasswordStrengthUI,
  readActivationContext,
  renderAuthAlert,
  setFieldError,
  setFormSubmitting,
  validateNewPasswordPair,
} from '../auth-utils.js';
import {
  getSupabaseClient,
  invokeEdgeFunction,
  isSupabaseConfigured,
} from '../supabase-client.js';

async function initActivateAccountPage() {
  initAuthShell();

  const form = document.getElementById('activate-account-form');
  const fieldset = document.getElementById('activate-form-fieldset');
  const gateSlot = document.getElementById('activate-gate-state');
  const newInput = document.getElementById('activate-new-password');
  const confirmInput = document.getElementById('activate-confirm-password');
  const newError = document.getElementById('activate-new-error');
  const confirmError = document.getElementById('activate-confirm-error');
  const alertSlot = document.getElementById('activate-alert');
  const submitBtn = document.getElementById('activate-submit-btn');

  function lockActivationForm(customMessage) {
    if (fieldset) fieldset.disabled = true;
    renderAuthAlert(gateSlot, 'session-required', {
      title: 'Account Activation Session Unavailable',
      message:
        customMessage ||
        'First-time password creation requires a backend-verified login and completed registered email OTP verification. Direct URL access cannot modify or activate an account.',
      actions: [{ label: 'Return to Student Login', href: 'login.html', variant: 'primary' }],
    });
  }

  if (fieldset) fieldset.disabled = true;

  if (!form || !newInput || !confirmInput) {
    lockActivationForm();
    return;
  }

  initPasswordStrengthUI({
    passwordInput: newInput,
    confirmInput,
    barsEl: document.getElementById('activate-strength-bars'),
    labelEl: document.getElementById('activate-strength-label'),
    ruleElements: {
      minLength: document.getElementById('activate-rule-length'),
      variety: document.getElementById('activate-rule-variety'),
      passphrase: document.getElementById('activate-rule-passphrase'),
      match: document.getElementById('activate-rule-match'),
    },
  });

  const ctx = readActivationContext();
  if (!isSupabaseConfigured() || !ctx || ctx.stage !== 'setup') {
    lockActivationForm();
    return;
  }

  const statusRes = await invokeEdgeFunction('auth-service', {
    action: 'activation-status',
    stage: 'setup',
    activationTxId: ctx.activationTxId,
    token: ctx.token,
  });

  if (!statusRes.ok || !statusRes.data?.valid || statusRes.data.stage !== 'setup') {
    clearActivationContext();
    lockActivationForm(statusRes.message);
    return;
  }

  clearAuthAlert(gateSlot);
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

    setFormSubmitting(form, submitBtn, true, 'Activating account...');

    const completeRes = await invokeEdgeFunction('auth-service', {
      action: 'complete-activation',
      activationTxId: ctx.activationTxId,
      passwordSetupToken: ctx.token,
      newPassword: newInput.value,
      confirmPassword: confirmInput.value,
    });

    if (!completeRes.ok) {
      setFormSubmitting(form, submitBtn, false);

      if (completeRes.code === 'TEMP_PASSWORD_REUSE_FORBIDDEN') {
        setFieldError(
          newInput,
          newError,
          'Choose a personal password different from your initial temporary password.'
        );
        renderAuthAlert(alertSlot, 'temp-password-reuse', { message: completeRes.message });
        newInput.value = '';
        confirmInput.value = '';
        newInput.focus();
      } else if (completeRes.code === 'WEAK_PASSWORD') {
        renderAuthAlert(alertSlot, 'weak-password', { message: completeRes.message });
      } else if (completeRes.code === 'PASSWORD_MISMATCH') {
        renderAuthAlert(alertSlot, 'password-mismatch', { message: completeRes.message });
      } else if (
        completeRes.code === 'SETUP_SESSION_EXPIRED' ||
        completeRes.code === 'SESSION_REQUIRED' ||
        completeRes.code === 'ACTIVATION_NOT_ELIGIBLE'
      ) {
        clearActivationContext();
        lockActivationForm(completeRes.message);
      } else if (completeRes.code === 'RATE_LIMITED') {
        renderAuthAlert(alertSlot, 'rate-limited', { message: completeRes.message });
      } else {
        renderAuthAlert(alertSlot, 'service-unavailable', { message: completeRes.message });
      }
      return;
    }

    newInput.value = '';
    confirmInput.value = '';
    clearActivationContext();

    if (completeRes.data?.status === 'ACTIVATED' && completeRes.data.session?.access_token) {
      try {
        const client = await getSupabaseClient();
        if (!client) throw new Error('Supabase client unavailable');
        const { error } = await client.auth.setSession({
          access_token: completeRes.data.session.access_token,
          refresh_token: completeRes.data.session.refresh_token,
        });
        if (error) throw error;
        window.location.replace('dashboard.html');
        return;
      } catch {
        window.location.replace('login.html');
        return;
      }
    }

    window.location.replace('login.html');
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initActivateAccountPage, { once: true });
} else {
  initActivateAccountPage();
}
