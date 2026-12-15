/**
 * SARVAM 2027 — Student Profile Controller (Phase 04 Frontend-Only)
 * Displays neutral read-only academic record fields until authenticated in Phase 05.
 */

import { fetchStudentProfileData } from '../student-data.js';
import { applyStudentIdentity, initStudentShell } from '../student-shell.js';

async function initStudentProfilePage() {
  initStudentShell({ showAssistant: true });
  const { student } = await fetchStudentProfileData();
  applyStudentIdentity(student);

  const setField = (id, value, fallback) => {
    const el = document.getElementById(id);
    if (el) el.textContent = student.authenticated && value ? value : fallback;
  };

  setField('profile-name', student.name, 'Unavailable until sign-in');
  setField('profile-prn', student.prn, 'Unavailable until sign-in');
  setField('profile-department', student.department, 'Unavailable until sign-in');
  setField('profile-semester', student.semester, 'Unavailable until sign-in');
  setField('profile-email', student.email, 'Unavailable until sign-in');

  const verifiedEl = document.getElementById('profile-email-verified');
  if (verifiedEl) {
    verifiedEl.textContent = student.authenticated
      ? student.emailVerified
        ? 'Verified'
        : 'Verification Required'
      : 'Pending Authentication';
  }

  const statusEl = document.getElementById('profile-account-status');
  if (statusEl) {
    statusEl.textContent = student.accountStatus || 'Sign-in Required';
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initStudentProfilePage, { once: true });
} else {
  initStudentProfilePage();
}
