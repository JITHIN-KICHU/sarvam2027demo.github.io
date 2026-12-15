/**
 * SARVAM 2027 — Gallery Page Controller
 * Displays zero counters and clean empty state until authorized festival media
 * is uploaded by administrators. Supports Photos, Videos, Albums, Highlights
 * filters, search, lazy loading, and accessible image/video/album preview modal.
 */

import {
  fetchGalleryPageData,
  sanitizeCount,
  sanitizeSearchQuery,
} from '../data-service.js';
import { createDetailModal, initPublicShell } from '../shared-nav.js';
import { createEl } from '../ui.js';

const GALLERY_FILTERS = Object.freeze([
  { id: 'all', label: 'All Media', icon: null },
  { id: 'photo', label: 'Photos', icon: 'assets/icons/camera.svg' },
  { id: 'video', label: 'Videos', icon: 'assets/icons/film.svg' },
  { id: 'album', label: 'Albums', icon: 'assets/icons/book.svg' },
  { id: 'highlight', label: 'Highlights', icon: 'assets/icons/trophy.svg' },
]);

const state = {
  items: [],
  activeFilter: 'all',
  searchQuery: '',
};

function renderFilters(container, onSelect) {
  if (!container) return;
  const fragment = document.createDocumentFragment();

  GALLERY_FILTERS.forEach((filter) => {
    const active = state.activeFilter === filter.id;
    const btn = createEl('button', {
      className: active ? 'filter-chip is-active' : 'filter-chip',
      attrs: {
        type: 'button',
        role: 'tab',
        'aria-selected': active ? 'true' : 'false',
      },
    });
    if (filter.icon) {
      btn.appendChild(createEl('img', { attrs: { src: filter.icon, alt: '', width: '16', height: '16' } }));
    }
    btn.appendChild(createEl('span', { text: filter.label }));
    btn.addEventListener('click', () => onSelect(filter.id));
    fragment.appendChild(btn);
  });

  container.replaceChildren(fragment);
}

function openMediaPreview(item, previewModal, triggerEl) {
  const content = createEl('div');

  if (item.type === 'video' && item.mediaUrl) {
    const video = createEl('video', {
      className: 'lightbox-media',
      attrs: {
        src: item.mediaUrl,
        controls: '',
        preload: 'metadata',
      },
    });
    content.appendChild(video);
  } else if (item.mediaUrl || item.thumbnailUrl) {
    const img = createEl('img', {
      className: 'lightbox-media',
      attrs: {
        src: item.mediaUrl || item.thumbnailUrl,
        alt: item.title || 'Festival media',
        loading: 'eager',
      },
    });
    content.appendChild(img);
  }

  content.appendChild(
    createEl('p', {
      className: 'modal-body',
      text: item.caption || 'Official SARVAM 2027 festival media.',
    })
  );

  previewModal.open(
    {
      eyebrow: (item.type || 'Media').toUpperCase(),
      title: item.title || 'Gallery Item',
      contentNode: content,
    },
    triggerEl
  );
}

function renderGalleryGrid(container, countEl, previewModal) {
  if (!container) return;

  const filtered = state.items.filter((item) => {
    const matchesType =
      state.activeFilter === 'all' ||
      (state.activeFilter === 'highlight' ? Boolean(item.isHighlight) : item.type === state.activeFilter);
    const matchesSearch =
      !state.searchQuery ||
      (item.title || '').toLowerCase().includes(state.searchQuery) ||
      (item.albumName || '').toLowerCase().includes(state.searchQuery) ||
      (item.eventName || '').toLowerCase().includes(state.searchQuery);
    return matchesType && matchesSearch;
  });

  if (countEl) {
    countEl.textContent = `${filtered.length} ${filtered.length === 1 ? 'item' : 'items'}`;
  }

  if (filtered.length === 0) {
    const hasFilter = state.activeFilter !== 'all' || state.searchQuery !== '';
    const box = createEl('div', { className: 'state-box' });
    const icon = createEl('span', { className: 'state-icon', attrs: { 'aria-hidden': 'true' } });
    icon.appendChild(createEl('img', { attrs: { src: 'assets/icons/camera.svg', alt: '', width: '24', height: '24' } }));
    box.append(
      icon,
      createEl('h3', {
        className: 'state-title',
        text: hasFilter ? 'No matching gallery items' : 'No festival media published yet',
      }),
      createEl('p', {
        className: 'state-copy',
        text: hasFilter
          ? 'No published photos, videos, or albums match this filter yet.'
          : 'Only authorized photographs, videos, and curated albums uploaded by faculty administrators will appear here during and after SARVAM 2027.',
      })
    );
    container.replaceChildren(box);
    return;
  }

  const grid = createEl('div', { className: 'gallery-grid' });
  filtered.forEach((item) => {
    const card = createEl('button', {
      className: 'media-card',
      attrs: { type: 'button', 'aria-label': `Preview ${item.title || 'media item'}` },
    });

    card.appendChild(
      createEl('img', {
        className: 'media-thumb',
        attrs: {
          src: item.thumbnailUrl || item.mediaUrl || 'assets/category-art/default.svg',
          alt: item.title || '',
          loading: 'lazy',
          decoding: 'async',
        },
      })
    );

    const caption = createEl('div', { className: 'media-caption' });
    caption.append(
      createEl('strong', { text: item.title || 'Festival Moment' }),
      createEl('p', {
        className: 'programme-meta',
        text: item.albumName || item.eventName || 'SARVAM 2027',
      })
    );
    card.appendChild(caption);
    card.addEventListener('click', () => openMediaPreview(item, previewModal, card));
    grid.appendChild(card);
  });

  container.replaceChildren(grid);
}

async function initGalleryPage() {
  initPublicShell();
  const previewModal = createDetailModal('gallery-preview-modal');

  const chipsEl = document.getElementById('gal-filter-chips');
  const containerEl = document.getElementById('gal-media-container');
  const countEl = document.getElementById('gal-visible-count');
  const searchInput = document.getElementById('gal-search-input');

  function updateUI() {
    renderFilters(chipsEl, (id) => {
      state.activeFilter = id;
      updateUI();
    });
    renderGalleryGrid(containerEl, countEl, previewModal);
  }

  if (searchInput) {
    searchInput.addEventListener('input', (event) => {
      state.searchQuery = sanitizeSearchQuery(event.target.value);
      renderGalleryGrid(containerEl, countEl, previewModal);
    });
  }

  try {
    const data = await fetchGalleryPageData();
    state.items = data.items;

    const photosEl = document.getElementById('gal-photos-count');
    const videosEl = document.getElementById('gal-videos-count');
    const albumsEl = document.getElementById('gal-albums-count');
    const eventsEl = document.getElementById('gal-events-count');

    if (photosEl) photosEl.textContent = String(sanitizeCount(data.stats.photos));
    if (videosEl) videosEl.textContent = String(sanitizeCount(data.stats.videos));
    if (albumsEl) albumsEl.textContent = String(sanitizeCount(data.stats.albums));
    if (eventsEl) eventsEl.textContent = String(sanitizeCount(data.stats.eventsCovered));

    updateUI();
  } catch {
    if (containerEl) {
      const box = createEl('div', { className: 'state-box' });
      box.appendChild(createEl('p', { className: 'state-copy', text: 'Unable to load gallery items right now.' }));
      containerEl.replaceChildren(box);
    }
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initGalleryPage, { once: true });
} else {
  initGalleryPage();
}
