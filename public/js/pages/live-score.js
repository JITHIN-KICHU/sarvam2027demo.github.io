/**
 * SARVAM 2027 — Live Score Page Controller (Phase 12)
 * Displays authoritative tie-aware standings for CHE, EE, and ME with Supabase Realtime
 * synchronization, disconnect score preservation, category breakdown, recent updates,
 * and event-wise score ledger.
 */

import { fetchLiveScorePageData, sanitizeCount } from '../data-service.js';
import { formatRealtimeStatusLabel, subscribeAuthoritativeScores } from '../realtime-scores.js';
import { renderDepartmentPodium } from '../scoreboard.js';
import { initPublicShell } from '../shared-nav.js';
import { createEl } from '../ui.js';

let lastLiveScoreData = null;
let currentRealtimeStatus = 'idle';

function renderBreakdownTable(headEl, bodyEl, categories, rows) {
  if (!headEl || !bodyEl) return;

  const headRow = createEl('tr');
  headRow.appendChild(createEl('th', { text: 'Department / Category', attrs: { scope: 'col' } }));
  categories.forEach((cat) => {
    headRow.appendChild(createEl('th', { className: 'num-cell', text: cat.name, attrs: { scope: 'col' } }));
  });
  headRow.appendChild(createEl('th', { className: 'num-cell', text: 'Total', attrs: { scope: 'col' } }));
  headEl.replaceChildren(headRow);

  const fragment = document.createDocumentFragment();
  rows.forEach((dept) => {
    const tr = createEl('tr');
    tr.appendChild(createEl('td', { text: `${dept.name} (${dept.code})` }));
    categories.forEach((cat) => {
      const pts = sanitizeCount(dept.categoryPoints[cat.slug]);
      tr.appendChild(createEl('td', { className: 'num-cell', text: String(pts) }));
    });
    const totalTd = createEl('td', { className: 'num-cell' });
    totalTd.appendChild(createEl('span', { className: 'total-pill', text: String(sanitizeCount(dept.total)) }));
    tr.appendChild(totalTd);
    fragment.appendChild(tr);
  });

  bodyEl.replaceChildren(fragment);
}

function renderRecentUpdates(container, updates) {
  if (!container) return;

  if (!Array.isArray(updates) || updates.length === 0) {
    const empty = createEl('div', { className: 'state-box state-box--left' });
    empty.append(
      createEl('h3', { className: 'state-title', text: 'No score updates yet' }),
      createEl('p', {
        className: 'state-copy',
        text: 'Published score additions for CHE, EE, and ME will appear here automatically once faculty publishes official event results.',
      })
    );
    container.replaceChildren(empty);
    return;
  }

  const list = createEl('div', { className: 'schedule-list' });
  updates.forEach((u) => {
    const row = createEl('div', { className: 'schedule-row' });
    const left = createEl('div');
    left.append(
      createEl('strong', { text: u.eventName }),
      createEl('p', { className: 'programme-meta', text: u.departmentName })
    );
    const right = createEl('div');
    right.append(
      createEl('span', { className: 'status-tag', text: `+${sanitizeCount(u.points)} pts` }),
      createEl('p', { className: 'programme-meta', text: u.publishedAt || '' })
    );
    row.append(left, right);
    list.appendChild(row);
  });
  container.replaceChildren(list);
}

function renderEventScores(container, countEl, eventScores) {
  if (!container) return;
  const count = Array.isArray(eventScores) ? eventScores.length : 0;
  if (countEl) {
    countEl.textContent = `${count} published ${count === 1 ? 'event' : 'events'}`;
  }

  if (count === 0) {
    const empty = createEl('div', { className: 'state-box' });
    const icon = createEl('span', { className: 'state-icon', attrs: { 'aria-hidden': 'true' } });
    icon.appendChild(createEl('img', { attrs: { src: 'assets/icons/scores.svg', alt: '', width: '24', height: '24' } }));
    empty.append(
      icon,
      createEl('h3', { className: 'state-title', text: 'Awaiting official event scores' }),
      createEl('p', {
        className: 'state-copy',
        text: 'Event-wise point distributions across Computer Hardware Engineering (CHE), Electrical Engineering (EE), and Mechanical Engineering (ME) will be listed here once results are published.',
      })
    );
    container.replaceChildren(empty);
    return;
  }

  const wrap = createEl('div', { className: 'data-table-wrap' });
  const table = createEl('table', { className: 'data-table' });
  const thead = createEl('thead');
  const hrow = createEl('tr');
  ['Event', 'Category', 'CHE', 'EE', 'ME'].forEach((label, idx) => {
    hrow.appendChild(
      createEl('th', {
        className: idx >= 2 ? 'num-cell' : '',
        text: label,
        attrs: { scope: 'col' },
      })
    );
  });
  thead.appendChild(hrow);

  const tbody = createEl('tbody');
  eventScores.forEach((ev) => {
    const tr = createEl('tr');
    tr.append(
      createEl('td', { text: ev.eventName }),
      createEl('td', { text: ev.categoryName }),
      createEl('td', { className: 'num-cell', text: String(sanitizeCount(ev.CHE)) }),
      createEl('td', { className: 'num-cell', text: String(sanitizeCount(ev.EE)) }),
      createEl('td', { className: 'num-cell', text: String(sanitizeCount(ev.ME)) })
    );
    tbody.appendChild(tr);
  });

  table.append(thead, tbody);
  wrap.appendChild(table);
  container.replaceChildren(wrap);
}

