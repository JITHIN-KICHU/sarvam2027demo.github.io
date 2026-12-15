/**
 * SARVAM 2027 — Modular Faculty Admin Page Controllers (Phases 05–12)
 * Connects MFA-verified administrative workflows (`admin-festival`, `admin-results`) for:
 *   - Programme & Category Management (+ 2 MB Storage Thumbnails)
 *   - Registration Approval & Group Team Review
 *   - Schedule Management & Venue Conflict Detection (Asia/Kolkata IST)
 *   - Attendance Management & Audited Corrections
 *   - Results Management, Configurable Scoring Rules, Publication Preview, Score Corrections & Exports
 *   - Authorized Formula-Injection-Safe CSV Exports & Audit Logs
 * Preserves Phase 13–14 forms (Certificates, Gallery, Email) without fake writes.
 */

import { callAdminCertificates, callAdminFestival, callAdminResults, callAdminStudents, downloadTextFile } from '../admin-api.js';
import { initCertificatesModule } from './admin-certificates.js';
import {
  initAnnouncementsAdminModule,
  initGalleryAdminModule,
  initNotificationsAdminModule,
  initSettingsAdminModule,
  initSystemStatusAdminModule,
  triggerNotificationsCsvExport,
} from './admin-content.js';
import { initAdminEmailModule } from './admin-email.js';
import { downloadBlankStudentCsvTemplate } from '../admin-csv.js';
import { initAdminShell } from '../admin-shell.js';
import { PROGRAMME_CATEGORIES } from '../config.js';
import { createEl } from '../ui.js';

const MAX_THUMB_BYTES = 2 * 1024 * 1024; // 2 MB

function showValidatedPending(modal, title, details, trigger) {
  modal.open(
    {
      eyebrowText: 'Frontend Validation Passed — Upcoming Phase',
      titleText: title,
      content: `${details} Database writes for this module belong to Phases 12–14.`,
    },
    trigger
  );
}

function formatIstDateTime(iso) {
  if (!iso) return 'TBA';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return 'TBA';
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(dt);
}

function toIstDateInput(iso) {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(dt);
}

function toIstTimeInput(iso) {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(dt);
  return parts.slice(0, 5);
}

function toIstDateTimeLocalInput(iso) {
  const d = toIstDateInput(iso);
  const t = toIstTimeInput(iso);
  return d && t ? `${d}T${t}` : '';
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('Unable to read image file.'));
    reader.readAsDataURL(file);
  });
}

async function triggerFestivalCsvExport(modal, exportAction, extraPayload = {}, triggerBtn = null) {
  const res = await callAdminFestival(exportAction, extraPayload);
  if (!res.ok) {
    modal.open(
      {
        eyebrowText: 'CSV Export Unavailable',
        titleText: 'Unable to Export Records',
        content: res.message || 'Authorized administrator MFA session and applied database schema are required.',
      },
      triggerBtn
    );
    return;
  }
  downloadTextFile(res.data.filename, res.data.csvContent);
}

