/**
 * SARVAM 2027 — Faculty Admin Login Controller (Phase 09 Supabase Auth & MFA Integration)
 * Authenticates authorized administrators via Supabase Auth, validates active trusted
 * `public.administrator_profiles` membership (immediately rejecting student or inactive accounts),
 * and enforces mandatory TOTP MFA (`aal2`) verification before dashboard access.
 */

import {
  clearAuthAlert,
  clearFieldError,
  initPasswordToggles,
  renderAuthAlert,
  setFieldError,
  setFormSubmitting,
  validateRequiredPassword,
} from '../auth-utils.js';
import {
  getSupabaseClient,
  invokeEdgeFunction,
  isSupabaseConfigured,
  normalizeBackendError,
  signOutCurrentSession,
} from '../supabase-client.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

async function initAdminLoginPage() {
  initPasswordToggles(document);

  const form = document.getElementById('admin-login-form');
  const emailInput = document.getElementById('admin-email');
  const passwordInput = document.getElementById('admin-password');
  const emailError = document.getElementById('admin-email-error');
  const passwordError = document.getElementById('admin-password-error');
  const alertSlot = document.getElementById('admin-login-alert');
  const submitBtn = document.getElementById('admin-login-submit');
  const forgotBtn = document.getElementById('admin-forgot-btn');

  if (!form || !emailInput || !passwordInput) return;

  try {
    const params = new URLSearchParams(window.location.search);
    const errCode = params.get('error');
    if (errCode === 'auth_required') {
      renderAuthAlert(alertSlot, 'session-required', {
        title: 'Administrator Sign-In Required',
        message: 'Please sign in with an authorized faculty administrator account and complete TOTP MFA verification.',
      });
    } else if (errCode === 'unauthorized_admin') {
      renderAuthAlert(alertSlot, 'unauthorized-admin');
    } else if (errCode === 'schema_pending') {
      renderAuthAlert(alertSlot, 'service-unavailable', {
        title: 'Database Migrations Pending',
        message:
          'Apply the SQL migrations in supabase/migrations/ to the remote Supabase project before signing into Faculty Administration.',
      });
    }
  } catch {
    // Ignore malformed URL query
  }

  emailInput.addEventListener('input', () => {
    clearFieldError(emailInput, emailError);
    clearAuthAlert(alertSlot);
  });

  passwordInput.addEventListener('input', () => {
    clearFieldError(passwordInput, passwordError);
    clearAuthAlert(alertSlot);
  });

  // Check in background whether an active administrator session is already signed in
  if (isSupabaseConfigured()) {
    (async () => {
      try {
        const client = await getSupabaseClient();
        const { data: sessionRes } = client ? await client.auth.getSession() : { data: null };
        if (client && sessionRes?.session?.user) {
          const { data: adminProfile, error: profErr } = await client
            .from('administrator_profiles')
            .select('id, account_status')
            .eq('auth_user_id', sessionRes.session.user.id)
            .eq('account_status', 'active')
            .maybeSingle();

          if (!profErr && adminProfile) {
            const { data: aalData } = await client.auth.mfa.getAuthenticatorAssuranceLevel();
            if (aalData?.currentLevel === 'aal2') {
              window.location.replace('dashboard.html');
              return;
            }
            window.location.replace('mfa.html');
          }
        }
      } catch {
        // Stay on standard login form
      }
    })();
  }

  if (forgotBtn) {
    forgotBtn.addEventListener('click', async () => {
      clearAuthAlert(alertSlot);
      const email = emailInput.value.trim().toLowerCase();
      if (!email || !EMAIL_RE.test(email)) {
        setFieldError(
          emailInput,
          emailError,
          'Enter your authorized administrator email address above to request password recovery.'
        );
        emailInput.focus();
        return;
      }

      clearFieldError(emailInput, emailError);
      if (!isSupabaseConfigured()) {
        renderAuthAlert(alertSlot, 'service-unavailable');
        return;
      }

      forgotBtn.disabled = true;
      const res = await invokeEdgeFunction('auth-service', {
        action: 'admin-password-recovery',
        email,
      });
      forgotBtn.disabled = false;

      if (!res.ok) {
        if (res.code === 'RATE_LIMITED') {
          renderAuthAlert(alertSlot, 'rate-limited', { message: res.message });
        } else {
          renderAuthAlert(alertSlot, 'service-unavailable', { message: res.message });
        }
        return;
      }

      renderAuthAlert(alertSlot, 'recovery-dispatched', {
        verifiedBackendResponse: true,
        title: 'Administrator Recovery Request Processed',
        message: res.message,
      });
    });
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (form.dataset.submitting === 'true') return;

    clearAuthAlert(alertSlot);
    const email = emailInput.value.trim().toLowerCase();
    const pwCheck = validateRequiredPassword(passwordInput.value, 'administrator password');

    let firstInvalid = null;

    if (!email) {
      setFieldError(emailInput, emailError, 'Please enter your authorized administrator email.');
      firstInvalid = emailInput;
    } else if (!EMAIL_RE.test(email)) {
      setFieldError(emailInput, emailError, 'Please enter a valid email address.');
      firstInvalid = emailInput;
    } else {
      clearFieldError(emailInput, emailError);
    }

    if (!pwCheck.valid) {
      setFieldError(passwordInput, passwordError, pwCheck.message);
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
        message: 'Supabase public configuration is missing.',
      });
      return;
    }

    setFormSubmitting(form, submitBtn, true, 'Verifying credentials...');

    try {
      const client = await getSupabaseClient();
      if (!client) throw new Error('Supabase client unavailable');

      const { data: authData, error: authErr } = await client.auth.signInWithPassword({
        email,
        password: passwordInput.value,
      });

      if (authErr || !authData?.user) {
        setFormSubmitting(form, submitBtn, false);
        const norm = normalizeBackendError(authErr);
        if (norm.code === 'RATE_LIMITED') {
          renderAuthAlert(alertSlot, 'rate-limited', { message: norm.userMessage });
        } else if (norm.code === 'NETWORK_ERROR') {
          renderAuthAlert(alertSlot, 'network-error', { message: norm.userMessage });
        } else {
          renderAuthAlert(alertSlot, 'invalid-credentials', {
            message: 'The administrator email or password did not match an authorized faculty account.',
          });
        }
        return;
      }

      // Verify trusted active `administrator_profiles` record (rejects students & deactivated admins)
      const { data: adminProfile, error: profileErr } = await client
        .from('administrator_profiles')
        .select('id, full_name, admin_role, account_status, mfa_required')
        .eq('auth_user_id', authData.user.id)
        .eq('account_status', 'active')
        .maybeSingle();

      if (profileErr) {
        await signOutCurrentSession();
        setFormSubmitting(form, submitBtn, false);
        const norm = normalizeBackendError(profileErr);
        renderAuthAlert(alertSlot, 'service-unavailable', { message: norm.userMessage });
        return;
      }

      if (!adminProfile) {
        await signOutCurrentSession();
        setFormSubmitting(form, submitBtn, false);
        renderAuthAlert(alertSlot, 'unauthorized-admin');
        return;
      }

      passwordInput.value = '';
      const { data: aalData } = await client.auth.mfa.getAuthenticatorAssuranceLevel();
      if (aalData?.currentLevel === 'aal2') {
        window.location.replace('dashboard.html');
        return;
      }

      window.location.replace('mfa.html');
    } catch (err) {
      setFormSubmitting(form, submitBtn, false);
      const norm = normalizeBackendError(err);
      renderAuthAlert(alertSlot, 'service-unavailable', { message: norm.userMessage });
    }
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initAdminLoginPage, { once: true });
} else {
  initAdminLoginPage();
}
