/**
 * SARVAM 2027 — Faculty Admin TOTP MFA Controller (Phase 09 Supabase Auth MFA)
 * Enforces active `administrator_profiles` session verification, performs real
 * Supabase Auth TOTP enrollment (rendering the genuine SVG QR code & manual secret
 * ONLY for verified active administrators), verifies 6-digit TOTP challenges to
 * upgrade session assurance to `aal2`, and records audit logs via `record_admin_mfa_verification()`.
 */

import {
  bindSixDigitInputGrid,
  clearAuthAlert,
  renderAuthAlert,
  setFormSubmitting,
} from '../auth-utils.js';
import {
  getSupabaseClient,
  isSupabaseConfigured,
  normalizeBackendError,
  signOutCurrentSession,
} from '../supabase-client.js';
import { createEl } from '../ui.js';

const TOTP_LENGTH = 6;

async function initAdminMfaPage() {
  const fieldset = document.getElementById('admin-mfa-fieldset');
  const gateSlot = document.getElementById('admin-mfa-gate');
  const subtitleEl = document.getElementById('admin-mfa-subtitle');
  const enrollPanel = document.getElementById('admin-mfa-enroll-panel');
  const qrSlot = document.getElementById('admin-mfa-qr-slot');
  const secretCodeEl = document.getElementById('admin-mfa-secret-code');
  const statusCard = document.getElementById('admin-mfa-status-card');
  const statusTitle = document.getElementById('admin-mfa-status-title');
  const statusCopy = document.getElementById('admin-mfa-status-copy');
  const form = document.getElementById('admin-mfa-form');
  const submitBtn = document.getElementById('admin-mfa-submit');
  const inputs = [
    document.getElementById('mfa-digit-1'),
    document.getElementById('mfa-digit-2'),
    document.getElementById('mfa-digit-3'),
    document.getElementById('mfa-digit-4'),
    document.getElementById('mfa-digit-5'),
    document.getElementById('mfa-digit-6'),
  ].filter(Boolean);

  function hideAllMfaStates() {
    if (enrollPanel) enrollPanel.hidden = true;
    if (statusCard) statusCard.hidden = true;
    if (qrSlot) qrSlot.replaceChildren();
    if (secretCodeEl) {
      secretCodeEl.textContent = '';
      secretCodeEl.hidden = true;
    }
  }

  function showReturningAuthenticatorState(adminName) {
    hideAllMfaStates();
    if (subtitleEl) {
      subtitleEl.textContent = 'Enter the 6-digit code from your registered authenticator app.';
    }
    if (statusTitle) {
      statusTitle.textContent = `Authenticator Enrolled (${adminName})`;
    }
    if (statusCopy) {
      statusCopy.textContent =
        'Open your authenticator app and enter the current 6-digit SARVAM 2027 verification code below.';
    }
    if (statusCard) statusCard.hidden = false;
  }

  function showFirstTimeEnrollmentState(qrDataUri, manualSecret) {
    hideAllMfaStates();
    if (subtitleEl) {
      subtitleEl.textContent = 'Scan the QR code below to register your authenticator app, then enter the 6-digit code.';
    }
    if (qrSlot) {
      qrSlot.replaceChildren(
        createEl('img', {
          attrs: {
            src: qrDataUri,
            alt: 'Scan this TOTP QR code with Google Authenticator, Microsoft Authenticator, or Authy',
            width: '168',
            height: '168',
          },
        })
      );
    }
    if (secretCodeEl && manualSecret) {
      secretCodeEl.textContent = `Manual Setup Key: ${manualSecret}`;
      secretCodeEl.hidden = false;
    }
    if (enrollPanel) enrollPanel.hidden = false;
  }

  function lockMfaScreen(stateKey = 'session-required', customMessage = '') {
    hideAllMfaStates();
    if (fieldset) fieldset.disabled = true;
    renderAuthAlert(gateSlot, stateKey, {
      ...(stateKey === 'session-required'
        ? {
            title: 'Administrator MFA Session Required',
            message:
              customMessage ||
              'Sign in with an authorized faculty administrator account before completing TOTP verification.',
          }
        : customMessage
        ? { message: customMessage }
        : {}),
      actions: [{ label: 'Go to Admin Login', href: 'login.html', variant: 'primary' }],
    });
  }

  hideAllMfaStates();
  if (fieldset) fieldset.disabled = true;
  if (form) {
    form.addEventListener('submit', (e) => e.preventDefault());
  }

  if (!isSupabaseConfigured() || !form || inputs.length !== TOTP_LENGTH) {
    lockMfaScreen();
    return;
  }

  const grid = bindSixDigitInputGrid(inputs, () => {
    clearAuthAlert(gateSlot);
  });

  const client = await getSupabaseClient();
  if (!client) {
    lockMfaScreen();
    return;
  }

  const { data: userRes, error: userErr } = await client.auth.getUser();
  if (userErr || !userRes?.user) {
    lockMfaScreen();
    return;
  }

  // Verify caller is an active trusted faculty administrator (never allow student MFA enrollment)
  const { data: adminProfile, error: adminErr } = await client
    .from('administrator_profiles')
    .select('id, full_name, admin_role, account_status')
    .eq('auth_user_id', userRes.user.id)
    .eq('account_status', 'active')
    .maybeSingle();

  if (adminErr) {
    const norm = normalizeBackendError(adminErr);
    await signOutCurrentSession();
    lockMfaScreen('service-unavailable', norm.userMessage);
    return;
  }

  if (!adminProfile) {
    await signOutCurrentSession();
    lockMfaScreen('unauthorized-admin');
    return;
  }

  // Check current Authentication Assurance Level
  const { data: aalData } = await client.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aalData?.currentLevel === 'aal2') {
    window.location.replace('dashboard.html');
    return;
  }

  // Inspect existing TOTP factors or initiate first-time TOTP enrollment
  let activeFactorId = '';
  try {
    const { data: factorsData, error: listErr } = await client.auth.mfa.listFactors();
    if (listErr) throw listErr;

    const verifiedTotp = (factorsData?.totp || []).find((f) => f.status === 'verified');
    if (verifiedTotp) {
      activeFactorId = verifiedTotp.id;
      showReturningAuthenticatorState(adminProfile.full_name);
    } else {
      // Remove stale unverified TOTP enrollments before creating a clean enrollment QR
      const unverified = (factorsData?.all || []).filter(
        (f) => f.factor_type === 'totp' && f.status === 'unverified'
      );
      for (const stale of unverified) {
        await client.auth.mfa.unenroll({ factorId: stale.id });
      }

      const { data: enrollData, error: enrollErr } = await client.auth.mfa.enroll({
        factorType: 'totp',
        issuer: 'SARVAM 2027 GPC Ezhukone',
        friendlyName: `SARVAM 2027 (${adminProfile.email || adminProfile.full_name})`,
      });
      if (enrollErr || !enrollData?.id || !enrollData?.totp?.qr_code) {
        throw enrollErr || new Error('TOTP enrollment unavailable');
      }

      activeFactorId = enrollData.id;
      showFirstTimeEnrollmentState(enrollData.totp.qr_code, enrollData.totp.secret);
    }
  } catch (err) {
    const norm = normalizeBackendError(err, 'Supabase TOTP MFA is not enabled on the project yet.');
    lockMfaScreen('service-unavailable', norm.userMessage);
    return;
  }

  clearAuthAlert(gateSlot);
  if (fieldset) fieldset.disabled = false;
  inputs[0].focus();

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (fieldset?.disabled || form.dataset.submitting === 'true' || !activeFactorId) return;

    clearAuthAlert(gateSlot);
    const code = grid.getCode();
    if (!/^\d{6}$/.test(code)) {
      inputs.forEach((el) => {
        if (!el.value) el.setAttribute('aria-invalid', 'true');
      });
      renderAuthAlert(gateSlot, 'invalid-mfa-code', {
        message: 'Please enter all 6 numeric digits from your authenticator app.',
      });
      const firstEmpty = inputs.find((el) => !el.value) || inputs[0];
      firstEmpty.focus();
      return;
    }

    setFormSubmitting(form, submitBtn, true, 'Verifying MFA...');

    const { error: verifyErr } = await client.auth.mfa.challengeAndVerify({
      factorId: activeFactorId,
      code,
    });

    if (verifyErr) {
      setFormSubmitting(form, submitBtn, false);
      grid.clearDigits();
      const norm = normalizeBackendError(verifyErr);
      if (norm.code === 'RATE_LIMITED') {
        renderAuthAlert(gateSlot, 'rate-limited', { message: norm.userMessage });
      } else {
        renderAuthAlert(gateSlot, 'invalid-mfa-code');
      }
      inputs[0].focus();
      return;
    }

    // Confirm session was elevated to Authentication Assurance Level 2 (`aal2`)
    const { data: postAal } = await client.auth.mfa.getAuthenticatorAssuranceLevel();
    if (postAal?.currentLevel !== 'aal2') {
      setFormSubmitting(form, submitBtn, false);
      renderAuthAlert(gateSlot, 'service-unavailable', {
        message: 'Session assurance could not be elevated to AAL2. Please try again.',
      });
      return;
    }

    // Record MFA timestamp & immutable audit log entry on the database
    try {
      await client.rpc('record_admin_mfa_verification');
    } catch {
      // Non-fatal if audit helper migration has not been applied yet
    }

    window.location.replace('dashboard.html');
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initAdminMfaPage, { once: true });
} else {
  initAdminMfaPage();
}