function activateTab(groupName, targetPanelId) {
  const group = document.querySelector(`[data-tab-group="${groupName}"]`);
  if (!group) return;
  group.querySelectorAll('[data-tab-target]').forEach((t) => {
    const active = t.getAttribute('data-tab-target') === targetPanelId;
    t.classList.toggle('is-active', active);
    t.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  document.querySelectorAll(`[data-tab-panel="${groupName}"]`).forEach((p) => {
    p.hidden = p.id !== targetPanelId;
  });
}

// =============================================================================
// 1. PROGRAMMES & CATEGORY MANAGEMENT MODULE
// =============================================================================
function initProgrammesModule(modal) {
  const typeSelect = document.getElementById('prog-participation-type');
  const groupWrap = document.getElementById('prog-group-size-wrap');
  const catSelect = document.getElementById('prog-category');
  const filterCat = document.getElementById('prog-filter-category');
  const filterStatus = document.getElementById('prog-filter-status');
  const searchInp = document.getElementById('prog-search');
  const thumbInput = document.getElementById('prog-thumbnail');
  const previewImg = document.getElementById('prog-thumb-preview');
  const previewLabel = document.getElementById('prog-thumb-label');
  const removeThumbBtn = document.getElementById('btn-prog-remove-thumb');
  const form = document.getElementById('admin-programme-form');
  const catForm = document.getElementById('admin-category-form');
  const tabCountBtn = document.getElementById('tab-btn-prog-list');

  const state = {
    categories: [],
    programmes: [],
    selectedIds: new Set(),
  };

  function getCategoryFallbackArt(catKey) {
    const fromDb = state.categories.find((c) => c.id === catKey || c.slug === catKey);
    if (fromDb?.artwork_path) return { src: `../${fromDb.artwork_path.replace(/^\.\.\//, '')}`, name: fromDb.name };
    const fromStatic = PROGRAMME_CATEGORIES.find((c) => c.slug === catKey);
    if (fromStatic) return { src: `../${fromStatic.art}`, name: fromStatic.name };
    return { src: '../assets/category-art/default.svg', name: 'default' };
  }

  function syncCategoryFallback() {
    if (!previewImg || (thumbInput && thumbInput.files && thumbInput.files.length > 0)) return;
    const key = catSelect ? catSelect.value : 'music';
    const fb = getCategoryFallbackArt(key);
    previewImg.src = fb.src;
    if (previewLabel) {
      previewLabel.textContent = `Using ${fb.name} category artwork (no custom thumbnail uploaded).`;
    }
  }

  if (typeSelect && groupWrap) {
    const syncGroup = () => {
      groupWrap.hidden = typeSelect.value !== 'group';
    };
    typeSelect.addEventListener('change', syncGroup);
    syncGroup();
  }

  if (catSelect) {
    catSelect.addEventListener('change', syncCategoryFallback);
    syncCategoryFallback();
  }

  if (thumbInput && previewImg) {
    thumbInput.addEventListener('change', async () => {
      const file = thumbInput.files && thumbInput.files[0];
      if (!file) {
        syncCategoryFallback();
        return;
      }
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
        modal.open({
          eyebrowText: 'File Validation',
          titleText: 'Unsupported Image Format',
          content: 'Please select a JPEG, PNG, or WEBP thumbnail image (maximum 2 MB).',
        });
        thumbInput.value = '';
        syncCategoryFallback();
        return;
      }
      if (file.size > MAX_THUMB_BYTES) {
        modal.open({
          eyebrowText: 'File Validation',
          titleText: 'File Exceeds 2 MB Limit',
          content: 'Programme thumbnails must be 2 MB or smaller.',
        });
        thumbInput.value = '';
        syncCategoryFallback();
        return;
      }
      const dataUrl = await readFileAsDataUrl(file);
      if (dataUrl) {
        previewImg.src = dataUrl;
        if (previewLabel) previewLabel.textContent = `Local preview ready: ${file.name} (${(file.size / 1024).toFixed(1)} KB)`;
      }
    });
  }

  function syncCategoryDropdowns() {
    const list = state.categories.length > 0 ? state.categories : PROGRAMME_CATEGORIES;
    if (catSelect) {
      const prev = catSelect.value;
      const frag = document.createDocumentFragment();
      list
        .filter((c) => !c.availability_status || c.availability_status === 'active' || c.id === prev || c.slug === prev)
        .forEach((c) => {
          const val = c.id || c.slug;
          const label = c.availability_status === 'archived' ? `${c.name} (Archived)` : c.name;
          frag.appendChild(createEl('option', { text: label, attrs: { value: val } }));
        });
      catSelect.replaceChildren(frag);
      if (prev && Array.from(catSelect.options).some((o) => o.value === prev)) {
        catSelect.value = prev;
      }
    }
    if (filterCat) {
      const prev = filterCat.value || 'all';
      const frag = document.createDocumentFragment();
      frag.appendChild(createEl('option', { text: 'All Categories', attrs: { value: 'all' } }));
      list.forEach((c) => {
        frag.appendChild(createEl('option', { text: c.name, attrs: { value: c.slug } }));
      });
      filterCat.replaceChildren(frag);
      if (Array.from(filterCat.options).some((o) => o.value === prev)) filterCat.value = prev;
    }
  }

  function resetProgrammeForm() {
    form?.reset();
    const editIdEl = document.getElementById('prog-edit-id');
    if (editIdEl) editIdEl.value = '';
    if (groupWrap) groupWrap.hidden = true;
    if (removeThumbBtn) removeThumbBtn.hidden = true;
    syncCategoryFallback();
  }

  function populateProgrammeForm(prog) {
    document.getElementById('prog-edit-id').value = prog.id;
    document.getElementById('prog-name').value = prog.name || '';
    if (catSelect) {
      catSelect.value = prog.category_id || prog.programme_categories?.slug || catSelect.value;
    }
    document.getElementById('prog-desc').value = prog.description || '';
    if (typeSelect) {
      typeSelect.value = prog.participation_type || 'individual';
      if (groupWrap) groupWrap.hidden = typeSelect.value !== 'group';
    }
    document.getElementById('prog-limit').value = prog.participant_limit ?? '';
    const capMode = document.getElementById('prog-capacity-mode');
    if (capMode) capMode.value = prog.capacity_count_mode || 'entries';
    const regStat = document.getElementById('prog-reg-status');
    if (regStat) regStat.value = prog.registration_status || 'closed';
    document.getElementById('prog-min-group').value = prog.participation_type === 'group' ? prog.min_group_size : '';
    document.getElementById('prog-max-group').value = prog.participation_type === 'group' ? prog.max_group_size : '';
    const sameDept = document.getElementById('prog-same-dept');
    if (sameDept) sameDept.value = prog.same_department_group_only ? 'true' : 'false';
    const memConsent = document.getElementById('prog-member-consent');
    if (memConsent) memConsent.value = prog.require_member_confirmation ? 'true' : 'false';
    document.getElementById('prog-eligibility').value = prog.eligibility_notes || '';
    document.getElementById('prog-venue').value = prog.default_venue || '';
    document.getElementById('prog-reg-open').value = toIstDateTimeLocalInput(prog.registration_opens_at);
    document.getElementById('prog-reg-deadline').value = toIstDateTimeLocalInput(prog.registration_deadline);
    const firstSlot = Array.isArray(prog.programme_schedules) && prog.programme_schedules[0];
    document.getElementById('prog-datetime').value = firstSlot ? toIstDateTimeLocalInput(firstSlot.starts_at) : '';
    const pubSel = document.getElementById('prog-pub-status');
    if (pubSel) {
      pubSel.value =
        prog.publication_status === 'published' && prog.is_featured
          ? 'featured'
          : prog.publication_status || 'draft';
    }
    document.getElementById('prog-rules').value = prog.rules_text || '';
    if (thumbInput) thumbInput.value = '';
    if (prog.thumbnailSignedUrl && previewImg) {
      previewImg.src = prog.thumbnailSignedUrl;
      if (previewLabel) previewLabel.textContent = `Custom uploaded thumbnail active (${prog.thumbnail_storage_path}).`;
      if (removeThumbBtn) removeThumbBtn.hidden = false;
    } else {
      if (removeThumbBtn) removeThumbBtn.hidden = true;
      syncCategoryFallback();
    }
    activateTab('programmes', 'tab-prog-create');
  }

  function renderProgrammesTable() {
    const wrap = document.getElementById('prog-table-wrap');
    const tbody = document.getElementById('prog-table-body');
    const empty = document.getElementById('prog-empty-state');
    if (tabCountBtn) tabCountBtn.textContent = `All Programmes (${state.programmes.length})`;
    if (!tbody || !wrap || !empty) return;

    const q = (searchInp?.value || '').trim().toLowerCase();
    const catF = filterCat?.value || 'all';
    const statF = filterStatus?.value || 'all';

    const filtered = state.programmes.filter((p) => {
      const cSlug = p.programme_categories?.slug || '';
      if (catF !== 'all' && cSlug !== catF) return false;
      if (statF === 'published' && p.publication_status !== 'published') return false;
      if (statF === 'draft' && p.publication_status !== 'draft') return false;
      if (statF === 'archived' && p.publication_status !== 'archived') return false;
      if (statF === 'reg-open' && p.registration_status !== 'open') return false;
      if (statF === 'featured' && !p.is_featured) return false;
      if (q && !`${p.name} ${p.programme_categories?.name || ''} ${p.default_venue || ''}`.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });

    if (filtered.length === 0) {
      wrap.hidden = true;
      empty.hidden = false;
      tbody.replaceChildren();
      return;
    }

    wrap.hidden = false;
    empty.hidden = true;
    const frag = document.createDocumentFragment();

    filtered.forEach((p) => {
      const tr = createEl('tr');
      const cbTd = createEl('td');
      const cb = createEl('input', {
        attrs: { type: 'checkbox', 'aria-label': `Select ${p.name}` },
      });
      cb.checked = state.selectedIds.has(p.id);
      cb.addEventListener('change', () => {
        if (cb.checked) state.selectedIds.add(p.id);
        else state.selectedIds.delete(p.id);
      });
      cbTd.appendChild(cb);

      const nameTd = createEl('td');
      const firstSlot = Array.isArray(p.programme_schedules) && p.programme_schedules[0];
      nameTd.append(
        createEl('strong', { text: p.name }),
        createEl('div', {
          className: 'field-hint',
          text: `${firstSlot ? formatIstDateTime(firstSlot.starts_at) : 'Schedule TBA'} • ${firstSlot?.venue || p.default_venue || 'Venue TBA'}`,
        })
      );

      const modeText =
        p.participation_type === 'group'
          ? `Group (${p.min_group_size}–${p.max_group_size})`
          : 'Individual';
      const catTd = createEl('td', {
        text: `${p.programme_categories?.name || 'Category'} • ${modeText}`,
      });

      const capText = p.participant_limit
        ? `${p.occupiedCapacity ?? 0} / ${p.participant_limit} (${p.capacity_count_mode})`
        : `${p.occupiedCapacity ?? 0} (Unlimited)`;
      const capTd = createEl('td', { text: capText });

      const regTd = createEl('td');
      regTd.appendChild(
        createEl('span', {
          className: `admin-pill ${p.registration_status === 'open' ? 'admin-pill--success' : 'admin-pill--neutral'}`,
          text: p.registration_status.replace(/_/g, ' '),
        })
      );

      const pubTd = createEl('td');
      pubTd.appendChild(
        createEl('span', {
          className: `admin-pill ${p.publication_status === 'published' ? 'admin-pill--success' : 'admin-pill--neutral'}`,
          text: `${p.publication_status}${p.is_featured ? ' ★' : ''}`,
        })
      );

      const actTd = createEl('td');
      const bar = createEl('div', { className: 'admin-actions-bar' });
      const editBtn = createEl('button', { className: 'btn btn--outline btn--sm', text: 'Edit', attrs: { type: 'button' } });
      editBtn.addEventListener('click', () => populateProgrammeForm(p));

      const togglePubBtn = createEl('button', {
        className: 'btn btn--outline btn--sm',
        text: p.publication_status === 'published' ? 'Unpublish' : 'Publish',
        attrs: { type: 'button' },
      });
      togglePubBtn.addEventListener('click', async () => {
        const op = p.publication_status === 'published' ? 'unpublish' : 'publish';
        const res = await callAdminFestival('set-programme-state', { programmeIds: [p.id], operation: op });
        if (!res.ok) {
          modal.open({ eyebrowText: 'State Change Rejected', titleText: 'Unable to Update Programme', content: res.message }, togglePubBtn);
          return;
        }
        await loadProgrammesAndCategories();
      });

      const archBtn = createEl('button', {
        className: 'btn btn--outline btn--sm',
        text: 'Archive',
        attrs: { type: 'button' },
      });
      archBtn.addEventListener('click', async () => {
        const res = await callAdminFestival('set-programme-state', { programmeIds: [p.id], operation: 'archive' });
        if (!res.ok) {
          modal.open({ eyebrowText: 'Archive Failed', titleText: 'Unable to Archive Programme', content: res.message }, archBtn);
          return;
        }
        await loadProgrammesAndCategories();
      });

      bar.append(editBtn, togglePubBtn, archBtn);
      actTd.appendChild(bar);

      tr.append(cbTd, nameTd, catTd, capTd, regTd, pubTd, actTd);
      frag.appendChild(tr);
    });

    tbody.replaceChildren(frag);
  }

  function renderCategoriesTable() {
    const wrap = document.getElementById('cat-table-wrap');
    const tbody = document.getElementById('cat-table-body');
    const empty = document.getElementById('cat-empty-state');
    if (!wrap || !tbody || !empty) return;

    if (state.categories.length === 0) {
      wrap.hidden = true;
      empty.hidden = false;
      tbody.replaceChildren();
      return;
    }

    wrap.hidden = false;
    empty.hidden = true;
    const frag = document.createDocumentFragment();

    state.categories.forEach((c, idx) => {
      const tr = createEl('tr');
      const orderTd = createEl('td');
      const orderWrap = createEl('div', { className: 'admin-actions-bar' });
      orderWrap.appendChild(createEl('span', { text: `#${c.display_order}` }));

      const upBtn = createEl('button', { className: 'btn btn--outline btn--sm', text: '↑', attrs: { type: 'button', 'aria-label': `Move ${c.name} up` } });
      upBtn.disabled = idx === 0;
      upBtn.addEventListener('click', async () => {
        if (idx === 0) return;
        const prev = state.categories[idx - 1];
        await callAdminFestival('reorder-categories', {
          items: [
            { id: c.id, displayOrder: prev.display_order },
            { id: prev.id, displayOrder: c.display_order === prev.display_order ? prev.display_order + 1 : c.display_order },
          ],
        });
        await loadProgrammesAndCategories();
      });
      orderWrap.appendChild(upBtn);
      orderTd.appendChild(orderWrap);

      const nameTd = createEl('td');
      nameTd.append(
        createEl('strong', { text: c.name }),
        createEl('div', { className: 'field-hint', text: c.description || `Slug: ${c.slug}` })
      );

      const countTd = createEl('td', { text: `${c.programmeCount || 0} total (${c.publishedProgrammeCount || 0} published)` });
      const statTd = createEl('td');
      statTd.appendChild(
        createEl('span', {
          className: `admin-pill ${c.availability_status === 'active' ? 'admin-pill--success' : 'admin-pill--neutral'}`,
          text: c.availability_status,
        })
      );

      const actTd = createEl('td');
      const bar = createEl('div', { className: 'admin-actions-bar' });
      const editBtn = createEl('button', { className: 'btn btn--outline btn--sm', text: 'Edit', attrs: { type: 'button' } });
      editBtn.addEventListener('click', () => {
        document.getElementById('cat-edit-id').value = c.id;
        document.getElementById('cat-name').value = c.name;
        document.getElementById('cat-desc').value = c.description || '';
        document.getElementById('cat-order').value = String(c.display_order || 1);
        document.getElementById('cat-availability').value = c.availability_status || 'active';
        const artFile = String(c.artwork_path || 'default.svg').split('/').pop();
        const artSel = document.getElementById('cat-art');
        if (artSel && Array.from(artSel.options).some((o) => o.value === artFile)) artSel.value = artFile;
      });

      const toggleBtn = createEl('button', {
        className: 'btn btn--outline btn--sm',
        text: c.availability_status === 'active' ? 'Archive' : 'Enable',
        attrs: { type: 'button' },
      });
      toggleBtn.addEventListener('click', async () => {
        const artFile = String(c.artwork_path || 'default.svg').split('/').pop();
        await callAdminFestival('save-category', {
          categoryId: c.id,
          name: c.name,
          description: c.description,
          artworkFile: artFile,
          displayOrder: c.display_order,
          availabilityStatus: c.availability_status === 'active' ? 'archived' : 'active',
        });
        await loadProgrammesAndCategories();
      });

      bar.append(editBtn, toggleBtn);
      actTd.appendChild(bar);
      tr.append(orderTd, nameTd, countTd, statTd, actTd);
      frag.appendChild(tr);
    });

    tbody.replaceChildren(frag);
  }

  async function loadProgrammesAndCategories() {
    const [catRes, progRes] = await Promise.all([
      callAdminFestival('list-categories'),
      callAdminFestival('list-programmes'),
    ]);
    if (catRes.ok) {
      state.categories = catRes.data.categories || [];
      syncCategoryDropdowns();
      renderCategoriesTable();
    }
    if (progRes.ok) {
      state.programmes = progRes.data.programmes || [];
      renderProgrammesTable();
    }
  }

  searchInp?.addEventListener('input', renderProgrammesTable);
  filterCat?.addEventListener('change', renderProgrammesTable);
  filterStatus?.addEventListener('change', renderProgrammesTable);

  document.getElementById('prog-select-all')?.addEventListener('change', (e) => {
    const checked = e.target.checked;
    state.selectedIds.clear();
    if (checked) state.programmes.forEach((p) => state.selectedIds.add(p.id));
    renderProgrammesTable();
  });

  async function runBulkProgrammeState(operation, btn) {
    if (state.selectedIds.size === 0) {
      modal.open({ eyebrowText: 'Selection Required', titleText: 'Select Programmes First', content: 'Check one or more programmes in the directory table.' }, btn);
      return;
    }
    const res = await callAdminFestival('set-programme-state', {
      programmeIds: Array.from(state.selectedIds),
      operation,
    });
    if (!res.ok) {
      modal.open({ eyebrowText: 'Operation Blocked', titleText: 'Unable to Update Programmes', content: res.message }, btn);
      return;
    }
    state.selectedIds.clear();
    await loadProgrammesAndCategories();
  }

  function openNewProgrammeForm() {
    resetProgrammeForm();
    activateTab('programmes', 'tab-prog-create');
    document.getElementById('prog-name')?.focus();
  }

  document.getElementById('btn-prog-new-toolbar')?.addEventListener('click', openNewProgrammeForm);
  document.getElementById('btn-prog-new-empty')?.addEventListener('click', openNewProgrammeForm);
  if (window.location.hash === '#add-programme') {
    openNewProgrammeForm();
  }

  document.getElementById('btn-prog-open-reg')?.addEventListener('click', (e) => runBulkProgrammeState('open-registration', e.currentTarget));
  document.getElementById('btn-prog-close-reg')?.addEventListener('click', (e) => runBulkProgrammeState('close-registration', e.currentTarget));
  document.getElementById('btn-prog-publish')?.addEventListener('click', (e) => runBulkProgrammeState('publish', e.currentTarget));
  document.getElementById('btn-prog-unpublish')?.addEventListener('click', (e) => runBulkProgrammeState('unpublish', e.currentTarget));
  document.getElementById('btn-prog-export')?.addEventListener('click', (e) => triggerFestivalCsvExport(modal, 'export-programmes', {}, e.currentTarget));
  document.getElementById('btn-prog-reset')?.addEventListener('click', resetProgrammeForm);

  removeThumbBtn?.addEventListener('click', async () => {
    const editId = document.getElementById('prog-edit-id')?.value;
    if (!editId) return;
    const res = await callAdminFestival('remove-programme-thumbnail', { programmeId: editId });
    if (!res.ok) {
      modal.open({ eyebrowText: 'Storage Error', titleText: 'Unable to Remove Thumbnail', content: res.message }, removeThumbBtn);
      return;
    }
    removeThumbBtn.hidden = true;
    syncCategoryFallback();
    await loadProgrammesAndCategories();
  });

  document.getElementById('btn-prog-delete')?.addEventListener('click', (e) => {
    const editId = document.getElementById('prog-edit-id')?.value;
    const name = document.getElementById('prog-name')?.value.trim() || 'this programme';
    if (!editId) {
      modal.open({ eyebrowText: 'No Programme Selected', titleText: 'Select an Existing Programme', content: 'Open a saved programme via Edit before requesting deletion.' }, e.currentTarget);
      return;
    }
    modal.open(
      {
        eyebrowText: 'Destructive Operation Confirmation',
        titleText: `Permanently Delete "${name}"?`,
        content: 'Programmes with existing student registrations, attendance, results, or certificates are automatically protected and cannot be permanently deleted (use Archive or Unpublish instead).',
        buttons: [
          { label: 'Cancel', variant: 'outline' },
          {
            label: 'Confirm Permanent Delete',
            variant: 'danger',
            onClick: async (close) => {
              close();
              const res = await callAdminFestival('delete-programme', { programmeId: editId, confirmDelete: true });
              if (!res.ok) {
                modal.open({ eyebrowText: 'Deletion Blocked', titleText: 'Historical Integrity Guard', content: res.message });
                return;
              }
              resetProgrammeForm();
              activateTab('programmes', 'tab-prog-list');
              await loadProgrammesAndCategories();
            },
          },
        ],
      },
      e.currentTarget
    );
  });

  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('prog-name')?.value.trim();
    if (!name) {
      document.getElementById('prog-name')?.focus();
      modal.open({ eyebrowText: 'Validation Error', titleText: 'Programme Name Required', content: 'Enter an official competition name before saving.' });
      return;
    }

    const submitBtn = document.getElementById('btn-prog-save');
    if (submitBtn) submitBtn.disabled = true;

    try {
      const payload = {
        programmeId: document.getElementById('prog-edit-id')?.value || '',
        name,
        categoryKey: catSelect?.value || 'music',
        description: document.getElementById('prog-desc')?.value || '',
        participationType: typeSelect?.value || 'individual',
        participantLimit: document.getElementById('prog-limit')?.value || null,
        capacityCountMode: document.getElementById('prog-capacity-mode')?.value || 'entries',
        registrationStatus: document.getElementById('prog-reg-status')?.value || 'closed',
        minGroupSize: document.getElementById('prog-min-group')?.value || 2,
        maxGroupSize: document.getElementById('prog-max-group')?.value || 2,
        sameDepartmentGroupOnly: document.getElementById('prog-same-dept')?.value === 'true',
        requireMemberConfirmation: document.getElementById('prog-member-consent')?.value === 'true',
        eligibilityNotes: document.getElementById('prog-eligibility')?.value || '',
        defaultVenue: document.getElementById('prog-venue')?.value || '',
        registrationOpensAt: document.getElementById('prog-reg-open')?.value || null,
        registrationDeadline: document.getElementById('prog-reg-deadline')?.value || null,
        programmeDateTime: document.getElementById('prog-datetime')?.value || null,
        publicationMode: document.getElementById('prog-pub-status')?.value || 'draft',
        rulesText: document.getElementById('prog-rules')?.value || '',
      };

      const res = await callAdminFestival('save-programme', payload);
      if (!res.ok) {
        modal.open({ eyebrowText: 'Save Rejected', titleText: 'Unable to Save Programme', content: res.message }, submitBtn);
        return;
      }

      const savedId = res.data?.programme?.id;
      const file = thumbInput?.files?.[0];
      if (file && savedId) {
        const dataUrl = await readFileAsDataUrl(file);
        const upRes = await callAdminFestival('upload-programme-thumbnail', {
          programmeId: savedId,
          fileName: file.name,
          mimeType: file.type,
          base64Data: dataUrl,
        });
        if (!upRes.ok) {
          modal.open({
            eyebrowText: 'Thumbnail Upload Warning',
            titleText: 'Programme Saved — Thumbnail Rejected',
            content: upRes.message,
          });
        }
      }

      resetProgrammeForm();
      activateTab('programmes', 'tab-prog-list');
      await loadProgrammesAndCategories();
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  document.getElementById('btn-cat-reset')?.addEventListener('click', () => {
    catForm?.reset();
    document.getElementById('cat-edit-id').value = '';
  });

  document.getElementById('btn-cat-delete')?.addEventListener('click', (e) => {
    const catId = document.getElementById('cat-edit-id')?.value;
    const cname = document.getElementById('cat-name')?.value.trim() || 'selected category';
    if (!catId) {
      modal.open({ eyebrowText: 'Selection Required', titleText: 'Edit a Category First', content: 'Click Edit on a category in the table before requesting deletion.' }, e.currentTarget);
      return;
    }
    modal.open({
      eyebrowText: 'Category Deletion Safeguard',
      titleText: `Delete Category "${cname}"?`,
      content: 'Categories with associated programmes cannot be permanently deleted and should be set to Archived instead.',
      buttons: [
        { label: 'Cancel', variant: 'outline' },
        {
          label: 'Delete Category',
          variant: 'danger',
          onClick: async (close) => {
            close();
            const res = await callAdminFestival('delete-category', { categoryId: catId });
            if (!res.ok) {
              modal.open({ eyebrowText: 'Deletion Blocked', titleText: 'Category Referenced by Programmes', content: res.message });
              return;
            }
            catForm?.reset();
            document.getElementById('cat-edit-id').value = '';
            await loadProgrammesAndCategories();
          },
        },
      ],
    });
  });

  catForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const cname = document.getElementById('cat-name')?.value.trim();
    if (!cname) {
      document.getElementById('cat-name')?.focus();
      return;
    }
    const res = await callAdminFestival('save-category', {
      categoryId: document.getElementById('cat-edit-id')?.value || '',
      name: cname,
      description: document.getElementById('cat-desc')?.value || '',
      artworkFile: document.getElementById('cat-art')?.value || 'default.svg',
      displayOrder: document.getElementById('cat-order')?.value || 1,
      availabilityStatus: document.getElementById('cat-availability')?.value || 'active',
    });
    if (!res.ok) {
      modal.open({ eyebrowText: 'Category Save Failed', titleText: 'Unable to Save Category', content: res.message });
      return;
    }
    catForm.reset();
    document.getElementById('cat-edit-id').value = '';
    await loadProgrammesAndCategories();
  });

  loadProgrammesAndCategories();
}

// =============================================================================
// 2. REGISTRATION APPROVAL & GROUP REVIEW MODULE
// =============================================================================
function initRegistrationsModule(modal) {
  const tbody = document.getElementById('reg-table-body');
  const empty = document.getElementById('reg-empty-state');
  const searchInp = document.getElementById('reg-search');
  const progSel = document.getElementById('reg-filter-programme');
  const deptSel = document.getElementById('reg-filter-dept');
  const modeSel = document.getElementById('reg-filter-mode');
  const selectAll = document.getElementById('reg-select-all');
  const tabsWrap = document.getElementById('reg-status-tabs');

  const state = {
    status: 'all',
    registrations: [],
    selectedIds: new Set(),
  };

  function updateTabLabels(counts = {}) {
    if (!tabsWrap) return;
    const labels = {
      all: `All (${counts.all ?? 0})`,
      pending: `Pending Approvals (${counts.pending ?? 0})`,
      approved: `Approved (${counts.approved ?? 0})`,
      rejected: `Rejected (${counts.rejected ?? 0})`,
      cancelled: `Cancelled (${counts.cancelled ?? 0})`,
    };
    tabsWrap.querySelectorAll('[data-reg-status]').forEach((btn) => {
      const k = btn.getAttribute('data-reg-status');
      if (k && labels[k]) btn.textContent = labels[k];
      const active = k === state.status;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
  }

  async function applyDecision(ids, decision, triggerBtn = null) {
    if (ids.length === 0) {
      modal.open({ eyebrowText: 'Selection Required', titleText: 'Select Registrations First', content: 'Select one or more registration entries in the table.' }, triggerBtn);
      return;
    }
    let reviewNotes = null;
    if (decision !== 'approve') {
      const wrap = createEl('div');
      const noteInp = createEl('input', {
        className: 'admin-input',
        attrs: { type: 'text', placeholder: 'Optional faculty review note (required if attendance exists)...' },
      });
      wrap.append(
        createEl('p', { text: `Confirm marking ${ids.length} registration(s) as ${decision}? Active capacity slots will be released automatically.` }),
        noteInp
      );
      modal.open(
        {
          eyebrowText: 'Registration Review Confirmation',
          titleText: `${decision === 'reject' ? 'Reject' : 'Cancel'} Selected Registration(s)`,
          content: wrap,
          buttons: [
            { label: 'Back', variant: 'outline' },
            {
              label: `Confirm ${decision === 'reject' ? 'Reject' : 'Cancel'}`,
              variant: 'danger',
              onClick: async (close) => {
                reviewNotes = noteInp.value.trim() || null;
                close();
                const res = await callAdminFestival('review-registration', { registrationIds: ids, decision, reviewNotes });
                if (!res.ok) {
                  modal.open({ eyebrowText: 'Review Failed', titleText: 'Unable to Update Registrations', content: res.message });
                  return;
                }
                if (res.data?.skippedReasons?.length) {
                  modal.open({ eyebrowText: 'Partial Review Notice', titleText: 'Some Entries Skipped', content: res.data.skippedReasons.join(' ') });
                }
                state.selectedIds.clear();
                await loadRegistrations();
              },
            },
          ],
        },
        triggerBtn
      );
      return;
    }

    const res = await callAdminFestival(ids.length > 1 ? 'bulk-approve-registrations' : 'review-registration', {
      registrationIds: ids,
      decision: 'approve',
    });
    if (!res.ok) {
      modal.open({ eyebrowText: 'Approval Blocked', titleText: 'Unable to Approve Registrations', content: res.message }, triggerBtn);
      return;
    }
    if (res.data?.skippedReasons?.length) {
      modal.open({ eyebrowText: 'Approval Notice', titleText: 'Some Entries Require Review', content: res.data.skippedReasons.join(' ') });
    }
    state.selectedIds.clear();
    await loadRegistrations();
  }

  function renderRegistrations() {
    if (!tbody || !empty) return;
    if (state.registrations.length === 0) {
      tbody.replaceChildren();
      empty.hidden = false;
      return;
    }
    empty.hidden = true;
    const frag = document.createDocumentFragment();

    state.registrations.forEach((r) => {
      const tr = createEl('tr');
      const cbTd = createEl('td');
      const cb = createEl('input', { attrs: { type: 'checkbox', 'aria-label': 'Select registration' } });
      cb.checked = state.selectedIds.has(r.id);
      cb.addEventListener('change', () => {
        if (cb.checked) state.selectedIds.add(r.id);
        else state.selectedIds.delete(r.id);
      });
      cbTd.appendChild(cb);

      const leadTd = createEl('td');
      leadTd.append(
        createEl('strong', { text: `${r.owner?.full_name || 'Student'} (${r.owner?.prn || '—'})` }),
        createEl('div', { className: 'field-hint', text: `Submitted: ${formatIstDateTime(r.submitted_at)}` })
      );

      const deptTd = createEl('td', { text: `${r.department_code} • ${r.owner?.semester || '—'}` });
      const progTd = createEl('td', { text: r.programmes?.name || '—' });

      const memTd = createEl('td');
      if (r.registration_type === 'group') {
        const members = (r.registration_members || []).map(
          (m) => `${m.member_name_snapshot} (${m.student_profiles?.prn || m.department_code}${m.member_consent_status === 'pending_member' ? ' • pending' : ''})`
        );
        memTd.append(
          createEl('strong', { text: `Group: ${r.team_name || 'Team'} (${members.length})` }),
          createEl('div', { className: 'field-hint', text: members.join(', ') })
        );
      } else {
        memTd.textContent = 'Individual';
      }

      const statTd = createEl('td');
      const pillCls =
        r.registration_status === 'approved'
          ? 'admin-pill--success'
          : r.registration_status === 'pending'
            ? 'admin-pill--warning'
            : 'admin-pill--neutral';
      statTd.appendChild(createEl('span', { className: `admin-pill ${pillCls}`, text: r.registration_status }));

      const actTd = createEl('td');
      const bar = createEl('div', { className: 'admin-actions-bar' });
      if (r.registration_status !== 'approved') {
        const appBtn = createEl('button', { className: 'btn btn--outline btn--sm', text: 'Approve', attrs: { type: 'button' } });
        appBtn.addEventListener('click', () => applyDecision([r.id], 'approve', appBtn));
        bar.appendChild(appBtn);
      }
      if (r.registration_status !== 'rejected') {
        const rejBtn = createEl('button', { className: 'btn btn--outline btn--sm', text: 'Reject', attrs: { type: 'button' } });
        rejBtn.addEventListener('click', () => applyDecision([r.id], 'reject', rejBtn));
        bar.appendChild(rejBtn);
      }
      if (r.registration_status !== 'cancelled') {
        const canBtn = createEl('button', { className: 'btn btn--danger-outline btn--sm', text: 'Cancel', attrs: { type: 'button' } });
        canBtn.addEventListener('click', () => applyDecision([r.id], 'cancel', canBtn));
        bar.appendChild(canBtn);
      }
      actTd.appendChild(bar);

      tr.append(cbTd, leadTd, deptTd, progTd, memTd, statTd, actTd);
      frag.appendChild(tr);
    });

    tbody.replaceChildren(frag);
  }

  async function loadRegistrations() {
    const res = await callAdminFestival('list-registrations', {
      status: state.status,
      programmeId: progSel?.value || 'all',
      department: deptSel?.value || 'all',
      registrationType: modeSel?.value || 'all',
      search: searchInp?.value || '',
    });
    if (!res.ok) return;
    state.registrations = res.data.registrations || [];
    updateTabLabels(res.data.counts || {});
    renderRegistrations();
  }

  (async () => {
    const progRes = await callAdminFestival('list-programmes');
    if (progRes.ok && progSel) {
      (progRes.data.programmes || []).forEach((p) => {
        progSel.appendChild(createEl('option', { text: p.name, attrs: { value: p.id } }));
      });
    }
    await loadRegistrations();
  })();

  tabsWrap?.querySelectorAll('[data-reg-status]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.status = btn.getAttribute('data-reg-status') || 'all';
      loadRegistrations();
    });
  });

  searchInp?.addEventListener('input', loadRegistrations);
  progSel?.addEventListener('change', loadRegistrations);
  deptSel?.addEventListener('change', loadRegistrations);
  modeSel?.addEventListener('change', loadRegistrations);

  selectAll?.addEventListener('change', () => {
    state.selectedIds.clear();
    if (selectAll.checked) state.registrations.forEach((r) => state.selectedIds.add(r.id));
    renderRegistrations();
  });

  document.getElementById('btn-reg-bulk-approve')?.addEventListener('click', (e) => applyDecision(Array.from(state.selectedIds), 'approve', e.currentTarget));
  document.getElementById('btn-reg-approve-selected')?.addEventListener('click', (e) => applyDecision(Array.from(state.selectedIds), 'approve', e.currentTarget));
  document.getElementById('btn-reg-reject-selected')?.addEventListener('click', (e) => applyDecision(Array.from(state.selectedIds), 'reject', e.currentTarget));
  document.getElementById('btn-reg-cancel-selected')?.addEventListener('click', (e) => applyDecision(Array.from(state.selectedIds), 'cancel', e.currentTarget));
  document.getElementById('btn-reg-export-approved')?.addEventListener('click', (e) =>
    triggerFestivalCsvExport(modal, 'export-approved-participants', { programmeId: progSel?.value || 'all' }, e.currentTarget)
  );
  document.getElementById('btn-reg-export-groups')?.addEventListener('click', (e) =>
    triggerFestivalCsvExport(modal, 'export-group-members', { programmeId: progSel?.value || 'all' }, e.currentTarget)
  );
}

