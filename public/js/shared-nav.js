/**
 * SARVAM 2027 — Shared Navigation & Modal Shell Initializer
 * Reused across all Phase 02 public pages to prevent duplicated navigation JS.
 */

import { initAiAssistant } from './ai-assistant.js';
import { UPCOMING_DESTINATIONS } from './config.js';
import { initMotionSystem } from './motion.js';
import { createStatusModal, initMobileDrawer } from './ui.js';

/**
 * Initializes the shared status modal, mobile drawer, and upcoming-phase buttons.
 * @returns {{ modal: { open: Function, close: Function }, drawer: { open?: Function, close: Function } }}
 */
export function initPublicShell() {
  const modal = createStatusModal();
  const drawer = initMobileDrawer();

  document.querySelectorAll('[data-upcoming]').forEach((control) => {
    control.addEventListener('click', (event) => {
      event.preventDefault();
      drawer.close();
      const key = control.getAttribute('data-upcoming');
      const info = UPCOMING_DESTINATIONS[key] || {
        phase: 'Upcoming Phase',
        title: 'Feature Not Yet Available',
        message: 'This action belongs to an upcoming implementation phase.',
      };
      modal.open(info, control);
    });
  });

  // Mount shared "May I Help You" AI assistant and scroll-reveal motion on public pages only
  if (!document.body.classList.contains('auth-page')) {
    initAiAssistant();
    initMotionSystem({ scope: 'public' });
  }

  return { modal, drawer };
}

/**
 * Reusable accessible detail modal controller (for programme, result, media, or notice details).
 * @param {string} backdropId
 */
export function createDetailModal(backdropId) {
  const backdrop = document.getElementById(backdropId);
  if (!backdrop) return { open: () => {}, close: () => {} };

  const titleEl = backdrop.querySelector('[data-detail-title]');
  const eyebrowEl = backdrop.querySelector('[data-detail-eyebrow]');
  const bodyEl = backdrop.querySelector('[data-detail-body]');
  const closeBtns = backdrop.querySelectorAll('[data-detail-close]');

  let lastTrigger = null;

  function close() {
    if (!backdrop.classList.contains('is-open')) return;
    backdrop.classList.remove('is-open');
    backdrop.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
    if (lastTrigger && typeof lastTrigger.focus === 'function') {
      lastTrigger.focus();
    }
    lastTrigger = null;
  }

  function open({ eyebrow, title, contentNode }, triggerEl = null) {
    lastTrigger = triggerEl || document.activeElement;
    if (eyebrowEl) eyebrowEl.textContent = eyebrow || 'SARVAM 2027';
    if (titleEl) titleEl.textContent = title || 'Details';
    if (bodyEl && contentNode) {
      bodyEl.replaceChildren(contentNode);
    }
    backdrop.classList.add('is-open');
    backdrop.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
    const firstClose = backdrop.querySelector('[data-detail-close]');
    if (firstClose) firstClose.focus();
  }

  closeBtns.forEach((btn) => btn.addEventListener('click', close));
  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop) close();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') close();
  });

  return { open, close };
}
