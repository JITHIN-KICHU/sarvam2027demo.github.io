/**
 * SARVAM 2027 — Student My Scores Controller (Phase 12)
 * Displays authenticated student's verified personal points, department contribution
 * breakdown, completed competitions, and published achievements via RLS + Realtime sync.
 * Clearly distinguishes personal points from department points and never implies
 * certificate availability merely from a published result.
 */

import { sanitizeCount } from '../data-service.js';
import { subscribeAuthoritativeScores } from '../realtime-scores.js';
import { fetchStudentScoresData } from '../student-data.js';
import {
  applyStudentIdentity,
  initStudentShell,
  renderPortalEmptyState,
} from '../student-shell.js';
import { createEl } from '../ui.js';

function renderStudentScores(data) {
  const totalEl = document.getElementById('scores-total-points');
  const completedEl = document.getElementById('scores-completed');
  const achieveEl = document.getElementById('scores-achievements');
  const bestEl = document.getElementById('scores-best-position');
  const highlightEl = document.getElementById('scores-highlight-position');
  const countEl = document.getElementById('scores-event-count');
  const tbody = document.getElementById('scores-table-body');
  const emptySlot = document.getElementById('scores-empty-slot');

  if (totalEl) totalEl.textContent = String(sanitizeCount(data.summary.totalPoints));
  if (completedEl) completedEl.textContent = String(sanitizeCount(data.summary.completedCompetitions));
  if (achieveEl) achieveEl.textContent = String(sanitizeCount(data.summary.publishedAchievements));

  const bestLabel = data.summary.bestPosition ? String(data.summary.bestPosition) : '—';
  if (bestEl) bestEl.textContent = bestLabel;
  if (highlightEl) highlightEl.textContent = bestLabel;

  if (countEl) countEl.textContent = `${data.eventResults.length} published`;

  if (data.eventResults.length === 0) {
    tbody?.replaceChildren();
    if (emptySlot) emptySlot.hidden = false;
    renderPortalEmptyState(emptySlot, {
      title: 'No official event results published yet',
      copy: 'Your competition name, official position, personal points, and department contribution will populate automatically once faculty publish approved results.',
      action: { label: 'View Public Results', href: '../results.html' },
    });
    return;
  }

  if (emptySlot) {
    emptySlot.replaceChildren();
    emptySlot.hidden = true;
  }

  if (tbody) {
    const frag = document.createDocumentFragment();
    data.eventResults.forEach((item, idx) => {
      const tr = createEl('tr');
      const compCell = createEl('td');
      compCell.append(
        createEl('strong', { text: item.programmeName }),
        createEl('div', {
          className: 'field-hint',
          text: `${item.categoryName} • ${item.participationType}${item.publishedAtLabel ? ` • ${item.publishedAtLabel}` : ''}`,
        })
      );

      const ptsLabel =
        item.personalPoints > 0
          ? `${item.personalPoints} personal pts (${item.departmentCode}: +${item.departmentPoints} dept)`
          : `0 personal pts (${item.departmentCode}: +${item.departmentPoints} dept entry)`;

      const statusTd = createEl('td');
      statusTd.appendChild(createEl('span', { className: 'status-pill status-pill--completed', text: 'Published' }));

      tr.append(
        createEl('td', { text: String(idx + 1).padStart(2, '0') }),
        compCell,
        createEl('td', { text: item.positionLabel }),
        createEl('td', { text: ptsLabel }),
        statusTd
      );
      frag.appendChild(tr);
    });
    tbody.replaceChildren(frag);
  }
}

async function initStudentScoresPage() {
  initStudentShell({ showAssistant: true });
  const data = await fetchStudentScoresData();
  applyStudentIdentity(data.student);
  renderStudentScores(data);

  if (data.student.authenticated) {
    subscribeAuthoritativeScores({
      fetchAuthoritative: fetchStudentScoresData,
      onData(nextData) {
        if (nextData?.student?.authenticated) {
          renderStudentScores(nextData);
        }
      },
    });
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initStudentScoresPage, { once: true });
} else {
  initStudentScoresPage();
}
