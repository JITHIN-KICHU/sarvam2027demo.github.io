/**
 * SARVAM 2027 — Brevo Transactional Email Worker, Webhook & Faculty Console (Phase 14)
 * Government Polytechnic College, Ezhukone
 *
 * Endpoint: POST /functions/v1/admin-email
 *
 * Security & Reliability Guarantees:
 * - Preserves Phase 09 security email dispatcher (`_shared/brevo.ts`).
 * - Sender display name defaults strictly to `SARVAM 2027 — GPC Ezhukone`.
 * - Separates provider acceptance (`accepted`) from webhook-confirmed delivery (`delivered`).
 * - Atomic batch claiming via `claim_email_queue_batch` (`FOR UPDATE SKIP LOCKED`), bounded
 *   batches (`<= 15`), exponential backoff (`2m -> 10m -> 30m`), max retry enforcement.
 * - Brevo webhook verifies configured `BREVO_WEBHOOK_SECRET` (constant-time) and deduplicates replays.
 * - Admin actions independently require valid JWT + active `administrator_profiles` + `aal2` MFA.
 * - Never exposes `BREVO_API_KEY` or sends unrestricted mass emails.
 */

import { createClient } from 'npm:@supabase/supabase-js@2';
import { isBrevoConfigured } from '../_shared/brevo.ts';
import { jsonResponse, resolveCorsHeaders } from '../_shared/cors.ts';
import { decodeJwtPayload, timingSafeEqualHex } from '../_shared/crypto.ts';
import { renderFestivalEmail } from '../_shared/email-templates.ts';

const RETRY_BACKOFF_MINUTES = [2, 10, 30];
const DEFAULT_SENDER_NAME = 'SARVAM 2027 — GPC Ezhukone';

function getServerEnv() {
  const supabaseUrl = (Deno.env.get('SUPABASE_URL') || '').trim().replace(/\/+$/, '');
  const secretKey = (
    Deno.env.get('SUPABASE_SECRET_KEY') ||
    Deno.env.get('SB_SECRET_KEY') ||
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ||
    ''
  ).trim();
  const brevoApiKey = (Deno.env.get('BREVO_API_KEY') || '').trim();
  const senderEmail = (Deno.env.get('BREVO_SENDER_EMAIL') || '').trim();
  const senderName = (Deno.env.get('BREVO_SENDER_NAME') || DEFAULT_SENDER_NAME).trim() || DEFAULT_SENDER_NAME;
  const appBaseUrl = (Deno.env.get('APP_BASE_URL') || '').trim();
  const webhookSecret = (Deno.env.get('BREVO_WEBHOOK_SECRET') || '').trim();
  const cronSecret = (Deno.env.get('EMAIL_WORKER_CRON_SECRET') || '').trim();
  return { supabaseUrl, secretKey, brevoApiKey, senderEmail, senderName, appBaseUrl, webhookSecret, cronSecret };
}

function extractBearerJwt(req: Request): string {
  const raw = req.headers.get('authorization') || '';
  if (!/^Bearer\s+/i.test(raw)) return '';
  return raw.replace(/^Bearer\s+/i, '').trim();
}

async function requireMfaVerifiedAdmin(
  req: Request,
  // deno-lint-ignore no-explicit-any
  adminClient: any
) {
  const jwt = extractBearerJwt(req);
  if (!jwt) {
    return { admin: null, errorResponse: jsonResponse(req, 401, { code: 'UNAUTHORIZED', message: 'Administrator authentication required.' }) };
  }
  const { data: userData, error: userErr } = await adminClient.auth.getUser(jwt);
  if (userErr || !userData?.user) {
    return { admin: null, errorResponse: jsonResponse(req, 401, { code: 'SESSION_INVALID', message: 'Administrator session expired.' }) };
  }
  const payload = decodeJwtPayload(jwt);
  const aal = typeof payload?.aal === 'string' ? payload.aal : 'aal1';
  const { data: prof, error: profErr } = await adminClient
    .from('administrator_profiles')
    .select('id, full_name, email, account_status')
    .eq('auth_user_id', userData.user.id)
    .maybeSingle();

  if (profErr) return { admin: null, errorResponse: jsonResponse(req, 503, { code: 'DATABASE_UNAVAILABLE', message: 'Database unavailable.' }) };
  if (!prof || prof.account_status !== 'active') {
    return { admin: null, errorResponse: jsonResponse(req, 403, { code: 'ADMIN_AUTHORIZATION_REQUIRED', message: 'Active administrator privileges required.' }) };
  }
  if (aal !== 'aal2') {
    return { admin: null, errorResponse: jsonResponse(req, 403, { code: 'MFA_REQUIRED', message: 'TOTP MFA (AAL2) required before email administration.' }) };
  }
  return { admin: { authUserId: userData.user.id, adminId: prof.id, fullName: prof.full_name }, errorResponse: null };
}

