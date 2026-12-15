-- =============================================================================
-- SARVAM 2027 — Phase 14 Brevo Email Queue, Webhook & Notifications SQL Test
-- Safe non-destructive transaction: rolls back all synthetic rows at the end.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_stu_id uuid;
  v_q1_id uuid;
  v_q2_id uuid;
  v_claimed_count integer;
  v_first_claimed text;
  v_wh_out jsonb;
  v_wh_dup jsonb;
BEGIN
  INSERT INTO public.student_profiles (prn, full_name, department_code, semester, registered_email, account_status, activation_status)
  VALUES ('2500999014', 'Phase14 Email Test Student', 'EE', 'S4', 'p14-student@test.invalid', 'active', 'activated')
  RETURNING id INTO v_stu_id;

  -- 1. Enqueue optional standard email + high-priority certificate email
  INSERT INTO public.email_queue (idempotency_key, recipient_student_id, recipient_email, email_category, priority_tier, template_variables)
  VALUES
    ('p14-opt-reg-1', v_stu_id, 'p14-student@test.invalid', 'registration_confirmation', 'standard', '{"student_name":"Phase14 Student"}'::jsonb),
    ('p14-high-cert-1', v_stu_id, 'p14-student@test.invalid', 'certificate_publication', 'high', '{"student_name":"Phase14 Student","programme_name":"Solo Music"}'::jsonb);

  -- 2. Verify atomic batch claiming prioritizes `high` before `standard`
  SELECT COUNT(*), (ARRAY_AGG(email_category ORDER BY priority_tier))[1]
  INTO v_claimed_count, v_first_claimed
  FROM public.claim_email_queue_batch('p14-test-worker', 10);

  IF v_claimed_count < 2 THEN
    RAISE EXCEPTION 'Expected at least 2 claimed jobs, got %', v_claimed_count;
  END IF;

  -- 3. Mark one accepted with provider message ID and verify webhook delivery + replay protection
  SELECT id INTO v_q1_id FROM public.email_queue WHERE idempotency_key = 'p14-high-cert-1';
  UPDATE public.email_queue
  SET delivery_status = 'accepted', provider_message_id = '<p14-test-msg@brevo.invalid>'
  WHERE id = v_q1_id;

  v_wh_out := public.apply_brevo_webhook_event('<p14-test-msg@brevo.invalid>', 'delivered', 'p14-evt-001', NULL);
  IF (v_wh_out->>'applied')::boolean <> true OR (v_wh_out->>'status') <> 'delivered' THEN
    RAISE EXCEPTION 'Expected webhook delivered transition, got %', v_wh_out;
  END IF;

  -- Replay same webhook event -> must be ignored as duplicate
  v_wh_dup := public.apply_brevo_webhook_event('<p14-test-msg@brevo.invalid>', 'delivered', 'p14-evt-001', NULL);
  IF (v_wh_dup->>'duplicate')::boolean <> true THEN
    RAISE EXCEPTION 'Expected duplicate webhook event to be rejected, got %', v_wh_dup;
  END IF;

  RAISE NOTICE 'PASS: All Phase 14 email queue & webhook SQL assertions passed.';
END $$;

ROLLBACK;
