/**
 * SARVAM 2027 — Announcements Page Controller
 * Supports category filters, important-only filter, search, detail modal,
 * and clean empty state until faculty administrators publish official notices.
 */

import {
  fetchAnnouncementsPageData,
  sanitizeSearchQuery,
} from '../data-service.js';
import { createDetailModal, initPublicShell } from '../shared-nav.js';
import { createEl } from '../ui.js';

const state = {
  categories: [],
  announcements: [],
  activeCategory: 'All',
  importantOnly: false,
  searchQuery: '',
};

function renderCategories(container, onSelect) {
  if (!container) return;
  const fragment = document.createDocumentFragment();

  state.categories.forEach((cat) => {
    const active = state.activeCategory === cat;
    const btn = createEl('button', {
      className: active ? 'filter-chip is-active' : 'filter-chip',
      text: cat,
      attrs: {
        type: 'button',
        role: 'tab',
        'aria-selected': active ? 'true' : 'false',
      },
    });
    btn.addEventListener('click', () => onSelect(cat));
    fragment.appendChild(btn);
  });

  container.replaceChildren(fragment);
}

function renderAnnouncements(container, countEl, detailModal) {
  if (!container) return;

  const filtered = state.announcements.filter((notice) => {
    const matchCat =
      state.activeCategory === 'All' || notice.category === state.activeCategory;
    const matchImportant = !state.importantOnly || Boolean(notice.isImportant);
    const matchQuery =
      !state.searchQuery ||
      (notice.title || '').toLowerCase().includes(state.searchQuery) ||
      (notice.summary || '').toLowerCase().includes(state.searchQuery);
    return matchCat && matchImportant && matchQuery;
  });

  if (countEl) {
    countEl.textContent = `${filtered.length} ${filtered.length === 1 ? 'notice' : 'notices'}`;
  }

  if (filtered.length === 0) {
    const hasFilter =
      state.activeCategory !== 'All' || state.importantOnly || state.searchQuery !== '';
    const box = createEl('div', { className: 'state-box' });
    const icon = createEl('span', { className: 'state-icon', attrs: { 'aria-hidden': 'true' } });
    icon.appendChild(createEl('img', { attrs: { src: 'assets/icons/bell.svg', alt: '', width: '24', height: '24' } }));
    box.append(
      icon,
      createEl('h3', {
        className: 'state-title',
        text: hasFilter ? 'No matching announcements' : 'No announcements published yet',
      }),
      createEl('p', {
        className: 'state-copy',
        text: hasFilter
          ? 'No published notices match your current filter selection.'
          : 'Official SARVAM 2027 circulars, registration announcements, and urgent stage updates will appear here once published by faculty.',
      })
    );
    container.replaceChildren(box);
    return;
  }

  const list = createEl('div', { className: 'announcements-list' });
  filtered.forEach((notice) => {
    const card = createEl('article', {
      className: notice.isImportant ? 'notice-card notice-card--important' : 'notice-card',
    });

    const left = createEl('div');
    const tags = createEl('div', { className: 'programme-tags', attrs: { style: 'margin-bottom: 6px;' } });
    if (notice.isImportant) {
      tags.appendChild(createEl('span', { className: 'status-tag', text: 'Important' }));
    }
    tags.appendChild(createEl('span', { className: 'chip-mini', text: notice.category || 'General' }));

    left.append(
      tags,
      createEl('h3', { className: 'programme-title', text: notice.title }),
      createEl('p', {
        className: 'programme-meta',
        text: `${notice.publishedAt || 'Date TBA'} · ${notice.summary || ''}`,
      })
    );

    const btn = createEl('button', {
      className: 'btn btn--outline btn--sm',
      text: 'Read Notice',
      attrs: { type: 'button' },
    });
    btn.addEventListener('click', () => {
      const body = createEl('div');
      body.append(
        createEl('p', { className: 'programme-meta', text: `Published: ${notice.publishedAt || 'TBA'}` }),
        createEl('p', { className: 'modal-body', text: notice.body || notice.summary || '' })
      );
      detailModal.open(
        {
          eyebrow: notice.isImportant ? 'Important Announcement' : notice.category || 'Official Notice',
          title: notice.title,
          contentNode: body,
        },
        btn
      );
    });

    card.append(left, btn);
    list.appendChild(card);
  });

  container.replaceChildren(list);
}

async function initAnnouncementsPage() {
  initPublicShell();
  const detailModal = createDetailModal('ann-detail-modal');

  const chipsEl = document.getElementById('ann-category-chips');
  const listEl = document.getElementById('ann-list-container');
  const countEl = document.getElementById('ann-count-tag');
  const searchInput = document.getElementById('ann-search-input');
  const importantBtn = document.getElementById('ann-important-toggle');

  function updateUI() {
    renderCategories(chipsEl, (cat) => {
      state.activeCategory = cat;
      updateUI();
    });
    renderAnnouncements(listEl, countEl, detailModal);
  }

  if (searchInput) {
    searchInput.addEventListener('input', (event) => {
      state.searchQuery = sanitizeSearchQuery(event.target.value);
      renderAnnouncements(listEl, countEl, detailModal);
    });
  }

  if (importantBtn) {
    importantBtn.addEventListener('click', () => {
      state.importantOnly = !state.importantOnly;
      importantBtn.classList.toggle('is-active', state.importantOnly);
      importantBtn.setAttribute('aria-pressed', state.importantOnly ? 'true' : 'false');
      renderAnnouncements(listEl, countEl, detailModal);
    });
  }

  try {
    const data = await fetchAnnouncementsPageData();
    state.categories = data.categories;
    state.announcements = data.announcements;
    updateUI();
  } catch {
    if (listEl) {
      const box = createEl('div', { className: 'state-box' });
      box.appendChild(createEl('p', { className: 'state-copy', text: 'Unable to load announcements right now.' }));
      listEl.replaceChildren(box);
    }
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initAnnouncementsPage, { once: true });
} else {
  initAnnouncementsPage();
}
