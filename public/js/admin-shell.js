/**
 * SARVAM 2027 — Shared Faculty Admin Shell & AAL2 Guard Controller (Phase 05–09)
 * Builds consistent desktop-only sidebar, topbar, narrow-screen guard,
 * status/confirmation modal, tab controllers, and enforces genuine Supabase Auth
 * + trusted `administrator_profiles` + TOTP MFA (`aal2`) across all 16 admin pages.
 * Zero AI assistant inside administration. Zero default or fake admin sessions.
 */

import { ADMIN_SIDEBAR_GROUPS } from './admin-data.js';
import {
  getSupabaseClient,
  isSupabaseConfigured,
  normalizeBackendError,
  signOutCurrentSession,
} from './supabase-client.js';
import { createEl } from './ui.js';

const ICON_PATHS = Object.freeze({
  grid: ['M3 3h7v7H3z', 'M14 3h7v7h-7z', 'M3 14h7v7H3z', 'M14 14h7v7h-7z'],
  users: ['M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2', 'M9 7a4 4 0 1 0 0-8 4 4 0 0 0 0 8', 'M23 21v-2a4 4 0 0 0-3-3.87', 'M16 3.13a4 4 0 0 1 0 7.75'],
  calendar: ['M3 4h18v17H3z', 'M8 2v4', 'M16 2v4', 'M3 10h18'],
  clipboard: ['M9 2h6v4H9z', 'M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2'],
  clock: ['M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2Z', 'M12 6v6l4 2'],
  check: ['M9 11l3 3L22 4', 'M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11'],
  trophy: ['M8 21h8', 'M12 17v4', 'M7 4h10v5a5 5 0 0 1-10 0V4Z'],
  award: ['M12 14a5 5 0 1 0 0-10 5 5 0 0 0 0 10Z', 'M9 13.5 7 21l5-2.5L17 21l-2-7.5'],
  image: ['M3 3h18v18H3z', 'M8.5 8.5a1.5 1.5 0 1 0 0 .01', 'M21 15l-5-5L5 21'],
  megaphone: ['M3 11v2a1 1 0 0 0 1 1h2l4 5v-6h2l7 3V6l-7 3H4a1 1 0 0 0-1 1Z'],
  bell: ['M18 8a6 6 0 1 0-12 0c0 7-3 8-3 8h18s-3-1-3-8', 'M13.73 21a2 2 0 0 1-3.46 0'],
  mail: ['M3 5h18v14H3z', 'M3 7l9 6 9-6'],
  transfer: ['M17 1l4 4-4 4', 'M3 11V9a4 4 0 0 1 4-4h14', 'M7 23l-4-4 4-4', 'M21 13v2a4 4 0 0 1-4 4H3'],
  shield: ['M12 3l8 3v6c0 5-8 9-8 9s-8-4-8-9V6z', 'M9 12l2 2 4-5'],
  activity: ['M22 12h-4l-3 9L9 3l-3 9H2'],
  settings: ['M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z', 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z'],
  logout: ['M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4', 'M16 17l5-5-5-5', 'M21 12H9'],
  menu: ['M4 6h16', 'M4 12h16', 'M4 18h16'],
  home: ['M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z'],
  monitor: ['M2 3h20v14H2z', 'M8 21h8', 'M12 17v4'],
});

export function makeAdminIcon(name, size = 18) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.9');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  (ICON_PATHS[name] || ICON_PATHS.shield).forEach((d) => {
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  });
  return svg;
}

function computeAdminInitials(name) {
  const parts = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!parts.length) return 'FA';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

/**
 * Creates a reusable accessible modal controller inside the admin shell.
 */
