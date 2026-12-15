/**
 * SARVAM 2027 — Centralized Browser-Safe Supabase Client & Edge Function Invoker (Phase 08–09)
 * Government Polytechnic College, Ezhukone
 *
 * ARCHITECTURE & SECURITY BOUNDARY:
 * - Uses ONLY browser-safe configuration (`SUPABASE_URL` + `SUPABASE_PUBLISHABLE_KEY`,
 *   or legacy public `anon` key where applicable).
 * - Actively rejects `sb_secret_*` or `service_role` privileged keys if misconfigured.
 * - Singleton initialization prevents duplicate GoTrue/Realtime client instances.
 * - Never exposes raw PostgreSQL / PostgREST internal errors or schema details publicly.
 */

import { PUBLIC_SAFE_VIEWS, SUPABASE_PUBLIC_CONFIG } from './config.js';

const SUPABASE_ESM_CDN = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';

let cachedClient = null;
let pendingInitPromise = null;

/**
 * Resolves browser-safe public Supabase configuration from `SUPABASE_PUBLIC_CONFIG`,
 * optional `<meta name="sarvam-supabase-*">` tags, or `window.__SARVAM_PUBLIC_CONFIG__`.
 *
 * @returns {{ url: string, publishableKey: string }}
 */
export function resolvePublicSupabaseConfig() {
  const runtimeCfg =
    typeof window !== 'undefined' &&
    window.__SARVAM_PUBLIC_CONFIG__ &&
    typeof window.__SARVAM_PUBLIC_CONFIG__ === 'object'
      ? window.__SARVAM_PUBLIC_CONFIG__
      : {};

  const metaUrl =
    typeof document !== 'undefined'
      ? document.querySelector('meta[name="sarvam-supabase-url"]')?.getAttribute('content') || ''
      : '';
  const metaKey =
    typeof document !== 'undefined'
      ? document
          .querySelector('meta[name="sarvam-supabase-publishable-key"]')
          ?.getAttribute('content') || ''
      : '';

  const url = String(runtimeCfg.url || metaUrl || SUPABASE_PUBLIC_CONFIG.url || '')
    .trim()
    .replace(/\/+$/, '');
  const publishableKey = String(
    runtimeCfg.publishableKey || metaKey || SUPABASE_PUBLIC_CONFIG.publishableKey || ''
  ).trim();

  return { url, publishableKey };
}

/**
 * Guards against accidental exposure of server-only secret or service-role keys in browser code.
 * @param {string} key
 * @returns {boolean}
 */
export function isForbiddenPrivilegedKey(key) {
  if (!key) return false;
  if (/^sb_secret_/i.test(key)) return true;

  const parts = key.split('.');
  if (parts.length === 3) {
    try {
      const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const payloadJson = atob(base64);
      if (/"role"\s*:\s*"service_role"/i.test(payloadJson)) {
        return true;
      }
    } catch {
      // Ignore non-JWT opaque publishable keys
    }
  }
  return false;
}

/**
 * Returns true only when a valid HTTPS/localhost Supabase URL and non-placeholder
 * browser-safe publishable key are configured.
 *
 * @returns {boolean}
 */
export function isSupabaseConfigured() {
  const { url, publishableKey } = resolvePublicSupabaseConfig();
  if (!url || !publishableKey) return false;
  if (/your-project-ref|replace_with/i.test(url) || /replace_with|placeholder/i.test(publishableKey)) {
    return false;
  }
  if (
    !/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(url) &&
    !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/i.test(url)
  ) {
    return false;
  }
  if (isForbiddenPrivilegedKey(publishableKey)) {
    return false;
  }
  return true;
}

/**
 * Maps internal Supabase / network failures to safe, understandable user messages
 * without leaking PostgreSQL constraint names, table names, or stack traces.
 *
 * @param {unknown} error
 * @param {string} [fallbackMessage]
 * @returns {{ code: string, userMessage: string }}
 */
