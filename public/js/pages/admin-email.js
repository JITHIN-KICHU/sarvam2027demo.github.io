/**
 * SARVAM 2027 — Faculty Brevo Email Management Controller (Phase 14)
 * Connects `admin/email.html` to MFA-protected `admin-email` Edge Function:
 *   - Genuine Brevo quota & sender status (never invents quota figures)
 *   - Mandatory vs optional category policy + emergency non-essential pause
 *   - Branded safe template editor + live preview
 *   - Controlled batch queue processor (`claim_email_queue_batch`) & retry failed emails
 */

import { callAdminEmail } from '../admin-api.js';
import { createEl } from '../ui.js';

export function initAdminEmailModule(modal) {
  const state = {
    templates: [],
    queue: [],
  };

  const kpiService = document.getElementById('email-kpi-service');
  const kpiSender = document.getElementById('email-kpi-sender');
  const kpiQuota = document.getElementById('email-kpi-quota');
  const kpiQuotaNote = document.getElementById('email-kpi-quota-note');
  const kpiQueue = document.getElementById('email-kpi-queue');
  const kpiFailed = document.getElementById('email-kpi-failed');

  const policyForm = document.getElementById('admin-email-policy-form');
  const optReg = document.getElementById('opt-email-reg');
  const optSched = document.getElementById('opt-email-sched');
  const optAnn = document.getElementById('opt-email-ann');
  const optPause = document.getElementById('opt-email-pause');

  const tplForm = document.getElementById('admin-email-template-form');
  const tplType = document.getElementById('email-tpl-type');
  const subjectInp = document.getElementById('email-tpl-subject');
  const bodyInp = document.getElementById('email-tpl-body');
  const previewSubj = document.getElementById('email-preview-subject');
  const previewBody = document.getElementById('email-preview-body');

  const processBtn = document.getElementById('btn-process-email-batch');
  const retryBtn = document.getElementById('btn-retry-failed-emails');
  const tableWrap = document.getElementById('email-queue-table-wrap');
  const tbody = document.getElementById('email-queue-tbody');
  const emptyBox = document.getElementById('email-queue-empty');

  function syncPreview() {
    if (previewSubj && subjectInp) {
      previewSubj.textContent = subjectInp.value.trim() || 'Subject preview will appear here';
    }
    if (previewBody && bodyInp) {
      previewBody.textContent = bodyInp.value.trim() || 'Email body preview will appear here';
    }
  }

  subjectInp?.addEventListener('input', syncPreview);
  bodyInp?.addEventListener('input', syncPreview);

  function loadSelectedTemplateIntoForm() {
    const cat = tplType?.value;
    const match = state.templates.find((t) => t.email_category === cat);
    if (match) {
      if (subjectInp) subjectInp.value = match.subject_template;
      if (bodyInp) bodyInp.value = match.body_text_template;
    }
    syncPreview();
  }
  tplType?.addEventListener('change', loadSelectedTemplateIntoForm);

  function renderQueueTable() {
    if (!tableWrap || !tbody || !emptyBox) return;
    tableWrap.hidden = state.queue.length === 0;
    emptyBox.hidden = state.queue.length > 0;

    const frag = document.createDocumentFragment();
    state.queue.forEach((q) => {
      const tr = createEl('tr');
      const statusTd = createEl('td');
      const pillClass =
        q.delivery_status === 'delivered'
          ? 'admin-pill admin-pill--ok'
          : q.delivery_status === 'accepted' || q.delivery_status === 'sent'
            ? 'admin-pill admin-pill--neutral'
            : 'admin-pill admin-pill--warn';
      statusTd.appendChild(createEl('span', { className: pillClass, text: q.delivery_status.replace(/_/g, ' ') }));

      tr.append(
        createEl('td', { text: q.recipient_email }),
        createEl('td', { text: `${q.email_category.replace(/_/g, ' ')} (${q.priority_tier})` }),
        statusTd,
        createEl('td', { text: `${q.retry_count ?? 0}/${q.max_retries ?? 3}` }),
        createEl('td', { text: q.last_error || q.provider_message_id || 'Awaiting worker' })
      );
      frag.appendChild(tr);
    });
    tbody.replaceChildren(frag);
  }

  async function loadOverview() {
    const r = await callAdminEmail('email-overview', {});
    if (!r.ok) {
      if (kpiService) kpiService.textContent = 'Unavailable';
      if (kpiSender) kpiSender.textContent = r.message;
      syncPreview();
      return;
    }

    const b = r.data.brevo || {};
    const q = b.quota || {};
    const c = r.data.counts || {};
    const s = r.data.settings || {};

    if (kpiService) kpiService.textContent = b.configured ? 'Configured' : 'Not Configured';
    if (kpiSender) kpiSender.textContent = b.senderDomain ? `${b.senderName} (@${b.senderDomain})` : 'Verify sender email in Brevo';
    if (kpiQuota) {
      kpiQuota.textContent = typeof q.creditsRemaining === 'number' ? `${q.creditsRemaining} credits` : 'Unavailable';
    }
    if (kpiQuotaNote && q.note) kpiQuotaNote.textContent = q.note;
    if (kpiQueue) kpiQueue.textContent = `${c.queued || 0} · ${c.accepted || 0} · ${c.delivered || 0}`;
    if (kpiFailed) kpiFailed.textContent = `${c.retryScheduled || 0} · ${(c.failed || 0) + (c.permanentlyFailed || 0)}`;

    if (optReg) optReg.checked = s.email_opt_registration_enabled !== false;
    if (optSched) optSched.checked = s.email_opt_schedule_enabled !== false;
    if (optAnn) optAnn.checked = Boolean(s.email_opt_announcements_enabled);
    if (optPause) optPause.checked = Boolean(s.emergency_pause_non_essential);

    state.templates = r.data.templates || [];
    state.queue = r.data.queue || [];
    loadSelectedTemplateIntoForm();
    renderQueueTable();
  }

  policyForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const r = await callAdminEmail('save-email-policy', {
      registrationEnabled: Boolean(optReg?.checked),
      scheduleEnabled: Boolean(optSched?.checked),
      announcementsEnabled: Boolean(optAnn?.checked),
      emergencyPauseNonEssential: Boolean(optPause?.checked),
    });
    if (!r.ok) {
      modal.open({ eyebrowText: 'Policy Save Failed', titleText: 'Unable to Save Email Policy', content: r.message });
      return;
    }
    modal.open({
      eyebrowText: 'Policy Updated',
      titleText: 'Brevo Email Policy Saved',
      content: 'Optional category controls updated. Security OTP, password recovery, result, and certificate emails retain priority.',
    });
  });

  tplForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const r = await callAdminEmail('save-email-template', {
      emailCategory: tplType?.value || 'results_publication',
      subjectTemplate: subjectInp?.value.trim() || '',
      bodyTextTemplate: bodyInp?.value.trim() || '',
    });
    if (!r.ok) {
      modal.open({ eyebrowText: 'Template Error', titleText: 'Unable to Save Template', content: r.message });
      return;
    }
    await loadOverview();
    modal.open({ eyebrowText: 'Template Saved', titleText: 'Email Template Updated', content: 'Updated branded template stored safely.' });
  });

  processBtn?.addEventListener('click', async () => {
    processBtn.disabled = true;
    const r = await callAdminEmail('process-queue-batch', {});
    processBtn.disabled = false;
    if (!r.ok) {
      modal.open({ eyebrowText: 'Worker Error', titleText: 'Queue Batch Failed', content: r.message }, processBtn);
      return;
    }
    const s = r.data.summary || {};
    await loadOverview();
    modal.open({
      eyebrowText: 'Batch Processed',
      titleText: 'Email Queue Batch Complete',
      content: `Processed ${s.processed || 0} job(s): ${s.accepted || 0} accepted by Brevo, ${s.retryScheduled || 0} retry scheduled, ${s.permanentlyFailed || 0} permanently failed.`,
    }, processBtn);
  });

  retryBtn?.addEventListener('click', async () => {
    retryBtn.disabled = true;
    const r = await callAdminEmail('retry-failed-emails', {});
    retryBtn.disabled = false;
    if (!r.ok) {
      modal.open({ eyebrowText: 'Retry Failed', titleText: 'Unable to Re-Queue Emails', content: r.message }, retryBtn);
      return;
    }
    await loadOverview();
    modal.open({
      eyebrowText: 'Queue Updated',
      titleText: 'Retryable Emails Re-Queued',
      content: `${r.data.requeuedCount || 0} failed/retry-scheduled email(s) moved back to queued state.`,
    }, retryBtn);
  });

  syncPreview();
  loadOverview();
}
