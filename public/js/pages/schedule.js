/**
 * SARVAM 2027 — Schedule Page Controller
 * Date selection tabs, category & venue filters, date-wise grouping,
 * schedule details modal, and honest empty state until dates are published.
 */

import { fetchSchedulePageData, subscribePublicFestivalUpdates } from '../data-service.js';
import { createDetailModal, initPublicShell } from '../shared-nav.js';
import { createEl } from '../ui.js';

const state = {
  dates: [],
  items: [],
  selectedDate: 'all',
  selectedCategory: 'all',
  selectedVenue: 'all',
};

function renderDateTabs(container, onSelect) {
  if (!container) return;
  const fragment = document.createDocumentFragment();

  const allTab = createEl('button', {
    className: state.selectedDate === 'all' ? 'filter-chip is-active' : 'filter-chip',
    text: 'All Dates',
    attrs: {
      type: 'button',
      role: 'tab',
      'aria-selected': state.selectedDate === 'all' ? 'true' : 'false',
    },
  });
  allTab.addEventListener('click', () => onSelect('all'));
  fragment.appendChild(allTab);

  state.dates.forEach((dateObj) => {
    const active = state.selectedDate === dateObj.id;
    const btn = createEl('button', {
      className: active ? 'filter-chip is-active' : 'filter-chip',
      text: dateObj.label,
      attrs: {
        type: 'button',
        role: 'tab',
        'aria-selected': active ? 'true' : 'false',
      },
    });
    btn.addEventListener('click', () => onSelect(dateObj.id));
    fragment.appendChild(btn);
  });

  container.replaceChildren(fragment);
}

function renderSchedule(container, countEl, detailModal) {
  if (!container) return;

  const filtered = state.items.filter((item) => {
    const matchDate = state.selectedDate === 'all' || item.dateId === state.selectedDate;
    const matchCat = state.selectedCategory === 'all' || item.categorySlug === state.selectedCategory;
    const matchVenue = state.selectedVenue === 'all' || item.venue === state.selectedVenue;
    return matchDate && matchCat && matchVenue;
  });

  if (countEl) {
    countEl.textContent = `${filtered.length} scheduled ${filtered.length === 1 ? 'item' : 'items'}`;
  }

  if (filtered.length === 0) {
    const box = createEl('div', { className: 'state-box' });
    const icon = createEl('span', { className: 'state-icon', attrs: { 'aria-hidden': 'true' } });
    icon.appendChild(createEl('img', { attrs: { src: 'assets/icons/calendar.svg', alt: '', width: '24', height: '24' } }));
    box.append(
      icon,
      createEl('h3', { className: 'state-title', text: 'Official schedule not yet published' }),
      createEl('p', {
        className: 'state-copy',
        text: 'Confirmed SARVAM 2027 festival dates, stage assignments, and reporting timings will appear here as soon as they are published by faculty.',
      }),
      createEl('a', {
        className: 'btn btn--soft btn--sm',
        text: 'Explore Event Categories',
        attrs: { href: 'events.html' },
      })
    );
    container.replaceChildren(box);
    return;
  }

  // Group items by dateLabel
  const groups = new Map();
  filtered.forEach((item) => {
    const key = item.dateLabel || 'Scheduled Date';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  });

  const wrapper = createEl('div', { className: 'stack-col' });
  groups.forEach((groupItems, dateLabel) => {
    const card = createEl('div', { className: 'card' });
    const bar = createEl('div', { className: 'section-bar' });
    bar.appendChild(createEl('h3', { className: 'section-heading', text: dateLabel }));
    card.appendChild(bar);

    const list = createEl('div', { className: 'schedule-list' });
    groupItems.forEach((item) => {
      const row = createEl('article', { className: 'schedule-row' });
      const left = createEl('div');
      left.append(
        createEl('strong', { text: item.eventName }),
        createEl('p', {
          className: 'programme-meta',
          text: `${item.categoryName ? `${item.categoryName} · ` : ''}${item.timeLabel || 'Time TBA'} · ${item.venue || 'Venue TBA'}`,
        })
      );
      if (item.rescheduleReason || item.statusRaw === 'rescheduled' || item.statusRaw === 'cancelled') {
        left.appendChild(
          createEl('p', {
            className: 'programme-meta',
            text:
              item.rescheduleReason ||
              (item.statusRaw === 'cancelled'
                ? 'Notice: This scheduled competition slot has been cancelled.'
                : 'Notice: Updated timing or stage assignment.'),
          })
        );
      }

      const right = createEl('div', { className: 'controls-inputs' });
      right.appendChild(createEl('span', { className: 'status-tag', text: item.status || 'Scheduled' }));
      const btn = createEl('button', {
        className: 'btn btn--outline btn--sm',
        text: 'Details',
        attrs: { type: 'button' },
      });
      btn.addEventListener('click', () => {
        const body = createEl('div');
        const dl = createEl('div', { className: 'detail-list' });
        const rows = [
          ['Date (IST)', dateLabel],
          ['Time (IST)', item.timeLabel || 'TBA'],
          ['Venue', item.venue || 'TBA'],
          ['Category', item.categoryName || 'General'],
          ['Type', item.participationType || 'Individual'],
          ['Status', item.status || 'Scheduled'],
        ];
        if (item.previousTimeLabel || item.previousVenue) {
          rows.push(['Previous Slot', `${item.previousTimeLabel || '—'} · ${item.previousVenue || '—'}`]);
        }
        if (item.rescheduleReason) {
          rows.push(['Faculty Notice', item.rescheduleReason]);
        }
        rows.forEach(([k, v]) => {
          const drow = createEl('div', { className: 'detail-row' });
          drow.append(
            createEl('span', { className: 'detail-key', text: k }),
            createEl('span', { className: 'detail-val', text: v })
          );
          dl.appendChild(drow);
        });
        body.appendChild(dl);
        detailModal.open({ eyebrow: dateLabel, title: item.eventName, contentNode: body }, btn);
      });
      right.appendChild(btn);

      row.append(left, right);
      list.appendChild(row);
    });

    card.appendChild(list);
    wrapper.appendChild(card);
  });

  container.replaceChildren(wrapper);
}

