-- =============================================================================
-- SARVAM 2027 — Migration 16: Phase 14 Brevo Email Automation & Notifications
-- Government Polytechnic College, Ezhukone
--
-- Scope:
--   1. Extends `public.email_queue` & `public.email_delivery_logs` to separate
--      provider acceptance (`accepted`) from webhook-confirmed delivery (`delivered`),
--      retry scheduling (`retry_scheduled`), and permanent failure (`permanently_failed`).
--   2. Adds optional category controls to `public.festival_settings` while keeping
--      security & mandatory emails permanently enabled.
--   3. Adds `public.email_webhook_events` (`ENABLE + FORCE RLS`) for replay-safe
--      Brevo transactional delivery webhook tracking.
--   4. Adds atomic `FOR UPDATE SKIP LOCKED` queue claiming RPC (`claim_email_queue_batch`)
--      with stale-worker recovery & priority ordering (`critical_security > high > standard`).
--   5. Adds replay-safe webhook event processor (`apply_brevo_webhook_event`).
--   6. Confirms student ownership UPDATE RLS on `public.notifications` for Mark-as-Read.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Optional Festival Email Policy Controls on `public.festival_settings`
-- -----------------------------------------------------------------------------
ALTER TABLE public.festival_settings
  ADD COLUMN IF NOT EXISTS email_opt_registration_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS email_opt_schedule_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS email_opt_announcements_enabled boolean NOT NULL DEFAULT false;

-- -----------------------------------------------------------------------------
-- 2. Extend `public.email_templates`, `public.email_queue`, `public.email_delivery_logs`
-- -----------------------------------------------------------------------------
ALTER TABLE public.email_templates
  DROP CONSTRAINT IF EXISTS chk_email_tpl_category;

ALTER TABLE public.email_templates
  ADD CONSTRAINT chk_email_tpl_category CHECK (
    email_category IN (
      'account_verification',
      'password_recovery',
      'password_reset_confirmation',
      'password_change_confirmation',
      'results_publication',
      'certificate_publication',
      'registration_confirmation',
      'schedule_update',
      'programme_cancellation',
      'announcement_notice'
    )
  );

ALTER TABLE public.email_queue
  DROP CONSTRAINT IF EXISTS chk_email_queue_category,
  DROP CONSTRAINT IF EXISTS chk_email_queue_status;

ALTER TABLE public.email_queue
  ADD CONSTRAINT chk_email_queue_category CHECK (
    email_category IN (
      'account_verification',
      'password_recovery',
      'password_reset_confirmation',
      'password_change_confirmation',
      'results_publication',
      'certificate_publication',
      'registration_confirmation',
      'schedule_update',
      'programme_cancellation',
      'announcement_notice'
    )
  ),
  ADD CONSTRAINT chk_email_queue_status CHECK (
    delivery_status IN (
      'queued',
      'processing',
      'accepted',
      'sent',
      'delivered',
      'retry_scheduled',
      'failed',
      'permanently_failed',
      'cancelled'
    )
  );

ALTER TABLE public.email_queue
  ADD COLUMN IF NOT EXISTS provider_message_id text,
  ADD COLUMN IF NOT EXISTS claimed_by text,
  ADD COLUMN IF NOT EXISTS claimed_at timestamptz,
  ADD COLUMN IF NOT EXISTS accepted_at timestamptz,
  ADD COLUMN IF NOT EXISTS confirmed_delivered_at timestamptz,
  ADD COLUMN IF NOT EXISTS provider_event_status text;

CREATE INDEX IF NOT EXISTS idx_email_queue_provider_msg
  ON public.email_queue (provider_message_id)
  WHERE provider_message_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_email_queue_claim_ready
  ON public.email_queue (delivery_status, next_attempt_at, priority_tier);

ALTER TABLE public.email_delivery_logs
  DROP CONSTRAINT IF EXISTS chk_email_log_outcome;

ALTER TABLE public.email_delivery_logs
  ADD CONSTRAINT chk_email_log_outcome CHECK (
    delivery_outcome IN ('accepted', 'sent', 'delivered', 'bounced', 'blocked', 'rate_limited', 'failed')
  );