// =============================================================================
// 3. SCHEDULE MANAGEMENT & VENUE CONFLICT DETECTION MODULE
// =============================================================================
function initScheduleModule(modal) {
  const form = document.getElementById('admin-schedule-form');
  const conflictBox = document.getElementById('schedule-conflict-warning');
  const progSel = document.getElementById('sched-programme');
  const dateInp = document.getElementById('sched-date');
  const venueInp = document.getElementById('sched-venue');
  const startInp = document.getElementById('sched-start');
  const endInp = document.getElementById('sched-end');
  const statusSel = document.getElementById('sched-status');
  const pubSel = document.getElementById('sched-pub');
  const reasonInp = document.getElementById('sched-reason');
  const filterProg = document.getElementById('sched-filter-programme');
  const filterDate = document.getElementById('sched-filter-date');
  const filterVenue = document.getElementById('sched-filter-venue');

  let schedules = [];

  function checkTimeOrder() {
    if (!conflictBox || !startInp || !endInp) return true;
    if (startInp.value && endInp.value && endInp.value <= startInp.value) {
      conflictBox.hidden = false;
      conflictBox.textContent = 'Schedule Conflict Warning: End time must be later than start time.';
      return false;
    }
    conflictBox.hidden = true;
    return true;
  }

  startInp?.addEventListener('change', checkTimeOrder);
  endInp?.addEventListener('change', checkTimeOrder);

  function resetScheduleForm() {
    form?.reset();
    document.getElementById('sched-edit-id').value = '';
    if (conflictBox) conflictBox.hidden = true;
  }

  function populateScheduleForm(slot) {
    document.getElementById('sched-edit-id').value = slot.id;
    if (progSel) progSel.value = slot.programme_id;
    if (dateInp) dateInp.value = toIstDateInput(slot.starts_at);
    if (venueInp) venueInp.value = slot.venue || '';
    if (startInp) startInp.value = toIstTimeInput(slot.starts_at);
    if (endInp) endInp.value = toIstTimeInput(slot.ends_at);
    if (statusSel) statusSel.value = slot.schedule_status || 'scheduled';
    if (pubSel) pubSel.value = slot.is_published ? 'true' : 'false';
    if (reasonInp) reasonInp.value = slot.reschedule_reason || '';
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function renderSchedules() {
    const wrap = document.getElementById('sched-table-wrap');
    const tbody = document.getElementById('sched-table-body');
    const empty = document.getElementById('sched-empty-state');
    if (!wrap || !tbody || !empty) return;

    const pf = filterProg?.value || 'all';
    const df = filterDate?.value || '';
    const vf = (filterVenue?.value || '').trim().toLowerCase();

    const filtered = schedules.filter((s) => {
      if (pf !== 'all' && s.programme_id !== pf) return false;
      if (df && toIstDateInput(s.starts_at) !== df) return false;
      if (vf && !String(s.venue || '').toLowerCase().includes(vf)) return false;
      return true;
    });

    if (filtered.length === 0) {
      wrap.hidden = true;
      empty.hidden = false;
      tbody.replaceChildren();
      return;
    }

    wrap.hidden = false;
    empty.hidden = true;
    const frag = document.createDocumentFragment();

    filtered.forEach((s) => {
      const tr = createEl('tr');
      const timeTd = createEl('td');
      timeTd.append(
        createEl('strong', { text: `${formatIstDateTime(s.starts_at)} – ${toIstTimeInput(s.ends_at)}` }),
        s.reschedule_reason
          ? createEl('div', { className: 'field-hint', text: `Note: ${s.reschedule_reason}` })
          : createEl('span')
      );

      const progTd = createEl('td', {
        text: `${s.programmes?.name || 'Programme'} (${s.programmes?.programme_categories?.name || 'General'})`,
      });
      const venueTd = createEl('td', { text: s.venue });
      const statTd = createEl('td');
      statTd.appendChild(
        createEl('span', {
          className: `admin-pill ${s.schedule_status === 'cancelled' ? 'admin-pill--neutral' : 'admin-pill--success'}`,
          text: s.schedule_status,
        })
      );
      const visTd = createEl('td', { text: s.is_published ? 'Published' : 'Draft' });

      const actTd = createEl('td');
      const bar = createEl('div', { className: 'admin-actions-bar' });
      const editBtn = createEl('button', { className: 'btn btn--outline btn--sm', text: 'Edit / Reschedule', attrs: { type: 'button' } });
      editBtn.addEventListener('click', () => populateScheduleForm(s));

      const pubBtn = createEl('button', {
        className: 'btn btn--outline btn--sm',
        text: s.is_published ? 'Unpublish' : 'Publish',
        attrs: { type: 'button' },
      });
      pubBtn.addEventListener('click', async () => {
        await callAdminFestival('set-schedule-publication', { scheduleIds: [s.id], isPublished: !s.is_published });
        await loadSchedules();
      });

      bar.append(editBtn, pubBtn);
      actTd.appendChild(bar);
      tr.append(timeTd, progTd, venueTd, statTd, visTd, actTd);
      frag.appendChild(tr);
    });

    tbody.replaceChildren(frag);
  }

  async function loadSchedules() {
    const res = await callAdminFestival('list-schedules');
    if (!res.ok) return;
    schedules = res.data.schedules || [];
    renderSchedules();
  }

  async function submitSchedule(acknowledgeConflict = false) {
    if (!checkTimeOrder()) return;
    const programmeId = progSel?.value || '';
    const dateVal = dateInp?.value || '';
    const startVal = startInp?.value || '';
    const endVal = endInp?.value || '';
    const venue = venueInp?.value.trim() || '';

    if (!programmeId || !dateVal || !startVal || !endVal || !venue) {
      modal.open({
        eyebrowText: 'Validation Error',
        titleText: 'Complete Schedule Fields',
        content: 'Select a programme, official date, start time, end time, and venue.',
      });
      return;
    }

    const res = await callAdminFestival('save-schedule', {
      scheduleId: document.getElementById('sched-edit-id')?.value || '',
      programmeId,
      startsAt: `${dateVal}T${startVal}:00+05:30`,
      endsAt: `${dateVal}T${endVal}:00+05:30`,
      venue,
      scheduleStatus: statusSel?.value || 'scheduled',
      isPublished: pubSel?.value !== 'false',
      rescheduleReason: reasonInp?.value || '',
      acknowledgeConflict,
    });

    if (res.code === 'VENUE_CONFLICT_WARNING') {
      if (conflictBox) {
        conflictBox.hidden = false;
        conflictBox.textContent = res.message;
      }
      modal.open({
        eyebrowText: 'Venue Overlap Warning',
        titleText: 'Confirm Faculty Override?',
        content: res.message,
        buttons: [
          { label: 'Adjust Timings', variant: 'outline' },
          {
            label: 'Authorize Overlapping Slot',
            variant: 'danger',
            onClick: async (close) => {
              close();
              await submitSchedule(true);
            },
          },
        ],
      });
      return;
    }

    if (!res.ok) {
      modal.open({ eyebrowText: 'Schedule Save Failed', titleText: 'Unable to Save Timetable Slot', content: res.message });
      return;
    }

    resetScheduleForm();
    await loadSchedules();
  }

  form?.addEventListener('submit', (e) => {
    e.preventDefault();
    submitSchedule(false);
  });

  document.getElementById('btn-sched-reset')?.addEventListener('click', resetScheduleForm);
  document.getElementById('btn-sched-delete')?.addEventListener('click', (e) => {
    const editId = document.getElementById('sched-edit-id')?.value;
    if (!editId) {
      modal.open({ eyebrowText: 'Selection Required', titleText: 'Select a Slot First', content: 'Click Edit / Reschedule on an existing slot before deleting.' }, e.currentTarget);
      return;
    }
    modal.open({
      eyebrowText: 'Delete Timetable Slot',
      titleText: 'Permanently Delete Schedule Slot?',
      content: 'If the competition was cancelled, consider setting status to Cancelled instead so registered students see the notice.',
      buttons: [
        { label: 'Back', variant: 'outline' },
        {
          label: 'Delete Slot',
          variant: 'danger',
          onClick: async (close) => {
            close();
            const res = await callAdminFestival('delete-schedule', { scheduleId: editId, confirmDelete: true });
            if (!res.ok) {
              modal.open({ eyebrowText: 'Delete Blocked', titleText: 'Unable to Delete Slot', content: res.message });
              return;
            }
            resetScheduleForm();
            await loadSchedules();
          },
        },
      ],
    });
  });

  document.getElementById('btn-sched-publish-all')?.addEventListener('click', async () => {
    const res = await callAdminFestival('set-schedule-publication', { isPublished: true });
    if (!res.ok) {
      modal.open({ eyebrowText: 'Publish Failed', titleText: 'Unable to Publish Schedule', content: res.message });
      return;
    }
    await loadSchedules();
  });

  document.getElementById('btn-sched-unpublish-all')?.addEventListener('click', async () => {
    const res = await callAdminFestival('set-schedule-publication', { isPublished: false });
    if (!res.ok) return;
    await loadSchedules();
  });

  document.getElementById('btn-sched-export')?.addEventListener('click', (e) =>
    triggerFestivalCsvExport(modal, 'export-schedule', {}, e.currentTarget)
  );

  filterProg?.addEventListener('change', renderSchedules);
  filterDate?.addEventListener('change', renderSchedules);
  filterVenue?.addEventListener('input', renderSchedules);

  (async () => {
    const progRes = await callAdminFestival('list-programmes');
    if (progRes.ok) {
      (progRes.data.programmes || []).forEach((p) => {
        progSel?.appendChild(createEl('option', { text: `${p.name} (${p.publication_status})`, attrs: { value: p.id } }));
        filterProg?.appendChild(createEl('option', { text: p.name, attrs: { value: p.id } }));
      });
    }
    await loadSchedules();
  })();
}

// =============================================================================
// 4. ATTENDANCE MANAGEMENT MODULE
// =============================================================================
function initAttendanceModule(modal) {
  const progSel = document.getElementById('att-programme-select');
  const searchInp = document.getElementById('att-search');
  const deptSel = document.getElementById('att-filter-dept');
  const modeSel = document.getElementById('att-filter-mode');
  const wrap = document.getElementById('att-table-wrap');
  const tbody = document.getElementById('att-table-body');
  const empty = document.getElementById('att-empty-state');
  const kpiReg = document.getElementById('att-kpi-registered');
  const kpiPres = document.getElementById('att-kpi-present');
  const kpiAbs = document.getElementById('att-kpi-absent');

  const state = {
    participants: [],
    requiresCorrectionReason: false,
  };

  function updateKpis() {
    if (kpiReg) kpiReg.textContent = String(state.participants.length);
    if (kpiPres) kpiPres.textContent = String(state.participants.filter((p) => p.attendanceStatus === 'present').length);
    if (kpiAbs) kpiAbs.textContent = String(state.participants.filter((p) => p.attendanceStatus === 'absent').length);
  }

  function getFilteredParticipants() {
    const q = (searchInp?.value || '').trim().toLowerCase();
    const df = deptSel?.value || 'all';
    const mf = modeSel?.value || 'all';
    return state.participants.filter((p) => {
      if (df !== 'all' && p.departmentCode !== df) return false;
      if (mf !== 'all' && p.registrationType !== mf) return false;
      if (q && !`${p.prn} ${p.fullName} ${p.teamName || ''}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }

  function renderAttendanceSheet() {
    updateKpis();
    if (!wrap || !tbody || !empty) return;
    const filtered = getFilteredParticipants();
    if (filtered.length === 0) {
      wrap.hidden = true;
      empty.hidden = false;
      tbody.replaceChildren();
      return;
    }
    wrap.hidden = false;
    empty.hidden = true;
    const frag = document.createDocumentFragment();

    filtered.forEach((p) => {
      const tr = createEl('tr');
      const stuTd = createEl('td');
      stuTd.append(
        createEl('strong', { text: `${p.fullName} (${p.prn})` }),
        createEl('div', { className: 'field-hint', text: p.recordedAt ? `Last saved: ${formatIstDateTime(p.recordedAt)}` : 'Not yet marked' })
      );
      const deptTd = createEl('td', { text: `${p.departmentCode} • ${p.semester}` });
      const teamTd = createEl('td', {
        text: p.registrationType === 'group' ? `Group: ${p.teamName || 'Team'} (${p.memberRole})` : 'Individual',
      });

      const statusTd = createEl('td');
      const sel = createEl('select', { className: 'admin-select', attrs: { 'aria-label': `Attendance for ${p.fullName}` } });
      [
        ['unmarked', '— Unmarked —'],
        ['present', 'Present'],
        ['absent', 'Absent'],
        ['excused', 'Excused'],
      ].forEach(([val, label]) => {
        const opt = createEl('option', { text: label, attrs: { value: val } });
        if (p.attendanceStatus === val) opt.selected = true;
        sel.appendChild(opt);
      });
      sel.addEventListener('change', () => {
        p.attendanceStatus = sel.value;
        updateKpis();
      });
      statusTd.appendChild(sel);

      const noteTd = createEl('td');
      const noteInp = createEl('input', {
        className: 'admin-input',
        attrs: { type: 'text', value: p.notes || '', placeholder: 'Optional remark...' },
      });
      noteInp.addEventListener('input', () => {
        p.notes = noteInp.value;
      });
      noteTd.appendChild(noteInp);

      tr.append(stuTd, deptTd, teamTd, statusTd, noteTd);
      frag.appendChild(tr);
    });

    tbody.replaceChildren(frag);
  }

  async function loadProgrammeAttendance() {
    const pid = progSel?.value || '';
    if (!pid) {
      state.participants = [];
      renderAttendanceSheet();
      return;
    }
    const res = await callAdminFestival('list-programme-attendance', { programmeId: pid });
    if (!res.ok) {
      modal.open({ eyebrowText: 'Attendance Unavailable', titleText: 'Unable to Load Participants', content: res.message });
      return;
    }
    state.participants = res.data.participants || [];
    state.requiresCorrectionReason = Boolean(res.data.summary?.requiresCorrectionReason);
    renderAttendanceSheet();
  }

  document.getElementById('btn-att-mark-all-present')?.addEventListener('click', () => {
    getFilteredParticipants().forEach((p) => {
      p.attendanceStatus = 'present';
    });
    renderAttendanceSheet();
  });

  async function submitAttendance(correctionReason = null) {
    const pid = progSel?.value || '';
    if (!pid) {
      modal.open({ eyebrowText: 'Programme Required', titleText: 'Select a Programme First', content: 'Choose a competition to save attendance.' });
      return;
    }
    const entries = state.participants
      .filter((p) => ['present', 'absent', 'excused'].includes(p.attendanceStatus))
      .map((p) => ({
        registrationId: p.registrationId,
        studentId: p.studentId,
        status: p.attendanceStatus,
        notes: p.notes || '',
      }));

    if (entries.length === 0) {
      modal.open({ eyebrowText: 'No Attendance Marked', titleText: 'Mark Present or Absent', content: 'Registration alone does not mark students present. Mark at least one participant before saving.' });
      return;
    }

    const res = await callAdminFestival('save-attendance', { programmeId: pid, entries, correctionReason });
    if (res.code === 'CORRECTION_REASON_REQUIRED') {
      const wrap = createEl('div');
      const reasonInp = createEl('input', {
        className: 'admin-input',
        attrs: { type: 'text', placeholder: 'Enter correction reason (10+ characters)...' },
      });
      wrap.append(createEl('p', { text: res.message }), reasonInp);
      modal.open({
        eyebrowText: 'Audited Attendance Correction',
        titleText: 'Correction Reason Required',
        content: wrap,
        buttons: [
          { label: 'Cancel', variant: 'outline' },
          {
            label: 'Save Audited Correction',
            variant: 'primary',
            onClick: async (close) => {
              const r = reasonInp.value.trim();
              if (r.length < 10) return;
              close();
              await submitAttendance(r);
            },
          },
        ],
      });
      return;
    }

    if (!res.ok) {
      modal.open({ eyebrowText: 'Save Failed', titleText: 'Unable to Save Attendance', content: res.message });
      return;
    }

    modal.open({
      eyebrowText: 'Attendance Saved',
      titleText: 'Attendance Recorded Successfully',
      content: `Saved ${res.data.savedCount} attendance record(s).`,
    });
    await loadProgrammeAttendance();
  }

  document.getElementById('btn-att-save')?.addEventListener('click', () => submitAttendance(null));
  document.getElementById('btn-att-export')?.addEventListener('click', (e) =>
    triggerFestivalCsvExport(modal, 'export-attendance', { programmeId: progSel?.value || 'all' }, e.currentTarget)
  );

  progSel?.addEventListener('change', loadProgrammeAttendance);
  searchInp?.addEventListener('input', renderAttendanceSheet);
  deptSel?.addEventListener('change', renderAttendanceSheet);
  modeSel?.addEventListener('change', renderAttendanceSheet);

  (async () => {
    const progRes = await callAdminFestival('list-programmes');
    if (progRes.ok && progSel) {
      (progRes.data.programmes || []).forEach((p) => {
        progSel.appendChild(createEl('option', { text: `${p.name} (${p.participation_type})`, attrs: { value: p.id } }));
      });
    }
  })();
}

// =============================================================================
// 5. PHASE 12 — RESULTS MANAGEMENT, SCORING RULES, LIVE SCORES & EXPORTS
// =============================================================================
async function triggerResultsCsvExport(modal, action, triggerBtn) {
  if (triggerBtn) triggerBtn.disabled = true;
  const res = await callAdminResults(action, {});
  if (triggerBtn) triggerBtn.disabled = false;
  if (!res.ok) {
    modal.open({ eyebrowText: 'Export Unavailable', titleText: 'CSV Export Failed', content: res.message }, triggerBtn);
    return;
  }
  downloadTextFile(res.data.filename, res.data.csvContent);
}

function formatRankSummary(standings = []) {
  const rankCounts = new Map();
  standings.forEach((s) => {
    if (s.official_rank != null && Number(s.points || 0) > 0) {
      rankCounts.set(s.official_rank, (rankCounts.get(s.official_rank) || 0) + 1);
    }
  });
  return (s) => {
    if (!s || s.official_rank == null || Number(s.points || 0) <= 0) return 'Awaiting official results';
    return (rankCounts.get(s.official_rank) || 0) > 1 ? `Tied #${s.official_rank} (no tie-breaker)` : `Rank #${s.official_rank}`;
  };
}

function initResultsModule(modal) {
  const state = {
    programmes: [],
    scoringRules: [],
    scoreAdjustments: [],
    settings: {
      result_publication_mode: 'review',
      manual_adjustments_enabled: false,
      mixed_group_scoring_mode: 'leader_department',
    },
    activeProgrammeId: '',
    activeProgramme: null,
    candidates: [],
    programmeResults: [],
    applicableRules: [],
    isSubmitting: false,
  };

  // DOM references
  const kpiPublished = document.getElementById('res-kpi-published');
  const kpiPublishedNote = document.getElementById('res-kpi-published-note');
  const kpiDrafts = document.getElementById('res-kpi-drafts');
  const kpiStandings = document.getElementById('res-kpi-standings');
  const kpiStandingsNote = document.getElementById('res-kpi-standings-note');
  const kpiMode = document.getElementById('res-kpi-mode');
  const kpiModeNote = document.getElementById('res-kpi-mode-note');

  const resForm = document.getElementById('admin-result-form');
  const editIdInp = document.getElementById('res-edit-id');
  const progSel = document.getElementById('res-programme');
  const candSearch = document.getElementById('res-candidate-search');
  const partSel = document.getElementById('res-participant');
  const posSel = document.getElementById('res-position');
  const ruleSel = document.getElementById('res-rule-select');
  const pointsInp = document.getElementById('res-points');
  const stateSel = document.getElementById('res-state');
  const notesInp = document.getElementById('res-notes');
  const saveDraftBtn = document.getElementById('btn-res-save-draft');
  const previewPubBtn = document.getElementById('btn-res-preview-publish');
  const resetResBtn = document.getElementById('btn-res-reset');
  const quickExportBtn = document.getElementById('btn-res-export-quick');
  const resTableWrap = document.getElementById('res-programme-table-wrap');
  const resTbody = document.getElementById('res-programme-tbody');
  const resEmpty = document.getElementById('res-empty-state');

  // Scoring rules DOM
  const ruleForm = document.getElementById('admin-scoring-rule-form');
  const ruleEditId = document.getElementById('rule-edit-id');
  const ruleNameInp = document.getElementById('rule-name');
  const ruleTypeSel = document.getElementById('rule-type');
  const rulePosSel = document.getElementById('rule-position');
  const ruleProgSel = document.getElementById('rule-programme');
  const rulePointsInp = document.getElementById('rule-points');
  const rulePersonalMode = document.getElementById('rule-personal-mode');
  const rulePersonalWrap = document.getElementById('rule-personal-val-wrap');
  const rulePersonalVal = document.getElementById('rule-personal-val');
  const ruleAttReq = document.getElementById('rule-attendance-req');
  const ruleActiveSel = document.getElementById('rule-active');
  const ruleResetBtn = document.getElementById('btn-rule-reset');
  const rulesTableWrap = document.getElementById('scoring-rules-table-wrap');
  const rulesTbody = document.getElementById('scoring-rules-tbody');
  const rulesEmpty = document.getElementById('scoring-rules-empty');

  // Policy & Manual adjustments DOM
  const policyPubSel = document.getElementById('policy-pub-mode');
  const policyMixedSel = document.getElementById('policy-mixed-group');
  const policyManualSel = document.getElementById('policy-manual-adj');
  const savePolicyBtn = document.getElementById('btn-save-scoring-policy');
  const corrForm = document.getElementById('admin-score-correction-form');
  const corrDeptSel = document.getElementById('corr-dept');
  const corrDeltaInp = document.getElementById('corr-delta');
  const corrProgSel = document.getElementById('corr-programme');
  const corrReasonInp = document.getElementById('score-correction-reason');
  const corrSubmitBtn = document.getElementById('btn-submit-score-adj');
  const adjWrap = document.getElementById('score-adjustments-wrap');
  const adjTbody = document.getElementById('score-adjustments-tbody');

  // History DOM
  const historyWrap = document.getElementById('results-history-wrap');
  const historyTbody = document.getElementById('results-history-tbody');
  const historyEmpty = document.getElementById('results-history-empty');

  function syncPersonalFieldVisibility() {
    if (rulePersonalWrap && rulePersonalMode) {
      rulePersonalWrap.hidden = rulePersonalMode.value !== 'custom';
    }
  }
  rulePersonalMode?.addEventListener('change', syncPersonalFieldVisibility);
  syncPersonalFieldVisibility();

  function populateProgrammeSelectors() {
    const fillSelect = (sel, firstLabel, firstVal = '') => {
      if (!sel) return;
      const prev = sel.value;
      const frag = document.createDocumentFragment();
      frag.appendChild(createEl('option', { text: firstLabel, attrs: { value: firstVal } }));
      state.programmes.forEach((p) => {
        frag.appendChild(
          createEl('option', {
            text: `${p.name} (${p.participation_type === 'group' ? 'Group' : 'Individual'} • ${p.publication_status})`,
            attrs: { value: p.id },
          })
        );
      });
      sel.replaceChildren(frag);
      if (prev && Array.from(sel.options).some((o) => o.value === prev)) {
        sel.value = prev;
      }
    };
    fillSelect(progSel, 'Select programme...', '');
    fillSelect(ruleProgSel, 'Global Default Rule', 'global');
    fillSelect(corrProgSel, 'General Festival Adjustment', '');
  }

  function renderCandidateOptions() {
    if (!partSel) return;
    const prev = partSel.value;
    const q = (candSearch?.value || '').trim().toLowerCase();
    const filtered = state.candidates.filter((c) => !q || c.displayLabel.toLowerCase().includes(q));
    const frag = document.createDocumentFragment();
    frag.appendChild(
      createEl('option', {
        text: filtered.length ? `Select eligible participant/team (${filtered.length})...` : 'No matching approved participants',
        attrs: { value: '' },
      })
    );
    filtered.forEach((c) => {
      frag.appendChild(createEl('option', { text: c.displayLabel, attrs: { value: c.registrationId } }));
    });
    partSel.replaceChildren(frag);
    if (prev && filtered.some((c) => c.registrationId === prev)) {
      partSel.value = prev;
    }
  }

  function renderApplicableRuleOptions() {
    if (!ruleSel) return;
    const pos = posSel?.value || '1st';
    const matching = state.applicableRules.filter((r) => r.position_code === pos);
    const list = matching.length ? matching : state.applicableRules;
    const frag = document.createDocumentFragment();
    frag.appendChild(createEl('option', { text: 'Auto-match active rule for position', attrs: { value: '' } }));
    list.forEach((r) => {
      const scope = r.programme_id ? 'Programme Override' : 'Global';
      frag.appendChild(
        createEl('option', {
          text: `${r.rule_name} — ${r.points_value} pts (${scope} v${r.rule_version})`,
          attrs: { value: r.id },
        })
      );
    });
    ruleSel.replaceChildren(frag);
    const best = matching.find((r) => r.programme_id) || matching[0] || null;
    if (best && pointsInp && !editIdInp?.value) {
      pointsInp.value = String(best.points_value);
      ruleSel.value = best.id;
    }
  }

  function renderStandingsWidgets(standings = []) {
    const byCode = { CHE: { points: 0, official_rank: null }, EE: { points: 0, official_rank: null }, ME: { points: 0, official_rank: null } };
    standings.forEach((s) => {
      if (byCode[s.code]) byCode[s.code] = s;
    });
    const labelRank = formatRankSummary(standings);

    ['CHE', 'EE', 'ME'].forEach((code) => {
      const lc = code.toLowerCase();
      const scoreEl = document.getElementById(`admin-score-${lc}`);
      const rankEl = document.getElementById(`admin-rank-${lc}`);
      if (scoreEl) scoreEl.textContent = String(Number(byCode[code].points || 0));
      if (rankEl) rankEl.textContent = labelRank(byCode[code]);
    });

    if (kpiStandings) {
      kpiStandings.textContent = `${byCode.CHE.points || 0} · ${byCode.EE.points || 0} · ${byCode.ME.points || 0}`;
    }
    if (kpiStandingsNote) {
      const anyPoints = standings.some((s) => Number(s.points || 0) > 0);
      kpiStandingsNote.textContent = anyPoints ? 'CHE · EE · ME authoritative totals' : 'All departments at 0 (no published results)';
    }
  }

  function renderScoringRulesTable() {
    if (!rulesTbody || !rulesTableWrap || !rulesEmpty) return;
    rulesTableWrap.hidden = state.scoringRules.length === 0;
    rulesEmpty.hidden = state.scoringRules.length > 0;
    const frag = document.createDocumentFragment();
    state.scoringRules.forEach((rule) => {
      const tr = createEl('tr');
      const scopeLabel = rule.programmes?.name ? `Override: ${rule.programmes.name}` : 'Global Default';
      const personalDesc =
        rule.personal_points_mode === 'full'
          ? 'Full match'
          : rule.personal_points_mode === 'custom'
            ? `Custom (${rule.personal_points_value ?? 0} pts)`
            : 'Position only (0)';

      const actionsTd = createEl('td');
      const editBtn = createEl('button', { className: 'btn btn--outline btn--sm', text: 'Edit', attrs: { type: 'button' } });
      editBtn.addEventListener('click', () => {
        if (ruleEditId) ruleEditId.value = rule.id;
        if (ruleNameInp) ruleNameInp.value = rule.rule_name;
        if (ruleTypeSel) ruleTypeSel.value = rule.participation_type;
        if (rulePosSel) rulePosSel.value = rule.position_code;
        if (ruleProgSel) ruleProgSel.value = rule.programme_id || 'global';
        if (rulePointsInp) rulePointsInp.value = String(rule.points_value);
        if (rulePersonalMode) rulePersonalMode.value = rule.personal_points_mode || 'full';
        if (rulePersonalVal) rulePersonalVal.value = rule.personal_points_value != null ? String(rule.personal_points_value) : '';
        if (ruleAttReq) ruleAttReq.value = rule.require_present_attendance ? 'true' : 'false';
        if (ruleActiveSel) ruleActiveSel.value = rule.is_active ? 'true' : 'false';
        syncPersonalFieldVisibility();
        ruleNameInp?.focus();
      });

      const recalcBtn = createEl('button', {
        className: 'btn btn--outline btn--sm',
        text: 'Audited Recalc',
        attrs: { type: 'button', style: 'margin-left:6px;' },
      });
      recalcBtn.addEventListener('click', () => openRecalculateRuleModal(rule, recalcBtn));
      actionsTd.append(editBtn, recalcBtn);

      tr.append(
        createEl('td', { text: `${rule.rule_name} (${scopeLabel})` }),
        createEl('td', { text: `${rule.participation_type} • ${rule.position_label}` }),
        createEl('td', { text: String(rule.points_value) }),
        createEl('td', { text: `${personalDesc}${rule.require_present_attendance ? ' • Attendance req.' : ''}` }),
        createEl('td', { text: `v${rule.rule_version || 1} • ${rule.is_active ? 'Active' : 'Disabled'}` }),
        actionsTd
      );
      frag.appendChild(tr);
    });
    rulesTbody.replaceChildren(frag);
  }

  function openRecalculateRuleModal(rule, trigger) {
    const wrap = createEl('div');
    wrap.appendChild(
      createEl('p', {
        className: 'field-hint',
        text: `Retrospectively align published results linked to "${rule.rule_name}" with its current value (${rule.points_value} pts, v${rule.rule_version}). Published scores never change silently; enter a 10+ character reason to authorize.`,
      })
    );
    const reasonInp = createEl('textarea', {
      className: 'admin-textarea',
      attrs: { placeholder: 'Committee approval note for retrospective recalculation...', style: 'margin-top:10px;width:100%;' },
    });
    const errEl = createEl('p', { className: 'field-error', attrs: { hidden: 'hidden' } });
    const confirmBtn = createEl('button', {
      className: 'btn btn--primary btn--sm',
      text: 'Confirm Audited Recalculation',
      attrs: { type: 'button', style: 'margin-top:12px;' },
    });
    confirmBtn.addEventListener('click', async () => {
      const reason = reasonInp.value.trim();
      if (reason.length < 10) {
        errEl.textContent = 'Enter at least 10 characters explaining the recalculation.';
        errEl.hidden = false;
        return;
      }
      confirmBtn.disabled = true;
      const res = await callAdminResults('recalculate-rule-results', { ruleId: rule.id, reason });
      confirmBtn.disabled = false;
      if (!res.ok) {
        errEl.textContent = res.message;
        errEl.hidden = false;
        return;
      }
      modal.close();
      await loadOverview();
      if (state.activeProgrammeId) await loadProgrammeCandidates(state.activeProgrammeId);
    });
    wrap.append(reasonInp, errEl, confirmBtn);
    modal.open({ eyebrowText: 'Explicit Audited Action', titleText: 'Retrospective Rule Recalculation', content: wrap }, trigger);
  }

  function renderScoreAdjustmentsTable() {
    if (!adjWrap || !adjTbody) return;
    adjWrap.hidden = state.scoreAdjustments.length === 0;
    const frag = document.createDocumentFragment();
    state.scoreAdjustments.forEach((adj) => {
      const tr = createEl('tr');
      const sign = Number(adj.points_delta) > 0 ? '+' : '';
      const actTd = createEl('td');
      if (adj.approval_status === 'approved') {
        const revBtn = createEl('button', { className: 'btn btn--outline btn--sm', text: 'Revoke', attrs: { type: 'button' } });
        revBtn.addEventListener('click', () => openRevokeAdjustmentModal(adj, revBtn));
        actTd.appendChild(revBtn);
      } else {
        actTd.appendChild(createEl('span', { className: 'field-hint', text: adj.revoked_reason || 'Revoked' }));
      }
      tr.append(
        createEl('td', { text: formatIstDateTime(adj.published_at || adj.created_at) }),
        createEl('td', { text: adj.department_code }),
        createEl('td', { text: `${sign}${adj.points_delta}` }),
        createEl('td', { text: `${adj.reason} (${adj.administrator_profiles?.full_name || 'Admin'})` }),
        createEl('td', { text: adj.approval_status }),
        actTd
      );
      frag.appendChild(tr);
    });
    adjTbody.replaceChildren(frag);
  }

  function openRevokeAdjustmentModal(adj, trigger) {
    const wrap = createEl('div');
    wrap.appendChild(
      createEl('p', {
        className: 'field-hint',
        text: `Revoking this adjustment reverses ${adj.points_delta > 0 ? '+' : ''}${adj.points_delta} pts for ${adj.department_code} immediately in official standings.`,
      })
    );
    const reasonInp = createEl('textarea', {
      className: 'admin-textarea',
      attrs: { placeholder: 'Mandatory revocation justification (min 10 chars)...', style: 'margin-top:10px;width:100%;' },
    });
    const errEl = createEl('p', { className: 'field-error', attrs: { hidden: 'hidden' } });
    const btn = createEl('button', { className: 'btn btn--primary btn--sm', text: 'Confirm Revoke Adjustment', attrs: { type: 'button', style: 'margin-top:12px;' } });
    btn.addEventListener('click', async () => {
      const reason = reasonInp.value.trim();
      if (reason.length < 10) {
        errEl.textContent = 'Justification must be at least 10 characters.';
        errEl.hidden = false;
        return;
      }
      btn.disabled = true;
      const res = await callAdminResults('revoke-score-adjustment', { adjustmentId: adj.id, reason });
      btn.disabled = false;
      if (!res.ok) {
        errEl.textContent = res.message;
        errEl.hidden = false;
        return;
      }
      modal.close();
      await loadOverview();
    });
    wrap.append(reasonInp, errEl, btn);
    modal.open({ eyebrowText: 'Audit Reversal', titleText: 'Revoke Manual Adjustment', content: wrap }, trigger);
  }

  function renderProgrammeResultsTable() {
    if (!resTableWrap || !resTbody || !resEmpty) return;
    resTableWrap.hidden = state.programmeResults.length === 0;
    resEmpty.hidden = state.programmeResults.length > 0;
    const frag = document.createDocumentFragment();
    state.programmeResults.forEach((r) => {
      const tr = createEl('tr');
      const statusPill = createEl('span', {
        className:
          r.result_status === 'published'
            ? 'admin-pill admin-pill--ok'
            : ['draft', 'review'].includes(r.result_status)
              ? 'admin-pill admin-pill--warn'
              : 'admin-pill admin-pill--neutral',
        text: `${r.result_status} (rev ${r.revision_number || 1})`,
      });
      const statusTd = createEl('td');
      statusTd.appendChild(statusPill);

      const actTd = createEl('td');
      if (['draft', 'review'].includes(r.result_status)) {
        const editBtn = createEl('button', { className: 'btn btn--outline btn--sm', text: 'Edit Draft', attrs: { type: 'button' } });
        editBtn.addEventListener('click', () => {
          if (editIdInp) editIdInp.value = r.id;
          if (partSel) partSel.value = r.registration_id;
          if (posSel) posSel.value = r.position_code;
          renderApplicableRuleOptions();
          if (ruleSel && r.scoring_rule_id) ruleSel.value = r.scoring_rule_id;
          if (pointsInp) pointsInp.value = String(r.awarded_points);
          if (stateSel) stateSel.value = r.result_status;
          if (notesInp) notesInp.value = r.notes || '';
          posSel?.focus();
        });
        const delBtn = createEl('button', {
          className: 'btn btn--outline btn--sm',
          text: 'Delete',
          attrs: { type: 'button', style: 'margin-left:6px;' },
        });
        delBtn.addEventListener('click', async () => {
          delBtn.disabled = true;
          const delRes = await callAdminResults('delete-draft-result', { resultId: r.id });
          delBtn.disabled = false;
          if (!delRes.ok) {
            modal.open({ eyebrowText: 'Delete Blocked', titleText: 'Unable to Delete Draft', content: delRes.message }, delBtn);
            return;
          }
          await loadProgrammeCandidates(state.activeProgrammeId);
          await loadOverview();
        });
        actTd.append(editBtn, delBtn);
      } else if (r.result_status === 'published') {
        const corrBtn = createEl('button', { className: 'btn btn--outline btn--sm', text: 'Correct', attrs: { type: 'button' } });
        corrBtn.addEventListener('click', () => openCorrectPublishedResultModal(r, corrBtn));
        const unpubBtn = createEl('button', {
          className: 'btn btn--outline btn--sm',
          text: 'Unpublish',
          attrs: { type: 'button', style: 'margin-left:6px;' },
        });
        unpubBtn.addEventListener('click', () => openUnpublishOrRevokeModal(r, 'unpublish', unpubBtn));
        const revBtn = createEl('button', {
          className: 'btn btn--outline btn--sm',
          text: 'Revoke',
          attrs: { type: 'button', style: 'margin-left:6px;' },
        });
        revBtn.addEventListener('click', () => openUnpublishOrRevokeModal(r, 'revoke', revBtn));
        actTd.append(corrBtn, unpubBtn, revBtn);
      } else {
        actTd.appendChild(createEl('span', { className: 'field-hint', text: r.unpublished_reason || 'Historical record retained' }));
      }

      const recipientCount = Array.isArray(r.result_recipients) ? r.result_recipients.length : 0;
      const ptsDesc = r.counts_toward_department_total
        ? `${r.awarded_points} pts${recipientCount > 1 ? ` (once for ${recipientCount} members)` : ''}`
        : `0 dept pts (personal only)`;

      tr.append(
        createEl('td', { text: r.position_label }),
        createEl('td', { text: r.public_winner_display }),
        createEl('td', { text: r.department_code }),
        createEl('td', { text: ptsDesc }),
        createEl('td', { text: r.attendance_verified ? 'Verified Present' : 'Reg. Approved' }),
        statusTd,
        actTd
      );
      frag.appendChild(tr);
    });
    resTbody.replaceChildren(frag);
  }

  function openCorrectPublishedResultModal(resultRow, trigger) {
    const wrap = createEl('div');
    wrap.appendChild(
      createEl('p', {
        className: 'field-hint',
        text: `Correcting "${resultRow.position_label} — ${resultRow.public_winner_display}" reverses the previous ${resultRow.awarded_points} pts for ${resultRow.department_code} atomically before applying the updated score. Any linked certificates will be flagged for Phase 13 review.`,
      })
    );

    const candSelect = createEl('select', { className: 'admin-select', attrs: { style: 'margin-top:10px;width:100%;' } });
    state.candidates.forEach((c) => {
      const opt = createEl('option', { text: c.displayLabel, attrs: { value: c.registrationId } });
      if (c.registrationId === resultRow.registration_id) opt.selected = true;
      candSelect.appendChild(opt);
    });

    const posInput = createEl('select', { className: 'admin-select', attrs: { style: 'margin-top:8px;width:100%;' } });
    Array.from(posSel?.options || []).forEach((o) => {
      const opt = createEl('option', { text: o.textContent, attrs: { value: o.value } });
      if (o.value === resultRow.position_code) opt.selected = true;
      posInput.appendChild(opt);
    });

    const ptsInput = createEl('input', {
      className: 'admin-input',
      attrs: { type: 'number', min: '0', max: '500', value: String(resultRow.awarded_points), style: 'margin-top:8px;width:100%;' },
    });

    const reasonInput = createEl('textarea', {
      className: 'admin-textarea',
      attrs: { placeholder: 'Mandatory correction justification (min 10 characters)...', style: 'margin-top:8px;width:100%;' },
    });

    const previewBox = createEl('div', {
      className: 'field-hint',
      attrs: { style: 'margin-top:10px;padding:10px;background:var(--color-porcelain);border-radius:10px;' },
      text: 'Click "Preview Score Reversal Impact" before confirming.',
    });
    const errEl = createEl('p', { className: 'field-error', attrs: { hidden: 'hidden' } });

    const btnBar = createEl('div', { className: 'admin-actions-bar', attrs: { style: 'margin-top:12px;' } });
    const previewBtn = createEl('button', { className: 'btn btn--outline btn--sm', text: 'Preview Score Reversal Impact', attrs: { type: 'button' } });
    const confirmBtn = createEl('button', { className: 'btn btn--primary btn--sm', text: 'Confirm & Apply Correction', attrs: { type: 'button', disabled: 'disabled' } });

    previewBtn.addEventListener('click', async () => {
      errEl.hidden = true;
      previewBtn.disabled = true;
      const prevRes = await callAdminResults('preview-result-correction', {
        resultId: resultRow.id,
        registrationId: candSelect.value,
        overridePoints: Number(ptsInput.value),
      });
      previewBtn.disabled = false;
      if (!prevRes.ok) {
        errEl.textContent = prevRes.message;
        errEl.hidden = false;
        return;
      }
      const p = prevRes.data.preview;
      const est = (p.estimatedStandings || []).map((s) => `${s.code}: ${s.points}`).join(' • ');
      previewBox.textContent = `Reversal Preview: -${p.previousPoints} pts (${p.previousDepartment}) → +${p.updatedPoints} pts (${p.updatedDepartment}). Estimated Official Standings: ${est}`;
      confirmBtn.disabled = false;
    });

    confirmBtn.addEventListener('click', async () => {
      const reason = reasonInput.value.trim();
      if (reason.length < 10) {
        errEl.textContent = 'Enter a mandatory correction reason (at least 10 characters).';
        errEl.hidden = false;
        return;
      }
      confirmBtn.disabled = true;
      const corrRes = await callAdminResults('correct-published-result', {
        resultId: resultRow.id,
        registrationId: candSelect.value,
        positionCode: posInput.value,
        scoringRuleId: resultRow.scoring_rule_id || null,
        overridePoints: Number(ptsInput.value),
        reason,
        confirmCorrection: true,
      });
      confirmBtn.disabled = false;
      if (!corrRes.ok) {
        errEl.textContent = corrRes.message;
        errEl.hidden = false;
        return;
      }
      modal.close();
      await loadProgrammeCandidates(state.activeProgrammeId);
      await loadOverview();
      await loadHistory();
      const flagged = corrRes.data.correction?.flaggedCertificates || 0;
      if (flagged > 0) {
        modal.open({
          eyebrowText: 'Phase 13 Certificate Flagged',
          titleText: 'Published Result Corrected',
          content: `Result updated and standings synchronized. ${flagged} linked certificate record(s) were automatically flagged for re-verification.`,
        });
      }
    });

    btnBar.append(previewBtn, confirmBtn);
    wrap.append(candSelect, posInput, ptsInput, reasonInput, previewBox, errEl, btnBar);
    modal.open({ eyebrowText: 'Audited Score Reversal', titleText: 'Correct Published Result', content: wrap }, trigger);
  }

  function openUnpublishOrRevokeModal(resultRow, operation, trigger) {
    const label = operation === 'revoke' ? 'Revoke' : 'Unpublish';
    const wrap = createEl('div');
    wrap.appendChild(
      createEl('p', {
        className: 'field-hint',
        text: `${label} removes "${resultRow.position_label} — ${resultRow.public_winner_display}" from public results and reverses ${resultRow.awarded_points} pts for ${resultRow.department_code}. The historical audit record is retained and linked certificates are flagged for review.`,
      })
    );
    const reasonInp = createEl('textarea', {
      className: 'admin-textarea',
      attrs: { placeholder: `Mandatory ${label.toLowerCase()} justification (min 10 characters)...`, style: 'margin-top:10px;width:100%;' },
    });
    const errEl = createEl('p', { className: 'field-error', attrs: { hidden: 'hidden' } });
    const confirmBtn = createEl('button', {
      className: 'btn btn--primary btn--sm',
      text: `Confirm ${label} Result`,
      attrs: { type: 'button', style: 'margin-top:12px;' },
    });
    confirmBtn.addEventListener('click', async () => {
      const reason = reasonInp.value.trim();
      if (reason.length < 10) {
        errEl.textContent = 'Enter at least 10 characters explaining this action.';
        errEl.hidden = false;
        return;
      }
      confirmBtn.disabled = true;
      const res = await callAdminResults('unpublish-or-revoke-result', {
        resultId: resultRow.id,
        operation,
        reason,
        confirmAction: true,
      });
      confirmBtn.disabled = false;
      if (!res.ok) {
        errEl.textContent = res.message;
        errEl.hidden = false;
        return;
      }
      modal.close();
      await loadProgrammeCandidates(state.activeProgrammeId);
      await loadOverview();
      await loadHistory();
    });
    wrap.append(reasonInp, errEl, confirmBtn);
    modal.open({ eyebrowText: 'Published Result Reversal', titleText: `${label} Official Result`, content: wrap }, trigger);
  }

  async function loadOverview() {
    const res = await callAdminResults('results-overview', {});
    if (!res.ok) {
      if (resEmpty) {
        resEmpty.querySelector('.admin-empty-title').textContent = 'Results backend unavailable';
        resEmpty.querySelector('.admin-empty-copy').textContent = res.message;
      }
      return;
    }

    const ana = res.data.analytics || {};
    state.programmes = res.data.programmes || [];
    state.scoringRules = res.data.scoringRules || [];
    state.scoreAdjustments = res.data.scoreAdjustments || [];
    state.settings = res.data.settings || state.settings;

    if (kpiPublished) kpiPublished.textContent = String(ana.publishedResultsCount ?? 0);
    if (kpiPublishedNote) kpiPublishedNote.textContent = `${ana.completedCompetitionsCount ?? 0} completed competitions`;
    if (kpiDrafts) kpiDrafts.textContent = String(ana.draftResultsCount ?? 0);
    if (kpiMode) kpiMode.textContent = state.settings.result_publication_mode === 'paused' ? 'Paused' : 'Review';
    if (kpiModeNote) {
      kpiModeNote.textContent = state.settings.manual_adjustments_enabled
        ? 'Manual adjustments enabled (MFA + audit)'
        : 'Manual adjustments disabled (default)';
    }

    if (policyPubSel) policyPubSel.value = state.settings.result_publication_mode || 'review';
    if (policyMixedSel) policyMixedSel.value = state.settings.mixed_group_scoring_mode || 'leader_department';
    if (policyManualSel) policyManualSel.value = state.settings.manual_adjustments_enabled ? 'true' : 'false';

    renderStandingsWidgets(ana.standings || []);
    populateProgrammeSelectors();
    renderScoringRulesTable();
    renderScoreAdjustmentsTable();
  }

  async function loadProgrammeCandidates(programmeId) {
    state.activeProgrammeId = programmeId || '';
    if (!programmeId) {
      state.activeProgramme = null;
      state.candidates = [];
      state.programmeResults = [];
      state.applicableRules = [];
      renderCandidateOptions();
      renderApplicableRuleOptions();
      renderProgrammeResultsTable();
      return;
    }
    const res = await callAdminResults('load-programme-candidates', { programmeId });
    if (!res.ok) {
      modal.open({ eyebrowText: 'Load Failed', titleText: 'Unable to Load Programme Participants', content: res.message });
      return;
    }
    state.activeProgramme = res.data.programme || null;
    state.candidates = res.data.candidates || [];
    state.programmeResults = res.data.results || [];
    state.applicableRules = res.data.applicableRules || [];
    renderCandidateOptions();
    renderApplicableRuleOptions();
    renderProgrammeResultsTable();
  }

  async function loadHistory() {
    const res = await callAdminResults('list-result-history', {});
    if (!res.ok || !historyTbody || !historyWrap || !historyEmpty) return;
    const rows = res.data.history || [];
    historyWrap.hidden = rows.length === 0;
    historyEmpty.hidden = rows.length > 0;
    const frag = document.createDocumentFragment();
    rows.forEach((h) => {
      const tr = createEl('tr');
      tr.append(
        createEl('td', { text: formatIstDateTime(h.created_at) }),
        createEl('td', { text: h.administrator_profiles?.full_name || 'Admin' }),
        createEl('td', { text: h.action_type.replace(/_/g, ' ') }),
        createEl('td', { text: `${h.affected_entity}: ${h.record_id || '—'}` }),
        createEl('td', { text: h.correction_reason || h.operation_outcome })
      );
      frag.appendChild(tr);
    });
    historyTbody.replaceChildren(frag);
  }

  progSel?.addEventListener('change', () => {
    if (editIdInp) editIdInp.value = '';
    loadProgrammeCandidates(progSel.value);
  });
  candSearch?.addEventListener('input', renderCandidateOptions);
  posSel?.addEventListener('change', renderApplicableRuleOptions);
  ruleSel?.addEventListener('change', () => {
    const chosen = state.applicableRules.find((r) => r.id === ruleSel.value);
    if (chosen && pointsInp) pointsInp.value = String(chosen.points_value);
  });

  resetResBtn?.addEventListener('click', () => {
    if (editIdInp) editIdInp.value = '';
    if (partSel) partSel.value = '';
    if (notesInp) notesInp.value = '';
    if (pointsInp) pointsInp.value = '';
    renderApplicableRuleOptions();
  });

  // Save Draft Result (Sections 8–12)
  resForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (state.isSubmitting) return;
    const programmeId = progSel?.value || '';
    const registrationId = partSel?.value || '';
    if (!programmeId || !registrationId) {
      modal.open({
        eyebrowText: 'Validation Error',
        titleText: 'Programme & Participant Required',
        content: 'Select both a programme and an eligible approved participant or group team.',
      }, saveDraftBtn);
      return;
    }

    state.isSubmitting = true;
    if (saveDraftBtn) saveDraftBtn.disabled = true;
    const res = await callAdminResults('save-draft-result', {
      resultId: editIdInp?.value || null,
      programmeId,
      registrationId,
      positionCode: posSel?.value || '1st',
      scoringRuleId: ruleSel?.value || null,
      overridePoints: pointsInp?.value !== '' ? Number(pointsInp.value) : null,
      workflowState: stateSel?.value || 'draft',
      notes: notesInp?.value.trim() || null,
    });
    state.isSubmitting = false;
    if (saveDraftBtn) saveDraftBtn.disabled = false;

    if (!res.ok) {
      modal.open({ eyebrowText: 'Draft Rejected', titleText: 'Unable to Save Result Draft', content: res.message }, saveDraftBtn);
      return;
    }
    if (editIdInp) editIdInp.value = '';
    if (notesInp) notesInp.value = '';
    await loadProgrammeCandidates(programmeId);
    await loadOverview();
    await loadHistory();
  });

  // Preview & Publish Programme Results (Sections 13 & 14)
  previewPubBtn?.addEventListener('click', async () => {
    const programmeId = progSel?.value || '';
    if (!programmeId) {
      modal.open({ eyebrowText: 'Select Programme', titleText: 'Choose a Programme First', content: 'Select a programme with saved draft/review results to preview publication.' }, previewPubBtn);
      return;
    }
    previewPubBtn.disabled = true;
    const prevRes = await callAdminResults('preview-programme-publication', { programmeId });
    previewPubBtn.disabled = false;
    if (!prevRes.ok) {
      modal.open({ eyebrowText: 'Preview Failed', titleText: 'Publication Preview Unavailable', content: prevRes.message }, previewPubBtn);
      return;
    }
    const p = prevRes.data.preview;
    const wrap = createEl('div');
    wrap.appendChild(
      createEl('p', {
        className: 'field-hint',
        text: `Programme: ${p.programmeName} (${p.participationType}) • ${p.draftsToPublish.length} draft result(s) ready to publish.`,
      })
    );

    if (p.positionConflicts?.length) {
      wrap.appendChild(createEl('p', { className: 'field-error', text: `Conflict warning: ${p.positionConflicts.join(' ')}` }));
    }

    if (p.draftsToPublish.length === 0) {
      wrap.appendChild(createEl('p', { className: 'field-hint', text: 'No unpublished draft or review results remain for this programme.' }));
    } else {
      const list = createEl('ul', { attrs: { style: 'margin:10px 0;padding-left:18px;font-size:0.9rem;' } });
      p.draftsToPublish.forEach((d) => {
        list.appendChild(
          createEl('li', {
            text: `${d.position_label}: ${d.public_winner_display} (${d.department_code}) — ${d.counts_toward_department_total ? `+${d.awarded_points} dept pts` : '0 dept pts'}`,
          })
        );
      });
      wrap.appendChild(list);

      const estStr = (p.estimatedStandings || []).map((s) => `${s.code}: ${s.points}`).join(' • ');
      wrap.appendChild(
        createEl('p', {
          className: 'field-hint',
          text: `Estimated Department Impact — CHE +${p.deltaByDepartment?.CHE || 0}, EE +${p.deltaByDepartment?.EE || 0}, ME +${p.deltaByDepartment?.ME || 0}. Projected Standings: ${estStr}.`,
        })
      );

      const errEl = createEl('p', { className: 'field-error', attrs: { hidden: 'hidden' } });
      const confirmBtn = createEl('button', {
        className: 'btn btn--primary btn--sm',
        text: 'Confirm & Publish Official Results',
        attrs: { type: 'button', style: 'margin-top:12px;' },
      });
      const idempotencyKey = `pub-${programmeId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

      confirmBtn.addEventListener('click', async () => {
        confirmBtn.disabled = true;
        confirmBtn.textContent = 'Publishing...';
        const pubRes = await callAdminResults('publish-results', {
          programmeId,
          resultIds: p.draftsToPublish.map((d) => d.id),
          confirmPublish: true,
          idempotencyKey,
        });
        if (!pubRes.ok) {
          confirmBtn.disabled = false;
          confirmBtn.textContent = 'Confirm & Publish Official Results';
          errEl.textContent = pubRes.message;
          errEl.hidden = false;
          return;
        }
        modal.close();
        await loadProgrammeCandidates(programmeId);
        await loadOverview();
        await loadHistory();
        modal.open({
          eyebrowText: 'Official Results Live',
          titleText: 'Results Published & Synchronized',
          content: `Published ${pubRes.data.publication?.publishedCount ?? p.draftsToPublish.length} official result(s). Public scoreboard, results page, and student scoreboards are synchronized automatically.`,
        });
      });
      wrap.append(errEl, confirmBtn);
    }

    modal.open({ eyebrowText: 'Publication Verification Preview', titleText: 'Confirm Official Result Publication', content: wrap }, previewPubBtn);
  });

  // Save Scoring Rule (Section 7)
  ruleResetBtn?.addEventListener('click', () => {
    ruleForm?.reset();
    if (ruleEditId) ruleEditId.value = '';
    syncPersonalFieldVisibility();
  });

  ruleForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const submitBtn = ruleForm.querySelector('[type="submit"]');
    if (submitBtn) submitBtn.disabled = true;
    const res = await callAdminResults('save-scoring-rule', {
      ruleId: ruleEditId?.value || '',
      ruleName: ruleNameInp?.value.trim() || '',
      participationType: ruleTypeSel?.value || 'individual',
      positionCode: rulePosSel?.value || '1st',
      programmeId: ruleProgSel?.value || 'global',
      pointsValue: Number(rulePointsInp?.value),
      personalPointsMode: rulePersonalMode?.value || 'full',
      personalPointsValue: rulePersonalMode?.value === 'custom' ? Number(rulePersonalVal?.value) : null,
      requirePresentAttendance: ruleAttReq?.value === 'true',
      isActive: ruleActiveSel?.value !== 'false',
    });
    if (submitBtn) submitBtn.disabled = false;
    if (!res.ok) {
      modal.open({ eyebrowText: 'Scoring Rule Rejected', titleText: 'Unable to Save Scoring Rule', content: res.message }, submitBtn);
      return;
    }
    ruleForm.reset();
    if (ruleEditId) ruleEditId.value = '';
    syncPersonalFieldVisibility();
    await loadOverview();
    if (state.activeProgrammeId) await loadProgrammeCandidates(state.activeProgrammeId);
    await loadHistory();
  });

  // Save Scoring Operational Policy (Section 27)
  savePolicyBtn?.addEventListener('click', async () => {
    savePolicyBtn.disabled = true;
    const res = await callAdminResults('set-scoring-policy', {
      resultPublicationMode: policyPubSel?.value || 'review',
      mixedGroupScoringMode: policyMixedSel?.value || 'leader_department',
      manualAdjustmentsEnabled: policyManualSel?.value === 'true',
      reason: 'Updated faculty scoring operational policy via Results & Live Scores console',
    });
    savePolicyBtn.disabled = false;
    if (!res.ok) {
      modal.open({ eyebrowText: 'Policy Update Failed', titleText: 'Unable to Save Policy', content: res.message }, savePolicyBtn);
      return;
    }
    await loadOverview();
    modal.open({
      eyebrowText: 'Policy Saved',
      titleText: 'Scoring Policy Updated',
      content: 'Publication mode, mixed-department group rule, and manual adjustment authorization have been saved and audit-logged.',
    }, savePolicyBtn);
  });

  // Authorized Manual Score Adjustment (Section 27)
  corrForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    const dept = corrDeptSel?.value || 'CHE';
    const delta = Math.floor(Number(corrDeltaInp?.value));
    const reason = (corrReasonInp?.value || '').trim();
    if (!Number.isFinite(delta) || delta === 0 || delta < -500 || delta > 500) {
      modal.open({
        eyebrowText: 'Validation Error',
        titleText: 'Invalid Points Delta',
        content: 'Enter a non-zero integer delta between -500 and +500.',
      }, corrSubmitBtn);
      return;
    }
    if (reason.length < 10) {
      modal.open({
        eyebrowText: 'Audit Requirement',
        titleText: 'Correction Reason Required',
        content: 'Authorized score adjustments require a clear committee justification (at least 10 characters).',
      }, corrSubmitBtn);
      corrReasonInp?.focus();
      return;
    }

    const wrap = createEl('div');
    wrap.appendChild(
      createEl('p', {
        className: 'field-hint',
        text: `Apply ${delta > 0 ? '+' : ''}${delta} pts to ${dept}? Reason: "${reason}". This action is recorded in the immutable audit log and triggers live scoreboard synchronization.`,
      })
    );
    const errEl = createEl('p', { className: 'field-error', attrs: { hidden: 'hidden' } });
    const confirmBtn = createEl('button', {
      className: 'btn btn--primary btn--sm',
      text: 'Confirm Authorized Score Adjustment',
      attrs: { type: 'button', style: 'margin-top:12px;' },
    });
    const idempotencyKey = `adj-${dept}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    confirmBtn.addEventListener('click', async () => {
      confirmBtn.disabled = true;
      const res = await callAdminResults('create-score-adjustment', {
        departmentCode: dept,
        pointsDelta: delta,
        reason,
        relatedProgrammeId: corrProgSel?.value || null,
        confirmAdjustment: true,
        idempotencyKey,
      });
      confirmBtn.disabled = false;
      if (!res.ok) {
        errEl.textContent = res.message;
        errEl.hidden = false;
        return;
      }
      modal.close();
      corrForm.reset();
      await loadOverview();
      await loadHistory();
    });
    wrap.append(errEl, confirmBtn);
    modal.open({ eyebrowText: 'MFA-Gated Score Adjustment', titleText: 'Confirm Manual Score Adjustment', content: wrap }, corrSubmitBtn);
  });

  // CSV Export Buttons (Section 31)
  quickExportBtn?.addEventListener('click', () => triggerResultsCsvExport(modal, 'export-programme-results', quickExportBtn));
  document.querySelectorAll('[data-results-export]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const action = btn.getAttribute('data-results-export');
      if (action) triggerResultsCsvExport(modal, action, btn);
    });
  });

  loadOverview();
  loadHistory();
}

