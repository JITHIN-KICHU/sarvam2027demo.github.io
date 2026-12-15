/**
 * SARVAM 2027 — Events Page Controller
 * Dynamically renders categories, filters, search, programme cards, detail modal,
 * and event guidelines without hardcoding programmes or fake registrations.
 */

import { DEFAULT_CATEGORY_ART } from '../config.js';
import {
  fetchEventsPageData,
  resolveProgrammeArtwork,
  sanitizeCount,
  sanitizeSearchQuery,
  subscribePublicFestivalUpdates,
} from '../data-service.js';
import { createDetailModal, initPublicShell } from '../shared-nav.js';
import { createEl } from '../ui.js';

const state = {
  categories: [],
  programmes: [],
  guidelines: [],
  guidelinesPublished: false,
  selectedCategory: 'all',
  selectedType: 'all',
  searchQuery: '',
};

function renderCategoryChips(chipsContainer, onSelect) {
  if (!chipsContainer) return;
  const fragment = document.createDocumentFragment();

  const allChip = createEl('button', {
    className: state.selectedCategory === 'all' ? 'filter-chip is-active' : 'filter-chip',
    text: 'All Events',
    attrs: {
      type: 'button',
      role: 'tab',
      'aria-selected': state.selectedCategory === 'all' ? 'true' : 'false',
      'data-cat': 'all',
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
        'data-cat': cat.slug,
      },
    });
    if (cat.icon) {
      chip.appendChild(
        createEl('img', {
          attrs: { src: cat.icon, alt: '', width: '16', height: '16' },
        })
      );
    }
    chip.appendChild(createEl('span', { text: cat.name }));
    chip.addEventListener('click', () => onSelect(cat.slug));
    fragment.appendChild(chip);
  });

  chipsContainer.replaceChildren(fragment);
}

function renderCategoryGrid(gridContainer, onSelectCategory, onOpenGuidelines) {
  if (!gridContainer) return;
  const fragment = document.createDocumentFragment();

  state.categories.forEach((cat) => {
    const count = sanitizeCount(cat.eventCount);
    const tile = createEl('button', {
      className: 'cat-tile',
      attrs: {
        type: 'button',
        'aria-label': `Filter ${cat.name}, ${count} published events`,
      },
    });

    tile.appendChild(
      createEl('img', {
        className: 'cat-tile-art',
        attrs: {
          src: cat.art || DEFAULT_CATEGORY_ART,
          alt: '',
          width: '344',
          height: '86',
          loading: 'lazy',
        },
      })
    );

    const body = createEl('div', { className: 'cat-tile-body' });
    const textWrap = createEl('div');
    textWrap.append(
      createEl('h3', { className: 'cat-tile-title', text: cat.name }),
      createEl('p', {
        className: 'cat-tile-count',
        text: `${count} ${count === 1 ? 'Event' : 'Events'}`,
      })
    );

    const arrow = createEl('span', { className: 'cat-tile-arrow', attrs: { 'aria-hidden': 'true' } });
    arrow.appendChild(createEl('img', { attrs: { src: 'assets/icons/arrow.svg', alt: '', width: '15', height: '15' } }));

    body.append(textWrap, arrow);
    tile.appendChild(body);
    tile.addEventListener('click', () => {
      onSelectCategory(cat.slug);
      const listing = document.getElementById('programme-listing-section');
      if (listing) listing.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });

    fragment.appendChild(tile);
  });

  // Event Guidelines Callout Banner (matching approved desktop reference)
  const callout = createEl('div', { className: 'callout-banner callout-banner--span2' });
  const copyWrap = createEl('div', { className: 'callout-banner-copy' });
  const iconWrap = createEl('span', { className: 'callout-icon-circle', attrs: { 'aria-hidden': 'true' } });
  iconWrap.appendChild(createEl('img', { attrs: { src: 'assets/icons/trophy.svg', alt: '', width: '24', height: '24' } }));

  const textGroup = createEl('div');
  textGroup.append(
    createEl('h3', { className: 'callout-title', text: 'Event Guidelines' }),
    createEl('p', {
      className: 'callout-desc',
      text: 'Official rules, time limits, eligibility, and participation details for all programmes.',
    })
  );
  copyWrap.append(iconWrap, textGroup);

  const btn = createEl('button', {
    className: 'btn btn--white btn--sm',
    text: 'View Guidelines',
    attrs: { type: 'button' },
  });
  btn.addEventListener('click', () => onOpenGuidelines(btn));

  callout.append(copyWrap, btn);
  fragment.appendChild(callout);

  gridContainer.replaceChildren(fragment);
}

function getFilteredProgrammes() {
  return state.programmes.filter((item) => {
    const matchesCat =
      state.selectedCategory === 'all' || item.categorySlug === state.selectedCategory;
    const matchesType =
      state.selectedType === 'all' ||
      (item.participationType || '').toLowerCase() === state.selectedType;
    const matchesQuery =
      !state.searchQuery ||
      (item.name || '').toLowerCase().includes(state.searchQuery) ||
      (item.categoryName || '').toLowerCase().includes(state.searchQuery) ||
      (item.description || '').toLowerCase().includes(state.searchQuery);
    return matchesCat && matchesType && matchesQuery;
  });
}