async function fetchGenuineBrevoQuota(brevoApiKey: string) {
  if (!isBrevoConfigured()) {
    return { connected: false, planType: null, creditsRemaining: null, note: 'Brevo API key or verified sender not configured.' };
  }
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), 5000);
  try {
    const res = await fetch('https://api.brevo.com/v3/account', {
      method: 'GET',
      signal: ctrl.signal,
      headers: { accept: 'application/json', 'api-key': brevoApiKey },
    });
    clearTimeout(tid);
    if (!res.ok) {
      return {
        connected: false,
        planType: null,
        creditsRemaining: null,
        note: res.status === 403 ? 'Brevo API key does not include Account Read permission (Transactional Email only).' : `Brevo account query HTTP ${res.status}`,
      };
    }
    const data = await res.json();
    // deno-lint-ignore no-explicit-any
    const plans = Array.isArray(data?.plan) ? data.plan : [];
    // deno-lint-ignore no-explicit-any
    const emailPlan = plans.find((p: any) => p.type === 'free' || p.type === 'subscription' || p.type === 'payAsYouGo') || plans[0] || null;
    return {
      connected: true,
      planType: emailPlan?.type || 'configured',
      creditsRemaining: typeof emailPlan?.credits === 'number' ? emailPlan.credits : null,
      note: typeof emailPlan?.credits === 'number'
        ? `Live Brevo plan (${emailPlan.type}): ${emailPlan.credits} email credits remaining`
        : 'Brevo connected; verify daily sending quota in Brevo dashboard.',
    };
  } catch {
    clearTimeout(tid);
    return { connected: false, planType: null, creditsRemaining: null, note: 'Unable to reach Brevo account API.' };
  }
}

