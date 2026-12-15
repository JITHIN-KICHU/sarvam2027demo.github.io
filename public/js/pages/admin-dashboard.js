/**
 * SARVAM 2027 — Faculty Admin Dashboard Overview Controller (Phases 10–12)
 * Counters come from MFA-protected Edge Functions (`admin-students`, `admin-festival`, `admin-results`).
 * Certificates remain at zero until Phase 13 PDF generation.
 * Imported students are NOT counted as festival participants.
 */

import { callAdminCertificates, callAdminFestival, callAdminResults, callAdminStudents } from '../admin-api.js';
import { getInitialAdminDashboardState } from '../admin-data.js';
import { initAdminShell } from '../admin-shell.js';
import { createEl } from '../ui.js';

function formatIstShort(iso) {
  if (!iso) return 'TBA';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return 'TBA';
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(dt);
}

function renderAdminStandingsTable(tbody, rows) {
  if (!tbody) return;
  const countsByRank = new Map();
  rows.forEach((d) => {
    if (d.official_rank != null) {
      countsByRank.set(d.official_rank, (countsByRank.get(d.official_rank) || 0) + 1);
    }
  });

  const frag = document.createDocumentFragment();
  rows.forEach((dept) => {
    const tr = createEl('tr');
    const td = createEl('td');
    const hasRank = dept.official_rank != null && Number(dept.points || 0) > 0;
    const isTied = hasRank && (countsByRank.get(dept.official_rank) || 0) > 1;
    const badgeText = hasRank
      ? isTied
        ? `Tied #${dept.official_rank}`
        : `Rank #${dept.official_rank}`
      : 'Awaiting Results';
    const badgeClass = hasRank ? (isTied ? 'admin-pill admin-pill--warn' : 'admin-pill admin-pill--ok') : 'admin-pill admin-pill--neutral';
    td.appendChild(createEl('span', { className: badgeClass, text: badgeText }));
    tr.append(
      createEl('td', { text: dept.code }),
      createEl('td', { text: dept.name }),
      createEl('td', { text: String(Number(dept.points || 0)) }),
      td
    );
    frag.appendChild(tr);
  });
  tbody.replaceChildren(frag);
}

