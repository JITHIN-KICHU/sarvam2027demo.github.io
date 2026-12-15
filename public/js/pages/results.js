/**
 * SARVAM 2027 — Results Page Controller
 * Searchable, filterable published results structure supporting 1st/2nd/3rd
 * individual and group placements, department standings summary, and clean empty state.
 */

import {
  fetchResultsPageData,
  sanitizeCount,
  sanitizeSearchQuery,
} from '../data-service.js';
import { subscribeAuthoritativeScores } from '../realtime-scores.js';
import { renderDepartmentPodium } from '../scoreboard.js';
import { createDetailModal, initPublicShell } from '../shared-nav.js';
import { createEl } from '../ui.js';

const state = {
  categories: [],
  results: [],
  selectedCategory: 'all',
  selectedDept: 'all',
  selectedType: 'all',
  searchQuery: '',
};

function renderCategoryChips(container, onSelect) {
  if (!container) return;
  const fragment = document.createDocumentFragment();

  const allChip = createEl('button', {
    className: state.selectedCategory === 'all' ? 'filter-chip is-active' : 'filter-chip',
    text: 'All Results',
    attrs: {
      type: 'button',
      role: 'tab',
      'aria-selected': state.selectedCategory === 'all' ? 'true' : 'false',
    },
  });
  allChip.addEventListener('click', () => onSelect('all'));
  fragment.appendChild(allChip);

  state.categories.forEach((cat) => {
    const active = state.selectedCategory === cat.slug;
    const chip = createEl('button', {
      className: active ? 'filter-chip is-active' : 'filter-chip',
      attrs: {
        type: 'button',
        role: 'tab',
        'aria-selected': active ? 'true' : 'false',
      },
    });
    if (cat.icon) {
      chip.appendChild(createEl('img', { attrs: { src: cat.icon, alt: '', width: '16', height: '16' } }));
    }
    chip.appendChild(createEl('span', { text: cat.name }));
    chip.addEventListener('click', () => onSelect(cat.slug));
    fragment.appendChild(chip);
  });

  container.replaceChildren(fragment);
}

function getFilteredResults() {
  return state.results.filter((res) => {
    const matchesCat =
      state.selectedCategory === 'all' || res.categorySlug === state.selectedCategory;
    const matchesDept =
      state.selectedDept === 'all' ||
      (Array.isArray(res.placements) &&
        res.placements.some((p) => p.departmentCode === state.selectedDept));
    const matchesType =
      state.selectedType === 'all' ||
      String(res.participationTypeRaw || res.participationType || '').toLowerCase() === state.selectedType;
    const matchesQuery =
      !state.searchQuery ||
      (res.eventName || '').toLowerCase().includes(state.searchQuery) ||
      (res.categoryName || '').toLowerCase().includes(state.searchQuery) ||
      (Array.isArray(res.placements) &&
        res.placements.some((p) => (p.winnerName || '').toLowerCase().includes(state.searchQuery)));
    return matchesCat && matchesDept && matchesType && matchesQuery;
  });
}

function openResultDetails(res, detailModal, triggerEl) {
  const content = createEl('div');
  const list = createEl('div', { className: 'detail-list' });

  if (Array.isArray(res.placements) && res.placements.length > 0) {
    res.placements.forEach((p) => {
      const row = createEl('div', { className: 'detail-row' });
      const posLabel =
        p.positionLabel ||
        (p.position === 1 ? '1st Place' : p.position === 2 ? '2nd Place' : p.position === 3 ? '3rd Place' : `Position ${p.position}`);
      const winnerLabel = p.teamName
        ? `${p.teamName} (${p.departmentCode})`
        : `${p.winnerName} (${p.departmentCode})`;
      row.append(
        createEl('span', { className: 'detail-key', text: posLabel }),
        createEl('span', { className: 'detail-val', text: `${winnerLabel} · ${sanitizeCount(p.points)} pts` })
      );
      list.appendChild(row);
    });
    if (res.publishedAtLabel) {
      const tsRow = createEl('div', { className: 'detail-row' });
      tsRow.append(
        createEl('span', { className: 'detail-key', text: 'Published (IST)' }),
        createEl('span', { className: 'detail-val', text: res.publishedAtLabel })
      );
      list.appendChild(tsRow);
    }
  } else {
    const row = createEl('div', { className: 'detail-row' });
    row.appendChild(createEl('span', { className: 'detail-val', text: 'No published placements available.' }));
    list.appendChild(row);
  }

  content.appendChild(list);
  detailModal.open(
    {
      eyebrow: `${res.categoryName || 'Event'} · ${res.participationType || 'Competition'}`,
      title: res.eventName,
      contentNode: content,
    },
    triggerEl
  );
}

