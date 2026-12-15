/**
 * SARVAM 2027 — Forgot Password Page Controller (Phase 09 Supabase Auth Integration)
 * Dispatches privacy-preserving PRN recovery requests through `auth-service` without
 * revealing whether a PRN exists and without bypassing mandatory first-time activation.
 */

import {
  clearAuthAlert,
  clearFieldError,
  initAuthShell,
  renderAuthAlert,
  setFieldError,
  setFormSubmitting,
  validatePRN,
} from '../auth-utils.js';
import { invokeEdgeFunction, isSupabaseConfigured } from '../supabase-client.js';

function initForgotPasswordPage() {
  initAuthShell();

  const form = document.getElementById('forgot-password-form');
  const prnInput = document.getElementById('forgot-prn');
  const prnError = document.getElementById('forgot-prn-error');
  const alertSlot = document.getElementById('forgot-alert');
  const submitBtn = document.getElementById('forgot-submit-btn');

  if (!form || !prnInput) return;

  prnInput.addEventListener('input', () => {
    clearFieldError(prnInput, prnError);
    clearAuthAlert(alertSlot);
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (form.dataset.submitting === 'true') return;

    clearAuthAlert(alertSlot);
    const prnResult = validatePRN(prnInput.value);

    if (!prnResult.valid) {
      setFieldError(prnInput, prnError, prnResult.message);
      prnInput.focus();
      return;
    }

    clearFieldError(prnInput, prnError);

    if (!isSupabaseConfigured()) {
      renderAuthAlert(alertSlot, 'service-unavailable', {
        message: 'Supabase public project configuration is missing. No recovery email was sent.',
      });
      return;
    }

    setFormSubmitting(form, submitBtn, true, 'Requesting link...');

    const res = await invokeEdgeFunction('auth-service', {
      action: 'request-password-recovery',
      prn: prnResult.value,
    });

    setFormSubmitting(form, submitBtn, false);

    if (!res.ok) {
      if (res.code === 'RATE_LIMITED') {
        renderAuthAlert(alertSlot, 'rate-limited', { message: res.message });
      } else if (res.code === 'NETWORK_ERROR' || res.code === 'REQUEST_TIMEOUT') {
        renderAuthAlert(alertSlot, 'network-error', { message: res.message });
      } else {
        renderAuthAlert(alertSlot, 'service-unavailable', { message: res.message });
      }
      return;
    }

    prnInput.value = '';
    renderAuthAlert(alertSlot, 'recovery-dispatched', {
      verifiedBackendResponse: true,
      message: res.message,
      actions: [{ label: 'Return to Student Login', href: 'login.html', variant: 'outline' }],
    });
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initForgotPasswordPage, { once: true });
} else {
  initForgotPasswordPage();
}
