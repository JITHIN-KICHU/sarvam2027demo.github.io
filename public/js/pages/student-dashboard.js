/**
 * SARVAM 2027 — Student Dashboard Page Controller (Phases 04–11)
 * Renders authenticated student counters, participation overview, upcoming personal
 * schedule items, and recent notifications from RLS-protected PostgreSQL tables.
 */

import { sanitizeCount } from '../data-service.js';
import { fetchStudentDashboardData } from '../student-data.js';
import {
  applyStudentIdentity,
  applyUnreadBadge,
  initStudentShell,
  renderPortalEmptyState,
} from '../student-shell.js';
import { createEl } from '../ui.js';

function renderSimpleCards(container, items, buildRowFn) {
  if (!container) return;
  const wrap = createEl('div', { className: 'stack-col' });
  items.forEach((item) => wrap.appendChild(buildRowFn(item)));
  container.replaceChildren(wrap);
}

async function initDashboardPage() {
  initStudentShell({ showAssistant: true });

  const data = await fetchStudentDashboardData();
  applyStudentIdentity(data.student);
  applyUnreadBadge(data.counters.unreadNotifications);

  const welcomeEl = document.getElementById('dashboard-welcome-heading');
  if (welcomeEl) {
    welcomeEl.textContent =
      data.student.authenticated && data.student.name
        ? `Welcome Back, ${data.student.name}`
        : 'Welcome Back';
  }

  const regEl = document.getElementById('dash-registered-count');
  const compEl = document.getElementById('dash-completed-count');
  const ptsEl = document.getElementById('dash-points-count');
  const certEl = document.getElementById('dash-certificates-count');

  if (regEl) regEl.textContent = String(sanitizeCount(data.counters.registeredProgrammes));
  if (compEl) compEl.textContent = String(sanitizeCount(data.counters.completedProgrammes));
  if (ptsEl) ptsEl.textContent = String(sanitizeCount(data.counters.personalPoints));
  if (certEl) certEl.textContent = String(sanitizeCount(data.counters.availableCertificates));

  const partListEl = document.getElementById('dash-participation-list');
  if (data.participationOverview.length === 0) {
    renderPortalEmptyState(partListEl, {
      title: 'No programme registrations yet',
      copy: 'Your registered individual and group programmes will appear here once you sign in and register during the active festival registration window.',
      action: { label: 'Explore Programmes', href: 'programmes.html' },
    });
  } else {
    renderSimpleCards(partListEl, data.participationOverview, (r) =>
      createEl('div', {
        className: 'portal-card',
        children: [
          createEl('strong', { text: r.programmeName }),
          createEl('p', { className: 'field-hint', text: `${r.type} • Status: ${r.status} • ${r.submittedLabel}` }),
        ],
      })
    );
  }

  const resultsListEl = document.getElementById('dash-results-list');
  if (data.recentResults.length === 0) {
    renderPortalEmptyState(resultsListEl, {
      title: 'No published results yet',
      copy: 'Verified personal achievements and official points awarded will appear here after faculty publish results.',
      action: { label: 'Open My Scores', href: 'scores.html' },
    });
  } else {
    renderSimpleCards(resultsListEl, data.recentResults, (res) =>
      createEl('div', {
        className: 'portal-card',
        children: [
          createEl('strong', { text: `${res.programmeName} — ${res.positionLabel}` }),
          createEl('p', {
            className: 'field-hint',
            text: `${res.participationType} • ${res.personalPoints} personal pts (${res.departmentCode}: +${res.departmentPoints} dept) • ${res.publishedAtLabel || 'Published'}`,
          }),
        ],
      })
    );
  }

  const schedListEl = document.getElementById('dash-schedule-list');
  if (data.upcomingSchedule.length === 0) {
    renderPortalEmptyState(schedListEl, {
      title: 'No upcoming scheduled items',
      copy: 'Date, time, and venue details for your registered programmes will be shown here once schedules are published.',
      action: { label: 'View My Schedule', href: 'schedule.html' },
    });
  } else {
    renderSimpleCards(schedListEl, data.upcomingSchedule, (s) =>
      createEl('div', {
        className: 'portal-card',
        children: [
          createEl('strong', { text: s.programmeName }),
          createEl('p', { className: 'field-hint', text: `${s.dateLabel} • ${s.timeLabel} • ${s.venue}` }),
        ],
      })
    );
  }

  const notifListEl = document.getElementById('dash-notifications-list');
  if (data.recentNotifications.length === 0) {
    renderPortalEmptyState(notifListEl, {
      title: 'No student notifications yet',
      copy: 'Registration updates, schedule changes, published results, and certificate alerts will appear here.',
      action: { label: 'Notification Centre', href: 'notifications.html' },
    });
  } else {
    renderSimpleCards(notifListEl, data.recentNotifications, (n) =>
      createEl('div', {
        className: 'portal-card',
        children: [
          createEl('strong', { text: n.title }),
          createEl('p', { className: 'field-hint', text: `${n.message} (${n.createdLabel})` }),
        ],
      })
    );
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initDashboardPage, { once: true });
} else {
  initDashboardPage();
}