async function processClaimedEmailBatch(
  // deno-lint-ignore no-explicit-any
  adminClient: any,
  env: ReturnType<typeof getServerEnv>,
  workerId: string,
  batchSize = 10
) {
  if (!isBrevoConfigured()) {
    return { configured: false, processed: 0, accepted: 0, retryScheduled: 0, permanentlyFailed: 0 };
  }

  const { data: jobs, error: claimErr } = await adminClient.rpc('claim_email_queue_batch', {
    p_worker_id: workerId,
    p_batch_size: Math.max(1, Math.min(15, batchSize)),
  });

  if (claimErr || !Array.isArray(jobs) || jobs.length === 0) {
    return { configured: true, processed: 0, accepted: 0, retryScheduled: 0, permanentlyFailed: 0 };
  }

  const { data: tplRows } = await adminClient
    .from('email_templates')
    .select('email_category, subject_template, body_text_template');

  const tplMap = new Map<string, { subject_template: string; body_text_template: string }>();
  for (const t of tplRows || []) tplMap.set(t.email_category, t);

  let accepted = 0;
  let retryScheduled = 0;
  let permanentlyFailed = 0;

  for (const job of jobs) {
    const attemptNumber = Number(job.retry_count || 0) + 1;
    const rendered = renderFestivalEmail(
      job.email_category,
      job.template_variables || {},
      tplMap.get(job.email_category) || null,
      env.appBaseUrl
    );

    const ctrl = new AbortController();
    const tid = setTimeout(() => ctrl.abort(), 10000);

    try {
      const res = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        signal: ctrl.signal,
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          'api-key': env.brevoApiKey,
        },
        body: JSON.stringify({
          sender: { name: env.senderName, email: env.senderEmail },
          to: [{ email: job.recipient_email, name: String(job.template_variables?.student_name || 'Student') }],
          subject: rendered.subject,
          textContent: rendered.textContent,
          htmlContent: rendered.htmlContent,
          tags: ['sarvam-2027', job.email_category],
          headers: { 'X-SARVAM-Idempotency-Key': String(job.idempotency_key) },
        }),
      });
      clearTimeout(tid);

      let providerMessageId: string | null = null;
      try {
        const json = await res.json();
        if (json && typeof json.messageId === 'string') providerMessageId = json.messageId;
      } catch {
        // Ignore non-JSON body
      }

      if (res.status >= 200 && res.status < 300) {
        // Distinguish provider acceptance (`accepted`) from confirmed delivery (`delivered` via webhook)
        accepted += 1;
        await adminClient
          .from('email_queue')
          .update({
            delivery_status: 'accepted',
            provider_message_id: providerMessageId,
            accepted_at: new Date().toISOString(),
            retry_count: attemptNumber,
            last_error: null,
            claimed_by: null,
            claimed_at: null,
            updated_at: new Date().toISOString(),
          })
          .eq('id', job.id);

        await adminClient.from('email_delivery_logs').insert({
          email_queue_id: job.id,
          attempt_number: attemptNumber,
          provider_name: 'brevo',
          provider_message_id: providerMessageId,
          delivery_outcome: 'accepted',
          http_status: res.status,
          error_summary: null,
        });
      } else {
        const isTransient = res.status === 429 || res.status >= 500;
        const canRetry = isTransient && attemptNumber < Number(job.max_retries || 3);
        const backoffMin = RETRY_BACKOFF_MINUTES[Math.min(attemptNumber - 1, RETRY_BACKOFF_MINUTES.length - 1)];
        const nextStatus = canRetry ? 'retry_scheduled' : 'permanently_failed';
        if (canRetry) retryScheduled += 1;
        else permanentlyFailed += 1;

        await adminClient
          .from('email_queue')
          .update({
            delivery_status: nextStatus,
            retry_count: attemptNumber,
            next_attempt_at: new Date(Date.now() + backoffMin * 60 * 1000).toISOString(),
            last_error: `Brevo HTTP ${res.status}`,
            claimed_by: null,
            claimed_at: null,
            updated_at: new Date().toISOString(),
          })
          .eq('id', job.id);

        await adminClient.from('email_delivery_logs').insert({
          email_queue_id: job.id,
          attempt_number: attemptNumber,
          provider_name: 'brevo',
          provider_message_id: providerMessageId,
          delivery_outcome: res.status === 429 ? 'rate_limited' : 'failed',
          http_status: res.status,
          error_summary: `Provider HTTP ${res.status}`,
        });
      }
    } catch {
      clearTimeout(tid);
      // Ambiguous network timeout: do NOT blindly resend immediately; schedule safe retry or mark failed
      const canRetry = attemptNumber < Number(job.max_retries || 3);
      const backoffMin = RETRY_BACKOFF_MINUTES[Math.min(attemptNumber - 1, RETRY_BACKOFF_MINUTES.length - 1)];
      if (canRetry) retryScheduled += 1;
      else permanentlyFailed += 1;

      await adminClient
        .from('email_queue')
        .update({
          delivery_status: canRetry ? 'retry_scheduled' : 'permanently_failed',
          retry_count: attemptNumber,
          next_attempt_at: new Date(Date.now() + backoffMin * 60 * 1000).toISOString(),
          last_error: 'Ambiguous network timeout — inspect Brevo logs before manual resend',
          claimed_by: null,
          claimed_at: null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', job.id);

      await adminClient.from('email_delivery_logs').insert({
        email_queue_id: job.id,
        attempt_number: attemptNumber,
        provider_name: 'brevo',
        delivery_outcome: 'failed',
        http_status: 0,
        error_summary: 'Network timeout contacting Brevo API',
      });
    }
  }

  return { configured: true, processed: jobs.length, accepted, retryScheduled, permanentlyFailed };
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: resolveCorsHeaders(req) });
  }
  if (req.method !== 'POST') {
    return jsonResponse(req, 405, { code: 'METHOD_NOT_ALLOWED', message: 'POST method required.' });
  }

  const env = getServerEnv();
  if (!env.supabaseUrl || !env.secretKey) {
    return jsonResponse(req, 503, { code: 'BACKEND_ENV_INCOMPLETE', message: 'Server environment is incomplete.' });
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Invalid');
  } catch {
    return jsonResponse(req, 400, { code: 'INVALID_REQUEST', message: 'Invalid JSON request body.' });
  }

  const adminClient = createClient(env.supabaseUrl, env.secretKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

  const url = new URL(req.url);
  const isWebhook = url.searchParams.get('mode') === 'webhook' || body.action === 'brevo-webhook';

  // ===========================================================================
  // 1. BREVO TRANSACTIONAL WEBHOOK (Authenticated Secret + Replay Protection)
  // ===========================================================================
  if (isWebhook) {
    const provided = (req.headers.get('x-sarvam-webhook-secret') || url.searchParams.get('secret') || '').trim();
    if (!env.webhookSecret || !provided || !timingSafeEqualHex(provided, env.webhookSecret)) {
      return jsonResponse(req, 401, { code: 'WEBHOOK_UNAUTHORIZED', message: 'Invalid webhook authentication secret.' });
    }
    const msgId = String(body['message-id'] || body.messageId || '').trim();
    const evt = String(body.event || '').trim().toLowerCase();
    const dedup = String(body.id || `${msgId}:${evt}:${body.ts_event || ''}`);
    const reason = typeof body.reason === 'string' ? body.reason.slice(0, 240) : null;

    const { data, error } = await adminClient.rpc('apply_brevo_webhook_event', {
      p_provider_message_id: msgId,
      p_event_type: evt,
      p_event_dedup_key: dedup,
      p_reason: reason,
    });
    if (error) return jsonResponse(req, 500, { code: 'WEBHOOK_ERROR', message: 'Unable to record delivery event.' });
    return jsonResponse(req, 200, { status: 'OK', result: data });
  }

  // ===========================================================================
  // 2. SCHEDULED CRON WORKER INVOCATION (Server Secret Authenticated)
  // ===========================================================================
  if (body.action === 'cron-process-queue') {
    const providedCron = (req.headers.get('x-sarvam-cron-secret') || '').trim();
    if (!env.cronSecret || !providedCron || !timingSafeEqualHex(providedCron, env.cronSecret)) {
      return jsonResponse(req, 401, { code: 'CRON_UNAUTHORIZED', message: 'Invalid cron worker secret.' });
    }
    const summary = await processClaimedEmailBatch(adminClient, env, `cron-${Date.now()}`, 15);
    return jsonResponse(req, 200, { status: 'OK', summary });
  }

  // ===========================================================================
  // 3. MANDATORY MFA-VERIFIED ADMIN GATE BEFORE ALL ADMIN EMAIL OPERATIONS
  // ===========================================================================
  const { admin, errorResponse } = await requireMfaVerifiedAdmin(req, adminClient);
  if (errorResponse || !admin) return errorResponse!;

  const action = typeof body.action === 'string' ? body.action.trim() : '';

  if (action === 'email-overview') {
    const [quota, { data: settings, error: setErr }, { data: templates }, { data: queueRows }] = await Promise.all([
      fetchGenuineBrevoQuota(env.brevoApiKey),
      adminClient
        .from('festival_settings')
        .select('emergency_pause_non_essential, email_opt_registration_enabled, email_opt_schedule_enabled, email_opt_announcements_enabled')
        .eq('id', 1)
        .maybeSingle(),
      adminClient.from('email_templates').select('*').order('is_mandatory', { ascending: false }).order('email_category', { ascending: true }),
      adminClient
        .from('email_queue')
        .select('id, recipient_email, email_category, priority_tier, delivery_status, retry_count, max_retries, provider_message_id, last_error, created_at, accepted_at, confirmed_delivered_at')
        .order('created_at', { ascending: false })
        .limit(80),
    ]);

    if (setErr) {
      return jsonResponse(req, 503, { code: 'DATABASE_UNAVAILABLE', message: 'Phase 14 email migration not applied on Supabase yet.' });
    }

    const counts = { queued: 0, processing: 0, accepted: 0, delivered: 0, retryScheduled: 0, failed: 0, permanentlyFailed: 0 };
    for (const q of queueRows || []) {
      if (q.delivery_status === 'queued') counts.queued += 1;
      else if (q.delivery_status === 'processing') counts.processing += 1;
      else if (q.delivery_status === 'accepted' || q.delivery_status === 'sent') counts.accepted += 1;
      else if (q.delivery_status === 'delivered') counts.delivered += 1;
      else if (q.delivery_status === 'retry_scheduled') counts.retryScheduled += 1;
      else if (q.delivery_status === 'permanently_failed') counts.permanentlyFailed += 1;
      else if (q.delivery_status === 'failed') counts.failed += 1;
    }

    return jsonResponse(req, 200, {
      status: 'OK',
      brevo: {
        configured: isBrevoConfigured(),
        senderName: env.senderName,
        senderDomain: env.senderEmail.includes('@') ? env.senderEmail.split('@')[1] : null,
        quota,
      },
      counts,
      settings: settings || {
        emergency_pause_non_essential: false,
        email_opt_registration_enabled: true,
        email_opt_schedule_enabled: true,
        email_opt_announcements_enabled: false,
      },
      templates: templates || [],
      queue: queueRows || [],
    });
  }

  if (action === 'save-email-policy') {
    const patch = {
      email_opt_registration_enabled: Boolean(body.registrationEnabled),
      email_opt_schedule_enabled: Boolean(body.scheduleEnabled),
      email_opt_announcements_enabled: Boolean(body.announcementsEnabled),
      emergency_pause_non_essential: Boolean(body.emergencyPauseNonEssential),
      updated_by: admin.adminId,
    };
    const { data, error } = await adminClient
      .from('festival_settings')
      .update(patch)
      .eq('id', 1)
      .select('emergency_pause_non_essential, email_opt_registration_enabled, email_opt_schedule_enabled, email_opt_announcements_enabled')
      .single();

    if (error) return jsonResponse(req, 400, { code: 'POLICY_UPDATE_FAILED', message: 'Unable to save email policy.' });
    await adminClient.from('audit_logs').insert({
      admin_id: admin.adminId,
      actor_auth_user_id: admin.authUserId,
      action_type: 'email_policy_updated',
      affected_entity: 'festival_settings',
      record_id: 'singleton_1',
      operation_outcome: 'success',
      metadata: patch,
    });
    return jsonResponse(req, 200, { status: 'OK', settings: data });
  }

  if (action === 'save-email-template') {
    const category = typeof body.emailCategory === 'string' ? body.emailCategory.trim() : '';
    const subject = typeof body.subjectTemplate === 'string' ? body.subjectTemplate.trim().slice(0, 180) : '';
    const bodyText = typeof body.bodyTextTemplate === 'string' ? body.bodyTextTemplate.trim().slice(0, 2000) : '';
    if (!category || !subject || !bodyText) {
      return jsonResponse(req, 400, { code: 'VALIDATION_ERROR', message: 'Category, subject, and plain-text body are required.' });
    }
    const { data, error } = await adminClient
      .from('email_templates')
      .update({ subject_template: subject, body_text_template: bodyText, updated_by: admin.adminId })
      .eq('email_category', category)
      .select('*')
      .single();

    if (error || !data) return jsonResponse(req, 400, { code: 'TEMPLATE_SAVE_FAILED', message: 'Unable to update email template.' });
    return jsonResponse(req, 200, { status: 'OK', template: data });
  }

  if (action === 'process-queue-batch') {
    const summary = await processClaimedEmailBatch(adminClient, env, `admin-${admin.adminId.slice(0, 8)}`, 10);
    return jsonResponse(req, 200, { status: 'OK', summary });
  }

  if (action === 'retry-failed-emails') {
    const { data, error } = await adminClient
      .from('email_queue')
      .update({
        delivery_status: 'queued',
        next_attempt_at: new Date().toISOString(),
        retry_count: 0,
        last_error: null,
      })
      .in('delivery_status', ['failed', 'retry_scheduled'])
      .select('id');

    if (error) return jsonResponse(req, 500, { code: 'RETRY_FAILED', message: 'Unable to re-queue failed emails.' });
    return jsonResponse(req, 200, { status: 'OK', requeuedCount: (data || []).length });
  }

  if (action === 'preview-template') {
    const category = typeof body.emailCategory === 'string' ? body.emailCategory.trim() : 'results_publication';
    const rendered = renderFestivalEmail(
      category,
      {
        student_name: 'Sample Student',
        programme_name: 'Classical Solo Dance',
        position_label: 'First Position',
        certificate_type: 'Achievement',
      },
      {
        subject_template: typeof body.subjectTemplate === 'string' ? body.subjectTemplate : undefined,
        body_text_template: typeof body.bodyTextTemplate === 'string' ? body.bodyTextTemplate : undefined,
      },
      env.appBaseUrl
    );
    return jsonResponse(req, 200, { status: 'OK', preview: rendered });
  }

  return jsonResponse(req, 400, { code: 'UNKNOWN_ACTION', message: `Unsupported email admin action: ${action || '(empty)'}` });
});