async function initSchedulePage() {
  initPublicShell();
  const detailModal = createDetailModal('schedule-detail-modal');

  const tabsEl = document.getElementById('sched-date-tabs');
  const catSelect = document.getElementById('sched-category-filter');
  const venueSelect = document.getElementById('sched-venue-filter');
  const listEl = document.getElementById('sched-container');
  const countEl = document.getElementById('sched-count-tag');

  function updateUI() {
    renderDateTabs(tabsEl, (id) => {
      state.selectedDate = id;
      updateUI();

    subscribePublicFestivalUpdates(async () => {
      const fresh = await fetchSchedulePageData();
      state.dates = fresh.dates;
      state.items = fresh.items;
      updateUI();
    });
    });
    renderSchedule(listEl, countEl, detailModal);
  }

  if (catSelect) {
    catSelect.addEventListener('change', (e) => {
      state.selectedCategory = e.target.value || 'all';
      renderSchedule(listEl, countEl, detailModal);
    });
  }

  if (venueSelect) {
    venueSelect.addEventListener('change', (e) => {
      state.selectedVenue = e.target.value || 'all';
      renderSchedule(listEl, countEl, detailModal);
    });
  }

  try {
    const data = await fetchSchedulePageData();
    state.dates = data.dates;
    state.items = data.items;

    if (catSelect) {
      data.categories.forEach((cat) => {
        catSelect.appendChild(createEl('option', { text: cat.name, attrs: { value: cat.slug } }));
      });
    }

    if (venueSelect) {
      data.venues.forEach((venue) => {
        venueSelect.appendChild(createEl('option', { text: venue, attrs: { value: venue } }));
      });
    }

    updateUI();

    subscribePublicFestivalUpdates(async () => {
      const fresh = await fetchSchedulePageData();
      state.dates = fresh.dates;
      state.items = fresh.items;
      updateUI();
    });
  } catch {
    if (listEl) {
      const box = createEl('div', { className: 'state-box' });
      box.appendChild(createEl('p', { className: 'state-copy', text: 'Unable to load schedule right now.' }));
      listEl.replaceChildren(box);
    }
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initSchedulePage, { once: true });
} else {
  initSchedulePage();
}