function buildAdminModal() {
  const backdrop = createEl('div', {
    className: 'modal-backdrop',
    role: 'dialog',
    attrs: {
      id: 'admin-modal-backdrop',
      'aria-modal': 'true',
      'aria-hidden': 'true',
      'aria-labelledby': 'admin-modal-title',
    },
  });

  const dialog = createEl('div', { className: 'modal-dialog' });
  const header = createEl('div', { className: 'modal-header' });
  const headingWrap = createEl('div');
  const eyebrow = createEl('span', { className: 'modal-eyebrow', text: 'Faculty Administration' });
  const title = createEl('h2', {
    className: 'modal-title',
    text: 'Notice',
    attrs: { id: 'admin-modal-title' },
  });
  headingWrap.append(eyebrow, title);

  const closeBtn = createEl('button', {
    className: 'icon-btn',
    attrs: { type: 'button', 'aria-label': 'Close dialog' },
  });
  const ns = 'http://www.w3.org/2000/svg';
  const xSvg = document.createElementNS(ns, 'svg');
  xSvg.setAttribute('viewBox', '0 0 24 24');
  xSvg.setAttribute('fill', 'none');
  xSvg.setAttribute('stroke', 'currentColor');
  xSvg.setAttribute('stroke-width', '2');
  xSvg.setAttribute('stroke-linecap', 'round');
  xSvg.setAttribute('aria-hidden', 'true');
  const xp = document.createElementNS(ns, 'path');
  xp.setAttribute('d', 'M18 6 6 18M6 6l12 12');
  xSvg.appendChild(xp);
  closeBtn.replaceChildren(xSvg);

  header.append(headingWrap, closeBtn);
  const body = createEl('div', { className: 'modal-body' });
  const actions = createEl('div', { className: 'modal-actions' });
  dialog.append(header, body, actions);
  backdrop.appendChild(dialog);
  document.body.appendChild(backdrop);

  let lastTrigger = null;

  function close() {
    if (!backdrop.classList.contains('is-open')) return;
    backdrop.classList.remove('is-open');
    backdrop.setAttribute('aria-hidden', 'true');
    dialog.classList.remove('modal-dialog--lg');
    document.body.style.overflow = '';
    if (lastTrigger && typeof lastTrigger.focus === 'function') lastTrigger.focus();
    lastTrigger = null;
  }

  function open({ eyebrowText, titleText, content, buttons, large = false }, triggerEl = null) {
    lastTrigger = triggerEl || document.activeElement;
    eyebrow.textContent = eyebrowText || 'Faculty Administration';
    title.textContent = titleText || 'Notice';
    dialog.classList.toggle('modal-dialog--lg', Boolean(large));

    if (typeof content === 'string') {
      body.replaceChildren(createEl('p', { text: content }));
    } else if (content instanceof Node) {
      body.replaceChildren(content);
    } else {
      body.replaceChildren();
    }

    const actionBtns =
      buttons && buttons.length > 0
        ? buttons
        : [{ label: 'Understood', variant: 'primary', onClick: close }];
    actions.replaceChildren(
      ...actionBtns.map((b) => {
        const cls =
          b.variant === 'danger'
            ? 'btn btn--danger btn--sm'
            : b.variant === 'outline'
            ? 'btn btn--outline btn--sm'
            : 'btn btn--primary btn--sm';
        const btn = createEl('button', {
          className: cls,
          text: b.label,
          attrs: { type: 'button' },
        });
        btn.addEventListener('click', () => {
          if (typeof b.onClick === 'function') b.onClick(close);
          else close();
        });
        return btn;
      })
    );

    backdrop.classList.add('is-open');
    backdrop.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
    closeBtn.focus();
  }

  closeBtn.addEventListener('click', close);
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') close();
  });

  return { open, close };
}

/**
 * Mounts the shared desktop-only Admin Shell around `<main id="admin-main">`
 * and enforces active `administrator_profiles` + `aal2` MFA session protection.
 * @param {{ activeId: string, pageTitle: string }} config
 */
