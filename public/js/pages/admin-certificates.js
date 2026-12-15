/**
 * SARVAM 2027 — Faculty Certificate Management Module (Phase 13)
 * Connects `admin/certificates.html` to MFA-protected `admin-certificates` Edge Function:
 *   - Official template upload (PDF / PNG / JPEG <= 10 MB)
 *   - Field layout configuration & live PDF placement preview
 *   - Server-verified eligibility listing (approved reg / attendance / published results)
 *   - Individual PDF generation & bounded-batch bulk generation with interrupted-job recovery
 *   - Review (Preview PDF, Approve, Reject, Regenerate), explicit-confirm Publish, Revoke/Unpublish, CSV Export
 */

import { callAdminCertificates, downloadTextFile } from '../admin-api.js';
import { createEl } from '../ui.js';

function openBase64PdfPreview(base64) {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  const blob = new Blob([bytes], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  window.open(url, '_blank', 'noopener,noreferrer');
  window.setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Unable to read template file.'));
    reader.readAsDataURL(file);
  });
}

export function initCertificatesModule(modal) {
  const state = {
    activeTemplate: null,
    programmes: [],
    eligibleStudents: [],
    certificates: [],
    activeJob: null,
    isProcessingBatch: false,
  };

  const tplStatusPill = document.getElementById('cert-template-status-pill');
  const tplForm = document.getElementById('admin-cert-template-form');
  const tplIdInp = document.getElementById('cert-template-id');
  const tplFileInp = document.getElementById('cert-template-file');
  const fontFamilySel = document.getElementById('cert-font-family');
  const alignSel = document.getElementById('cert-alignment');
  const fontSizeInp = document.getElementById('cert-font-size');
  const progFontSizeInp = document.getElementById('cert-prog-font-size');
  const colorInp = document.getElementById('cert-text-color');
  const nameXInp = document.getElementById('cert-name-x');
  const nameYInp = document.getElementById('cert-name-y');
  const progXInp = document.getElementById('cert-prog-x');
  const progYInp = document.getElementById('cert-prog-y');
  const maxWidthInp = document.getElementById('cert-max-width');
  const reqAttSel = document.getElementById('cert-require-attendance');
  const previewMeta = document.getElementById('cert-config-preview');

  const uploadTplBtn = document.getElementById('btn-cert-upload-tpl');
  const previewSampleBtn = document.getElementById('btn-cert-preview-sample');

  const progSel = document.getElementById('cert-programme');
  const typeSel = document.getElementById('cert-type');
  const studentSel = document.getElementById('cert-student');
  const genSingleBtn = document.getElementById('btn-cert-gen-single');
  const genBulkBtn = document.getElementById('btn-cert-gen-bulk');
  const resumeJobBtn = document.getElementById('btn-cert-resume-job');
  const progressLabel = document.getElementById('cert-progress-label');
  const progressPct = document.getElementById('cert-progress-pct');
  const progressBar = document.getElementById('cert-progress-bar');

  const publishBulkBtn = document.getElementById('btn-cert-publish-bulk');
  const exportBtn = document.getElementById('btn-cert-export');
  const tableWrap = document.getElementById('cert-table-wrap');
  const tbody = document.getElementById('cert-table-tbody');
  const emptyState = document.getElementById('cert-empty-state');

  function syncPreviewText() {
    if (!previewMeta) return;
    const tplNote = state.activeTemplate
      ? `Active template: ${state.activeTemplate.template_name} (${state.activeTemplate.template_mime_type})`
      : 'Original approved certificate template not uploaded yet.';
    previewMeta.textContent = `Fields: {{student_name}} (${fontSizeInp?.value || 24}pt @ ${nameXInp?.value || 50}%, ${nameYInp?.value || 48}%) & {{programme_name}} (${progFontSizeInp?.value || 18}pt @ ${progXInp?.value || 50}%, ${progYInp?.value || 60}%) • Align: ${alignSel?.value || 'center'} • Max width: ${maxWidthInp?.value || 72}% • ${tplNote}`;
  }

  [fontFamilySel, alignSel, fontSizeInp, progFontSizeInp, colorInp, nameXInp, nameYInp, progXInp, progYInp, maxWidthInp].forEach((el) => {
    el?.addEventListener('input', syncPreviewText);
    el?.addEventListener('change', syncPreviewText);
  });

  function applyTemplateToForm(tpl) {
    state.activeTemplate = tpl || null;
    if (tplStatusPill) {
      tplStatusPill.textContent = tpl ? 'Approved Template Uploaded' : 'Template Awaiting Upload';
      tplStatusPill.className = tpl ? 'admin-pill admin-pill--ok' : 'admin-pill admin-pill--warn';
    }
    if (tpl) {
      if (tplIdInp) tplIdInp.value = tpl.id;
      if (fontFamilySel) fontFamilySel.value = tpl.font_family || 'times_roman';
      if (alignSel) alignSel.value = tpl.text_alignment || 'center';
      if (fontSizeInp) fontSizeInp.value = String(tpl.font_size_pt || 24);
      if (progFontSizeInp) progFontSizeInp.value = String(tpl.programme_font_size_pt || 18);
      if (colorInp) colorInp.value = tpl.text_color_hex || '#291F25';
      if (nameXInp) nameXInp.value = String(tpl.student_name_x_pct || 50);
      if (nameYInp) nameYInp.value = String(tpl.student_name_y_pct || 48);
      if (progXInp) progXInp.value = String(tpl.programme_name_x_pct || 50);
      if (progYInp) progYInp.value = String(tpl.programme_name_y_pct || 60);
      if (maxWidthInp) maxWidthInp.value = String(tpl.student_name_max_width_pct || 72);
      if (reqAttSel) reqAttSel.value = tpl.require_attendance_for_participation !== false ? 'true' : 'false';
    }
    syncPreviewText();
  }

  function renderJobProgress(job) {
    state.activeJob = job || null;
    if (!job) {
      if (resumeJobBtn) resumeJobBtn.hidden = true;
      return;
    }
    const total = Math.max(1, Number(job.total_eligible || 0));
    const processed = Number(job.generated_count || 0) + Number(job.skipped_count || 0) + Number(job.failed_count || 0);
    const pct = Math.min(100, Math.round((processed / total) * 100));
    if (progressLabel) {
      progressLabel.textContent = `Job ${job.job_status}: ${job.generated_count || 0} generated, ${job.skipped_count || 0} skipped, ${job.failed_count || 0} failed, ${job.pending_count || 0} pending (of ${job.total_eligible || 0})`;
    }
    if (progressPct) progressPct.textContent = `${pct}%`;
    if (progressBar) progressBar.style.width = `${pct}%`;
    if (resumeJobBtn) {
      resumeJobBtn.hidden = !(Number(job.pending_count || 0) > 0 || Number(job.failed_count || 0) > 0);
    }
  }

  function renderCertificatesTable() {
    if (!tableWrap || !tbody || !emptyState) return;
    tableWrap.hidden = state.certificates.length === 0;
    emptyState.hidden = state.certificates.length > 0;

    const frag = document.createDocumentFragment();
    state.certificates.forEach((c) => {
      const tr = createEl('tr');
      const nameTd = createEl('td');
      nameTd.append(
        createEl('strong', { text: c.student_name_var }),
        createEl('div', {
          className: 'field-hint',
          text: `${c.certificate_number} • PRN ${c.student_profiles?.prn || '—'} (${c.student_profiles?.department_code || '—'}) • v${c.version_number || 1}`,
        })
      );
      if (c.requires_result_review) {
        nameTd.appendChild(createEl('span', { className: 'admin-pill admin-pill--warn', text: 'Result Updated — Review Required' }));
      }

      const appTd = createEl('td');
      appTd.appendChild(
        createEl('span', {
          className:
            c.approval_status === 'approved'
              ? 'admin-pill admin-pill--ok'
              : c.approval_status === 'rejected'
                ? 'admin-pill admin-pill--warn'
                : 'admin-pill admin-pill--neutral',
          text: c.approval_status,
        })
      );

      const pubTd = createEl('td');
      pubTd.appendChild(
        createEl('span', {
          className: c.is_revoked
            ? 'admin-pill admin-pill--warn'
            : c.publication_status === 'published'
              ? 'admin-pill admin-pill--ok'
              : 'admin-pill admin-pill--neutral',
          text: c.is_revoked ? 'revoked' : c.publication_status,
        })
      );

      const actTd = createEl('td');
      const prevBtn = createEl('button', { className: 'btn btn--outline btn--sm', text: 'Preview', attrs: { type: 'button' } });
      prevBtn.addEventListener('click', async () => {
        prevBtn.disabled = true;
        const r = await callAdminCertificates('preview-certificate', { certificateId: c.id });
        prevBtn.disabled = false;
        if (!r.ok || !r.data?.signedUrl) {
          modal.open({ eyebrowText: 'Preview Unavailable', titleText: 'Unable to Load PDF', content: r.message }, prevBtn);
          return;
        }
        window.open(r.data.signedUrl, '_blank', 'noopener,noreferrer');
      });
      actTd.appendChild(prevBtn);

      if (!c.is_revoked && c.approval_status !== 'approved') {
        const appBtn = createEl('button', { className: 'btn btn--soft btn--sm', text: 'Approve', attrs: { type: 'button', style: 'margin-left:6px;' } });
        appBtn.addEventListener('click', async () => {
          appBtn.disabled = true;
          const r = await callAdminCertificates('review-certificate', { certificateId: c.id, decision: 'approved' });
          appBtn.disabled = false;
          if (!r.ok) {
            modal.open({ eyebrowText: 'Approval Failed', titleText: 'Unable to Approve', content: r.message }, appBtn);
            return;
          }
          await loadOverview();
        });
        actTd.appendChild(appBtn);
      }

      if (!c.is_revoked && c.approval_status === 'approved' && c.publication_status !== 'published') {
        const pubBtn = createEl('button', { className: 'btn btn--primary btn--sm', text: 'Publish', attrs: { type: 'button', style: 'margin-left:6px;' } });
        pubBtn.addEventListener('click', () => openConfirmPublishModal([c], pubBtn));
        actTd.appendChild(pubBtn);
      }

      if (!c.is_revoked && c.publication_status === 'published') {
        const revBtn = createEl('button', { className: 'btn btn--outline btn--sm', text: 'Revoke', attrs: { type: 'button', style: 'margin-left:6px;' } });
        revBtn.addEventListener('click', () => openRevokeModal(c, revBtn));
        actTd.appendChild(revBtn);
      }

      tr.append(
        nameTd,
        createEl('td', { text: `${c.programme_name_var} (${c.certificate_type})` }),
        appTd,
        pubTd,
        actTd
      );
      frag.appendChild(tr);
    });
    tbody.replaceChildren(frag);
  }

  function openConfirmPublishModal(certs, trigger) {
    const wrap = createEl('div');
    wrap.appendChild(
      createEl('p', {
        className: 'field-hint',
        text: `Publish ${certs.length} approved certificate(s)? Each recipient will receive an in-app notification and a queued portal notification email (never attaching private PDFs).`,
      })
    );
    const errEl = createEl('p', { className: 'field-error', attrs: { hidden: 'hidden' } });
    const btn = createEl('button', { className: 'btn btn--primary btn--sm', text: `Confirm Publish (${certs.length})`, attrs: { type: 'button', style: 'margin-top:12px;' } });
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      const r = await callAdminCertificates('publish-certificates', {
        certificateIds: certs.map((c) => c.id),
        confirmPublish: true,
      });
      btn.disabled = false;
      if (!r.ok) {
        errEl.textContent = r.message;
        errEl.hidden = false;
        return;
      }
      modal.close();
      await loadOverview();
    });
    wrap.append(errEl, btn);
    modal.open({ eyebrowText: 'Explicit Publication Confirmation', titleText: 'Publish Official Certificates', content: wrap }, trigger);
  }

  function openRevokeModal(cert, trigger) {
    const wrap = createEl('div');
    wrap.appendChild(
      createEl('p', {
        className: 'field-hint',
        text: `Revoking ${cert.certificate_number} immediately blocks new private downloads for ${cert.student_name_var}. Note: previously downloaded local PDF copies cannot be remotely erased.`,
      })
    );
    const reasonInp = createEl('textarea', {
      className: 'admin-textarea',
      attrs: { placeholder: 'Mandatory revocation reason (min 10 characters)...', style: 'margin-top:10px;width:100%;' },
    });
    const errEl = createEl('p', { className: 'field-error', attrs: { hidden: 'hidden' } });
    const btn = createEl('button', { className: 'btn btn--primary btn--sm', text: 'Confirm Revoke Certificate', attrs: { type: 'button', style: 'margin-top:12px;' } });
    btn.addEventListener('click', async () => {
      const reason = reasonInp.value.trim();
      if (reason.length < 10) {
        errEl.textContent = 'Enter a justification of at least 10 characters.';
        errEl.hidden = false;
        return;
      }
      btn.disabled = true;
      const r = await callAdminCertificates('unpublish-or-revoke-certificate', {
        certificateId: cert.id,
        operation: 'revoke',
        reason,
        confirmAction: true,
      });
      btn.disabled = false;
      if (!r.ok) {
        errEl.textContent = r.message;
        errEl.hidden = false;
        return;
      }
      modal.close();
      await loadOverview();
    });
    wrap.append(reasonInp, errEl, btn);
    modal.open({ eyebrowText: 'MFA-Gated Revocation', titleText: 'Revoke Certificate', content: wrap }, trigger);
  }

  async function loadEligibleStudents() {
    const programmeId = progSel?.value || '';
    const certificateType = typeSel?.value || 'participation';
    state.eligibleStudents = [];
    if (!programmeId || !studentSel) return;

    const r = await callAdminCertificates('list-eligible-students', { programmeId, certificateType });
    if (!r.ok) {
      studentSel.replaceChildren(createEl('option', { text: r.message, attrs: { value: '' } }));
      return;
    }
    state.eligibleStudents = r.data.eligible || [];
    const frag = document.createDocumentFragment();
    frag.appendChild(
      createEl('option', {
        text: state.eligibleStudents.length
          ? `Select eligible student (${state.eligibleStudents.length} eligible)...`
          : 'No eligible students found for selected policy',
        attrs: { value: '' },
      })
    );
    state.eligibleStudents.forEach((s) => {
      frag.appendChild(
        createEl('option', {
          text: `${s.fullName} (PRN ${s.prn} • ${s.departmentCode} • ${s.eligibilityLabel})`,
          attrs: { value: s.studentId },
        })
      );
    });
    studentSel.replaceChildren(frag);
  }

  async function runBoundedBulkLoop(jobId, retryFailed = false) {
    if (state.isProcessingBatch) return;
    state.isProcessingBatch = true;
    if (genBulkBtn) genBulkBtn.disabled = true;
    if (resumeJobBtn) resumeJobBtn.disabled = true;

    let remaining = 1;
    let firstPass = true;
    while (remaining > 0) {
      const r = await callAdminCertificates('process-bulk-batch', {
        jobId,
        batchSize: 5,
        retryFailed: firstPass && retryFailed,
      });
      firstPass = false;
      if (!r.ok) {
        modal.open({ eyebrowText: 'Batch Interrupted', titleText: 'Bulk Generation Paused', content: `${r.message} Use "Resume / Retry Interrupted Job" to safely continue without duplicates.` });
        break;
      }
      renderJobProgress(r.data.job);
      remaining = Number(r.data.job?.pending_count || 0);
      if (r.data.processedInBatch === 0) break;
    }

    state.isProcessingBatch = false;
    if (genBulkBtn) genBulkBtn.disabled = false;
    if (resumeJobBtn) resumeJobBtn.disabled = false;
    await loadOverview();
  }

  async function loadOverview() {
    const r = await callAdminCertificates('certificates-overview', {});
    if (!r.ok) {
      syncPreviewText();
      return;
    }
    applyTemplateToForm(r.data.activeTemplate);
    state.programmes = r.data.programmes || [];
    state.certificates = r.data.certificates || [];

    if (progSel) {
      const prev = progSel.value;
      const frag = document.createDocumentFragment();
      frag.appendChild(createEl('option', { text: 'Select programme...', attrs: { value: '' } }));
      state.programmes.forEach((p) => {
        frag.appendChild(createEl('option', { text: `${p.name} (${p.participation_type})`, attrs: { value: p.id } }));
      });
      progSel.replaceChildren(frag);
      if (prev && Array.from(progSel.options).some((o) => o.value === prev)) progSel.value = prev;
    }

    if (Array.isArray(r.data.jobs) && r.data.jobs.length > 0) {
      renderJobProgress(r.data.jobs[0]);
    }
    renderCertificatesTable();
  }

  uploadTplBtn?.addEventListener('click', async () => {
    const file = tplFileInp?.files?.[0];
    if (!file) {
      modal.open({ eyebrowText: 'Select File', titleText: 'Choose Original Certificate Template', content: 'Select the official PDF, PNG, or JPEG certificate design (max 10 MB).' }, uploadTplBtn);
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      modal.open({ eyebrowText: 'File Too Large', titleText: 'Template Exceeds 10 MB', content: 'Upload a template file up to 10 MB.' }, uploadTplBtn);
      return;
    }
    uploadTplBtn.disabled = true;
    try {
      const base64Data = await readFileAsBase64(file);
      const r = await callAdminCertificates('upload-template', {
        filename: file.name,
        mimeType: file.type,
        base64Data,
      });
      if (!r.ok) {
        modal.open({ eyebrowText: 'Upload Failed', titleText: 'Template Upload Rejected', content: r.message }, uploadTplBtn);
      } else {
        applyTemplateToForm(r.data.template);
        modal.open({ eyebrowText: 'Template Saved', titleText: 'Approved Template Uploaded', content: 'Original template stored in private Storage. Adjust coordinates and click "Preview Field Placement PDF" to verify alignment.' }, uploadTplBtn);
      }
    } finally {
      uploadTplBtn.disabled = false;
    }
  });

  tplForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const r = await callAdminCertificates('save-template-config', {
      templateId: tplIdInp?.value || '',
      fontFamily: fontFamilySel?.value || 'times_roman',
      textAlignment: alignSel?.value || 'center',
      studentFontSizePt: Number(fontSizeInp?.value || 24),
      programmeFontSizePt: Number(progFontSizeInp?.value || 18),
      textColorHex: colorInp?.value.trim() || '#291F25',
      studentNameXPct: Number(nameXInp?.value || 50),
      studentNameYPct: Number(nameYInp?.value || 48),
      programmeNameXPct: Number(progXInp?.value || 50),
      programmeNameYPct: Number(progYInp?.value || 60),
      studentMaxWidthPct: Number(maxWidthInp?.value || 72),
      programmeMaxWidthPct: Number(maxWidthInp?.value || 72),
      requireAttendanceForParticipation: reqAttSel?.value !== 'false',
    });
    if (!r.ok) {
      modal.open({ eyebrowText: 'Save Failed', titleText: 'Field Configuration Error', content: r.message });
      return;
    }
    applyTemplateToForm(r.data.template);
    modal.open({ eyebrowText: 'Configuration Saved', titleText: 'Certificate Layout Updated', content: 'Dynamic student_name and programme_name placement saved.' });
  });

  previewSampleBtn?.addEventListener('click', async () => {
    previewSampleBtn.disabled = true;
    const r = await callAdminCertificates('preview-template-sample', {
      templateId: tplIdInp?.value || '',
      sampleStudentName: 'Alexandria Thiruvananthapuram Krishnan',
      sampleProgrammeName: 'Classical Dance Competition (Group)',
    });
    previewSampleBtn.disabled = false;
    if (!r.ok || !r.data?.pdfBase64) {
      modal.open({ eyebrowText: 'Preview Unavailable', titleText: 'Template Preview Failed', content: r.message }, previewSampleBtn);
      return;
    }
    openBase64PdfPreview(r.data.pdfBase64);
  });

  progSel?.addEventListener('change', loadEligibleStudents);
  typeSel?.addEventListener('change', loadEligibleStudents);

  genSingleBtn?.addEventListener('click', async () => {
    const programmeId = progSel?.value || '';
    const studentId = studentSel?.value || '';
    const certificateType = typeSel?.value || 'participation';
    if (!programmeId || !studentId) {
      modal.open({ eyebrowText: 'Selection Required', titleText: 'Select Programme & Eligible Student', content: 'Choose a programme and an eligible student before generating.' }, genSingleBtn);
      return;
    }
    genSingleBtn.disabled = true;
    const r = await callAdminCertificates('generate-individual', { programmeId, studentId, certificateType });
    genSingleBtn.disabled = false;
    if (!r.ok) {
      modal.open({ eyebrowText: 'Generation Rejected', titleText: 'Certificate Not Generated', content: r.message }, genSingleBtn);
      return;
    }
    await loadOverview();
    modal.open({
      eyebrowText: 'PDF Generated (Awaiting Approval)',
      titleText: r.data.outcome?.status === 'skipped' ? 'Active Certificate Exists' : 'Individual Certificate Generated',
      content: r.data.outcome?.status === 'skipped'
        ? 'An active non-revoked certificate already exists for this student, programme, and type.'
        : 'Genuine PDF saved to private storage. Review and explicitly approve/publish it below.',
    }, genSingleBtn);
  });

  genBulkBtn?.addEventListener('click', async () => {
    const programmeId = progSel?.value || '';
    const certificateType = typeSel?.value || 'participation';
    if (!programmeId || state.eligibleStudents.length === 0) {
      modal.open({ eyebrowText: 'No Eligible Students', titleText: 'Nothing to Bulk Generate', content: 'Select a programme with eligible students first.' }, genBulkBtn);
      return;
    }
    const startRes = await callAdminCertificates('start-bulk-job', {
      programmeId,
      certificateType,
      students: state.eligibleStudents,
    });
    if (!startRes.ok || !startRes.data?.job?.id) {
      modal.open({ eyebrowText: 'Bulk Job Failed', titleText: 'Unable to Start Bulk Generation', content: startRes.message }, genBulkBtn);
      return;
    }
    renderJobProgress(startRes.data.job);
    await runBoundedBulkLoop(startRes.data.job.id, false);
  });

  resumeJobBtn?.addEventListener('click', async () => {
    if (!state.activeJob?.id) return;
    await runBoundedBulkLoop(state.activeJob.id, true);
  });

  publishBulkBtn?.addEventListener('click', () => {
    const ready = state.certificates.filter(
      (c) => !c.is_revoked && c.generation_status === 'generated' && c.approval_status === 'approved' && c.publication_status !== 'published'
    );
    if (ready.length === 0) {
      modal.open({ eyebrowText: 'None Ready', titleText: 'No Approved Draft Certificates', content: 'Preview and approve generated certificates before publishing.' }, publishBulkBtn);
      return;
    }
    openConfirmPublishModal(ready, publishBulkBtn);
  });

  exportBtn?.addEventListener('click', async () => {
    exportBtn.disabled = true;
    const r = await callAdminCertificates('export-certificate-register', {});
    exportBtn.disabled = false;
    if (!r.ok) {
      modal.open({ eyebrowText: 'Export Failed', titleText: 'Certificate Export Unavailable', content: r.message }, exportBtn);
      return;
    }
    downloadTextFile(r.data.filename, r.data.csvContent);
  });

  syncPreviewText();
  loadOverview();
}