function initGalleryModule(modal) {
  const photoInput = document.getElementById('gallery-photo-input');
  const previewImg = document.getElementById('gallery-photo-preview');
  const previewMeta = document.getElementById('gallery-photo-meta');
  const errBox = document.getElementById('gallery-upload-error');
  const uploadForm = document.getElementById('admin-gallery-form');

  const MAX_IMG_BYTES = 5 * 1024 * 1024;
  const ALLOWED = ['image/jpeg', 'image/png', 'image/webp'];

  if (photoInput && previewImg) {
    photoInput.addEventListener('change', () => {
      const file = photoInput.files && photoInput.files[0];
      if (errBox) {
        errBox.hidden = true;
        errBox.textContent = '';
      }
      if (!file) return;

      if (!ALLOWED.includes(file.type)) {
        if (errBox) {
          errBox.textContent = 'Unsupported format. Please select JPEG, PNG, or WEBP.';
          errBox.hidden = false;
        }
        photoInput.value = '';
        return;
      }
      if (file.size > MAX_IMG_BYTES) {
        if (errBox) {
          errBox.textContent = 'Selected file exceeds the 5 MB gallery image limit.';
          errBox.hidden = false;
        }
        photoInput.value = '';
        return;
      }

      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          previewImg.src = reader.result;
          previewImg.hidden = false;
          if (previewMeta) {
            previewMeta.textContent = `Local preview ready: ${file.name} (${(file.size / 1024).toFixed(1)} KB)`;
          }
        }
      };
      reader.readAsDataURL(file);
    });
  }

  if (uploadForm) {
    uploadForm.addEventListener('submit', (e) => {
      e.preventDefault();
      showValidatedPending(
        modal,
        'Gallery Upload Scheduled for Upcoming Phase',
        'Local media validation passed.',
        uploadForm.querySelector('[type="submit"]')
      );
    });
  }
}

