/**
 * SARVAM 2027 — Student My Participation Controller (Phases 04–11)
 * Displays the authenticated student's individual and group registrations,
 * approval status, IST schedule/venue, group member consent actions,
 * and confirmed registration cancellation with capacity restoration.
 */

import {
  cancelOwnRegistration,
  fetchStudentParticipationData,
  respondToGroupInvitation,
} from '../student-data.js';
import {
  applyStudentIdentity,
  initStudentShell,
  renderPortalEmptyState,
} from '../student-shell.js';
import { createEl } from '../ui.js';

async function initParticipationPage() {
  const { modal } = initStudentShell({ showAssistant: true });
  let data = await fetchStudentParticipationData();
  applyStudentIdentity(data.student);

  const chipsWrap = document.getElementById('participation-status-chips');
  const countEl = document.getElementById('participation-count');
  const container = document.getElementById('participation-records-container');

  let activeStatus = 'all';

  function findStatusMeta(statusKey) {
    return (
      data.statuses.find((s) => s.key === statusKey) || {
        key: statusKey,
        label: statusKey,
        pillClass: 'status-pill--registered',
      }
    );
  }

  async function refreshRecords() {
    data = await fetchStudentParticipationData();
    renderStatusChips();
    renderRecords();
  }

  function renderStatusChips() {
    if (!chipsWrap) return;
    const filters = [{ key: 'all', label: 'All Events' }, ...data.statuses];
    const frag = document.createDocumentFragment();

    filters.forEach((item) => {
      const count =
        item.key === 'all'
          ? data.records.length
          : data.records.filter((r) => r.status === item.key).length;
      const btn = createEl('button', {
        className: `filter-chip${activeStatus === item.key ? ' is-active' : ''}`,
        text: `${item.label} (${count})`,
        attrs: { type: 'button', 'aria-pressed': activeStatus === item.key ? 'true' : 'false' },
      });
      btn.addEventListener('click', () => {
        activeStatus = item.key;
        renderStatusChips();
        renderRecords();
      });
      frag.appendChild(btn);
    });
    chipsWrap.replaceChildren(frag);
  }

  function confirmCancellation(record, triggerBtn) {
    const confirmed = window.confirm(
      `Cancel your registration for "${record.programmeName}"? This releases your slot and cannot be undone once the deadline passes.`
    );
    if (!confirmed) return;

    triggerBtn.disabled = true;
    cancelOwnRegistration(record.id, 'Cancelled by student from My Participation')
      .then(async (res) => {
        if (!res.ok) {
          triggerBtn.disabled = false;
          modal.open({
            phase: 'Cancellation Blocked',
            title: 'Unable to Cancel Registration',
            message: res.message,
          });
          return;
        }
        await refreshRecords();
        modal.open({
          phase: 'Registration Cancelled',
          title: `${record.programmeName} Cancelled`,
          message: 'Your registration was cancelled and programme capacity has been restored.',
        });
      })
      .catch(() => {
        triggerBtn.disabled = false;
      });
  }

  function renderRecords() {
    if (!container) return;
    const filtered =
      activeStatus === 'all'
        ? data.records
        : data.records.filter((r) => r.status === activeStatus);

    if (countEl) {
      countEl.textContent = `${filtered.length} ${filtered.length === 1 ? 'record' : 'records'}`;
    }

    if (filtered.length === 0) {
      renderPortalEmptyState(container, {
        title: 'No participation records found',
        copy: 'Your registered programmes, individual/group details, timings, venues, approval status, and eligible cancellation options will appear here after signing in and registering.',
        action: { label: 'Browse Available Programmes', href: 'programmes.html' },
      });
      return;
    }

    const list = createEl('div', { className: 'stack-col' });
    filtered.forEach((rec) => {
      const card = createEl('article', { className: 'portal-card' });
      const head = createEl('div', { className: 'portal-card-head' });
      const meta = findStatusMeta(rec.status);

      head.append(
        createEl('div', {
          children: [
            createEl('h3', { className: 'portal-card-title', text: rec.programmeName }),
            createEl('p', {
              className: 'field-hint',
              text: `${rec.categoryName} • ${rec.participationType === 'group' ? `Group: ${rec.teamName || 'Team'}` : 'Individual'}`,
            }),
          ],
        }),
        createEl('span', { className: `status-pill ${meta.pillClass}`, text: meta.label })
      );

      card.append(
        head,
        createEl('p', { text: `${rec.scheduleLabel} • ${rec.venue}` }),
        createEl('p', {
          className: 'field-hint',
          text: `Submitted: ${rec.submittedLabel}${rec.approvedLabel ? ` • Approved: ${rec.approvedLabel}` : ''} • Cancellation deadline: ${rec.deadlineLabel}`,
        })
      );

      if (rec.participationType === 'group' && rec.members.length > 0) {
        card.appendChild(
          createEl('p', {
            className: 'field-hint',
            text: `Team Members: ${rec.members.map((m) => `${m.name} (${m.departmentCode}${m.consentStatus === 'pending_member' ? ', awaiting confirm' : ''})`).join(', ')}`,
          })
        );
      }

      if (rec.reviewNotes) {
        card.appendChild(createEl('p', { className: 'field-hint', text: `Faculty Note: ${rec.reviewNotes}` }));
      }

      const actions = createEl('div', { className: 'portal-chips' });
      if (rec.canCancel) {
        const cancelBtn = createEl('button', {
          className: 'btn btn--outline btn--sm',
          text: 'Cancel Registration',
          attrs: { type: 'button' },
        });
        cancelBtn.addEventListener('click', () => confirmCancellation(rec, cancelBtn));
        actions.appendChild(cancelBtn);
      }

      if (rec.canRespondInvite) {
        if (rec.ownConsentStatus === 'pending_member') {
          const confirmBtn = createEl('button', {
            className: 'btn btn--primary btn--sm',
            text: 'Confirm Team Membership',
            attrs: { type: 'button' },
          });
          confirmBtn.addEventListener('click', async () => {
            confirmBtn.disabled = true;
            const res = await respondToGroupInvitation(rec.id, 'confirm');
            if (!res.ok) {
              confirmBtn.disabled = false;
              modal.open({ phase: 'Team Confirmation', title: 'Unable to Confirm', message: res.message });
              return;
            }
            await refreshRecords();
          });
          actions.appendChild(confirmBtn);
        }

        const leaveBtn = createEl('button', {
          className: 'btn btn--outline btn--sm',
          text: 'Decline / Leave Team',
          attrs: { type: 'button' },
        });
        leaveBtn.addEventListener('click', async () => {
          if (!window.confirm(`Leave group "${rec.teamName || rec.programmeName}"?`)) return;
          leaveBtn.disabled = true;
          const res = await respondToGroupInvitation(rec.id, 'decline');
          if (!res.ok) {
            leaveBtn.disabled = false;
            modal.open({ phase: 'Team Update', title: 'Unable to Leave Group', message: res.message });
            return;
          }
          await refreshRecords();
        });
        actions.appendChild(leaveBtn);
      }

      if (actions.childNodes.length > 0) {
        card.appendChild(actions);
      }

      list.appendChild(card);
    });

    container.replaceChildren(list);
  }

  renderStatusChips();
  renderRecords();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initParticipationPage, { once: true });
} else {
  initParticipationPage();
}
