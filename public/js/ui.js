/**
 * SARVAM 2027 — Shared UI Utilities
 * Safe DOM element creation, accessible status modal, and mobile drawer controls.
 */

/**
 * Safely creates a DOM element using textContent (never raw HTML injection).
 *
 * @param {string} tag
 * @param {{className?: string, text?: string, role?: string, attrs?: Record<string, string>}} [options]
 * @returns {HTMLElement}
 */
export function createEl(tag, options = {}) {
  const el = document.createElement(tag);
  if (options.className) el.className = options.className;
  if (options.text !== undefined) el.textContent = options.text;
  if (options.role) el.setAttribute('role', options.role);
  if (options.attrs) {
    Object.entries(options.attrs).forEach(([key, value]) => {
      el.setAttribute(key, value);
    });
  }
  return el;
}

/**
 * Accessible modal controller with Escape key handling and focus restoration.
 */
export function createStatusModal() {
  const backdrop = document.getElementById('status-modal-backdrop');
  const eyebrowEl = document.getElementById('status-modal-eyebrow');
  const titleEl = document.getElementById('status-modal-title');
  const bodyEl = document.getElementById('status-modal-body');
  const closeBtn = document.getElementById('status-modal-close');
  const dismissBtn = document.getElementById('status-modal-dismiss');

  let lastTrigger = null;

  function close() {
    if (!backdrop || !backdrop.classList.contains('is-open')) return;
    backdrop.classList.remove('is-open');
    backdrop.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
    if (lastTrigger && typeof lastTrigger.focus === 'function') {
      lastTrigger.focus();
    }
    lastTrigger = null;
  }

  function open({ phase, title, message }, triggerEl = null) {
    if (!backdrop || !titleEl || !bodyEl) return;
    lastTrigger = triggerEl || document.activeElement;
    if (eyebrowEl) eyebrowEl.textContent = phase || 'SARVAM 2027';
    titleEl.textContent = title || 'Information';
    bodyEl.textContent = message || '';
    backdrop.classList.add('is-open');
    backdrop.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
    if (dismissBtn) dismissBtn.focus();
  }

  if (closeBtn) closeBtn.addEventListener('click', close);
  if (dismissBtn) dismissBtn.addEventListener('click', close);
  if (backdrop) {
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) close();
    });
  }

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') close();
  });

  return { open, close };
}

/**
 * Accessible slide-over navigation drawer controller for mobile screens.
 */
export function initMobileDrawer() {
  const openBtn = document.getElementById('mobile-menu-btn');
  const closeBtn = document.getElementById('mobile-drawer-close');
  const drawer = document.getElementById('mobile-drawer');
  const backdrop = document.getElementById('drawer-backdrop');

  if (!openBtn || !drawer || !backdrop) return { close: () => {} };

  function open() {
    drawer.classList.add('is-open');
    backdrop.classList.add('is-open');
    drawer.setAttribute('aria-hidden', 'false');
    backdrop.setAttribute('aria-hidden', 'false');
    openBtn.setAttribute('aria-expanded', 'true');
    document.body.style.overflow = 'hidden';
    if (closeBtn) closeBtn.focus();
  }

  function close() {
    if (!drawer.classList.contains('is-open')) return;
    drawer.classList.remove('is-open');
    backdrop.classList.remove('is-open');
    drawer.setAttribute('aria-hidden', 'true');
    backdrop.setAttribute('aria-hidden', 'true');
    openBtn.setAttribute('aria-expanded', 'false');
    document.body.style.overflow = '';
    openBtn.focus();
  }

  openBtn.addEventListener('click', open);
  if (closeBtn) closeBtn.addEventListener('click', close);
  backdrop.addEventListener('click', close);

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') close();
  });

  return { open, close };
}

/**
 * Invokes `callback` on DOMContentLoaded, or immediately if the document is already parsed.
 * Prevents missed initialization when deferred ES module graphs finish after DOMContentLoaded.
 * @param {() => void} callback
 */
export function onDomReady(callback) {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', callback, { once: true });
  } else {
    callback();
  }
}