function initEmailModule(modal) {
  const subjectInp = document.getElementById('email-tpl-subject');
  const bodyInp = document.getElementById('email-tpl-body');
  const previewSubj = document.getElementById('email-preview-subject');
  const previewBody = document.getElementById('email-preview-body');
  const tplForm = document.getElementById('admin-email-template-form');

  function syncPreview() {
    if (previewSubj && subjectInp) {
      previewSubj.textContent = subjectInp.value.trim() || 'Subject preview will appear here';
    }
    if (previewBody && bodyInp) {
      previewBody.textContent = bodyInp.value.trim() || 'Email body preview will appear here';
    }
  }

  if (subjectInp) subjectInp.addEventListener('input', syncPreview);
  if (bodyInp) bodyInp.addEventListener('input', syncPreview);
  syncPreview();

  if (tplForm) {
    tplForm.addEventListener('submit', (e) => {
      e.preventDefault();
      showValidatedPending(
        modal,
        'Email Template Management Scheduled for Phase 14',
        'Template preview validated safely.',
        tplForm.querySelector('[type="submit"]')
      );
    });
  }
}

function initSimpleForms(modal) {
  document.querySelectorAll('[data-admin-form-pending]').forEach((form) => {
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const label = form.getAttribute('data-admin-form-pending') || 'Configuration';
      showValidatedPending(
        modal,
        `${label} Scheduled for Upcoming Phase`,
        `${label} fields passed frontend validation.`,
        form.querySelector('[type="submit"]')
      );
    });
  });

  document.querySelectorAll('[data-download-csv-template]').forEach((btn) => {
    btn.addEventListener('click', downloadBlankStudentCsvTemplate);
  });
}