export function initAdminShell({ activeId, pageTitle }) {
  const mainEl = document.getElementById('admin-main');
  const modal = buildAdminModal();

  // Polite narrow-screen message recommending desktop or laptop (< 1024px)
  const narrowGuard = createEl('section', {
    className: 'admin-narrow-guard',
    attrs: { 'aria-label': 'Desktop screen recommended' },
  });
  const narrowCard = createEl('div', { className: 'admin-narrow-card' });
  const narrowIcon = createEl('span', { className: 'admin-narrow-icon', attrs: { 'aria-hidden': 'true' } });
  narrowIcon.appendChild(makeAdminIcon('monitor', 28));
  narrowCard.append(
    narrowIcon,
    createEl('h1', { className: 'admin-narrow-title', text: 'Desktop or Laptop Recommended' }),
    createEl('p', {
      className: 'admin-narrow-copy',
      text: 'The SARVAM 2027 Faculty Administration Dashboard is designed for desktop and laptop screens (1024px and wider) to ensure accurate student management, CSV imports, result publication, and scoring workflows.',
    }),
    createEl('a', {
      className: 'btn btn--primary btn--sm',
      text: 'Return to Public Website',
      attrs: { href: '../index.html' },
    })
  );
  narrowGuard.appendChild(narrowCard);

  // Desktop Shell Wrapper
  const app = createEl('div', { className: 'admin-app', attrs: { id: 'admin-app' } });

  // Sidebar
  const sidebar = createEl('aside', {
    className: 'admin-sidebar',
    attrs: { 'aria-label': 'Faculty administration navigation' },
  });

  const brand = createEl('a', {
    className: 'admin-sidebar-brand',
    attrs: { href: 'dashboard.html', 'aria-label': 'SARVAM 2027 Admin Dashboard' },
  });
  const brandImg = createEl('img', {
    attrs: { src: '../assets/branding/app-icon.svg', alt: '', width: '38', height: '38' },
  });
  const brandCopy = createEl('div', { className: 'admin-brand-copy' });
  brandCopy.append(
    createEl('span', { className: 'admin-brand-title', text: 'SARVAM 2027' }),
    createEl('span', { className: 'admin-brand-sub', text: 'Faculty Admin Portal' })
  );
  brand.append(brandImg, brandCopy);

  const navScroll = createEl('nav', {
    className: 'admin-sidebar-scroll',
    attrs: { 'aria-label': 'Admin sections' },
  });

  ADMIN_SIDEBAR_GROUPS.forEach((group) => {
    const groupEl = createEl('div', { className: 'admin-nav-group' });
    groupEl.appendChild(createEl('span', { className: 'admin-nav-group-label', text: group.label }));
    group.items.forEach((item) => {
      const isActive = item.id === activeId;
      const link = createEl('a', {
        className: `admin-nav-link${isActive ? ' admin-nav-link--active' : ''}`,
        attrs: {
          href: item.href,
          title: item.label,
          ...(isActive ? { 'aria-current': 'page' } : {}),
        },
      });
      link.append(makeAdminIcon(item.icon, 18), createEl('span', { text: item.label }));
      groupEl.appendChild(link);
    });
    navScroll.appendChild(groupEl);
  });

  const sidebarFooter = createEl('div', { className: 'admin-sidebar-footer' });
  const profileMini = createEl('div', { className: 'admin-profile-mini' });
  const avatarEl = createEl('span', {
    className: 'admin-avatar',
    text: 'FA',
    attrs: { 'aria-hidden': 'true' },
  });
  const profileNameEl = createEl('span', { className: 'admin-profile-name', text: 'Faculty Admin' });
  const profileRoleEl = createEl('span', { className: 'admin-profile-role', text: 'Verifying MFA...' });
  const profileText = createEl('div', { className: 'admin-profile-text' });
  profileText.append(profileNameEl, profileRoleEl);
  profileMini.append(avatarEl, profileText);

  const publicLink = createEl('a', {
    className: 'admin-nav-link',
    attrs: { href: '../index.html', title: 'Public Website' },
  });
  publicLink.append(makeAdminIcon('home', 18), createEl('span', { text: 'Public Website' }));

  const logoutBtn = createEl('button', {
    className: 'admin-nav-link',
    attrs: { type: 'button', title: 'Logout' },
  });
  logoutBtn.append(makeAdminIcon('logout', 18), createEl('span', { text: 'Logout' }));
  logoutBtn.addEventListener('click', async () => {
    if (!isSupabaseConfigured()) {
      modal.open(
        {
          eyebrowText: 'Supabase Auth Standby',
          titleText: 'Admin Logout Unavailable',
          content:
            'No live Supabase administrator session is active yet.',
        },
        logoutBtn
      );
      return;
    }

    await signOutCurrentSession();
    window.location.replace('login.html');
  });

  sidebarFooter.append(profileMini, publicLink, logoutBtn);
  sidebar.append(brand, navScroll, sidebarFooter);

  // Workspace Column
  const workspace = createEl('div', { className: 'admin-workspace' });
  const topbar = createEl('header', { className: 'admin-topbar' });
  const topLeft = createEl('div', { className: 'admin-topbar-left' });

  const collapseBtn = createEl('button', {
    className: 'admin-collapse-btn',
    attrs: {
      id: 'admin-sidebar-toggle',
      type: 'button',
      'aria-label': 'Toggle sidebar width',
      'aria-expanded': 'true',
    },
  });
  collapseBtn.appendChild(makeAdminIcon('menu', 18));
  collapseBtn.addEventListener('click', () => {
    const collapsed = app.classList.toggle('is-collapsed');
    collapseBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
  });

  topLeft.append(collapseBtn, createEl('h1', { className: 'admin-page-heading', text: pageTitle }));

  const topRight = createEl('div', { className: 'admin-topbar-right' });
  const authStatusBtn = createEl('a', {
    className: 'btn btn--outline btn--sm',
    text: 'Admin Login',
    attrs: { href: 'login.html' },
  });
  topRight.append(
    authStatusBtn,
    createEl('a', { className: 'btn btn--soft btn--sm', text: 'Public Site', attrs: { href: '../index.html' } })
  );

  topbar.append(topLeft, topRight);

  // Admin Auth Gate banner (hidden automatically once AAL2 MFA session is verified)
  const gate = createEl('div', { className: 'admin-gate-banner', role: 'status' });
  const gateCopy = createEl('div', { className: 'admin-gate-copy' });
  const gateIcon = createEl('span', { className: 'admin-gate-icon', attrs: { 'aria-hidden': 'true' } });
  gateIcon.appendChild(makeAdminIcon('shield', 18));
  const gateTextWrap = createEl('div');
  gateTextWrap.append(
    createEl('p', {
      className: 'admin-gate-title',
      text: 'Faculty Admin Authorization & MFA Required',
    }),
    createEl('p', {
      className: 'admin-gate-text',
      text: 'Production administration requires authenticated faculty login, Supabase TOTP MFA (AAL2), and server-enforced Row Level Security.',
    })
  );
  gateCopy.append(gateIcon, gateTextWrap);
  gate.append(
    gateCopy,
    createEl('a', { className: 'btn btn--primary btn--sm', text: 'Admin Login', attrs: { href: 'login.html' } })
  );

  if (mainEl) {
    mainEl.prepend(gate);
    workspace.append(topbar, mainEl);
  }

  const skipLink = createEl('a', {
    className: 'skip-link',
    text: 'Skip to main content',
    attrs: { href: '#admin-main' },
  });

  app.append(sidebar, workspace);
  document.body.prepend(skipLink, narrowGuard, app);

  // Enforce authenticated active administrator + AAL2 MFA on all 16 admin dashboard routes
  let ready = Promise.resolve(false);
  if (isSupabaseConfigured()) {
    app.style.visibility = 'hidden';

    ready = (async () => {
      try {
        const client = await getSupabaseClient();
        if (!client) {
          window.location.replace('login.html?error=auth_required');
          return false;
        }

        const { data: userRes, error: userErr } = await client.auth.getUser();
        if (userErr || !userRes?.user) {
          window.location.replace('login.html?error=auth_required');
          return false;
        }

        const { data: adminProfile, error: profErr } = await client
          .from('administrator_profiles')
          .select('id, full_name, email, admin_role, department_code, account_status')
          .eq('auth_user_id', userRes.user.id)
          .eq('account_status', 'active')
          .maybeSingle();

        if (profErr) {
          const norm = normalizeBackendError(profErr);
          await signOutCurrentSession();
          window.location.replace(
            norm.code === 'SCHEMA_NOT_APPLIED'
              ? 'login.html?error=schema_pending'
              : 'login.html?error=auth_required'
          );
          return false;
        }

        // Prevent unauthorized student or deactivated admin access
        if (!adminProfile) {
          await signOutCurrentSession();
          window.location.replace('login.html?error=unauthorized_admin');
          return false;
        }

        // Enforce Authentication Assurance Level 2 (TOTP MFA verified)
        const { data: aalData } = await client.auth.mfa.getAuthenticatorAssuranceLevel();
        if (aalData?.currentLevel !== 'aal2') {
          window.location.replace('mfa.html');
          return false;
        }

        // Verified active administrator at AAL2!
        gate.hidden = true;
        avatarEl.textContent = computeAdminInitials(adminProfile.full_name);
        profileNameEl.textContent = adminProfile.full_name;
        profileRoleEl.textContent =
          adminProfile.admin_role === 'chief_coordinator'
            ? 'Chief Coordinator • AAL2'
            : 'Faculty Admin • AAL2';

        const verifiedBadge = createEl('span', {
          className: 'btn btn--soft btn--sm',
          text: 'MFA Verified (AAL2)',
          attrs: { 'aria-label': 'Multi-factor authentication verified at AAL2' },
        });
        authStatusBtn.replaceWith(verifiedBadge);

        app.style.visibility = '';

        client.auth.onAuthStateChange((event) => {
          if (event === 'SIGNED_OUT') {
            window.location.replace('login.html');
          }
        });
        return true;
      } catch {
        window.location.replace('login.html?error=auth_required');
        return false;
      }
    })();
  } else {
    profileRoleEl.textContent = 'Auth & MFA Pending';
  }

  // Bind generic phase-boundary operational controls (Phase 10+ CRUD modules)
  document.querySelectorAll('[data-admin-pending]').forEach((btn) => {
    btn.addEventListener('click', (event) => {
      event.preventDefault();
      const action = btn.getAttribute('data-admin-pending') || 'This administrative action';
      modal.open(
        {
          eyebrowText: 'Upcoming Festival Management Phase',
          titleText: `${action} Scheduled for Phase 10+`,
          content:
            'Administrator authentication and MFA enforcement are connected in Phase 09. Operational CRUD workflows (student provisioning, programmes, scoring, certificates, and broadcasts) belong to Phase 10+.',
        },
        btn
      );
    });
  });

  // Bind accessible tab groups (`[data-tab-group]`)
  document.querySelectorAll('[data-tab-group]').forEach((group) => {
    const groupName = group.getAttribute('data-tab-group');
    const tabs = group.querySelectorAll('[data-tab-target]');
    tabs.forEach((tab) => {
      tab.addEventListener('click', () => {
        const targetId = tab.getAttribute('data-tab-target');
        tabs.forEach((t) => {
          const active = t === tab;
          t.classList.toggle('is-active', active);
          t.setAttribute('aria-selected', active ? 'true' : 'false');
        });
        document.querySelectorAll(`[data-tab-panel="${groupName}"]`).forEach((panel) => {
          panel.hidden = panel.id !== targetId;
        });
      });
    });
  });

  return { modal, ready };
}
