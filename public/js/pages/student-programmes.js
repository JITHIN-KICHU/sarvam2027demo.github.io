/**
 * SARVAM 2027 — Student Available Programmes & Registration Controller (Phases 04–11)
 * Connects published programmes, server-enforced individual & group registration,
 * and narrowly scoped PRN teammate verification (`lookup_student_for_group_prn`).
 */

import { resolveProgrammeArtwork, sanitizeSearchQuery } from '../data-service.js';
import {
  fetchStudentProgrammesData,
  lookupTeamMemberByPrn,
  submitProgrammeRegistration,
} from '../student-data.js';
import {
  applyStudentIdentity,
  initStudentShell,
  renderPortalEmptyState,
} from '../student-shell.js';
import { createEl } from '../ui.js';

async function initStudentProgrammesPage() {
  const { modal, detailModal } = initStudentShell({ showAssistant: true });
  let data = await fetchStudentProgrammesData();
  applyStudentIdentity(data.student);

  const chipsWrap = document.getElementById('student-category-chips');
  const typeSelect = document.getElementById('student-prog-type');
  const searchInput = document.getElementById('student-prog-search');
  const countBadge = document.getElementById('student-prog-count');
  const listContainer = document.getElementById('student-programmes-container');
  const policyBtn = document.getElementById('open-reg-dialog-preview');
  const bannerTitle = document.querySelector('.portal-session-title');
  const bannerText = document.querySelector('.portal-session-text');

  function syncSessionBanner() {
    if (!bannerTitle || !bannerText) return;
    if (data.student.authenticated) {
      bannerTitle.textContent = `Signed in as ${data.student.name} (${data.student.prn} • ${data.student.departmentCode})`;
      bannerText.textContent = data.programmes.length
        ? `${data.programmes.filter((p) => p.registrationAvailable).length} published competition(s) currently open for your registration.`
        : 'Official programmes published by faculty administrators will appear below when registration opens.';
    }
  }
  syncSessionBanner();

  const state = {
    category: 'all',
    type: 'all',
    query: '',
  };

  function openProgrammeDetailsModal(prog, triggerBtn) {
    const content = createEl('div');
    const list = createEl('div', { className: 'detail-list' });
    [
      ['Category', prog.categoryName || 'General'],
      [
        'Participation Mode',
        prog.participationType === 'group'
          ? `Group (${prog.minGroupSize}–${prog.maxGroupSize} members${prog.sameDepartmentGroupOnly ? ', same department only' : ''})`
          : 'Individual',
      ],
      ['Registration Status', prog.availabilityLabel || 'Closed'],
      ['Registration Deadline', prog.deadlineLabel || 'TBA'],
      ['Schedule (IST)', prog.scheduleLabel || 'Schedule TBA'],
      ['Venue', prog.venue || 'Venue TBA'],
      ['Eligibility', prog.eligibility || 'Official faculty rules apply'],
    ].forEach(([k, v]) => {
      const row = createEl('div', { className: 'detail-row' });
      row.append(createEl('span', { className: 'detail-key', text: k }), createEl('span', { className: 'detail-val', text: v }));
      list.appendChild(row);
    });
    content.append(list, createEl('p', { text: prog.rules || prog.description || 'Official competition rules apply.' }));
    detailModal.open({ eyebrow: prog.categoryName || 'Programme', title: prog.title, contentNode: content }, triggerBtn);
  }

  function openRegistrationDialog(prog, triggerBtn) {
    if (!data.student.authenticated) {
      modal.open(
        {
          phase: 'Authentication Required',
          title: 'Sign In to Register',
          message: 'Please sign in with an activated SARVAM student account to register for competitions.',
        },
        triggerBtn
      );
      return;
    }

    const wrap = createEl('div', { className: 'stack-col' });
    const meta = createEl('p', {
      text: `${prog.categoryName} • ${prog.scheduleLabel} • ${prog.venue} • Deadline: ${prog.deadlineLabel}`,
    });
    const feedback = createEl('p', { className: 'field-hint', attrs: { role: 'status', 'aria-live': 'polite' } });
    wrap.append(meta);

    const verifiedTeammates = [];
    let teamNameInput = null;

    if (prog.participationType === 'group') {
      const groupBox = createEl('div', { className: 'stack-col' });
      teamNameInput = createEl('input', {
        className: 'portal-search-input',
        attrs: {
          type: 'text',
          maxlength: '100',
          placeholder: 'Enter official team name (2–100 characters)...',
          'aria-label': 'Team name',
        },
      });

      const sizeHint = createEl('p', {
        className: 'field-hint',
        text: `Group size requirement: ${prog.minGroupSize}–${prog.maxGroupSize} members including you as leader (${prog.sameDepartmentGroupOnly ? `${data.student.departmentCode} department only` : 'inter-department allowed'}).`,
      });

      const lookupRow = createEl('div', { className: 'portal-search-row' });
      const prnInp = createEl('input', {
        className: 'portal-search-input',
        attrs: { type: 'text', placeholder: 'Enter teammate PRN...', 'aria-label': 'Teammate PRN' },
      });
      const addMemberBtn = createEl('button', {
        className: 'btn btn--outline btn--sm',
        text: 'Verify & Add PRN',
        attrs: { type: 'button' },
      });

      const memberListEl = createEl('div', { className: 'stack-col' });

      function renderTeamList() {
        const frag = document.createDocumentFragment();
        frag.appendChild(
          createEl('div', {
            className: 'field-hint',
            text: `1. ${data.student.name} (${data.student.prn} • ${data.student.departmentCode}) — Team Leader`,
          })
        );
        verifiedTeammates.forEach((m, idx) => {
          const row = createEl('div', { className: 'portal-search-row' });
          row.appendChild(
            createEl('span', {
              text: `${idx + 2}. ${m.fullName} (${m.prn} • ${m.departmentCode})`,
            })
          );
          const rmBtn = createEl('button', {
            className: 'btn btn--outline btn--sm',
            text: 'Remove',
            attrs: { type: 'button' },
          });
          rmBtn.addEventListener('click', () => {
            verifiedTeammates.splice(idx, 1);
            renderTeamList();
          });
          row.appendChild(rmBtn);
          frag.appendChild(row);
        });
        memberListEl.replaceChildren(frag);
      }
      renderTeamList();

      addMemberBtn.addEventListener('click', async () => {
        const rawPrn = prnInp.value.trim();
        if (!rawPrn) {
          prnInp.focus();
          return;
        }
        if (1 + verifiedTeammates.length >= prog.maxGroupSize) {
          feedback.textContent = `Maximum group size (${prog.maxGroupSize}) reached.`;
          return;
        }
        if (verifiedTeammates.some((m) => m.prn === rawPrn)) {
          feedback.textContent = `PRN ${rawPrn} is already in your team list.`;
          return;
        }
        addMemberBtn.disabled = true;
        feedback.textContent = 'Verifying teammate eligibility...';
        try {
          const res = await lookupTeamMemberByPrn(prog.id, rawPrn);
          if (!res.ok) {
            feedback.textContent = res.message;
            return;
          }
          if (!res.data?.eligible) {
            feedback.textContent = res.data?.reason || 'Student is not eligible for this group entry.';
            return;
          }
          verifiedTeammates.push({
            prn: res.data.prn,
            fullName: res.data.fullName,
            departmentCode: res.data.departmentCode,
          });
          prnInp.value = '';
          feedback.textContent = `Added ${res.data.fullName} (${res.data.departmentCode}).`;
          renderTeamList();
        } finally {
          addMemberBtn.disabled = false;
        }
      });

      lookupRow.append(prnInp, addMemberBtn);
      groupBox.append(teamNameInput, sizeHint, lookupRow, memberListEl);
      wrap.appendChild(groupBox);
    } else {
      wrap.appendChild(
        createEl('p', {
          className: 'field-hint',
          text: `Registering individually as ${data.student.name} (${data.student.prn} • ${data.student.departmentCode}).`,
        })
      );
    }

    const confirmBtn = createEl('button', {
      className: 'btn btn--primary btn--sm',
      text: prog.participationType === 'group' ? 'Confirm Group Registration' : 'Confirm Individual Registration',
      attrs: { type: 'button' },
    });

    confirmBtn.addEventListener('click', async () => {
      if (prog.participationType === 'group') {
        const tName = teamNameInput?.value.trim() || '';
        if (tName.length < 2) {
          feedback.textContent = 'Please enter a team name (minimum 2 characters).';
          teamNameInput?.focus();
          return;
        }
        const totalMembers = 1 + verifiedTeammates.length;
        if (totalMembers < prog.minGroupSize || totalMembers > prog.maxGroupSize) {
          feedback.textContent = `Team size is ${totalMembers}, but this programme requires ${prog.minGroupSize}–${prog.maxGroupSize} members.`;
          return;
        }
      }

      confirmBtn.disabled = true;
      feedback.textContent = 'Submitting registration to server...';

      const res = await submitProgrammeRegistration({
        programmeId: prog.id,
        teamName: prog.participationType === 'group' ? teamNameInput?.value.trim() : null,
        memberPrns: verifiedTeammates.map((m) => m.prn),
      });

      if (!res.ok) {
        confirmBtn.disabled = false;
        feedback.textContent = res.message;
        return;
      }

      data = await fetchStudentProgrammesData();
      syncSessionBanner();
      renderProgrammes();
      detailModal.close();

      modal.open(
        {
          phase: 'Registration Confirmed',
          title: `Registered for ${prog.title}`,
          message: `Your ${prog.participationType} entry has been recorded with status "${res.data?.registrationStatus || 'pending'}". Track approval and schedule updates in My Participation.`,
        },
        triggerBtn
      );
    });

    wrap.append(feedback, confirmBtn);
    detailModal.open(
      {
        eyebrow: prog.participationType === 'group' ? 'Group Registration' : 'Individual Registration',
        title: prog.title,
        contentNode: wrap,
      },
      triggerBtn
    );
  }

  function renderChips() {
    if (!chipsWrap) return;
    const allItems = [{ slug: 'all', name: 'All Categories' }, ...data.categories];
    const frag = document.createDocumentFragment();

    allItems.forEach((cat) => {
      const btn = createEl('button', {
        className: `filter-chip${state.category === cat.slug ? ' is-active' : ''}`,
        text: cat.name,
        attrs: { type: 'button', 'aria-pressed': state.category === cat.slug ? 'true' : 'false' },
      });
      btn.addEventListener('click', () => {
        state.category = cat.slug;
        renderChips();
        renderProgrammes();
      });
      frag.appendChild(btn);
    });
    chipsWrap.replaceChildren(frag);
  }

  function renderProgrammes() {
    if (!listContainer) return;

    const filtered = data.programmes.filter((prog) => {
      const matchesCat = state.category === 'all' || prog.category === state.category;
      const matchesType = state.type === 'all' || prog.participationType === state.type;
      const matchesQuery =
        !state.query ||
        `${prog.title || ''} ${prog.venue || ''} ${prog.categoryName || ''}`
          .toLowerCase()
          .includes(state.query);
      return matchesCat && matchesType && matchesQuery;
    });

    if (countBadge) {
      countBadge.textContent = `${filtered.length} ${filtered.length === 1 ? 'programme' : 'programmes'}`;
    }

    if (filtered.length === 0) {
      renderPortalEmptyState(listContainer, {
        title: 'No programmes available for registration yet',
        copy: 'Official SARVAM 2027 individual and group programmes with rules, eligibility criteria, schedules, venues, and registration deadlines will appear here once published by faculty administrators.',
        action: { label: 'View Public Events Overview', href: '../events.html' },
      });
      return;
    }

    const grid = createEl('div', { className: 'portal-cards-grid' });
    filtered.forEach((prog) => {
      const card = createEl('article', { className: 'portal-card' });
      const artSrc = resolveProgrammeArtwork(prog.thumbnailUrl, prog.category, data.categories);
      const modeLabel =
        prog.participationType === 'group'
          ? `Group (${prog.minGroupSize}–${prog.maxGroupSize})`
          : 'Individual';

      card.append(
        createEl('img', { attrs: { src: artSrc, alt: '', loading: 'lazy' } }),
        createEl('div', {
          className: 'portal-chips',
          children: [
            createEl('span', { className: 'status-pill status-pill--completed', text: prog.categoryName || 'General' }),
            createEl('span', { className: 'status-pill status-pill--registered', text: modeLabel }),
          ],
        }),
        createEl('h3', { text: prog.title }),
        createEl('p', { text: `${prog.scheduleLabel} • ${prog.venue}` }),
        createEl('p', { className: 'field-hint', text: `Deadline: ${prog.deadlineLabel}` })
      );

      const actionRow = createEl('div', { className: 'portal-chips' });
      const detailsBtn = createEl('button', {
        className: 'btn btn--outline btn--sm',
        text: 'Rules & Info',
        attrs: { type: 'button' },
      });
      detailsBtn.addEventListener('click', () => openProgrammeDetailsModal(prog, detailsBtn));
      actionRow.appendChild(detailsBtn);

      if (prog.existingRegistrationStatus) {
        actionRow.appendChild(
          createEl('a', {
            className: 'btn btn--soft btn--sm',
            text: `Registered (${prog.existingRegistrationStatus})`,
            attrs: { href: 'participation.html' },
          })
        );
      } else {
        const regBtn = createEl('button', {
          className: `btn ${prog.registrationAvailable ? 'btn--primary' : 'btn--outline'} btn--sm`,
          text: prog.registrationAvailable ? 'Register' : prog.availabilityLabel || 'Closed',
          attrs: { type: 'button' },
        });
        regBtn.disabled = !prog.registrationAvailable;
        regBtn.addEventListener('click', () => openRegistrationDialog(prog, regBtn));
        actionRow.appendChild(regBtn);
      }

      card.appendChild(actionRow);
      grid.appendChild(card);
    });
    listContainer.replaceChildren(grid);
  }

  if (typeSelect) {
    typeSelect.addEventListener('change', () => {
      state.type = typeSelect.value;
      renderProgrammes();
    });
  }

  if (searchInput) {
    searchInput.addEventListener('input', () => {
      state.query = sanitizeSearchQuery(searchInput.value);
      renderProgrammes();
    });
  }

  if (policyBtn) {
    policyBtn.addEventListener('click', () => {
      const content = createEl('div');
      content.append(
        createEl('p', {
          text: 'Registrations require an active, verified SARVAM student session. Individual and group capacity limits, registration deadlines, duplicate participation checks, and cancellation eligibility are enforced transactionally on the backend.',
        })
      );
      detailModal.open(
        {
          eyebrow: 'SARVAM 2027 Registration Policy',
          title: 'Registration & Cancellation Rules',
          contentNode: content,
        },
        policyBtn
      );
    });
  }

  renderChips();
  renderProgrammes();

  // Auto-focus requested programme when linked from public events.html (`?programme=slug`)
  const requestedSlug = new URLSearchParams(window.location.search).get('programme');
  if (requestedSlug) {
    const targetProg = data.programmes.find((p) => p.slug === requestedSlug);
    if (targetProg) {
      if (targetProg.registrationAvailable) openRegistrationDialog(targetProg, null);
      else openProgrammeDetailsModal(targetProg, null);
    }
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initStudentProgrammesPage, { once: true });
} else {
  initStudentProgrammesPage();
}