async function initAuditLogsModule() {
  const body = document.getElementById('audit-logs-body');
  const empty = document.getElementById('audit-logs-empty');
  const count = document.getElementById('audit-logs-count');
  const res = await callAdminStudents('list-audit-logs', { module: 'all' });
  if (!res.ok) {
    if (empty) empty.querySelector('.admin-empty-copy').textContent = `Audit log unavailable: ${res.message}`;
    return;
  }
  const logs = res.data.logs || [];
  if (count) count.textContent = `${logs.length} log entries`;
  if (empty) empty.hidden = logs.length > 0;
  const frag = document.createDocumentFragment();
  logs.forEach((l) => {
    const tr = createEl('tr');
    tr.append(
      createEl('td', { text: new Date(l.created_at).toLocaleString() }),
      createEl('td', { text: l.administrator_profiles?.full_name || 'Unknown' }),
      createEl('td', { text: l.action_type.replace(/_/g, ' ') }),
      createEl('td', { text: l.affected_entity }),
      createEl('td', { text: l.record_id || '—' }),
      createEl('td', { text: l.operation_outcome }),
      createEl('td', { text: l.correction_reason || '—' })
    );
    frag.appendChild(tr);
  });
  body?.replaceChildren(frag);
}

function initImportExportCenter(modal) {
  const btn = document.getElementById('btn-export-all-students');
  btn?.addEventListener('click', async () => {
    const res = await callAdminStudents('export-students', { scope: 'all' });
    if (!res.ok) {
      modal.open({ eyebrowText: 'Export failed', titleText: 'Student export unavailable', content: res.message }, btn);
      return;
    }
    downloadTextFile(res.data.filename, res.data.csvContent);
  });

  document.querySelectorAll('[data-festival-export]').forEach((expBtn) => {
    expBtn.addEventListener('click', () => {
      const action = expBtn.getAttribute('data-festival-export');
      if (action) triggerFestivalCsvExport(modal, action, {}, expBtn);
    });
  });

  document.querySelectorAll('[data-results-export]').forEach((expBtn) => {
    expBtn.addEventListener('click', () => {
      const action = expBtn.getAttribute('data-results-export');
      if (action) triggerResultsCsvExport(modal, action, expBtn);
    });
  });

  const certExpBtn = document.getElementById('btn-export-certificates');
  certExpBtn?.addEventListener('click', async () => {
    certExpBtn.disabled = true;
    const r = await callAdminCertificates('export-certificate-register', {});
    certExpBtn.disabled = false;
    if (!r.ok) {
      modal.open({ eyebrowText: 'Export Failed', titleText: 'Certificate Export Unavailable', content: r.message }, certExpBtn);
      return;
    }
    downloadTextFile(r.data.filename, r.data.csvContent);
  });

  const notifExpBtn = document.getElementById('btn-export-notifications');
  notifExpBtn?.addEventListener('click', () => triggerNotificationsCsvExport(modal, notifExpBtn));
}

