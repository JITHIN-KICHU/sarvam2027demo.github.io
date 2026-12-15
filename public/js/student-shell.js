/**
 * SARVAM 2027 — Student Portal Shared Shell & Authenticated Guard (Phase 04–09)
 * Enforces authenticated activated student session protection when Supabase is configured,
 * wires genuine server-side Supabase logout, synchronizes unread badges and identity headers,
 * and mounts the shared "May I Help You" AI assistant on eligible student portal views.
 */

import { initAiAssistant } from './ai-assistant.js';
import { initMotionSystem } from './motion.js';
import { createDetailModal } from './shared-nav.js';
import {
  clearCachedStudentProfile,
  getAuthenticatedStudentProfile,
} from './student-data.js';
import {
  getSupabaseClient,
  isSupabaseConfigured,
  signOutCurrentSession,
} from './supabase-client.js';
import { createEl, createStatusModal, initMobileDrawer } from './ui.js';

function getCurrentPortalFilename() {
  try {
    const parts = window.location.pathname.split('/');
    return parts[parts.length - 1] || 'dashboard.html';
  } catch {
    return 'dashboard.html';
  }
}

/**
 * Initializes common Student Portal interactions & route protection across all 9 student pages.
 * @param {{ showAssistant?: boolean }} [options]
 */
export function initStudentShell(options = {}) {
  const { showAssistant = true } = options;
  const modal = createStatusModal();
  const drawer = initMobileDrawer();
  const detailModal = createDetailModal('portal-detail-modal');

  // Enforce authenticated activated student session on protected portal pages
  if (isSupabaseConfigured()) {
    const portalMain = document.getElementById('main-content');
    if (portalMain) {
      portalMain.style.visibility = 'hidden';
    }

    getAuthenticatedStudentProfile()
      .then(async (student) => {
        if (!student.authenticated) {
          const currentFile = getCurrentPortalFilename();
          if (student.reasonCode === 'ADMIN_ACCOUNT') {
            window.location.replace('login.html?reason=student_only');
            return;
          }
          if (student.reasonCode === 'STUDENT_NOT_ACTIVE') {
            await signOutCurrentSession();
          }
          window.location.replace(
            `login.html?reason=auth_required&redirect=${encodeURIComponent(currentFile)}`
          );
          return;
        }

        // Hide the unauthenticated standby banner once verified
        document.querySelectorAll('.portal-session-banner').forEach((banner) => {
          banner.hidden = true;
        });

        if (portalMain) {
          portalMain.style.visibility = '';
        }

        const client = await getSupabaseClient();
        if (client) {
          client.auth.onAuthStateChange((event) => {
            clearCachedStudentProfile();
            if (event === 'SIGNED_OUT') {
              window.location.replace('login.html');
            }
          });
        }
      })
      .catch(() => {
        window.location.replace('login.html?reason=auth_required');
      });
  }

  document.querySelectorAll('[data-portal-logout]').forEach((btn) => {
    btn.addEventListener('click', async (event) => {
      event.preventDefault();
      drawer.close();

      if (!isSupabaseConfigured()) {
        modal.open(
          {
            phase: 'Supabase Auth Session Pending',
            title: 'Logout Unavailable Without Active Session',
            message:
              'No live student session is active yet. Configure Supabase Auth to enable authenticated student sessions and logout.',
          },
          btn
        );
        return;
      }

      clearCachedStudentProfile();
      await signOutCurrentSession();
      window.location.replace('login.html');
    });
  });

  document.querySelectorAll('[data-backend-action]').forEach((btn) => {
    btn.addEventListener('click', (event) => {
      event.preventDefault();
      const label = btn.getAttribute('data-backend-action') || 'This action';
      modal.open(
        {
          phase: 'Festival Module Pending Next Phase',
          title: `${label} Unavailable`,
          message:
            'Programme registration, cancellation, and private certificate downloads will be activated in their upcoming festival backend phases. No records were modified.',
        },
        btn
      );
    });
  });

  if (showAssistant) {
    initAiAssistant();
  }

  initMotionSystem({ scope: 'student' });

  return { modal, drawer, detailModal };
}

/**
 * Renders an accessible SVG icon safely without raw HTML injection.
 * @param {string[]} paths
 * @returns {SVGSVGElement}
 */
export function buildIconSvg(paths) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.9');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  paths.forEach((d) => {
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  });
  return svg;
}

/**
 * Renders a reusable neutral empty state inside a portal section.
 * @param {HTMLElement|null} container
 * @param {{ title: string, copy: string, iconPaths?: string[], action?: { label: string, href: string } }} config
 */
export function renderPortalEmptyState(container, config) {
  if (!container) return;

  const box = createEl('div', { className: 'portal-empty' });
  const iconWrap = createEl('span', { className: 'portal-empty-icon', attrs: { 'aria-hidden': 'true' } });
  iconWrap.appendChild(
    buildIconSvg(
      config.iconPaths || ['M12 8v4m0 4h.01M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2Z']
    )
  );

  box.append(
    iconWrap,
    createEl('h3', { className: 'portal-empty-title', text: config.title }),
    createEl('p', { className: 'portal-empty-copy', text: config.copy })
  );

  if (config.action && config.action.href) {
    const actions = createEl('div', { className: 'portal-empty-actions' });
    actions.appendChild(
      createEl('a', {
        className: 'btn btn--outline btn--sm',
        text: config.action.label,
        attrs: { href: config.action.href },
      })
    );
    box.appendChild(actions);
  }

  container.replaceChildren(box);
}

/**
 * Updates header & identity elements cleanly from an authenticated/unauthenticated student profile.
 * Never invents names, PRNs, departments, or semesters.
 * @param {{ authenticated: boolean, name: string|null, initials: string, prn: string|null, department: string|null, semester: string|null }} student
 */
export function applyStudentIdentity(student) {
  const isAuthed = Boolean(student && student.authenticated);
  const nameText = isAuthed && student.name ? student.name : 'Student Account';
  const deptSemText =
    isAuthed && student.department && student.semester
      ? `${student.department} — ${student.semester}`
      : 'Authentication Pending';

  document.querySelectorAll('[data-student-name]').forEach((el) => {
    el.textContent = nameText;
  });
  document.querySelectorAll('[data-student-dept-sem]').forEach((el) => {
    el.textContent = deptSemText;
  });
  document.querySelectorAll('[data-student-prn]').forEach((el) => {
    el.textContent = isAuthed && student.prn ? student.prn : 'Unavailable until sign-in';
  });
  document.querySelectorAll('[data-student-initials]').forEach((el) => {
    el.textContent = isAuthed && student.initials ? student.initials : 'SP';
  });
}

/**
 * Updates unread notification badges consistently across header & sidebar.
 * @param {number} count
 */
export function applyUnreadBadge(count) {
  const safe = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  document.querySelectorAll('[data-unread-badge]').forEach((el) => {
    el.textContent = String(safe);
    el.setAttribute('data-count', String(safe));
  });
}