function renderProgrammes(container, countEl, detailModal, statusModal) {
  if (!container) return;
  const filtered = getFilteredProgrammes();

  if (countEl) {
    countEl.textContent = `${filtered.length} ${filtered.length === 1 ? 'programme' : 'programmes'}`;
  }

  if (filtered.length === 0) {
    const hasFilters =
      state.selectedCategory !== 'all' || state.selectedType !== 'all' || state.searchQuery !== '';
    const box = createEl('div', { className: 'state-box' });
    const icon = createEl('span', { className: 'state-icon', attrs: { 'aria-hidden': 'true' } });
    icon.appendChild(createEl('img', { attrs: { src: 'assets/icons/calendar.svg', alt: '', width: '24', height: '24' } }));

    box.append(
      icon,
      createEl('h3', {
        className: 'state-title',
        text: hasFilters ? 'No matching programmes found' : 'No programmes published yet',
      }),
      createEl('p', {
        className: 'state-copy',
        text: hasFilters
          ? 'No published programmes match the selected category, type, or search filter. Try resetting your filters or check back once faculty publishes the official event list.'
          : 'Official SARVAM 2027 individual and group programmes will appear here once published by faculty administrators.',
      })
    );

    if (hasFilters) {
      const resetBtn = createEl('button', {
        className: 'btn btn--soft btn--sm',
        text: 'Clear Filters',
        attrs: { type: 'button' },
      });
      resetBtn.addEventListener('click', () => {
        state.selectedCategory = 'all';
        state.selectedType = 'all';
        state.searchQuery = '';
        const searchEl = document.getElementById('events-search-input');
        const typeEl = document.getElementById('events-type-filter');
        if (searchEl) searchEl.value = '';
        if (typeEl) typeEl.value = 'all';
        document.dispatchEvent(new CustomEvent('sarvam:events-refresh'));
      });
      box.appendChild(resetBtn);
    }

    container.replaceChildren(box);
    return;
  }

  const grid = createEl('div', { className: 'programmes-grid' });
  filtered.forEach((prog) => {
    const card = createEl('article', { className: 'programme-card' });
    const artSrc = resolveProgrammeArtwork(prog.thumbnailUrl, prog.categorySlug, state.categories);
    card.appendChild(
      createEl('img', {
        className: 'programme-thumb',
        attrs: { src: artSrc, alt: '', loading: 'lazy', decoding: 'async' },
      })
    );

    const body = createEl('div', { className: 'programme-body' });
    const tags = createEl('div', { className: 'programme-tags' });
    tags.append(
      createEl('span', { className: 'chip-mini', text: prog.categoryName || 'General' }),
      createEl('span', { className: 'chip-mini', text: prog.participationType || 'Individual' }),
      createEl('span', { className: 'chip-mini', text: prog.availabilityLabel || 'Closed' })
    );

    body.append(
      tags,
      createEl('h3', { className: 'programme-title', text: prog.name }),
      createEl('p', {
        className: 'programme-meta',
        text: `${prog.scheduleLabel || 'Schedule TBA'} · ${prog.venue || 'Venue TBA'}`,
      }),
      createEl('p', {
        className: 'programme-meta',
        text: `Deadline: ${prog.registrationDeadlineLabel || 'TBA'}`,
      })
    );

    const actions = createEl('div', { className: 'programme-actions' });
    const viewBtn = createEl('button', {
      className: 'btn btn--outline btn--sm',
      text: 'View Details',
      attrs: { type: 'button' },
    });
    viewBtn.addEventListener('click', () => {
      const content = createEl('div');
      const list = createEl('div', { className: 'detail-list' });
      [
        ['Category', prog.categoryName || 'General'],
        ['Type', `${prog.participationType || 'Individual'} (${prog.groupSizeLabel || '1 participant'})`],
        ['Registration Status', prog.availabilityLabel || 'Closed'],
        ['Registration Deadline', prog.registrationDeadlineLabel || 'To be announced'],
        ['Eligibility', prog.eligibility || 'Official faculty rules apply'],
        ['Schedule', prog.scheduleLabel || 'To be announced'],
        ['Venue', prog.venue || 'To be announced'],
      ].forEach(([key, val]) => {
        const row = createEl('div', { className: 'detail-row' });
        row.append(
          createEl('span', { className: 'detail-key', text: key }),
          createEl('span', { className: 'detail-val', text: val })
        );
        list.appendChild(row);
      });
      content.append(
        list,
        createEl('p', {
          className: 'modal-body',
          text: prog.rules || prog.description || 'Official rules will be displayed once published.',
        })
      );
      detailModal.open({ eyebrow: prog.categoryName || 'Programme', title: prog.name, contentNode: content }, viewBtn);
    });

    const regBtn = createEl('a', {
      className: `btn ${prog.registrationAvailable ? 'btn--primary' : 'btn--outline'} btn--sm`,
      text: prog.registrationAvailable ? 'Register in Portal' : prog.availabilityLabel || 'Closed',
      attrs: {
        href: `student/programmes.html?programme=${encodeURIComponent(prog.slug || '')}`,
      },
    });

    actions.append(viewBtn, regBtn);
    body.appendChild(actions);
    card.appendChild(body);
    grid.appendChild(card);
  });

  container.replaceChildren(grid);
}