-- Seed optional templates if missing (idempotent; mandatory templates seeded in Migration 10)
INSERT INTO public.email_templates (email_category, is_mandatory, is_enabled, subject_template, body_text_template)
VALUES
  (
    'programme_cancellation',
    false,
    true,
    'SARVAM 2027 — Programme Schedule Cancellation Notice',
    'Dear {{student_name}}, the programme {{programme_name}} has been cancelled or rescheduled by faculty. Check the official SARVAM 2027 schedule for updates.'
  ),
  (
    'announcement_notice',
    false,
    false,
    'SARVAM 2027 — Official Festival Announcement',
    'Dear {{student_name}}, a new official SARVAM 2027 announcement has been published by Government Polytechnic College, Ezhukone. Sign in to the student portal to view details.'
  )
ON CONFLICT (email_category) DO NOTHING;

-- -----------------------------------------------------------------------------
-- 3. Replay-Safe Brevo Webhook Event Deduplication Table (ENABLE + FORCE RLS)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.email_webhook_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_dedup_key text NOT NULL UNIQUE,
  provider_message_id text NOT NULL,
  event_type text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.email_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_webhook_events FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS email_webhook_events_admin_read ON public.email_webhook_events;
CREATE POLICY email_webhook_events_admin_read
  ON public.email_webhook_events FOR SELECT
  TO authenticated
  USING (public.is_mfa_verified_admin());

-- -----------------------------------------------------------------------------
-- 4. Atomic Queue Claiming RPC (`FOR UPDATE SKIP LOCKED` + Stale Worker Recovery)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.claim_email_queue_batch(
  p_worker_id text,
  p_batch_size integer DEFAULT 15
)
RETURNS SETOF public.email_queue
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_limit integer := GREATEST(1, LEAST(30, COALESCE(p_batch_size, 15)));
  v_pause_optional boolean := false;
  v_opt_reg boolean := true;
  v_opt_sched boolean := true;
  v_opt_ann boolean := false;
