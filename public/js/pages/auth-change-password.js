/**
 * SARVAM 2027 — Standalone Change Password Route Guard (Phase 03–09 Privacy Policy)
 * Normal Change Password exists EXCLUSIVELY inside:
 *   Student Dashboard -> Profile -> Privacy & Security (`privacy-security.html`).
 * Direct public URL access to `student/change-password.html` never permits password
 * modification and directs authenticated students to `privacy-security.html`.
 */

import { initAuthShell, renderAuthAlert } from '../auth-utils.js';
import { getAuthenticatedStudentProfile } from '../student-data.js';
import { isSupabaseConfigured } from '../supabase-client.js';

async function initChangePasswordPage() {
  initAuthShell();

  const fieldset = document.getElementById('change-form-fieldset');
  const gateSlot = document.getElementById('change-gate-state');
  const form = document.getElementById('change-password-form');

  // Always keep standalone public form locked
  if (fieldset) fieldset.disabled = true;
  if (form) {
    form.addEventListener('submit', (event) => {
      event.preventDefault();
    });
  }

  let isAuthedStudent = false;
  if (isSupabaseConfigured()) {
    const profile = await getAuthenticatedStudentProfile();
    isAuthedStudent = Boolean(profile.authenticated);
  }

  if (isAuthedStudent) {
    renderAuthAlert(gateSlot, 'session-required', {
      title: 'Use Profile → Privacy & Security',
      message:
        'For your account security, password changes are performed exclusively inside your authenticated Student Portal under Profile → Privacy & Security.',
      actions: [
        { label: 'Open Privacy & Security', href: 'privacy-security.html', variant: 'primary' },
        { label: 'Student Dashboard', href: 'dashboard.html', variant: 'outline' },
      ],
    });
    return;
  }

  renderAuthAlert(gateSlot, 'session-required', {
    title: 'Authenticated Student Session Required',
    message:
      'Change Password is available exclusively inside Student Dashboard → Profile → Privacy & Security after signing in. Direct URL access cannot modify a password.',
    actions: [
      { label: 'Go to Student Login', href: 'login.html?redirect=privacy-security.html', variant: 'primary' },
      { label: 'Return to Homepage', href: '../index.html', variant: 'outline' },
    ],
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initChangePasswordPage, { once: true });
} else {
  initChangePasswordPage();
}
