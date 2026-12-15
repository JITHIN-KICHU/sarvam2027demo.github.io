/**
 * SARVAM 2027 — Homepage Entry Point
 * Connects data-service, shared scoreboard renderer, announcements, categories,
 * and honest Phase 01 interactive controls across desktop and mobile views.
 */

import { fetchAuthoritativeStandings, fetchHomepageData, sanitizeCount } from './data-service.js';
import { animateNumber, initMotionSystem } from './motion.js';
import { subscribeAuthoritativeScores } from './realtime-scores.js';
import { renderScoreboard } from './scoreboard.js';
import { initPublicShell } from './shared-nav.js';
import { createEl, onDomReady } from './ui.js';

/**
 * Renders the announcements section with a clean empty state when none exist.
 * @param {HTMLElement | null} container
 * @param {Array<{title: string, summary: string, publishedAt: string}>} announcements
 */
function renderAnnouncements(container, announcements) {
  if (!container) return;

  if (!Array.isArray(announcements) || announcements.length === 0) {
    const empty = createEl('div', { className: 'empty-state' });
    empty.append(
      createEl('p', {
        className: 'empty-state-title',
        text: 'No announcements published yet',
      }),
      createEl('p', {
        className: 'empty-state-copy',
        text: 'Official festival circulars, registration notices, and stage updates from Government Polytechnic College, Ezhukone will appear here once published by faculty.',
      }),
      createEl('a', {
        className: 'btn btn--soft btn--sm',
        text: 'View Announcements',
        attrs: { href: 'announcements.html' },
      })
    );
    container.replaceChildren(empty);
    return;
  }

  const list = createEl('div', { className: 'announcement-list' });
  announcements.forEach((notice) => {
    const card = createEl('article', { className: 'announcement-item' });
    card.append(
      createEl('h3', { className: 'announcement-title', text: notice.title }),
      createEl('p', { className: 'announcement-meta', text: notice.publishedAt }),
      createEl('p', { className: 'announcement-summary', text: notice.summary })
    );
    list.appendChild(card);
  });

  container.replaceChildren(list);
}

/**
 * Renders official programme category discovery cards using supplied artwork.
 * @param {HTMLElement | null} container
 * @param {Array<{slug: string, name: string, art: string, eventCount: number}>} categories
 * @param {(key: string, trigger: HTMLElement) => void} onSelectCategory
 */
function renderCategories(container, categories) {
  if (!container || !Array.isArray(categories)) return;

  const fragment = document.createDocumentFragment();

  categories.forEach((category) => {
    const count = sanitizeCount(category.eventCount);
    const card = createEl('a', {
      className: 'category-card',
      attrs: {
        href: `events.html?category=${encodeURIComponent(category.slug)}`,
        'data-category': category.slug,
        'aria-label': `${category.name}, ${count} published events`,
      },
    });

    const art = createEl('img', {
      className: 'category-art',
      attrs: {
        src: category.art,
        alt: '',
        width: '344',
        height: '86',
        loading: 'lazy',
        decoding: 'async',
      },
    });

    const body = createEl('div', { className: 'category-body' });
    const textWrap = createEl('div');
    textWrap.append(
      createEl('h3', { className: 'category-name', text: category.name }),
      createEl('p', {
        className: 'category-count',
        text: `${count} published ${count === 1 ? 'event' : 'events'}`,
      })
    );

    const arrowWrap = createEl('span', {
      className: 'category-arrow',
      attrs: { 'aria-hidden': 'true' },
    });
    const arrowIcon = createEl('img', {
      attrs: {
        src: 'assets/icons/arrow.svg',
        alt: '',
        width: '16',
        height: '16',
      },
    });
    arrowWrap.appendChild(arrowIcon);

    body.append(textWrap, arrowWrap);
    card.append(art, body);

    fragment.appendChild(card);
  });

  container.replaceChildren(fragment);
}

/**
 * Updates numeric festival statistics in the homepage summary strip.
 * @param {{publishedEvents: number, approvedParticipants: number, activeDepartments: number}} stats
 */
function renderStats(stats) {
  const eventsEl = document.getElementById('stat-events-count');
  const participantsEl = document.getElementById('stat-participants-count');

  if (eventsEl) animateNumber(eventsEl, sanitizeCount(stats.publishedEvents));
  if (participantsEl) animateNumber(participantsEl, sanitizeCount(stats.approvedParticipants));
}

/**
 * Updates festival date and venue pills from data state.
 * @param {{datesLabel: string, venue: string}} festival
 */
function renderFestivalMeta(festival) {
  const datesEl = document.getElementById('festival-dates-label');
  const venueEl = document.getElementById('festival-venue-label');

  if (datesEl) datesEl.textContent = festival.datesLabel || 'Dates TBA';
  if (venueEl) venueEl.textContent = festival.venue || 'GPC Ezhukone';
}

async function initHomepage() {
  initPublicShell();

  // Load initial homepage state (Supabase-ready adapter)
  const scoreboardEl = document.getElementById('scoreboard-departments');
  const statusNoteEl = document.getElementById('scoreboard-status-note');
  let lastScoreboard = {
    departments: [
      { code: 'CHE', name: 'Computer Hardware Engineering', shortName: 'Computer Hardware', points: 0 },
      { code: 'EE', name: 'Electrical Engineering', shortName: 'Electrical Engineering', points: 0 },
      { code: 'ME', name: 'Mechanical Engineering', shortName: 'Mechanical Engineering', points: 0 },
    ],
    hasPublishedResults: false,
    updatedAt: null,
    connectionStatus: 'idle',
  };

  // Subscribe immediately so offline/online transitions are captured even during slow first load
  subscribeAuthoritativeScores({
    fetchAuthoritative: fetchAuthoritativeStandings,
    onData(nextScoreboard, { status }) {
      lastScoreboard = { ...nextScoreboard, connectionStatus: status };
      renderScoreboard(scoreboardEl, statusNoteEl, lastScoreboard);
    },
    onStatusChange(status) {
      lastScoreboard = { ...lastScoreboard, connectionStatus: status };
      renderScoreboard(scoreboardEl, statusNoteEl, lastScoreboard);
    },
  });

  try {
    const data = await fetchHomepageData();
    lastScoreboard = { ...data.scoreboard, connectionStatus: lastScoreboard.connectionStatus };
    renderFestivalMeta(data.festival);
    renderScoreboard(scoreboardEl, statusNoteEl, lastScoreboard);
    renderStats(data.stats);
    renderAnnouncements(
      document.getElementById('announcements-container'),
      data.announcements
    );
    renderCategories(
      document.getElementById('categories-grid'),
      data.categories
    );
    initMotionSystem({ scope: 'public' });
  } catch {
    if (statusNoteEl) {
      statusNoteEl.textContent = 'Unable to load festival status at this moment.';
    }
  }
}

onDomReady(initHomepage);
