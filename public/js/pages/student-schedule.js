/**
 * SARVAM 2027 — Student My Schedule Controller (Phases 04–11)
 * Displays the authenticated student's registered competitions grouped by IST date,
 * official timings, venues, rescheduling/cancellation notices, and personal overlap warnings.
 */

import { fetchStudentScheduleData } from '../student-data.js';
import {
  applyStudentIdentity,
  initStudentShell,
  renderPortalEmptyState,
} from '../student-shell.js';
import { createEl } from '../ui.js';

async function initStudentSchedulePage() {
  initStudentShell({ showAssistant: true });
  const data = await fetchStudentScheduleData();
  applyStudentIdentity(data.student);

  const container = document.getElementById('student-schedule-container');
  if (!container) return;

  if (data.scheduleGroups.length === 0) {
    renderPortalEmptyState(container, {
      title: 'No personal schedule published yet',
      copy: 'Once you sign in and register for programmes, your date-wise schedule with official timings, venues, and any rescheduled alerts will appear here.',
      action: { label: 'Browse Available Programmes', href: 'programmes.html' },
    });
    return;
  }

  const wrapper = createEl('div', { className: 'stack-col' });
  data.scheduleGroups.forEach((group) => {
    const groupCard = createEl('div', { className: 'portal-card' });
    const head = createEl('div', { className: 'portal-card-head' });
    head.append(
      createEl('h3', { className: 'portal-card-title', text: group.dateLabel }),
      createEl('span', {
        className: 'status-pill status-pill--completed',
        text: `${group.items.length} ${group.items.length === 1 ? 'event' : 'events'}`,
      })
    );
    groupCard.appendChild(head);

    const list = createEl('div', { className: 'stack-col' });
    group.items.forEach((slot) => {
      const row = createEl('article', { className: 'portal-card' });
      const pillClass =
        slot.scheduleStatus === 'rescheduled'
          ? 'status-pill--rescheduled'
          : slot.scheduleStatus === 'cancelled'
            ? 'status-pill--cancelled'
            : slot.scheduleStatus === 'completed'
              ? 'status-pill--completed'
              : 'status-pill--registered';

      const top = createEl('div', { className: 'portal-card-head' });
      top.append(
        createEl('strong', { text: slot.programmeName }),
        createEl('span', {
          className: `status-pill ${pillClass}`,
          text: slot.scheduleStatus.charAt(0).toUpperCase() + slot.scheduleStatus.slice(1),
        })
      );
      row.append(
        top,
        createEl('p', { text: `${slot.timeLabel} • ${slot.venue}` }),
        createEl('p', {
          className: 'field-hint',
          text: `${slot.categoryName} • ${slot.participationType} • Registration: ${slot.registrationStatus}`,
        })
      );

      if (slot.rescheduleReason || slot.scheduleStatus === 'rescheduled' || slot.scheduleStatus === 'cancelled') {
        row.appendChild(
          createEl('p', {
            className: 'field-hint',
            text:
              slot.rescheduleReason ||
              (slot.scheduleStatus === 'cancelled'
                ? 'Notice: This scheduled competition slot has been cancelled by faculty.'
                : `Rescheduled${slot.previousVenue ? ` from ${slot.previousVenue}` : ''}.`),
          })
        );
      }

      if (Array.isArray(slot.conflictsWith) && slot.conflictsWith.length > 0) {
        row.appendChild(
          createEl('p', {
            className: 'field-hint',
            text: `Schedule Overlap Alert: Timings overlap with ${slot.conflictsWith.join(', ')}. Contact your department coordinator if reporting times conflict.`,
          })
        );
      }

      list.appendChild(row);
    });

    groupCard.appendChild(list);
    wrapper.appendChild(groupCard);
  });

  container.replaceChildren(wrapper);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initStudentSchedulePage, { once: true });
} else {
  initStudentSchedulePage();
}