function applyLiveScoreSnapshot(data, isManualRefresh = false) {
  if (!data) return;
  lastLiveScoreData = data;

  const statusBadge = document.getElementById('ls-status-badge');
  const lastUpdated = document.getElementById('ls-last-updated');
  const podiumEl = document.getElementById('ls-podium-grid');
  const headEl = document.getElementById('ls-breakdown-head');
  const bodyEl = document.getElementById('ls-breakdown-body');
  const updatesEl = document.getElementById('ls-recent-updates');
  const eventScoresEl = document.getElementById('ls-event-scores-container');
  const eventCountEl = document.getElementById('ls-event-scores-count');

  const datesEl = document.getElementById('ls-dates-label');
  const venueEl = document.getElementById('ls-venue-label');
  const evTotalEl = document.getElementById('ls-events-count');
  const partEl = document.getElementById('ls-participants-count');

  if (datesEl) datesEl.textContent = data.festival.datesLabel;
  if (venueEl) venueEl.textContent = data.festival.venue;
  if (evTotalEl) evTotalEl.textContent = String(sanitizeCount(data.stats.publishedEvents));
  if (partEl) partEl.textContent = String(sanitizeCount(data.stats.approvedParticipants));

  renderDepartmentPodium(podiumEl, data.scoreboard);
  renderBreakdownTable(headEl, bodyEl, data.categories, data.categoryBreakdown);
  renderRecentUpdates(updatesEl, data.recentUpdates);
  renderEventScores(eventScoresEl, eventCountEl, data.eventScores);

  updateRealtimeStatusText(statusBadge, lastUpdated, data, isManualRefresh);
}

function updateRealtimeStatusText(statusBadge, lastUpdated, data, isManualRefresh = false) {
  const hasPub = Boolean(data?.scoreboard?.hasPublishedResults);
  if (statusBadge) {
    statusBadge.textContent = formatRealtimeStatusLabel(currentRealtimeStatus, hasPub);
  }

  if (lastUpdated) {
    if (currentRealtimeStatus === 'offline') {
      lastUpdated.textContent = data?.scoreboard?.updatedAt
        ? `Offline — preserving last saved official standings (${data.scoreboard.updatedAt}).`
        : 'Offline — showing last saved standings. Updates will resume automatically when online.';
    } else if (data?.scoreboard?.updatedAt) {
      lastUpdated.textContent = `Last updated: ${data.scoreboard.updatedAt} (IST)`;
    } else if (isManualRefresh) {
      const checkedAt = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      lastUpdated.textContent = `Checked at ${checkedAt} — all department totals remain 0 until official results are published.`;
    } else {
      lastUpdated.textContent =
        'Last updated: Not yet published — all departments start at 0 points until official faculty results are published.';
    }
  }
}

async function initLiveScorePage() {
  initPublicShell();

  const statusBadge = document.getElementById('ls-status-badge');
  const lastUpdated = document.getElementById('ls-last-updated');
  const refreshBtn = document.getElementById('ls-refresh-btn');

  const realtimeHandle = subscribeAuthoritativeScores({
    fetchAuthoritative: fetchLiveScorePageData,
    onData(snapshot, { reason }) {
      applyLiveScoreSnapshot(snapshot, reason === 'manual');
    },
    onStatusChange(status) {
      currentRealtimeStatus = status;
      updateRealtimeStatusText(statusBadge, lastUpdated, lastLiveScoreData, false);
    },
  });

  if (refreshBtn) {
    refreshBtn.addEventListener('click', async () => {
      refreshBtn.disabled = true;
      try {
        const refreshed = await realtimeHandle.refreshNow('manual');
        if (!refreshed && lastLiveScoreData) {
          updateRealtimeStatusText(statusBadge, lastUpdated, lastLiveScoreData, true);
        }
      } finally {
        refreshBtn.disabled = false;
      }
    });
  }

  try {
    const initialData = await fetchLiveScorePageData();
    applyLiveScoreSnapshot(initialData, false);
  } catch {
    if (lastUpdated) {
      lastUpdated.textContent = 'Unable to load standings right now.';
    }
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initLiveScorePage, { once: true });
} else {
  initLiveScorePage();
}
