/**
 * SARVAM 2027 — Faculty Student Management & Bulk Import Controller (Phase 10)
 * Connects the existing Student Management UI to the `admin-students` Edge Function.
 * All authorization (JWT + active admin + AAL2) and all validation is re-enforced server-side.
 * Progress shown is read from real import-job counters — never simulated.
 */

import { buildSafeCsv, callAdminStudents, downloadTextFile } from '../admin-api.js';
import { downloadBlankStudentCsvTemplate, validateStudentCsv } from '../admin-csv.js';
import { ADMIN_DEPARTMENTS, VALID_SEMESTERS } from '../admin-data.js';
import { initAdminShell } from '../admin-shell.js';
import { createEl } from '../ui.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PREVIEW_PAGE_SIZE = 25;
const PAGE_SIZE = 25;

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const STATUS_LABELS = {
  active: 'Active',
  inactive: 'Deactivated',
  pending_activation: 'Pending Activation',
};
const ACTIVATION_LABELS = {
  unverified: 'Not started',
  otp_pending: 'OTP pending',
  otp_verified: 'OTP verified',
  activated: 'Activated',
};

/** Builds the Add/Edit form. `onSubmit(values, feedbackSlot)` is called only after client validation. */
function buildStudentForm(mode, initial = {}) {
  const isEdit = mode === 'edit';
  const form = createEl('form', { className: 'admin-form-grid', attrs: { id: `student-${mode}-form`, novalidate: '' } });

  const field = (id, label, control, hint) => {
    const wrap = createEl('div', { className: 'admin-field' });
    const err = createEl('p', { className: 'admin-field-error', role: 'alert' });
    wrap.append(createEl('label', { text: label, attrs: { for: id } }), control);
    if (hint) wrap.append(createEl('span', { className: 'field-hint', text: hint }));
    wrap.append(err);
    return { wrap, err, control };
  };

  const prn = createEl('input', { className: 'admin-input', attrs: { id: `${mode}-prn`, type: 'text', placeholder: 'Official PRN (text; leading zeros kept)' } });
  if (isEdit) {
    prn.value = initial.prn || '';
    prn.readOnly = true;
  }
  const name = createEl('input', { className: 'admin-input', attrs: { id: `${mode}-name`, type: 'text', placeholder: 'Official full name' } });
  const dept = createEl('select', { className: 'admin-select', attrs: { id: `${mode}-dept` } });
  dept.appendChild(createEl('option', { text: 'Select department...', attrs: { value: '' } }));
  ADMIN_DEPARTMENTS.forEach((d) => dept.appendChild(createEl('option', { text: `${d.code} — ${d.name}`, attrs: { value: d.code } })));
  const sem = createEl('select', { className: 'admin-select', attrs: { id: `${mode}-sem` } });
  sem.appendChild(createEl('option', { text: 'Select semester...', attrs: { value: '' } }));
  VALID_SEMESTERS.forEach((s) => sem.appendChild(createEl('option', { text: s, attrs: { value: s } })));
  const email = createEl('input', { className: 'admin-input', attrs: { id: `${mode}-email`, type: 'email', placeholder: 'student@college.edu' } });

  const fPrn = field(`${mode}-prn`, 'Permanent Register Number (PRN)', prn, isEdit ? 'PRN is permanent and cannot be edited here.' : 'Duplicate PRNs are rejected by the server.');
  const fName = field(`${mode}-name`, 'Full Name', name);
  const fDept = field(`${mode}-dept`, 'Department', dept);
  const fSem = field(`${mode}-sem`, 'Semester', sem);
  const fEmail = field(`${mode}-email`, 'Registered Email Address', email, isEdit ? 'Changing the email invalidates sessions and requires the student to verify the new address again.' : null);

  let reason = null;
  let fReason = null;
  if (isEdit) {
    reason = createEl('input', { className: 'admin-input', attrs: { id: 'edit-reason', type: 'text', placeholder: 'Required only when changing the email (min 10 chars)' } });
    fReason = field('edit-reason', 'Correction Reason (audit log)', reason);
  }
  const feedback = createEl('div', { className: 'admin-field admin-field--full', role: 'status' });
  form.append(fPrn.wrap, fName.wrap, fDept.wrap, fSem.wrap, fEmail.wrap);
  if (fReason) form.append(fReason.wrap);
  form.append(feedback);

  if (isEdit) {
    name.value = initial.full_name || '';
    dept.value = initial.department_code || '';
    sem.value = initial.semester || '';
    email.value = initial.registered_email || '';
  }

  function collect() {
    let ok = true;
    const set = (f, msg) => {
      f.err.textContent = msg;
      if (msg) {
        f.control.setAttribute('aria-invalid', 'true');
        ok = false;
      } else f.control.removeAttribute('aria-invalid');
    };
    if (!isEdit) set(fPrn, !prn.value.trim() ? 'PRN is required.' : /\s/.test(prn.value.trim()) ? 'PRN cannot contain spaces.' : '');
    set(fName, !name.value.trim() ? 'Full name is required.' : '');
    set(fDept, !dept.value ? 'Select CHE, EE, or ME.' : '');
    set(fSem, !sem.value ? 'Select a semester.' : '');
    const em = email.value.trim();
    set(fEmail, !em ? 'Email is required.' : !EMAIL_RE.test(em) ? 'Enter a valid email.' : '');
    if (!ok) return null;
    return {
      prn: prn.value.trim(),
      fullName: name.value.trim(),
      department: dept.value,
      semester: sem.value,
      email: em,
      reason: reason ? reason.value.trim() : '',
    };
  }
  return { form, feedback, collect };
}

