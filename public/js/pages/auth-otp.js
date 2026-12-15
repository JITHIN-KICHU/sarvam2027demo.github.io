/**
 * SARVAM 2027 — OTP Verification Page Controller (Phase 09 Supabase Auth Integration)
 * Enforces server-verified first-login email OTP challenges, 5-minute expiry countdown,
 * 60-second resend cooldown, attempt caps, and single-use step-up token handoff.
 * Direct URL access without a server-verified challenge keeps the form locked.
 */

import {
  bindSixDigitInputGrid,
  clearActivationContext,
  clearAuthAlert,
  initAuthShell,
  readActivationContext,
  renderAuthAlert,
  saveActivationContext,
  setFormSubmitting,
} from '../auth-utils.js';
import { invokeEdgeFunction, isSupabaseConfigured } from '../supabase-client.js';

const OTP_LENGTH = 6;

function formatTimer(seconds) {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = String(Math.floor(safe / 60)).padStart(2, '0');
  const secs = String(safe % 60).padStart(2, '0');
  return `${mins}:${secs}`;
}

async function initOtpVerificationPage() {
  initAuthShell();

  const form = document.getElementById('otp-verification-form');
  const fieldset = document.getElementById('otp-form-fieldset');
  const gateSlot = document.getElementById('otp-gate-state');
  const inputs = Array.from(document.querySelectorAll('[data-otp-input]'));
  const errorEl = document.getElementById('otp-error');
  const alertSlot = document.getElementById('otp-alert');
  const submitBtn = document.getElementById('otp-submit-btn');
  const resendBtn = document.getElementById('otp-resend-btn');
  const expiryTimerEl = document.getElementById('otp-expiry-timer');
  const expiryNoteEl = document.getElementById('otp-expiry-note');
  const cooldownPillEl = document.getElementById('otp-cooldown-pill');
  const maskedEmailEl = document.querySelector('#otp-masked-email span');

  function lockWithSessionRequired(customMessage) {
    if (fieldset) fieldset.disabled = true;
    renderAuthAlert(gateSlot, 'session-required', {
      title: 'Verification Session Unavailable',
      message:
        customMessage ||
        'Email OTP verification requires signing in with your PRN and temporary password first, followed by backend credential validation. Direct URL access cannot initiate or verify an OTP.',
      actions: [{ label: 'Return to Student Login', href: 'login.html', variant: 'primary' }],
    });
  }

  if (fieldset) fieldset.disabled = true;
  if (expiryTimerEl) expiryTimerEl.textContent = formatTimer(300);
  if (cooldownPillEl) cooldownPillEl.textContent = '60s resend cooldown';

  if (!form || inputs.length !== OTP_LENGTH) {
    lockWithSessionRequired();
    return;
  }

  function clearOtpErrors() {
    inputs.forEach((input) => input.removeAttribute('aria-invalid'));
    if (errorEl) errorEl.textContent = '';
    clearAuthAlert(alertSlot);
  }

  const grid = bindSixDigitInputGrid(inputs, clearOtpErrors);

  let activeCtx = readActivationContext();
  if (!isSupabaseConfigured() || !activeCtx || activeCtx.stage !== 'otp') {
    lockWithSessionRequired();
    return;
  }

  // Verify challenge ownership and remaining TTL with the backend before unlocking UI
  const statusRes = await invokeEdgeFunction('auth-service', {
    action: 'activation-status',
    stage: 'otp',
    activationTxId: activeCtx.activationTxId,
    token: activeCtx.token,
  });

  if (!statusRes.ok || !statusRes.data?.valid) {
    clearActivationContext();
    lockWithSessionRequired(statusRes.message);
    return;
  }

  let expiresAtMs = new Date(statusRes.data.expiresAt).getTime();
  let resendAtMs = new Date(statusRes.data.resendAvailableAt).getTime();

  if (maskedEmailEl && statusRes.data.maskedEmail) {
    maskedEmailEl.textContent = statusRes.data.maskedEmail;
  }
  if (expiryNoteEl) {
    expiryNoteEl.textContent = 'Single-use code valid for 5 minutes from dispatch.';
  }

  clearAuthAlert(gateSlot);
  if (fieldset) fieldset.disabled = false;
  inputs[0].focus();

  if (statusRes.data.expired) {
    renderAuthAlert(alertSlot, 'expired-otp');
  }

  let timerHandle = null;
  function syncTimers() {
    const now = Date.now();
    const expRemSec = Math.max(0, Math.ceil((expiresAtMs - now) / 1000));
    const cdRemSec = Math.max(0, Math.ceil((resendAtMs - now) / 1000));

    if (expiryTimerEl) {
      expiryTimerEl.textContent = formatTimer(expRemSec);
    }

    if (resendBtn) {
      resendBtn.disabled = Boolean(fieldset?.disabled) || cdRemSec > 0;
    }
    if (cooldownPillEl) {
      cooldownPillEl.textContent =
        cdRemSec > 0 ? `Resend available in ${cdRemSec}s` : 'Ready to resend';
    }
  }

  syncTimers();
  timerHandle = window.setInterval(syncTimers, 1000);
  window.addEventListener('pagehide', () => {
    if (timerHandle) window.clearInterval(timerHandle);
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (fieldset?.disabled || form.dataset.submitting === 'true') return;

    clearAuthAlert(alertSlot);
    const code = grid.getCode();

    if (code.length < OTP_LENGTH) {
      inputs.forEach((input) => {
        if (!input.value) input.setAttribute('aria-invalid', 'true');
      });
      if (errorEl) {
        errorEl.textContent = `Please enter all ${OTP_LENGTH} digits of your verification code.`;
      }
      const firstEmpty = inputs.find((input) => !input.value) || inputs[0];
      firstEmpty.focus();
      return;
    }

    setFormSubmitting(form, submitBtn, true, 'Verifying code...');

    const verifyRes = await invokeEdgeFunction('auth-service', {
      action: 'verify-otp',
      activationTxId: activeCtx.activationTxId,
      activationToken: activeCtx.token,
      otpCode: code,
    });

    if (!verifyRes.ok) {
      setFormSubmitting(form, submitBtn, false);
      if (verifyRes.code === 'INCORRECT_OTP') {
        renderAuthAlert(alertSlot, 'incorrect-otp', { message: verifyRes.message });
        grid.clearDigits();
        inputs[0].focus();
      } else if (verifyRes.code === 'EXPIRED_OTP') {
        expiresAtMs = Date.now();
        syncTimers();
        renderAuthAlert(alertSlot, 'expired-otp', { message: verifyRes.message });
      } else if (
        verifyRes.code === 'OTP_ATTEMPTS_EXCEEDED' ||
        verifyRes.code === 'CHALLENGE_ALREADY_USED' ||
        verifyRes.code === 'SESSION_REQUIRED'
      ) {
        clearActivationContext();
        if (timerHandle) window.clearInterval(timerHandle);
        lockWithSessionRequired(verifyRes.message);
      } else if (verifyRes.code === 'RATE_LIMITED') {
        renderAuthAlert(alertSlot, 'rate-limited', { message: verifyRes.message });
      } else {
        renderAuthAlert(alertSlot, 'service-unavailable', { message: verifyRes.message });
      }
      return;
    }

    if (verifyRes.data?.status === 'OTP_VERIFIED' && verifyRes.data.passwordSetupToken) {
      saveActivationContext({
        activationTxId: verifyRes.data.activationTxId,
        stage: 'setup',
        token: verifyRes.data.passwordSetupToken,
        maskedEmail: statusRes.data.maskedEmail || activeCtx.maskedEmail,
        setupExpiresAt: verifyRes.data.setupExpiresAt,
      });
      if (timerHandle) window.clearInterval(timerHandle);
      window.location.replace('activate-account.html');
      return;
    }

    setFormSubmitting(form, submitBtn, false);
    renderAuthAlert(alertSlot, 'service-unavailable');
  });

  if (resendBtn) {
    resendBtn.addEventListener('click', async () => {
      if (fieldset?.disabled || resendBtn.disabled || resendBtn.dataset.loading === 'true') return;

      clearAuthAlert(alertSlot);
      resendBtn.dataset.loading = 'true';
      resendBtn.disabled = true;

      const resendRes = await invokeEdgeFunction('auth-service', {
        action: 'resend-otp',
        activationTxId: activeCtx.activationTxId,
        activationToken: activeCtx.token,
      });

      delete resendBtn.dataset.loading;

      if (!resendRes.ok) {
        if (resendRes.code === 'COOLDOWN_ACTIVE' && resendRes.data?.retryAfterSeconds) {
          resendAtMs = Date.now() + Number(resendRes.data.retryAfterSeconds) * 1000;
          syncTimers();
          renderAuthAlert(alertSlot, 'rate-limited', { message: resendRes.message });
        } else if (resendRes.code === 'SESSION_EXPIRED' || resendRes.code === 'SESSION_REQUIRED') {
          clearActivationContext();
          if (timerHandle) window.clearInterval(timerHandle);
          lockWithSessionRequired(resendRes.message);
        } else {
          syncTimers();
          renderAuthAlert(alertSlot, 'service-unavailable', { message: resendRes.message });
        }
        return;
      }

      expiresAtMs = new Date(resendRes.data.expiresAt).getTime();
      resendAtMs = new Date(resendRes.data.resendAvailableAt).getTime();
      activeCtx = {
        ...activeCtx,
        expiresAt: resendRes.data.expiresAt,
        resendAvailableAt: resendRes.data.resendAvailableAt,
      };
      saveActivationContext(activeCtx);

      grid.clearDigits();
      syncTimers();
      renderAuthAlert(alertSlot, 'otp-resent', { verifiedBackendResponse: true });
      inputs[0].focus();
    });
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initOtpVerificationPage, { once: true });
} else {
  initOtpVerificationPage();
}