function renderResultsList(container, countEl, detailModal) {
  if (!container) return;
  const filtered = getFilteredResults();

  if (countEl) {
    countEl.textContent = `${filtered.length} ${filtered.length === 1 ? 'result' : 'results'}`;
  }

  if (filtered.length === 0) {
    const hasFilters =
      state.selectedCategory !== 'all' ||
      state.selectedDept !== 'all' ||
      state.selectedType !== 'all' ||
      state.searchQuery !== '';
    const box = createEl('div', { className: 'state-box' });
    const icon = createEl('span', { className: 'state-icon', attrs: { 'aria-hidden': 'true' } });
    icon.appendChild(createEl('img', { attrs: { src: 'assets/icons/trophy.svg', alt: '', width: '24', height: '24' } }));
    box.append(
      icon,
      createEl('h3', {
        className: 'state-title',
        text: hasFilters ? 'No matching results found' : 'No official results published yet',
      }),
      createEl('p', {
        className: 'state-copy',
        text: hasFilters
          ? 'No published results match your current filter selection. Clear filters to check all categories.'
          : 'Only faculty-approved official competition results and placements will appear here once published.',
      })
    );
    container.replaceChildren(box);
    return;
  }

  const wrap = createEl('div', { className: 'data-table-wrap' });
  const table = createEl('table', { className: 'data-table' });
  const thead = createEl('thead');
  const hrow = createEl('tr');
  ['#', 'Event Name', 'Category', 'Top Placement', 'Details'].forEach((label) => {
    hrow.appendChild(createEl('th', { text: label, attrs: { scope: 'col' } }));
  });
  thead.appendChild(hrow);

  const tbody = createEl('tbody');
  filtered.forEach((res, idx) => {
    const tr = createEl('tr');
    const first = Array.isArray(res.placements) ? res.placements.find((p) => p.position === 1) : null;
    const summary = first
      ? `${first.teamName || first.winnerName} (${first.departmentCode})`
      : 'Published';

    const actionTd = createEl('td');
    const btn = createEl('button', {
      className: 'btn btn--soft btn--sm',
      text: 'View',
      attrs: { type: 'button' },
    });
    btn.addEventListener('click', () => openResultDetails(res, detailModal, btn));
    actionTd.appendChild(btn);

    tr.append(
      createEl('td', { text: String(idx + 1).padStart(2, '0') }),
      createEl('td', { text: res.eventName }),
      createEl('td', { text: res.categoryName }),
      createEl('td', { text: summary }),
      actionTd
    );
    tbody.appendChild(tr);
  });

  table.append(thead, tbody);
  wrap.appendChild(table);
  container.replaceChildren(wrap);
}

async function initResultsPage() {
  initPublicShell();
  const detailModal = createDetailModal('results-detail-modal');

  const chipsEl = document.getElementById('res-category-chips');
  const listEl = document.getElementById('res-list-container');
  const countEl = document.getElementById('res-published-count');
  const podiumEl = document.getElementById('res-podium-grid');
  const searchInput = document.getElementById('res-search-input');
  const deptSelect = document.getElementById('res-dept-filter');
  const typeSelect = document.getElementById('res-type-filter');

  function updateUI() {
    renderCategoryChips(chipsEl, (slug) => {
      state.selectedCategory = slug;
      updateUI();
    });
    renderResultsList(listEl, countEl, detailModal);
  }

  function applyResultsSnapshot(data) {
    if (!data) return;
    state.categories = data.categories;
    state.results = data.results;

    const datesEl = document.getElementById('res-dates-label');
    const venueEl = document.getElementById('res-venue-label');
    const evEl = document.getElementById('res-events-count');
    const partEl = document.getElementById('res-participants-count');

    if (datesEl) datesEl.textContent = data.festival.datesLabel;
    if (venueEl) venueEl.textContent = data.festival.venue;
    if (evEl) evEl.textContent = String(sanitizeCount(data.stats.publishedEvents));
    if (partEl) partEl.textContent = String(sanitizeCount(data.stats.approvedParticipants));

    renderDepartmentPodium(podiumEl, data.scoreboard);
    updateUI();
  }

  if (searchInput) {
    searchInput.addEventListener('input', (event) => {
      state.searchQuery = sanitizeSearchQuery(event.target.value);
      renderResultsList(listEl, countEl, detailModal);
    });
  }

  if (deptSelect) {
    deptSelect.addEventListener('change', (event) => {
      state.selectedDept = event.target.value || 'all';
      renderResultsList(listEl, countEl, detailModal);
    });
  }

  if (typeSelect) {
    typeSelect.addEventListener('change', (event) => {
      state.selectedType = event.target.value || 'all';
      renderResultsList(listEl, countEl, detailModal);
    });
  }

  try {
    const data = await fetchResultsPageData();
    applyResultsSnapshot(data);
  } catch {
    if (listEl) {
      const box = createEl('div', { className: 'state-box' });
      box.appendChild(createEl('p', { className: 'state-copy', text: 'Unable to load results right now.' }));
      listEl.replaceChildren(box);
    }
  }

  subscribeAuthoritativeScores({
    fetchAuthoritative: fetchResultsPageData,
    onData(snapshot) {
      applyResultsSnapshot(snapshot);
    },
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initResultsPage, { once: true });
} else {
  initResultsPage();
}
