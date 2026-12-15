/**
 * SARVAM 2027 — Faculty Admin Data Contracts & Constants (Phase 05 Frontend-Only)
 * All operational metrics return neutral zero / unavailable states.
 * ZERO fabricated students, programmes, scores, audit logs, delivery reports,
 * or fictional healthy system statuses.
 */

import { OFFICIAL_DEPARTMENTS, PROGRAMME_CATEGORIES } from './config.js';
import {
  getSupabaseClient,
  isSupabaseConfigured,
  normalizeBackendError,
} from './supabase-client.js';

export { getSupabaseClient, isSupabaseConfigured, normalizeBackendError };

export const ADMIN_DEPARTMENTS = OFFICIAL_DEPARTMENTS; // Strictly CHE, EE, ME only.

export const VALID_SEMESTERS = Object.freeze(['S1', 'S2', 'S3', 'S4', 'S5', 'S6']);

export const ADMIN_SIDEBAR_GROUPS = Object.freeze([
  {
    label: 'Overview',
    items: [{ id: 'dashboard', label: 'Dashboard', href: 'dashboard.html', icon: 'grid' }],
  },
  {
    label: 'Festival Management',
    items: [
      { id: 'students', label: 'Students', href: 'students.html', icon: 'users' },
      { id: 'programmes', label: 'Programmes', href: 'programmes.html', icon: 'calendar' },
      { id: 'registrations', label: 'Registrations', href: 'registrations.html', icon: 'clipboard' },
      { id: 'schedule', label: 'Schedule', href: 'schedule.html', icon: 'clock' },
      { id: 'attendance', label: 'Attendance', href: 'attendance.html', icon: 'check' },
      { id: 'results', label: 'Results & Live Scores', href: 'results.html', icon: 'trophy' },
    ],
  },
  {
    label: 'Content Management',
    items: [
      { id: 'certificates', label: 'Certificates', href: 'certificates.html', icon: 'award' },
      { id: 'gallery', label: 'Gallery', href: 'gallery.html', icon: 'image' },
      { id: 'announcements', label: 'Announcements', href: 'announcements.html', icon: 'megaphone' },
    ],
  },
  {
    label: 'Communication',
    items: [
      { id: 'notifications', label: 'Notifications', href: 'notifications.html', icon: 'bell' },
      { id: 'email', label: 'Email Management', href: 'email.html', icon: 'mail' },
    ],
  },
  {
    label: 'System',
    items: [
      { id: 'import-export', label: 'Import & Export', href: 'import-export.html', icon: 'transfer' },
      { id: 'audit-logs', label: 'Audit Logs', href: 'audit-logs.html', icon: 'shield' },
      { id: 'system-status', label: 'System Status', href: 'system-status.html', icon: 'activity' },
      { id: 'settings', label: 'Settings', href: 'settings.html', icon: 'settings' },
    ],
  },
]);

export function getInitialAdminDashboardState() {
  return {
    authenticated: false,
    counters: {
      totalStudents: 0,
      activeAccounts: 0,
      totalProgrammes: 0,
      uniqueParticipants: 0,
      totalRegistrations: 0,
      pendingRegistrations: 0,
      publishedResults: 0,
      certificatesIssued: 0,
    },
    departments: OFFICIAL_DEPARTMENTS.map((d) => ({ ...d, points: 0 })),
    categories: PROGRAMME_CATEGORIES.map((c) => ({ ...c, art: `../${c.art}`, icon: `../${c.icon}` })),
    upcomingProgrammes: [],
    recentActivity: [],
    alerts: [],
  };
}
