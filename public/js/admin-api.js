/**
 * SARVAM 2027 — Admin Edge Function Client (Phase 10)
 * Thin wrapper that calls the `admin-students` Edge Function with the signed-in
 * administrator's access token. Authorization is ALWAYS re-verified server-side
 * (JWT + active administrator_profiles + aal2); nothing here is a security boundary.
 */

import { getCurrentSession, invokeEdgeFunction, isSupabaseConfigured } from './supabase-client.js';

/**
 * @param {string} action
 * @param {Record<string, unknown>} [payload]
 * @returns {Promise<{ ok: boolean, status: number, code: string, message: string, data: any }>}
 */
export async function callAdminStudents(action, payload = {}) {
  if (!isSupabaseConfigured()) {
    return {
      ok: false,
      status: 0,
      code: 'SUPABASE_NOT_CONFIGURED',
      message: 'Supabase is not configured.',
      data: null,
    };
  }
  const session = await getCurrentSession();
  if (!session?.access_token) {
    return {
      ok: false,
      status: 401,
      code: 'SESSION_REQUIRED',
      message: 'Administrator session expired. Please sign in again.',
      data: null,
    };
  }
  return invokeEdgeFunction(
    'admin-students',
    { action, ...payload },
    { accessToken: session.access_token, timeoutMs: 60000 }
  );
}

/**
 * Calls the MFA-protected `admin-festival` Edge Function (Phase 11).
 * @param {string} action
 * @param {Record<string, unknown>} [payload]
 * @returns {Promise<{ ok: boolean, status: number, code: string, message: string, data: any }>}
 */
export async function callAdminFestival(action, payload = {}) {
  if (!isSupabaseConfigured()) {
    return {
      ok: false,
      status: 0,
      code: 'SUPABASE_NOT_CONFIGURED',
      message: 'Supabase is not configured.',
      data: null,
    };
  }
  const session = await getCurrentSession();
  if (!session?.access_token) {
    return {
      ok: false,
      status: 401,
      code: 'SESSION_REQUIRED',
      message: 'Administrator session expired. Please sign in again.',
      data: null,
    };
  }
  return invokeEdgeFunction(
    'admin-festival',
    { action, ...payload },
    { accessToken: session.access_token, timeoutMs: 60000 }
  );
}

/**
 * Calls the MFA-protected `admin-results` Edge Function (Phase 12).
 * @param {string} action
 * @param {Record<string, unknown>} [payload]
 * @returns {Promise<{ ok: boolean, status: number, code: string, message: string, data: any }>}
 */
export async function callAdminResults(action, payload = {}) {
  return callSignedAdminFunction('admin-results', action, payload);
}

/** Calls the MFA-protected `admin-certificates` Edge Function (Phase 13). */
export async function callAdminCertificates(action, payload = {}) {
  return callSignedAdminFunction('admin-certificates', action, payload);
}

/** Calls the MFA-protected `admin-email` Edge Function (Phase 14). */
export async function callAdminEmail(action, payload = {}) {
  return callSignedAdminFunction('admin-email', action, payload);
}

/** Calls the MFA-protected `admin-content` Edge Function (Announcements, Gallery, Notifications, Settings, Status). */
export async function callAdminContent(action, payload = {}) {
  return callSignedAdminFunction('admin-content', action, payload);
}

async function callSignedAdminFunction(fnName, action, payload = {}) {
  if (!isSupabaseConfigured()) {
    return {
      ok: false,
      status: 0,
      code: 'SUPABASE_NOT_CONFIGURED',
      message: 'Supabase is not configured.',
      data: null,
    };
  }
  const session = await getCurrentSession();
  if (!session?.access_token) {
    return {
      ok: false,
      status: 401,
      code: 'SESSION_REQUIRED',
      message: 'Administrator session expired. Please sign in again.',
      data: null,
    };
  }
  return invokeEdgeFunction(
    fnName,
    { action, ...payload },
    { accessToken: session.access_token, timeoutMs: 60000 }
  );
}

/** Triggers a browser download of server-generated CSV text (already formula-safe). */
export function downloadTextFile(filename, text, mime = 'text/csv;charset=utf-8;') {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function csvCell(value) {
  const str = String(value ?? '');
  const danger = /^[\s]*[=+\-@\t\r]/.test(str);
  const safe = danger ? `'${str}` : str;
  return /[",\r\n]/.test(safe) || danger ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** Builds a formula-injection-safe CSV (used for validation / failed-record reports; no secrets). */
export function buildSafeCsv(headers, rows) {
  const lines = [headers.map(csvCell).join(',')];
  rows.forEach((r) => lines.push(r.map(csvCell).join(',')));
  return `${lines.join('\r\n')}\r\n`;
}
