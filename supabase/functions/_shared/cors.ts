/**
 * SARVAM 2027 — Shared Edge Function CORS & JSON Response Helpers (Phase 09)
 * Enforces strict origin validation against `APP_BASE_URL` and local development ports.
 */

const LOCAL_ORIGIN_RE = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i;

function normalizeOrigin(raw: string | undefined | null): string {
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return '';
  }
}

export function resolveCorsHeaders(req: Request): Record<string, string> {
  const requestOrigin = normalizeOrigin(req.headers.get('origin'));
  const configuredAppOrigin = normalizeOrigin(Deno.env.get('APP_BASE_URL'));

  let allowedOrigin = configuredAppOrigin || 'http://localhost:8080';

  if (requestOrigin) {
    if (configuredAppOrigin && requestOrigin === configuredAppOrigin) {
      allowedOrigin = requestOrigin;
    } else if (LOCAL_ORIGIN_RE.test(requestOrigin)) {
      allowedOrigin = requestOrigin;
    }
  }

  return {
    'Access-Control-Allow-Origin': allowedOrigin,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
}

export function jsonResponse(
  req: Request,
  status: number,
  payload: Record<string, unknown>,
  extraHeaders: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      ...resolveCorsHeaders(req),
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    },
  });
}