async function initEventsPage() {
  const { modal: statusModal } = initPublicShell();
  const detailModal = createDetailModal('events-detail-modal');

  const chipsEl = document.getElementById('events-category-chips');
  const gridEl = document.getElementById('events-categories-grid');
  const listEl = document.getElementById('programmes-container');
  const countEl = document.getElementById('programmes-result-count');
  const activeFilterEl = document.getElementById('events-active-filter-label');
  const searchInput = document.getElementById('events-search-input');
  const typeSelect = document.getElementById('events-type-filter');

  function openGuidelinesModal(triggerEl) {
    const content = createEl('div');
    if (state.guidelinesPublished && state.guidelines.length > 0) {
      const list = createEl('div', { className: 'detail-list' });
      state.guidelines.forEach((rule) => {
        const row = createEl('div', { className: 'detail-row' });
        row.appendChild(createEl('span', { className: 'detail-val', text: rule }));
        list.appendChild(row);
      });
      content.appendChild(list);
    } else {
      content.appendChild(
        createEl('p', {
          className: 'modal-body',
          text: 'Official SARVAM 2027 participation guidelines, maximum event limits per student, group sizes, and scoring rules are pending faculty approval and will be published here before registration opens.',
        })
      );
    }
    detailModal.open(
      { eyebrow: 'SARVAM 2027 Rules', title: 'Event Guidelines', contentNode: content },
      triggerEl
    );
  }

  function updateUI() {
    renderCategoryChips(chipsEl, (slug) => {
      state.selectedCategory = slug;
      updateUI();
    });

    if (activeFilterEl) {
      if (state.selectedCategory === 'all') {
        activeFilterEl.textContent = 'Showing All Categories';
      } else {
        const match = state.categories.find((c) => c.slug === state.selectedCategory);
        activeFilterEl.textContent = `Category: ${match ? match.name : state.selectedCategory}`;
      }
    }

    renderProgrammes(listEl, countEl, detailModal, statusModal);
  }

  document.addEventListener('sarvam:events-refresh', updateUI);

  if (searchInput) {
    searchInput.addEventListener('input', (event) => {
      state.searchQuery = sanitizeSearchQuery(event.target.value);
      renderProgrammes(listEl, countEl, detailModal, statusModal);
    });
  }

  if (typeSelect) {
    typeSelect.addEventListener('change', (event) => {
      state.selectedType = event.target.value || 'all';
      renderProgrammes(listEl, countEl, detailModal, statusModal);
    });
  }

  try {
    const data = await fetchEventsPageData();
    state.categories = data.categories;
    state.programmes = data.programmes;
    state.guidelines = data.guidelines;
    state.guidelinesPublished = data.guidelinesPublished;

    const datesEl = document.getElementById('events-dates-label');
    const venueEl = document.getElementById('events-venue-label');
    const totalEl = document.getElementById('events-total-count');
    const partEl = document.getElementById('events-participants-count');

    if (datesEl) datesEl.textContent = data.festival.datesLabel;
    if (venueEl) venueEl.textContent = data.festival.venue;
    if (totalEl) totalEl.textContent = String(sanitizeCount(data.stats.publishedEvents));
    if (partEl) partEl.textContent = String(sanitizeCount(data.stats.approvedParticipants));

    // Support optional ?category=slug query parameter from Homepage category cards
    const params = new URLSearchParams(window.location.search);
    const requestedCat = params.get('category');
    if (requestedCat && state.categories.some((c) => c.slug === requestedCat)) {
      state.selectedCategory = requestedCat;
    }

    renderCategoryGrid(
      gridEl,
      (slug) => {
        state.selectedCategory = slug;
        updateUI();
      },
      openGuidelinesModal
    );
    updateUI();

    subscribePublicFestivalUpdates(async () => {
      const fresh = await fetchEventsPageData();
      state.categories = fresh.categories;
      state.programmes = fresh.programmes;
      if (totalEl) totalEl.textContent = String(sanitizeCount(fresh.stats.publishedEvents));
      if (partEl) partEl.textContent = String(sanitizeCount(fresh.stats.approvedParticipants));
      renderCategoryGrid(
        gridEl,
        (slug) => {
          state.selectedCategory = slug;
          updateUI();
        },
        openGuidelinesModal
      );
      updateUI();
    });
  } catch {
    if (listEl) {
      const errBox = createEl('div', { className: 'state-box' });
      errBox.append(
        createEl('h3', { className: 'state-title', text: 'Unable to load programmes' }),
        createEl('p', {
          className: 'state-copy',
          text: 'Please try refreshing the page. Official programme records will connect during backend integration.',
        })
      );
      listEl.replaceChildren(errBox);
    }
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initEventsPage, { once: true });
} else {
  initEventsPage();
}