function initAdminModulePage() {
  const pageId = document.body.dataset.adminPage || 'dashboard';
  const pageTitle = document.body.dataset.adminTitle || 'Faculty Administration';
  const { modal } = initAdminShell({ activeId: pageId, pageTitle });

  initSimpleForms(modal);

  if (pageId === 'programmes') initProgrammesModule(modal);
  if (pageId === 'registrations') initRegistrationsModule(modal);
  if (pageId === 'schedule') initScheduleModule(modal);
  if (pageId === 'attendance') initAttendanceModule(modal);
  if (pageId === 'results') initResultsModule(modal);
  if (pageId === 'gallery') initGalleryAdminModule(modal);
  if (pageId === 'announcements') initAnnouncementsAdminModule(modal);
  if (pageId === 'notifications') initNotificationsAdminModule(modal);
  if (pageId === 'settings') initSettingsAdminModule(modal);
  if (pageId === 'system-status') initSystemStatusAdminModule();
  if (pageId === 'email') initAdminEmailModule(modal);
  if (pageId === 'audit-logs') initAuditLogsModule();
  if (pageId === 'import-export') initImportExportCenter(modal);
  if (pageId === 'certificates') initCertificatesModule(modal);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initAdminModulePage, { once: true });
} else {
  initAdminModulePage();
}
