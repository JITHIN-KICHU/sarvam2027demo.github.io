/**
 * SARVAM 2027 — Brevo Transactional Security Email Dispatcher (Phase 09)
 * Sends single-use activation OTPs, password recovery links, and password reset/change
 * confirmation notices via Brevo API while recording secret-free delivery telemetry in
 * `public.email_queue` and `public.email_delivery_logs`.
 *
 * SECURITY & HONESTY INVARIANTS:
 * - Never writes OTPs, passwords, or recovery tokens into `email_queue.template_variables`
 *   or `email_delivery_logs` (enforced also by PostgreSQL `chk_email_queue_no_secrets`).
 * - Never claims an email was sent when `BREVO_API_KEY` or `BREVO_SENDER_EMAIL` is missing
 *   or still set to a placeholder.
 */

export type SecurityEmailCategory =
  | 'account_verification'
  | 'password_recovery'
  | 'password_reset_confirmation'
  | 'password_change_confirmation';

export interface BrevoDispatchInput {
  // deno-lint-ignore no-explicit-any
  adminClient: any;
  idempotencyKey: string;
  recipientStudentId?: string | null;
  recipientEmail: string;
  recipientName: string;
  emailCategory: SecurityEmailCategory;
  subject: string;
  textContent: string;
  htmlContent: string;
  safeQueueVariables?: Record<string, string>;
}

export interface BrevoDispatchResult {
  sent: boolean;
  configured: boolean;
  rateLimited: boolean;
  httpStatus: number;
  errorCode: string | null;
}

function isPlaceholder(val: string): boolean {
  if (!val) return true;
  return /replace[-_]|placeholder|your[-_]verified[-_]domain|example\.com/i.test(val);
}

export function isBrevoConfigured(): boolean {
  const apiKey = (Deno.env.get('BREVO_API_KEY') || '').trim();
  const senderEmail = (Deno.env.get('BREVO_SENDER_EMAIL') || '').trim();
  if (isPlaceholder(apiKey) || isPlaceholder(senderEmail)) return false;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(senderEmail)) return false;
  return true;
}

export async function dispatchSecurityEmail(input: BrevoDispatchInput): Promise<BrevoDispatchResult> {
  const apiKey = (Deno.env.get('BREVO_API_KEY') || '').trim();
  const senderEmail = (Deno.env.get('BREVO_SENDER_EMAIL') || '').trim();
  const senderName = (Deno.env.get('BREVO_SENDER_NAME') || 'SARVAM 2027 — GPC Ezhukone').trim();

  if (!isBrevoConfigured()) {
    return {
      sent: false,
      configured: false,
      rateLimited: false,
      httpStatus: 0,
      errorCode: 'BREVO_NOT_CONFIGURED',
    };
  }

  // Strip any forbidden keys defensively before inserting into `public.email_queue`
  const safeVars: Record<string, string> = {};
  for (const [k, v] of Object.entries(input.safeQueueVariables || {})) {
    if (!/password|otp|token|secret|key/i.test(k)) {
      safeVars[k] = String(v).slice(0, 160);
    }
  }

  let queueId: string | null = null;
  try {
    const { data: queueRow } = await input.adminClient
      .from('email_queue')
      .insert({
        idempotency_key: input.idempotencyKey,
        recipient_student_id: input.recipientStudentId || null,
        recipient_email: input.recipientEmail,
        email_category: input.emailCategory,
        priority_tier: 'critical_security',
        template_variables: safeVars,
        delivery_status: 'processing',
        retry_count: 0,
        max_retries: 2,
      })
      .select('id')
      .maybeSingle();

    queueId = queueRow?.id || null;
  } catch {
    // Do not block critical security email if telemetry insert conflicts on idempotency retry
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 8000);

  try {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'accept': 'application/json',
        'content-type': 'application/json',
        'api-key': apiKey,
      },
      body: JSON.stringify({
        sender: { name: senderName, email: senderEmail },
        to: [{ email: input.recipientEmail, name: input.recipientName }],
        subject: input.subject,
        textContent: input.textContent,
        htmlContent: input.htmlContent,
      }),
    });

    clearTimeout(timeoutId);

    let messageId: string | null = null;
    let providerErrSummary = `Provider returned HTTP ${res.status}`;
    try {
      const body = await res.json();
      if (body && typeof body.messageId === 'string') {
        messageId = body.messageId;
      }
      if (!res.ok && body && typeof body === 'object') {
        const errCode = typeof body.code === 'string' ? body.code : '';
        const errMsg = typeof body.message === 'string' ? body.message : '';
        const combined = [errCode, errMsg].filter(Boolean).join(': ').replace(/xkeysib-[^\s"']+/gi, '[REDACTED]');
        if (combined) {
          const shape = res.status === 401
            ? ` [keyLen=${apiKey.length}, xkeysib=${apiKey.startsWith('xkeysib-')}, hasQuoteOrEq=${/["'=]/.test(apiKey)}]`
            : '';
          providerErrSummary = `HTTP ${res.status} (${combined.slice(0, 140)})${shape}`;
        }
      }
    } catch {
      // Ignore non-JSON error bodies
    }

    const isSuccess = res.status >= 200 && res.status < 300;
    const isRateLimited = res.status === 429;
    const outcome = isSuccess ? 'sent' : isRateLimited ? 'rate_limited' : 'failed';

    if (queueId) {
      await input.adminClient
        .from('email_queue')
        .update({
          delivery_status: isSuccess ? 'sent' : 'failed',
          delivered_at: isSuccess ? new Date().toISOString() : null,
          retry_count: 1,
          last_error: isSuccess ? null : providerErrSummary,
        })
        .eq('id', queueId);

      await input.adminClient.from('email_delivery_logs').insert({
        email_queue_id: queueId,
        attempt_number: 1,
        provider_name: 'brevo',
        provider_message_id: messageId,
        delivery_outcome: outcome,
        http_status: res.status,
        error_summary: isSuccess ? null : providerErrSummary,
      });
    }

    return {
      sent: isSuccess,
      configured: true,
      rateLimited: isRateLimited,
      httpStatus: res.status,
      errorCode: isSuccess ? null : isRateLimited ? 'EMAIL_RATE_LIMITED' : 'EMAIL_PROVIDER_ERROR',
    };
  } catch {
    clearTimeout(timeoutId);

    if (queueId) {
      await input.adminClient
        .from('email_queue')
        .update({
          delivery_status: 'failed',
          retry_count: 1,
          last_error: 'Brevo network timeout or connection error',
        })
        .eq('id', queueId);

      await input.adminClient.from('email_delivery_logs').insert({
        email_queue_id: queueId,
        attempt_number: 1,
        provider_name: 'brevo',
        delivery_outcome: 'failed',
        http_status: 0,
        error_summary: 'Network timeout contacting Brevo API',
      });
    }

    return {
      sent: false,
      configured: true,
      rateLimited: false,
      httpStatus: 0,
      errorCode: 'EMAIL_NETWORK_ERROR',
    };
  }
}

export function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