export function normalizeBackendError(
  error,
  fallbackMessage = 'Unable to reach the festival service right now. Please try again shortly.'
) {
  const rawCode =
    error && typeof error === 'object' && 'code' in error ? String(error.code || '') : '';
  const status =
    error && typeof error === 'object' && 'status' in error ? Number(error.status) : 0;

  if (status === 429 || rawCode === 'over_request_rate_limit' || rawCode === 'over_email_send_rate_limit') {
    return {
      code: 'RATE_LIMITED',
      userMessage: 'Too many requests in a short period. Please wait a moment and try again.',
    };
  }
  if (rawCode === 'PGRST205') {
    return {
      code: 'SCHEMA_NOT_APPLIED',
      userMessage:
        'Database migrations have not been applied to the remote Supabase project yet. Apply the SQL migrations in supabase/migrations/ to enable database operations.',
    };
  }
  if (status === 400 && (rawCode === 'invalid_credentials' || rawCode === 'invalid_grant')) {
    return {
      code: 'INVALID_CREDENTIALS',
      userMessage: 'The email or password entered did not match an authorized account.',
    };
  }
  if (status === 401 || rawCode === 'PGRST301') {
    return {
      code: 'SESSION_REQUIRED',
      userMessage: 'Your session is missing or has expired. Please sign in again.',
    };
  }
  if (status === 403 || rawCode === '42501') {
    return {
      code: 'ACCESS_DENIED',
      userMessage: 'You do not have permission to perform this action.',
    };
  }
  if (rawCode === '23505') {
    return {
      code: 'DUPLICATE_RECORD',
      userMessage: 'A matching record already exists.',
    };
  }
  if (error instanceof TypeError) {
    return {
      code: 'NETWORK_ERROR',
      userMessage: 'Network connection failed. Please check your internet connection.',
    };
  }

  return {
    code: 'SERVICE_ERROR',
    userMessage: fallbackMessage,
  };
}

/**
 * Centrally initializes and returns the singleton browser-safe Supabase client.
 * Returns `null` cleanly when configuration placeholders have not been populated yet.
 *
 * @returns {Promise<object | null>}
 */
export async function getSupabaseClient() {
  if (cachedClient) return cachedClient;

  const { url, publishableKey } = resolvePublicSupabaseConfig();

  if (isForbiddenPrivilegedKey(publishableKey)) {
    throw new Error(
      'Security Configuration Error: A privileged secret/service-role key must never be used in browser JavaScript. Supply SUPABASE_PUBLISHABLE_KEY only.'
    );
  }

  if (!isSupabaseConfigured()) {
    return null;
  }

  if (!pendingInitPromise) {
    pendingInitPromise = import(SUPABASE_ESM_CDN)
      .then(({ createClient }) => {
        cachedClient = createClient(url, publishableKey, {
          db: { schema: SUPABASE_PUBLIC_CONFIG.schema },
          auth: {
            persistSession: true,
            autoRefreshToken: true,
            detectSessionInUrl: true,
          },
        });
        return cachedClient;
      })
      .catch((err) => {
        pendingInitPromise = null;
        const normalized = normalizeBackendError(err);
        throw new Error(normalized.userMessage);
      });
  }

  return pendingInitPromise;
}

/**
 * Returns the active Supabase Auth session if one exists, or null.
 * @returns {Promise<object | null>}
 */
export async function getCurrentSession() {
  if (!isSupabaseConfigured()) return null;
  try {
    const client = await getSupabaseClient();
    if (!client) return null;
    const { data, error } = await client.auth.getSession();
    if (error || !data?.session) return null;
    return data.session;
  } catch {
    return null;
  }
}

/**
 * Terminates the active Supabase Auth session cleanly on both client and server.
 * @param {'global' | 'local' | 'others'} [scope='local']
 * @returns {Promise<boolean>}
 */
export async function signOutCurrentSession(scope = 'local') {
  if (!isSupabaseConfigured()) return false;
  try {
    const client = await getSupabaseClient();
    if (!client) return false;
    await client.auth.signOut({ scope });
    return true;
  } catch {
    return false;
  }
}

const EDGE_SERVICE_LABELS = Object.freeze({
  'auth-service': 'authentication service',
  'admin-students': 'student management service',
  'admin-festival': 'programme management service',
  'admin-results': 'results & scoring service',
  'admin-certificates': 'certificate service',
  'admin-email': 'email automation service',
  'admin-content': 'content management service',
  'ai-assistant': 'AI assistant service',
});

/**
 * Invokes a Supabase Edge Function using browser-safe `SUPABASE_PUBLISHABLE_KEY`
 * and optional caller JWT (`accessToken`), returning structured status & error metadata.
 *
 * @param {string} functionName
 * @param {Record<string, unknown>} payload
 * @param {{ accessToken?: string, timeoutMs?: number }} [options]
 * @returns {Promise<{ ok: boolean, status: number, code: string, message: string, data: Record<string, any> | null }>}
 */