async function initAdminDashboard() {
  initAdminShell({ activeId: 'dashboard', pageTitle: 'Dashboard Overview' });

  const state = getInitialAdminDashboardState();
  const tbody = document.getElementById('admin-dept-standings-body');
  renderAdminStandingsTable(
    tbody,
    state.departments.map((d) => ({ code: d.code, name: d.name, points: d.points, official_rank: null }))
  );

  const setKpi = (id, value, note) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = String(value);
    const noteEl = el.parentElement?.querySelector('.admin-kpi-note');
    if (noteEl && note) noteEl.textContent = note;
  };

  const [res, festRes, resultsRes, certRes] = await Promise.all([
    callAdminStudents('dashboard-stats'),
    callAdminFestival('phase11-stats'),
    callAdminResults('results-overview'),
    callAdminCertificates('certificates-overview'),
  ]);

  if (!res.ok) {
    setKpi('kpi-total-students', '—', `Unavailable: ${res.code}`);
    setKpi('kpi-active-students', '—', 'Unavailable');
  } else {
    const s = res.data.stats || {};
    const dc = s.departmentCounts || {};
    setKpi('kpi-total-students', s.totalStudents ?? 0, `CHE ${dc.CHE ?? 0} • EE ${dc.EE ?? 0} • ME ${dc.ME ?? 0}`);
    setKpi('kpi-active-students', s.activeAccounts ?? 0, `${s.activatedAccounts ?? 0} activated • ${s.pendingActivationAccounts ?? 0} pending • ${s.inactiveAccounts ?? 0} inactive`);
    setKpi('kpi-unique-participants', s.uniqueApprovedParticipants ?? 0, 'Distinct students with approved registrations');

    const logs = res.data.recentAuditLogs || [];
    const section = document.getElementById('recent-activity-title')?.closest('section');
    const emptyBox = section?.querySelector('.admin-empty');
    if (emptyBox && logs.length > 0) {
      const list = createEl('div');
      logs.forEach((l) => {
        list.appendChild(createEl('p', {
          className: 'field-hint',
          text: `${formatIstShort(l.created_at)} • ${l.administrator_profiles?.full_name || 'Admin'} • ${l.action_type.replace(/_/g, ' ')} • ${l.operation_outcome}`,
        }));
      });
      emptyBox.replaceWith(list);
    }

    const jobs = res.data.recentImportJobs || [];
    const alertsSection = document.getElementById('system-alerts-title')?.closest('section');
    const alertBox = alertsSection?.querySelector('.admin-empty');
    if (alertBox) {
      const list = createEl('div');
      list.appendChild(createEl('p', { className: 'field-hint', text: 'Backend connected: authenticated administrator session with MFA (AAL2).' }));
      if (festRes.ok && festRes.data?.stats?.attendance) {
        const att = festRes.data.stats.attendance;
        list.appendChild(createEl('p', {
          className: 'field-hint',
          text: `Attendance Summary: ${att.presentCount ?? 0} present • ${att.absentCount ?? 0} absent (${att.markedTotal ?? 0}/${att.eligibleParticipants ?? 0} eligible entries marked).`,
        }));
      }
      if (resultsRes.ok && resultsRes.data?.analytics) {
        const ra = resultsRes.data.analytics;
        list.appendChild(createEl('p', {
          className: 'field-hint',
          text: `Results Status: ${ra.publishedResultsCount ?? 0} published • ${ra.draftResultsCount ?? 0} in draft/review • Publication mode: ${ra.resultPublicationMode === 'paused' ? 'Paused' : 'Review & Confirm'}.`,
        }));
        (ra.recentCorrections || []).slice(0, 2).forEach((c) => {
          list.appendChild(createEl('p', {
            className: 'field-hint',
            text: `Score Audit (${formatIstShort(c.created_at)}): ${c.action_type.replace(/_/g, ' ')} by ${c.admin_name || 'Admin'} — ${c.correction_reason || 'Recorded'}`,
          }));
        });
      }
      jobs.forEach((j) => list.appendChild(createEl('p', { className: 'field-hint', text: `Import ${j.source_filename}: ${j.job_status.replace(/_/g, ' ')} (${j.provisioned_rows}/${j.total_rows} provisioned)` })));
      alertBox.replaceWith(list);
    }
  }

  if (festRes.ok && festRes.data?.stats) {
    const fs = festRes.data.stats;
    setKpi(
      'kpi-total-programmes',
      fs.totalProgrammes ?? 0,
      `${fs.publishedProgrammes ?? 0} published • ${fs.openRegistrations ?? 0} open reg • ${fs.draftProgrammes ?? 0} draft`
    );
    setKpi('kpi-unique-participants', fs.uniqueApprovedParticipants ?? 0, 'Distinct approved students (CHE, EE, ME)');
    setKpi('kpi-total-registrations', fs.totalRegistrations ?? 0, `${fs.approvedRegistrations ?? 0} approved • ${fs.rejectedRegistrations ?? 0} rejected • ${fs.cancelledRegistrations ?? 0} cancelled`);
    setKpi('kpi-pending-registrations', fs.pendingApprovals ?? 0, 'Awaiting faculty approval');

    const upcoming = festRes.data.upcomingSchedules || [];
    const upSec = document.getElementById('upcoming-prog-title')?.closest('section');
    const upEmpty = upSec?.querySelector('.admin-empty');
    if (upEmpty && upcoming.length > 0) {
      const list = createEl('div');
      upcoming.forEach((slot) => {
        list.appendChild(createEl('p', {
          className: 'field-hint',
          text: `${formatIstShort(slot.starts_at)} • ${slot.programmes?.name || 'Programme'} • ${slot.venue} (${slot.is_published ? 'Published' : 'Draft'})`,
        }));
      });
      upEmpty.replaceWith(list);
    }
  } else {
    setKpi('kpi-total-programmes', '—', `Unavailable: ${festRes.code}`);
    setKpi('kpi-total-registrations', '—', 'Unavailable');
    setKpi('kpi-pending-registrations', '—', 'Unavailable');
  }

  if (resultsRes.ok && resultsRes.data?.analytics) {
    const ra = resultsRes.data.analytics;
    setKpi(
      'kpi-published-results',
      ra.publishedResultsCount ?? 0,
      `${ra.completedCompetitionsCount ?? 0} completed • ${ra.draftResultsCount ?? 0} drafts • ${ra.pendingResultPublicationCount ?? 0} pending pub`
    );
    if (Array.isArray(ra.standings) && ra.standings.length > 0) {
      renderAdminStandingsTable(tbody, ra.standings);
    }
  } else {
    setKpi('kpi-published-results', '—', `Unavailable: ${resultsRes.code}`);
  }

  if (certRes.ok && Array.isArray(certRes.data?.certificates)) {
    const certs = certRes.data.certificates;
    const publishedCount = certs.filter((c) => !c.is_revoked && c.publication_status === 'published').length;
    const reviewCount = certs.filter((c) => c.requires_result_review).length;
    setKpi(
      'kpi-certificates-issued',
      publishedCount,
      reviewCount > 0 ? `${certs.length} total • ${reviewCount} flagged for result review` : `${certs.length} total generated`
    );
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initAdminDashboard, { once: true });
} else {
  initAdminDashboard();
}
