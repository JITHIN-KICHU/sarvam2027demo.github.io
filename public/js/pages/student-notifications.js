/**
 * SARVAM 2027 — Student Notifications Controller (Phase 14)
 * Connects `student/notifications.html` to RLS-protected `public.notifications`:
 *   - All / Unread filter tabs & 6 category filter chips
 *   - Ownership-verified Mark as Read & Mark All as Read
 *   - Safe relative navigation links (results, certificates, schedule, participation)
 */

import { formatIstDateTime, sanitizeCount } from '../data-service.js';
import {
  fetchStudentNotificationsData,
  markAllStudentNotificationsRead,
  markStudentNotificationRead,
} from '../student-data.js';
import {
  applyStudentIdentity,
  applyUnreadBadge,
  initStudentShell,
  renderPortalEmptyState,
} from '../student-shell.js';
import { createEl } from '../ui.js';

const SAFE_ACTION_PREFIXES = ['student/', '../', 'dashboard.html', 'scores.html', 'certificates.html', 'schedule.html', 'participation.html'];

function resolveSafePortalHref(actionPath) {
  const clean = String(actionPath || '').trim();
  if (!clean || /^javascript:|^data:|^https?:\/\//i.test(clean)) return null;
  if (clean.startsWith('student/')) return clean.replace(/^student\//, '');
  if (SAFE_ACTION_PREFIXES.some((p) => clean.startsWith(p))) return clean;
  return null;
}

async function initStudentNotificationsPage() {
  initStudentShell({ showAssistant: true });
  const data = await fetchStudentNotificationsData();
  applyStudentIdentity(data.student);

  const unreadEl = document.getElementById('notif-unread-count');
  const readTabs = document.querySelectorAll('[data-read-filter]');
  const typeChipsWrap = document.getElementById('notif-type-chips');
  const container = document.getElementById('notifications-container');
  const markAllBtn = document.getElementById('btn-mark-all-read');

  const state = {
    read: 'all',
    type: 'all',
    items: data.notifications || [],
  };

  function syncUnreadCounters() {
    const unread = state.items.filter((n) => !n.read).length;
    if (unreadEl) unreadEl.textContent = String(sanitizeCount(unread));
    applyUnreadBadge(unread);
    if (markAllBtn) markAllBtn.disabled = unread === 0;
  }

  function renderTypeChips() {
    if (!typeChipsWrap) return;
    const allTypes = [{ key: 'all', label: 'All Categories' }, ...data.types];
    const frag = document.createDocumentFragment();
    allTypes.forEach((item) => {
      const btn = createEl('button', {
        className: `filter-chip${state.type === item.key ? ' is-active' : ''}`,
        text: item.label,
        attrs: { type: 'button', 'aria-pressed': state.type === item.key ? 'true' : 'false' },
      });
      btn.addEventListener('click', () => {
        state.type = item.key;
        renderTypeChips();
        renderNotifications();
      });
      frag.appendChild(btn);
    });
    typeChipsWrap.replaceChildren(frag);
  }

  function renderNotifications() {
    if (!container) return;
    const filtered = state.items.filter((n) => {
      const matchesRead = state.read === 'all' || !n.read;
      const matchesType = state.type === 'all' || n.type === state.type;
      return matchesRead && matchesType;
    });

    if (filtered.length === 0) {
      renderPortalEmptyState(container, {
        title: 'No notifications to display',
        copy: 'Registration updates, schedule changes, published results, certificate availability, security alerts, and official festival announcements will appear here once available.',
        action: { label: 'View Public Announcements', href: '../announcements.html' },
      });
      return;
    }

    const list = createEl('div', { className: 'stack-col' });
    filtered.forEach((n) => {
      const card = createEl('article', {
        className: 'portal-card',
        attrs: { style: n.read ? 'opacity:0.86;' : 'border-left:4px solid var(--color-primary);' },
      });
      const head = createEl('div', { className: 'portal-card-head' });
      head.append(
        createEl('h3', { className: 'portal-card-title', text: n.title }),
        createEl('span', {
          className: n.read ? 'status-pill status-pill--completed' : 'status-pill status-pill--pending',
          text: n.read ? 'Read' : 'Unread',
        })
      );

      const bodyP = createEl('p', { className: 'field-hint', text: n.message });
      const metaP = createEl('p', {
        className: 'field-hint',
        text: `${n.type.toUpperCase()} • ${formatIstDateTime(n.createdAt) || 'Recent'}`,
      });

      const actions = createEl('div', { attrs: { style: 'display:flex;gap:10px;flex-wrap:wrap;margin-top:10px;' } });
      const safeHref = resolveSafePortalHref(n.actionPath);
      if (safeHref) {
        actions.appendChild(
          createEl('a', { className: 'btn btn--soft btn--sm', text: 'Open Related Page', attrs: { href: safeHref } })
        );
      }

      if (!n.read) {
        const markBtn = createEl('button', {
          className: 'btn btn--outline btn--sm',
          text: 'Mark as Read',
          attrs: { type: 'button' },
        });
        markBtn.addEventListener('click', async () => {
          markBtn.disabled = true;
          const ok = await markStudentNotificationRead(n.id);
          if (ok) {
            n.read = true;
            syncUnreadCounters();
            renderNotifications();
          } else {
            markBtn.disabled = false;
          }
        });
        actions.appendChild(markBtn);
      }

      card.append(head, bodyP, metaP, actions);
      list.appendChild(card);
    });

    container.replaceChildren(list);
  }

  readTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      state.read = tab.getAttribute('data-read-filter') || 'all';
      readTabs.forEach((t) => {
        const active = t === tab;
        t.classList.toggle('is-active', active);
        t.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      renderNotifications();
    });
  });

  if (markAllBtn) {
    markAllBtn.addEventListener('click', async () => {
      markAllBtn.disabled = true;
      const ok = await markAllStudentNotificationsRead();
      if (ok) {
        state.items.forEach((n) => {
          n.read = true;
        });
        syncUnreadCounters();
        renderNotifications();
      } else {
        syncUnreadCounters();
      }
    });
  }

  syncUnreadCounters();
  renderTypeChips();
  renderNotifications();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initStudentNotificationsPage, { once: true });
} else {
  initStudentNotificationsPage();
}