export async function invokeEdgeFunction(functionName, payload, options = {}) {
  const { url, publishableKey } = resolvePublicSupabaseConfig();
  const serviceLabel = EDGE_SERVICE_LABELS[functionName] || `${functionName} service`;

  if (isForbiddenPrivilegedKey(publishableKey)) {
    return {
      ok: false,
      status: 0,
      code: 'FORBIDDEN_CLIENT_KEY',
      message: 'Privileged secret keys cannot be used in browser JavaScript.',
      data: null,
    };
  }

  if (!isSupabaseConfigured()) {
    return {
      ok: false,
      status: 0,
      code: 'SUPABASE_NOT_CONFIGURED',
      message: 'Supabase public project URL and publishable key are not configured.',
      data: null,
    };
  }

  const controller = new AbortController();
  const timeoutMs = options.timeoutMs || 15000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const headers = {
      'Content-Type': 'application/json',
      apikey: publishableKey,
    };
    if (options.accessToken) {
      headers.Authorization = `Bearer ${options.accessToken}`;
    }

    const res = await fetch(`${url}/functions/v1/${encodeURIComponent(functionName)}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload || {}),
      signal: controller.signal,
    });
    clearTimeout(timer);

    let json = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }

    if (res.status === 404 && (!json || !json.code || json.code === 'NOT_FOUND')) {
      return {
        ok: false,
        status: 404,
        code: 'EDGE_FUNCTION_NOT_DEPLOYED',
        message:
          `The ${serviceLabel} (${functionName}) is not deployed on Supabase yet. Deploy supabase/functions/${functionName} to enable this operation.`,
        data: null,
      };
    }

    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        code: String(json?.code || (res.status === 429 ? 'RATE_LIMITED' : 'SERVICE_ERROR')),
        message: String(
          json?.message || `The ${serviceLabel} could not complete this request. Please try again.`
        ),
        data: json,
      };
    }

    return {
      ok: true,
      status: res.status,
      code: String(json?.status || 'OK'),
      message: String(json?.message || ''),
      data: json,
    };
  } catch (err) {
    clearTimeout(timer);
    const isTimeout = err && typeof err === 'object' && err.name === 'AbortError';
    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;

    if (isTimeout) {
      return {
        ok: false,
        status: 0,
        code: 'REQUEST_TIMEOUT',
        message: `The ${serviceLabel} took too long to respond. Please try again.`,
        data: null,
      };
    }

    if (isOffline) {
      return {
        ok: false,
        status: 0,
        code: 'NETWORK_OFFLINE',
        message: 'Your browser appears to be offline. Reconnect to the internet and try again.',
        data: null,
      };
    }

    // Cross-origin preflight failures (e.g. OPTIONS 404 on undeployed Supabase Edge Functions)
    // reject fetch() with TypeError before an HTTP status is exposed to JavaScript.
    return {
      ok: false,
      status: 0,
      code: 'EDGE_FUNCTION_UNREACHABLE',
      message: `Unable to reach the ${serviceLabel} (${functionName}). Verify that the Supabase Edge Function is deployed and CORS is configured for this origin.`,
      data: null,
    };
  }
}

/**
 * Prepared read-only query helper restricted strictly to approved public-safe views.
 *
 * @param {keyof typeof PUBLIC_SAFE_VIEWS} viewKey
 */
export async function fromPublicSafeView(viewKey) {
  const viewName = PUBLIC_SAFE_VIEWS[viewKey];
  if (!viewName) {
    throw new Error('Requested public view is not in the approved allowlist.');
  }
  const client = await getSupabaseClient();
  if (!client) return null;
  return client.from(viewName);
}

/**
 * Connectivity verification helper for Phase 08–09 setup checks.
 * Safely checks read access against `v_public_festival_settings` without exposing internals.
 *
 * @returns {Promise<{ configured: boolean, connected: boolean, message: string }>}
 */
export async function checkPublicDatabaseConnection() {
  if (!isSupabaseConfigured()) {
    return {
      configured: false,
      connected: false,
      message:
        'Supabase public URL and publishable key are not configured yet.',
    };
  }

  try {
    const query = await fromPublicSafeView('festivalSettings');
    if (!query) {
      return {
        configured: false,
        connected: false,
        message: 'Supabase client could not be initialized.',
      };
    }

    const { data, error } = await query.select('festival_name, timezone').limit(1).maybeSingle();
    if (error) {
      const safe = normalizeBackendError(error);
      return {
        configured: true,
        connected: false,
        message: safe.userMessage,
      };
    }

    return {
      configured: true,
      connected: true,
      message: `Connected to ${data?.festival_name || 'SARVAM 2027'} (${data?.timezone || 'Asia/Kolkata'}).`,
    };
  } catch (err) {
    const safe = normalizeBackendError(err);
    return {
      configured: true,
      connected: false,
      message: safe.userMessage,
    };
  }
}