function showFeedback(slot, text, isError) {
  slot.replaceChildren(createEl('div', { className: isError ? 'admin-danger-callout' : 'admin-info-box', text }));
}

async function initAdminStudentsPage() {
  const { modal, ready } = initAdminShell({ activeId: 'students', pageTitle: 'Student Management' });
  const $ = (id) => document.getElementById(id);

  // -------------------------------------------------------------------------
  // Directory state (server-side pagination & filters)
  // -------------------------------------------------------------------------
  const state = { page: 1, totalCount: 0, rows: [], selected: new Set(), busy: false };
  const tbody = $('students-table-body');
  const emptyState = $('students-empty-state');
  const countBadge = $('students-count-badge');
  const selectedCountEl = $('students-selected-count');
  const pageInfo = $('students-page-info');
  const prevPageBtn = $('btn-students-prev');
  const nextPageBtn = $('btn-students-next');
  const selectAll = $('students-select-all');

  function currentFilters() {
    return {
      search: $('student-search')?.value.trim() || '',
      department: $('student-filter-dept')?.value === 'all' ? '' : $('student-filter-dept')?.value,
      semester: $('student-filter-sem')?.value === 'all' ? '' : $('student-filter-sem')?.value,
      accountStatus: $('student-filter-status')?.value === 'all' ? '' : $('student-filter-status')?.value,
      activationStatus: $('student-filter-activation')?.value === 'all' ? '' : $('student-filter-activation')?.value,
    };
  }

  function updateSelectedUi() {
    if (selectedCountEl) selectedCountEl.textContent = String(state.selected.size);
  }

  function renderRows() {
    const frag = document.createDocumentFragment();
    state.rows.forEach((s) => {
      const tr = createEl('tr');
      const cbTd = createEl('td');
      const cb = createEl('input', { attrs: { type: 'checkbox', 'aria-label': `Select ${s.prn}` } });
      cb.checked = state.selected.has(s.id);
      cb.addEventListener('change', () => {
        if (cb.checked) state.selected.add(s.id);
        else state.selected.delete(s.id);
        updateSelectedUi();
      });
      cbTd.appendChild(cb);

      const statusTd = createEl('td');
      statusTd.appendChild(
        createEl('span', {
          className: `admin-pill ${s.account_status === 'active' ? 'admin-pill--ok' : s.account_status === 'inactive' ? 'admin-pill--danger' : 'admin-pill--neutral'}`,
          text: STATUS_LABELS[s.account_status] || s.account_status,
        })
      );
      const actTd = createEl('td');
      actTd.appendChild(
        createEl('span', {
          className: `admin-pill ${s.activation_status === 'activated' ? 'admin-pill--ok' : 'admin-pill--neutral'}`,
          text: ACTIVATION_LABELS[s.activation_status] || s.activation_status,
        })
      );
      const actionsTd = createEl('td');
      const viewBtn = createEl('button', { className: 'btn btn--outline btn--sm', text: 'View', attrs: { type: 'button' } });
      viewBtn.addEventListener('click', () => viewStudent(s.id, viewBtn));
      actionsTd.appendChild(viewBtn);

      tr.append(
        cbTd,
        createEl('td', { text: s.prn }),
        createEl('td', { text: s.full_name }),
        createEl('td', { text: s.department_code }),
        createEl('td', { text: s.semester }),
        createEl('td', { text: s.registered_email }),
        statusTd,
        actTd,
        actionsTd
      );
      frag.appendChild(tr);
    });
    tbody.replaceChildren(frag);
    if (emptyState) emptyState.hidden = state.rows.length > 0;
    if (selectAll) selectAll.checked = false;
  }

  async function loadStudents() {
    if (!tbody) return;
    const emptyTitle = emptyState?.querySelector('.admin-empty-title');
    const copy = $('students-empty-copy');
    const res = await callAdminStudents('list-students', { page: state.page, pageSize: PAGE_SIZE, ...currentFilters() });
    if (!res.ok) {
      state.rows = [];
      state.totalCount = 0;
      renderRows();
      if (emptyTitle) emptyTitle.textContent = 'Student directory unavailable';
      if (copy) copy.textContent = res.message || 'Unable to load student records from the backend service.';
      if (countBadge) countBadge.textContent = 'Unavailable';
      if (pageInfo) pageInfo.textContent = 'Student directory unavailable';
      if (prevPageBtn) prevPageBtn.disabled = true;
      if (nextPageBtn) nextPageBtn.disabled = true;
      return;
    }
    state.rows = res.data.students || [];
    state.totalCount = res.data.totalCount || 0;
    const totalPages = Math.max(1, Math.ceil(state.totalCount / PAGE_SIZE));
    if (countBadge) countBadge.textContent = `${state.totalCount} student${state.totalCount === 1 ? '' : 's'}`;
    if (pageInfo) pageInfo.textContent = `Showing ${state.rows.length} of ${state.totalCount} students (Page ${state.page} of ${totalPages})`;
    if (prevPageBtn) prevPageBtn.disabled = state.page <= 1;
    if (nextPageBtn) nextPageBtn.disabled = state.page >= totalPages;
    if (emptyTitle) emptyTitle.textContent = 'No student records provisioned yet';
    if (copy) copy.textContent = 'No student records match the current filters.';
    renderRows();
  }

  let searchTimer = null;
  const reload = () => {
    state.page = 1;
    loadStudents();
  };
  $('student-search')?.addEventListener('input', () => {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(reload, 350);
  });
  ['student-filter-dept', 'student-filter-sem', 'student-filter-status', 'student-filter-activation'].forEach((id) =>
    $(id)?.addEventListener('change', reload)
  );
  prevPageBtn?.addEventListener('click', () => { state.page -= 1; loadStudents(); });
  nextPageBtn?.addEventListener('click', () => { state.page += 1; loadStudents(); });
  selectAll?.addEventListener('change', () => {
    state.rows.forEach((r) => (selectAll.checked ? state.selected.add(r.id) : state.selected.delete(r.id)));
    renderRows();
    if (selectAll) selectAll.checked = selectAll.checked;
    updateSelectedUi();
  });

  function requireSingleSelection(trigger) {
    if (state.selected.size !== 1) {
      modal.open({ eyebrowText: 'Selection Required', titleText: 'Select exactly one student', content: 'Tick the checkbox of exactly one student row for this action.' }, trigger);
      return null;
    }
    return Array.from(state.selected)[0];
  }
  function requireAnySelection(trigger) {
    if (state.selected.size === 0) {
      modal.open({ eyebrowText: 'Selection Required', titleText: 'No students selected', content: 'Tick one or more student rows first.' }, trigger);
      return null;
    }
    return Array.from(state.selected);
  }

  const resultModal = (title, text, trigger) => modal.open({ eyebrowText: 'Student Management', titleText: title, content: text }, trigger);

  // -------------------------------------------------------------------------
  // View / Add / Edit
  // -------------------------------------------------------------------------
  async function viewStudent(id, trigger) {
    const res = await callAdminStudents('get-student', { studentId: id });
    if (!res.ok) return resultModal('Unable to load student', res.message, trigger);
    const s = res.data.student;
    const d = res.data.dependencies;
    const body = createEl('div');
    [
      `PRN: ${s.prn}`,
      `Name: ${s.full_name}`,
      `Department: ${s.department_code} • Semester: ${s.semester}`,
      `Registered email: ${s.registered_email}`,
      `Account: ${STATUS_LABELS[s.account_status] || s.account_status} • Activation: ${ACTIVATION_LABELS[s.activation_status] || s.activation_status}`,
      `Festival history: ${d.registrations} registration(s), ${d.publishedResults} published result(s), ${d.certificates} certificate(s)`,
      'Passwords and OTPs are never visible to administrators.',
    ].forEach((t) => body.appendChild(createEl('p', { text: t })));
    modal.open({ eyebrowText: 'Student Record', titleText: s.full_name, content: body }, trigger);
  }
  $('btn-view-student-preview')?.addEventListener('click', (e) => {
    const id = requireSingleSelection(e.currentTarget);
    if (id) viewStudent(id, e.currentTarget);
  });

  $('btn-add-student')?.addEventListener('click', (e) => {
    const trigger = e.currentTarget;
    const { form, feedback, collect } = buildStudentForm('add');
    let submitting = false;
    modal.open(
      {
        eyebrowText: 'Student Provisioning',
        titleText: 'Add Student Account',
        content: form,
        large: true,
        buttons: [
          { label: 'Cancel', variant: 'outline' },
          {
            label: 'Provision Student',
            variant: 'primary',
            onClick: async (close) => {
              if (submitting) return;
              const v = collect();
              if (!v) return;
              submitting = true;
              showFeedback(feedback, 'Provisioning on the server...', false);
              try {
                const res = await callAdminStudents('add-student', v);
                if (!res.ok) {
                  showFeedback(feedback, res.message, true);
                  return;
                }
                close();
                await loadStudents();
                resultModal('Student provisioned', `Account for ${res.data.student.prn} created in Pending Activation state. No email was sent; the student activates via PRN + email OTP.`, trigger);
              } finally {
                submitting = false;
              }
            },
          },
        ],
      },
      trigger
    );
  });

  $('btn-edit-student-preview')?.addEventListener('click', async (e) => {
    const trigger = e.currentTarget;
    const id = requireSingleSelection(trigger);
    if (!id) return;
    const res = await callAdminStudents('get-student', { studentId: id });
    if (!res.ok) return resultModal('Unable to load student', res.message, trigger);
    const { form, feedback, collect } = buildStudentForm('edit', res.data.student);
    let submitting = false;
    modal.open(
      {
        eyebrowText: 'Student Record Update',
        titleText: 'Edit Student Account',
        content: form,
        large: true,
        buttons: [
          { label: 'Cancel', variant: 'outline' },
          {
            label: 'Save Changes',
            variant: 'primary',
            onClick: async (close) => {
              if (submitting) return;
              const v = collect();
              if (!v) return;
              submitting = true;
              showFeedback(feedback, 'Saving...', false);
              try {
                const r = await callAdminStudents('edit-student', { studentId: id, ...v });
                if (!r.ok) {
                  showFeedback(feedback, r.message, true);
                  return;
                }
                close();
                await loadStudents();
                resultModal(
                  'Student updated',
                  r.data.emailReverificationRequired
                    ? 'Email changed. Sessions were revoked and the student must verify the new address again through first-time activation.'
                    : 'Student record updated.',
                  trigger
                );
              } finally {
                submitting = false;
              }
            },
          },
        ],
      },
      trigger
    );
  });

  // -------------------------------------------------------------------------
  // Deactivate / Reactivate / Recovery / Delete / Bulk / Export
  // -------------------------------------------------------------------------
  async function runBulk(operation, ids, trigger, reason) {
    const res = await callAdminStudents('bulk-action', { operation, studentIds: ids, reason });
    if (!res.ok) return resultModal('Operation failed', res.message, trigger);
    state.selected.clear();
    updateSelectedUi();
    await loadStudents();
    const d = res.data;
    let text = `${d.succeededCount} of ${d.requestedCount} succeeded; ${d.failedCount} failed.`;
    if (d.retainedHistoricalCount) text += ` ${d.retainedHistoricalCount} deleted student(s) had published history, so results were retained and personal data anonymized.`;
    resultModal(d.status === 'BULK_COMPLETED' ? 'Completed' : 'Completed with issues', text, trigger);
  }

  function confirmDialog({ eyebrow, title, lines, danger, label, trigger, onConfirm }) {
    const body = createEl('div');
    lines.forEach((l) => body.appendChild(createEl('p', { text: l })));
    modal.open(
      {
        eyebrowText: eyebrow,
        titleText: title,
        content: body,
        buttons: [
          { label: 'Cancel', variant: 'outline' },
          { label, variant: danger ? 'danger' : 'primary', onClick: (close) => { close(); onConfirm(); } },
        ],
      },
      trigger
    );
  }

  $('btn-deactivate-student')?.addEventListener('click', (e) => {
    const trigger = e.currentTarget;
    const ids = requireAnySelection(trigger);
    if (!ids) return;
    confirmDialog({
      eyebrow: 'Reversible Account Control',
      title: 'Deactivate Student Account',
      lines: [`${ids.length} account(s) will be blocked from sign-in and private data access; sessions are revoked. Historical records are preserved.`],
      label: 'Confirm Deactivate',
      trigger,
      onConfirm: () => runBulk('deactivate', ids, trigger, null),
    });
  });
  $('btn-bulk-deactivate')?.addEventListener('click', (e) => $('btn-deactivate-student').click());
  $('btn-reactivate-student')?.addEventListener('click', (e) => {
    const trigger = e.currentTarget;
    const ids = requireAnySelection(trigger);
    if (!ids) return;
    confirmDialog({
      eyebrow: 'Reversible Account Control',
      title: 'Reactivate Student Account',
      lines: [`${ids.length} account(s) will regain eligible access. Students who never completed activation must still complete it.`],
      label: 'Confirm Reactivate',
      trigger,
      onConfirm: () => runBulk('reactivate', ids, trigger, null),
    });
  });
  $('btn-bulk-reactivate')?.addEventListener('click', () => $('btn-reactivate-student').click());

  $('btn-initiate-recovery')?.addEventListener('click', (e) => {
    const trigger = e.currentTarget;
    const id = requireSingleSelection(trigger);
    if (!id) return;
    confirmDialog({
      eyebrow: 'Faculty-Assisted Recovery',
      title: 'Send Password Recovery Link',
      lines: ['A single-use recovery link will be emailed to the student\u2019s registered address. Admins never see passwords or OTPs, and recovery cannot bypass first-time activation.'],
      label: 'Send Recovery Link',
      trigger,
      onConfirm: async () => {
        const res = await callAdminStudents('initiate-student-recovery', { studentId: id });
        resultModal(res.ok ? 'Recovery link sent' : 'Recovery not sent', res.ok ? `Link sent to ${res.data.maskedEmail}.` : res.message, trigger);
      },
    });
  });

  $('btn-single-delete-dialog')?.addEventListener('click', async (e) => {
    const trigger = e.currentTarget;
    const id = requireSingleSelection(trigger);
    if (!id) return;
    const res = await callAdminStudents('inspect-delete', { studentId: id });
    if (!res.ok) return resultModal('Unable to inspect student', res.message, trigger);
    const { student, dependencies: d } = res.data;
    const body = createEl('div');
    body.append(
      createEl('div', { className: 'admin-danger-callout', text: `Permanently delete ${student.full_name} (PRN ${student.prn})? This removes the login identity and cannot be undone. Use Deactivate for a reversible suspension.` }),
      createEl('p', { text: `Registrations: ${d.registrations} • Attendance: ${d.attendance} • Published results: ${d.publishedResults} • Certificates: ${d.certificates}` }),
      createEl('p', {
        text: d.requiresHistoricalRetention
          ? 'This student has historical festival records. Results and certificate records will be RETAINED (personal contact data anonymized) so department standings are not corrupted.'
          : 'No historical festival records exist; the profile will be fully deleted.',
      })
    );
    const confirmInput = createEl('input', { className: 'admin-input', attrs: { type: 'text', placeholder: `Type PRN ${student.prn} to confirm`, 'aria-label': 'Type PRN to confirm' } });
    const slot = createEl('div');
    body.append(confirmInput, slot);
    modal.open(
      {
        eyebrowText: 'Destructive Action Safeguard',
        titleText: 'Confirm Permanent Student Deletion',
        content: body,
        buttons: [
          { label: 'Cancel', variant: 'outline' },
          {
            label: 'Confirm Delete',
            variant: 'danger',
            onClick: async (close) => {
              if (confirmInput.value.trim() !== student.prn) return showFeedback(slot, 'PRN confirmation does not match.', true);
              const r = await callAdminStudents('delete-student', { studentId: id, confirmPrn: confirmInput.value.trim() });
              if (!r.ok) return showFeedback(slot, r.message, true);
              close();
              state.selected.clear();
              updateSelectedUi();
              await loadStudents();
              resultModal('Student deleted', r.data.message, trigger);
            },
          },
        ],
      },
      trigger
    );
  });

  $('btn-bulk-delete-dialog')?.addEventListener('click', (e) => {
    const trigger = e.currentTarget;
    const ids = requireAnySelection(trigger);
    if (!ids) return;
    confirmDialog({
      eyebrow: 'Bulk Destructive Action Safeguard',
      title: 'Confirm Bulk Student Deletion',
      lines: [
        `${ids.length} student account(s) will be permanently removed (login identity deleted).`,
        'Students with published results/certificates are retained in anonymized form so standings stay intact. Outcomes are reported per student.',
      ],
      danger: true,
      label: `Delete ${ids.length} Student(s)`,
      trigger,
      onConfirm: () => runBulk('delete', ids, trigger, null),
    });
  });

  async function exportStudents(scope, trigger) {
    const payload = { scope, ...currentFilters() };
    if (scope === 'selected') {
      const ids = requireAnySelection(trigger);
      if (!ids) return;
      payload.studentIds = ids;
    }
    const res = await callAdminStudents('export-students', payload);
    if (!res.ok) return resultModal('Export failed', res.message, trigger);
    downloadTextFile(res.data.filename, res.data.csvContent);
    resultModal('Export ready', `${res.data.exportedCount} record(s) exported. The file contains student data \u2014 store it securely.`, trigger);
  }
  $('btn-export-students')?.addEventListener('click', (e) => {
    const f = currentFilters();
    exportStudents(Object.values(f).some(Boolean) ? 'filtered' : 'all', e.currentTarget);
  });
  $('btn-export-selected')?.addEventListener('click', (e) => exportStudents('selected', e.currentTarget));

  ['btn-download-csv-template', 'btn-download-csv-template-2'].forEach((id) => $(id)?.addEventListener('click', downloadBlankStudentCsvTemplate));

  // -------------------------------------------------------------------------
  // CSV preview + server import
  // -------------------------------------------------------------------------
  let parsedState = null;
  let csvTextMemory = '';
  let csvFilename = '';
  let serverConflicts = [];
  let previewPage = 1;
  let importRunning = false;

  const els = {
    fileInput: $('csv-file-input'), fileMeta: $('csv-file-meta'), filename: $('csv-filename'), filesize: $('csv-filesize'),
    fatal: $('csv-fatal-error'), panel: $('csv-results-panel'),
    total: $('csv-stat-total'), valid: $('csv-stat-valid'), invalid: $('csv-stat-invalid'), dupPrn: $('csv-stat-dup-prn'), dupEmail: $('csv-stat-dup-email'),
    stageParsed: $('csv-stage-parsed'), stageValidated: $('csv-stage-validated'), stageProv: $('csv-stage-provisioned'),
    failedSection: $('csv-failed-section'), errorsList: $('csv-errors-list'), previewBody: $('csv-preview-body'),
    previewMeta: $('csv-preview-meta'), pageInfo: $('csv-preview-page-info'), prev: $('btn-csv-prev'), next: $('btn-csv-next'),
    confirm: $('btn-csv-confirm'), cancel: $('btn-csv-cancel'), retry: $('btn-csv-retry'), report: $('btn-csv-error-report'),
    ackWrap: $('csv-ack-wrap'), ack: $('csv-ack-rejected'), ackText: $('csv-ack-text'), conflictInfo: $('csv-conflict-info'),
    progLabel: $('csv-progress-label'), progPct: $('csv-progress-pct'), progBar: $('csv-progress-bar'), progFill: $('csv-progress-fill'),
  };

  function resetCsv() {
    if (importRunning) return;
    parsedState = null; csvTextMemory = ''; csvFilename = ''; serverConflicts = []; previewPage = 1;
    if (els.fileInput) els.fileInput.value = '';
    if (els.fileMeta) els.fileMeta.hidden = true;
    if (els.fatal) { els.fatal.hidden = true; els.fatal.textContent = ''; }
    if (els.panel) els.panel.hidden = true;
    els.errorsList?.replaceChildren();
    els.previewBody?.replaceChildren();
  }

  function renderPreview() {
    if (!parsedState || !els.previewBody) return;
    const rows = parsedState.allParsedRows;
    const pages = Math.max(1, Math.ceil(rows.length / PREVIEW_PAGE_SIZE));
    previewPage = Math.min(Math.max(1, previewPage), pages);
    const slice = rows.slice((previewPage - 1) * PREVIEW_PAGE_SIZE, previewPage * PREVIEW_PAGE_SIZE);
    const conflictRows = new Set(serverConflicts.map((c) => c.rowNumber));
    const frag = document.createDocumentFragment();
    slice.forEach((rec) => {
      const tr = createEl('tr');
      const td = createEl('td');
      const conflict = rec.valid && conflictRows.has(rec.rowNumber);
      td.appendChild(createEl('span', {
        className: `admin-pill ${rec.valid && !conflict ? 'admin-pill--ok' : 'admin-pill--danger'}`,
        text: conflict ? 'Already exists in database' : rec.valid ? 'Valid' : rec.errors[0],
      }));
      tr.append(createEl('td', { text: String(rec.rowNumber) }), createEl('td', { text: rec.prn || '—' }), createEl('td', { text: rec.full_name || '—' }),
        createEl('td', { text: rec.department || '—' }), createEl('td', { text: rec.semester || '—' }), createEl('td', { text: rec.email || '—' }), td);
      frag.appendChild(tr);
    });
    els.previewBody.replaceChildren(frag);
    if (els.previewMeta) els.previewMeta.textContent = `Showing ${slice.length} of ${rows.length} parsed rows`;
    if (els.pageInfo) els.pageInfo.textContent = `Page ${previewPage} of ${pages}`;
    if (els.prev) els.prev.disabled = previewPage <= 1;
    if (els.next) els.next.disabled = previewPage >= pages;
  }

  function setProgress(job) {
    if (!job) return;
    const total = job.total_rows || 0;
    const pct = total ? Math.min(100, Math.round(((job.processed_rows || 0) / total) * 100)) : 0;
    if (els.progLabel) els.progLabel.textContent = `Import ${job.job_status.replace(/_/g, ' ')} — provisioned ${job.provisioned_rows}, failed ${job.failed_rows}, skipped ${job.skipped_rows}`;
    if (els.progPct) els.progPct.textContent = `${pct}% processed`;
    if (els.progBar) els.progBar.setAttribute('aria-valuenow', String(pct));
    if (els.progFill) els.progFill.style.width = `${pct}%`;
  }

  async function handleCsvFile(file) {
    if (!file) return;
    els.fileMeta.hidden = false;
    els.filename.textContent = file.name;
    els.filesize.textContent = formatBytes(file.size);
    els.fatal.hidden = true;
    const text = await file.text();
    csvTextMemory = text;
    csvFilename = file.name;
    const v = validateStudentCsv(text, { fileSizeBytes: file.size });
    parsedState = v;
    previewPage = 1;
    serverConflicts = [];
    if (v.fatalError) {
      els.fatal.textContent = v.fatalError;
      els.fatal.hidden = false;
      els.panel.hidden = true;
      return;
    }
    els.panel.hidden = false;
    els.stageParsed.className = 'admin-pill admin-pill--ok';
    els.stageParsed.textContent = `1. CSV Parse: Parsed (${v.totalRows} rows)`;
    els.stageValidated.className = `admin-pill ${v.validated ? 'admin-pill--ok' : 'admin-pill--danger'}`;
    els.stageValidated.textContent = v.validated ? `2. CSV Validation: Passed (${v.validRows.length} valid)` : `2. CSV Validation: Issues (${v.validRows.length} valid, ${v.invalidRows.length} invalid)`;
    els.stageProv.className = 'admin-pill admin-pill--neutral';
    els.stageProv.textContent = '3. Database Provisioning: Not started';
    els.total.textContent = String(v.totalRows);
    els.valid.textContent = String(v.validRows.length);
    els.invalid.textContent = String(v.invalidRows.length);
    els.dupPrn.textContent = String(v.duplicatePrnCount);
    els.dupEmail.textContent = String(v.duplicateEmailCount);
    els.errorsList.replaceChildren(...v.invalidRows.map((r) => createEl('div', { className: 'csv-error-row', text: `Row ${r.rowNumber} (PRN: ${r.prn || 'empty'}): ${r.errors.join('; ')}` })));
    els.failedSection.hidden = v.invalidRows.length === 0;
    els.report.hidden = v.invalidRows.length === 0;

    // Server-side re-validation + existing-database conflict check (still creates NO accounts)
    els.conflictInfo.textContent = 'Checking existing database records...';
    const pre = await callAdminStudents('preview-csv-conflicts', { csvText: text });
    if (!pre.ok) {
      els.conflictInfo.textContent = `Server check unavailable: ${pre.message}`;
      els.confirm.disabled = true;
    } else {
      serverConflicts = pre.data.conflicts || [];
      const dc = pre.data.departmentCounts;
      els.conflictInfo.textContent = `Server validation: ${pre.data.readyToImportCount} ready to import, ${pre.data.dbConflictCount} database conflict(s). Departments (valid rows) — CHE ${dc.CHE}, EE ${dc.EE}, ME ${dc.ME}.`;
      const rejected = v.invalidRows.length + pre.data.dbConflictCount;
      els.ackWrap.hidden = rejected === 0;
      els.ack.checked = false;
      els.ackText.textContent = `I acknowledge ${rejected} rejected/conflicting row(s) will be skipped and only ${pre.data.readyToImportCount} valid row(s) imported.`;
      els.confirm.disabled = pre.data.readyToImportCount === 0;
    }
    renderPreview();
  }

  $('btn-csv-browse')?.addEventListener('click', () => els.fileInput?.click());
  els.fileInput?.addEventListener('change', () => els.fileInput.files?.[0] && handleCsvFile(els.fileInput.files[0]));
  const dz = $('csv-dropzone');
  dz?.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('is-dragover'); });
  dz?.addEventListener('dragleave', () => dz.classList.remove('is-dragover'));
  dz?.addEventListener('drop', (e) => { e.preventDefault(); dz.classList.remove('is-dragover'); const f = e.dataTransfer?.files?.[0]; if (f) handleCsvFile(f); });
  $('btn-csv-remove')?.addEventListener('click', resetCsv);
  els.cancel?.addEventListener('click', resetCsv);
  els.prev?.addEventListener('click', () => { previewPage -= 1; renderPreview(); });
  els.next?.addEventListener('click', () => { previewPage += 1; renderPreview(); });

  els.report?.addEventListener('click', () => {
    if (!parsedState) return;
    const rows = parsedState.invalidRows.map((r) => [r.rowNumber, r.prn, r.errors.join('; ')]);
    downloadTextFile('SARVAM_2027_CSV_Validation_Errors.csv', buildSafeCsv(['row', 'prn', 'errors'], rows));
  });

  async function pollJob(jobId) {
    importRunning = true;
    els.confirm.disabled = true;
    els.stageProv.className = 'admin-pill admin-pill--neutral';
    els.stageProv.textContent = '3. Database Provisioning: Running';
    let guard = 0;
    while (guard < 200) {
      guard += 1;
      const res = await callAdminStudents('process-import-batch', { jobId, batchSize: 20 });
      if (!res.ok) {
        els.progLabel.textContent = `Import paused: ${res.message}`;
        els.stageProv.className = 'admin-pill admin-pill--danger';
        els.stageProv.textContent = '3. Database Provisioning: Paused (resume from Import Job History)';
        break;
      }
      setProgress(res.data.job);
      if (res.data.done) {
        const ok = res.data.job.job_status === 'completed';
        els.stageProv.className = `admin-pill ${ok ? 'admin-pill--ok' : 'admin-pill--danger'}`;
        els.stageProv.textContent = `3. Database Provisioning: ${res.data.job.job_status.replace(/_/g, ' ')}`;
        break;
      }
      if (res.data.claimedCount === 0) {
        // Another worker holds the lease; wait before checking again
        await new Promise((r) => window.setTimeout(r, 3000));
      }
    }
    importRunning = false;
    await Promise.all([loadStudents(), loadJobs()]);
  }

  els.confirm?.addEventListener('click', async () => {
    if (!parsedState || importRunning) return;
    const rejectedNeeded = !els.ackWrap.hidden;
    if (rejectedNeeded && !els.ack.checked) {
      return modal.open({ eyebrowText: 'Acknowledgement Required', titleText: 'Acknowledge rejected records', content: 'Tick the acknowledgement box to import only the valid rows.' }, els.confirm);
    }
    els.confirm.disabled = true;
    const res = await callAdminStudents('create-import-job', { csvText: csvTextMemory, filename: csvFilename, acknowledgeRejected: els.ack.checked });
    if (!res.ok) {
      els.confirm.disabled = false;
      return modal.open({ eyebrowText: 'Import not started', titleText: 'Import blocked', content: res.message }, els.confirm);
    }
    setProgress(res.data.job);
    // Raw CSV text is no longer needed after staging on the server; drop it from memory.
    csvTextMemory = '';
    pollJob(res.data.job.id);
  });

  els.retry?.addEventListener('click', () => $('import-history')?.scrollIntoView({ behavior: 'smooth' }));

  // -------------------------------------------------------------------------
  // Import job history (resume / retry / failed report)
  // -------------------------------------------------------------------------
  const jobsBody = $('import-jobs-body');
  async function loadJobs() {
    if (!jobsBody) return;
    const res = await callAdminStudents('list-import-jobs');
    const empty = $('import-jobs-empty');
    if (!res.ok) {
      jobsBody.replaceChildren();
      if (empty) { empty.hidden = false; empty.textContent = `Import history unavailable: ${res.message}`; }
      return;
    }
    const jobs = res.data.jobs || [];
    if (empty) { empty.hidden = jobs.length > 0; empty.textContent = 'No import jobs yet.'; }
    const frag = document.createDocumentFragment();
    jobs.forEach((j) => {
      const tr = createEl('tr');
      const actions = createEl('td');
      const mk = (label, fn) => { const b = createEl('button', { className: 'btn btn--outline btn--sm', text: label, attrs: { type: 'button' } }); b.addEventListener('click', fn); actions.appendChild(b); };
      if (['pending', 'processing'].includes(j.job_status)) mk('Resume', () => !importRunning && pollJob(j.id));
      if (['completed_with_errors', 'failed'].includes(j.job_status)) mk('Retry Failed', async () => {
        const r = await callAdminStudents('retry-import-job', { jobId: j.id });
        if (!r.ok) return resultModal('Retry not possible', r.message, null);
        pollJob(j.id);
      });
      mk('Failed Report', async () => {
        const r = await callAdminStudents('get-import-job', { jobId: j.id });
        if (!r.ok) return resultModal('Report unavailable', r.message, null);
        const rows = (r.data.failedItems || []).map((i) => [i.row_number, i.prn, i.provisioning_stage, i.error_message || '', i.is_retryable ? 'yes' : 'no']);
        downloadTextFile(`SARVAM_2027_Import_${j.id.slice(0, 8)}_report.csv`, buildSafeCsv(['row', 'prn', 'status', 'error', 'retryable'], rows));
      });
      tr.append(
        createEl('td', { text: j.source_filename }),
        createEl('td', { text: j.job_status.replace(/_/g, ' ') }),
        createEl('td', { text: `${j.processed_rows}/${j.total_rows}` }),
        createEl('td', { text: String(j.provisioned_rows) }),
        createEl('td', { text: String(j.failed_rows) }),
        createEl('td', { text: String(j.skipped_rows) }),
        actions
      );
      frag.appendChild(tr);
    });
    jobsBody.replaceChildren(frag);
  }
  $('btn-refresh-jobs')?.addEventListener('click', loadJobs);

  const isAuthorized = await ready;
  if (!isAuthorized) return;
  await Promise.all([loadStudents(), loadJobs()]);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initAdminStudentsPage, { once: true });
} else {
  initAdminStudentsPage();
}
