/**
 * SARVAM 2027 — Student My Certificates Controller (Phase 13)
 * Displays strictly authenticated student's own approved, published, non-revoked
 * certificates with short-lived ownership-verified signed PDF preview & download.
 */

import { sanitizeCount } from '../data-service.js';
import { fetchStudentCertificatesData, requestStudentCertificateUrl } from '../student-data.js';
import {
  applyStudentIdentity,
  initStudentShell,
  renderPortalEmptyState,
} from '../student-shell.js';
import { createEl } from '../ui.js';

async function initStudentCertificatesPage() {
  initStudentShell({ showAssistant: true });
  const data = await fetchStudentCertificatesData();
  applyStudentIdentity(data.student);

  const totalEl = document.getElementById('cert-total-count');
  const filteredEl = document.getElementById('cert-filtered-count');
  const chipsWrap = document.getElementById('certificate-filter-chips');
  const container = document.getElementById('certificates-container');

  if (totalEl) totalEl.textContent = String(sanitizeCount(data.totalCertificates));

  let activeCategory = 'All';

  function renderChips() {
    if (!chipsWrap) return;
    const frag = document.createDocumentFragment();
    data.categories.forEach((cat) => {
      const btn = createEl('button', {
        className: `filter-chip${activeCategory === cat ? ' is-active' : ''}`,
        text: cat,
        attrs: { type: 'button', 'aria-pressed': activeCategory === cat ? 'true' : 'false' },
      });
      btn.addEventListener('click', () => {
        activeCategory = cat;
        renderChips();
        renderCertificates();
      });
      frag.appendChild(btn);
    });
    chipsWrap.replaceChildren(frag);
  }

  async function handleSignedAccess(cert, mode, btn, statusMsgEl) {
    btn.disabled = true;
    if (statusMsgEl) statusMsgEl.textContent = 'Verifying private certificate link...';
    const res = await requestStudentCertificateUrl(cert.id, mode);
    btn.disabled = false;
    if (!res.ok || !res.data?.signedUrl) {
      if (statusMsgEl) statusMsgEl.textContent = res.message || 'Unable to authorize certificate download.';
      return;
    }
    if (statusMsgEl) {
      statusMsgEl.textContent = `Short-lived private link ready (expires in ${res.data.expiresInSeconds || 120}s).`;
    }
    if (mode === 'download') {
      const link = document.createElement('a');
      link.href = res.data.signedUrl;
      link.download = res.data.filename || `${cert.certificateNumber}.pdf`;
      link.rel = 'noopener noreferrer';
      document.body.appendChild(link);
      link.click();
      link.remove();
    } else {
      window.open(res.data.signedUrl, '_blank', 'noopener,noreferrer');
    }
  }

  function renderCertificates() {
    if (!container) return;
    const filtered =
      activeCategory === 'All'
        ? data.certificates
        : data.certificates.filter((c) => c.type === activeCategory);

    if (filteredEl) {
      filteredEl.textContent = `${filtered.length} ${filtered.length === 1 ? 'certificate' : 'certificates'}`;
    }

    if (filtered.length === 0) {
      renderPortalEmptyState(container, {
        title: 'No certificates issued yet',
        copy: 'Official participation and achievement certificates will appear in your private wallet with Preview and Download PDF options once faculty publish approved certificates.',
      });
      return;
    }

    const list = createEl('div', { className: 'stack-col' });
    filtered.forEach((cert) => {
      const card = createEl('article', { className: 'portal-card' });
      const head = createEl('div', { className: 'portal-card-head' });
      head.append(
        createEl('h3', { className: 'portal-card-title', text: cert.programmeName }),
        createEl('span', { className: 'status-pill status-pill--completed', text: cert.type })
      );

      const meta = createEl('p', {
        className: 'field-hint',
        text: `Ref: ${cert.certificateNumber} • Published: ${cert.publishedAtLabel || 'Official'}${cert.fileSizeKb ? ` • ${cert.fileSizeKb} KB PDF` : ''}`,
      });

      const statusMsg = createEl('p', { className: 'field-hint', text: '' });
      const actions = createEl('div', { attrs: { style: 'display:flex;gap:10px;flex-wrap:wrap;margin-top:12px;' } });
      const previewBtn = createEl('button', {
        className: 'btn btn--outline btn--sm',
        text: 'Preview PDF',
        attrs: { type: 'button' },
      });
      const downloadBtn = createEl('button', {
        className: 'btn btn--primary btn--sm',
        text: 'Download PDF',
        attrs: { type: 'button' },
      });

      previewBtn.addEventListener('click', () => handleSignedAccess(cert, 'preview', previewBtn, statusMsg));
      downloadBtn.addEventListener('click', () => handleSignedAccess(cert, 'download', downloadBtn, statusMsg));
      actions.append(previewBtn, downloadBtn);

      card.append(head, meta, actions, statusMsg);
      list.appendChild(card);
    });

    container.replaceChildren(list);
  }

  renderChips();
  renderCertificates();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initStudentCertificatesPage, { once: true });
} else {
  initStudentCertificatesPage();
}