BEGIN
  IF current_user <> 'service_role' AND NOT public.is_mfa_verified_admin() THEN
    RAISE EXCEPTION 'Authorized worker or MFA-verified administrator required.' USING ERRCODE = '42501';
  END IF;

  SELECT
    COALESCE(emergency_pause_non_essential, false),
    COALESCE(email_opt_registration_enabled, true),
    COALESCE(email_opt_schedule_enabled, true),
    COALESCE(email_opt_announcements_enabled, false)
  INTO v_pause_optional, v_opt_reg, v_opt_sched, v_opt_ann
  FROM public.festival_settings
  WHERE id = 1;

  -- Recover interrupted jobs stuck in `processing` for > 5 minutes
  UPDATE public.email_queue
  SET delivery_status = 'retry_scheduled',
      claimed_by = NULL,
      claimed_at = NULL,
      next_attempt_at = now(),
      last_error = COALESCE(last_error, 'Recovered after interrupted worker execution'),
      updated_at = now()
  WHERE delivery_status = 'processing'
    AND claimed_at IS NOT NULL
    AND claimed_at < now() - interval '5 minutes';

  RETURN QUERY
  WITH eligible AS (
    SELECT q.id
    FROM public.email_queue AS q
    WHERE q.delivery_status IN ('queued', 'retry_scheduled')
      AND q.next_attempt_at <= now()
      AND q.retry_count < q.max_retries
      AND (
        q.email_category IN (
          'account_verification',
          'password_recovery',
          'password_reset_confirmation',
          'password_change_confirmation',
          'results_publication',
          'certificate_publication'
        )
        OR (
          NOT v_pause_optional
          AND (
            (q.email_category = 'registration_confirmation' AND v_opt_reg)
            OR (q.email_category IN ('schedule_update', 'programme_cancellation') AND v_opt_sched)
            OR (q.email_category = 'announcement_notice' AND v_opt_ann)
          )
        )
      )
    ORDER BY
      CASE q.priority_tier
        WHEN 'critical_security' THEN 1
        WHEN 'high' THEN 2
        ELSE 3
      END ASC,
      q.next_attempt_at ASC,
      q.created_at ASC
    LIMIT v_limit
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.email_queue AS q
  SET delivery_status = 'processing',
      claimed_by = COALESCE(NULLIF(btrim(p_worker_id), ''), 'worker'),
      claimed_at = now(),
      updated_at = now()
  FROM eligible
  WHERE q.id = eligible.id
  RETURNING q.*;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_email_queue_batch(text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.claim_email_queue_batch(text, integer) TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 5. Replay-Safe Brevo Transactional Webhook Event Processor
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.apply_brevo_webhook_event(
  p_provider_message_id text,
  p_event_type text,
  p_event_dedup_key text,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_evt text := lower(btrim(COALESCE(p_event_type, '')));
  v_msg_id text := btrim(COALESCE(p_provider_message_id, ''));
  v_queue record;
  v_log_outcome text;
  v_next_status text;
BEGIN
  IF current_user <> 'service_role' THEN
    RAISE EXCEPTION 'Service role required for webhook processing.' USING ERRCODE = '42501';
  END IF;

  IF v_msg_id = '' OR v_evt = '' THEN
    RETURN jsonb_build_object('applied', false, 'reason', 'missing_fields');
  END IF;

  -- Replay protection
  INSERT INTO public.email_webhook_events (event_dedup_key, provider_message_id, event_type)
  VALUES (COALESCE(NULLIF(btrim(p_event_dedup_key), ''), v_msg_id || ':' || v_evt), v_msg_id, v_evt)
  ON CONFLICT (event_dedup_key) DO NOTHING;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('applied', false, 'duplicate', true);
  END IF;

  SELECT *
  INTO v_queue
  FROM public.email_queue
  WHERE provider_message_id = v_msg_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('applied', false, 'reason', 'message_not_found');
  END IF;

  IF v_evt = 'delivered' THEN
    v_next_status := 'delivered';
    v_log_outcome := 'delivered';
  ELSIF v_evt IN ('hard_bounce', 'soft_bounce', 'invalid_email') THEN
    v_next_status := 'permanently_failed';
    v_log_outcome := 'bounced';
  ELSIF v_evt IN ('blocked', 'spam', 'unsubscribed') THEN
    v_next_status := 'permanently_failed';
    v_log_outcome := 'blocked';
  ELSIF v_evt IN ('error', 'deferred') THEN
    v_next_status := 'failed';
    v_log_outcome := 'failed';
  ELSE
    RETURN jsonb_build_object('applied', false, 'reason', 'ignored_event');
  END IF;

  UPDATE public.email_queue
  SET delivery_status = v_next_status,
      provider_event_status = v_evt,
      confirmed_delivered_at = CASE WHEN v_next_status = 'delivered' THEN now() ELSE confirmed_delivered_at END,
      delivered_at = CASE WHEN v_next_status = 'delivered' THEN COALESCE(delivered_at, now()) ELSE delivered_at END,
      last_error = CASE WHEN v_next_status <> 'delivered' THEN COALESCE(NULLIF(btrim(p_reason), ''), 'Brevo event: ' || v_evt) ELSE last_error END,
      updated_at = now()
  WHERE id = v_queue.id;

  INSERT INTO public.email_delivery_logs (
    email_queue_id,
    attempt_number,
    provider_name,
    provider_message_id,
    delivery_outcome,
    http_status,
    error_summary
  )
  VALUES (
    v_queue.id,
    GREATEST(1, v_queue.retry_count),
    'brevo',
    v_msg_id,
    v_log_outcome,
    200,
    CASE WHEN v_next_status <> 'delivered' THEN COALESCE(NULLIF(btrim(p_reason), ''), 'Webhook event: ' || v_evt) ELSE NULL END
  );

  RETURN jsonb_build_object('applied', true, 'queueId', v_queue.id, 'status', v_next_status);
END;
$$;

REVOKE ALL ON FUNCTION public.apply_brevo_webhook_event(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.apply_brevo_webhook_event(text, text, text, text) TO service_role;

-- -----------------------------------------------------------------------------
-- 6. Student Notification Ownership Update Policy (Mark as Read / Mark All Read)
-- -----------------------------------------------------------------------------
DROP POLICY IF EXISTS notifications_student_mark_read ON public.notifications;
CREATE POLICY notifications_student_mark_read
  ON public.notifications FOR UPDATE
  TO authenticated
  USING (recipient_student_id = public.current_activated_student_id())
  WITH CHECK (recipient_student_id = public.current_activated_student_id());

COMMIT;
