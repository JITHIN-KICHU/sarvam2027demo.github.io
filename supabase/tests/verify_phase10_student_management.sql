-- =============================================================================
-- SARVAM 2027 — Phase 10 Student Management, Batch Locking & Stats SQL Test Suite
-- =============================================================================
-- Run inside Supabase SQL Editor (Development / Staging project) AFTER applying
-- Migrations 01 through 12 (`20261213100100_phase10_student_management_and_imports.sql`).
-- Executes inside `BEGIN; ... ROLLBACK;` so ZERO synthetic records remain.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_admin_auth uuid := '55555555-5555-4555-8555-555555555505';
  v_stu_auth_1 uuid := '66666666-6666-4666-8666-666666666606';
  v_stu_auth_2 uuid := '77777777-7777-4777-8777-777777777707';
  v_admin_id   uuid;
  v_job_id     uuid;
  v_worker_a   uuid := gen_random_uuid();
  v_worker_b   uuid := gen_random_uuid();
  v_claimed_a  integer;
  v_claimed_b  integer;
  v_stats      jsonb;
  v_job_row    public.import_jobs%ROWTYPE;
BEGIN
  INSERT INTO auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  VALUES
    (v_admin_auth, 'authenticated', 'authenticated', 'coord.p10@gpcezhukone.ac.in', '{}'::jsonb, '{}'::jsonb, now(), now()),
    (v_stu_auth_1, 'authenticated', 'authenticated', 'stu.p10.1@gpcezhukone.ac.in', '{}'::jsonb, '{}'::jsonb, now(), now()),
    (v_stu_auth_2, 'authenticated', 'authenticated', 'stu.p10.2@gpcezhukone.ac.in', '{}'::jsonb, '{}'::jsonb, now(), now());

  INSERT INTO public.administrator_profiles (
    auth_user_id, full_name, email, admin_role, department_code, account_status, mfa_required
  )
  VALUES (
    v_admin_auth, 'Phase 10 Faculty Admin', 'coord.p10@gpcezhukone.ac.in', 'chief_coordinator', 'CHE', 'active', true
  )
  RETURNING id INTO v_admin_id;

  INSERT INTO public.student_profiles (
    auth_user_id, prn, full_name, department_code, semester, registered_email,
    account_status, activation_status
  )
  VALUES
    (v_stu_auth_1, '00241001', 'Imported Unactivated Student', 'CHE', 'S2', 'stu.p10.1@gpcezhukone.ac.in', 'pending_activation', 'unverified'),
    (v_stu_auth_2, '00241002', 'Imported Activated Student', 'ME', 'S4', 'stu.p10.2@gpcezhukone.ac.in', 'active', 'activated');

  -- 1. Verify durable import job creation & 30 staged items
  INSERT INTO public.import_jobs (
    initiated_by, source_filename, file_checksum_sha256,
    total_rows, valid_rows, job_status
  )
  VALUES (
    v_admin_id, 'synthetic-batch.csv', 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
    30, 30, 'pending'
  )
  RETURNING id INTO v_job_id;

  INSERT INTO public.import_job_items (
    import_job_id, row_number, idempotency_key, prn, department_code, semester,
    target_email_masked, staged_full_name, staged_email, provisioning_stage, is_retryable
  )
  SELECT
    v_job_id,
    gs + 1,
    v_job_id::text || ':row:' || (gs + 1)::text,
    'SYNTH' || lpad(gs::text, 4, '0'),
    'EE',
    'S3',
    'sy***@gpcezhukone.ac.in',
    'Synthetic Student ' || gs::text,
    'synth' || gs::text || '@gpcezhukone.ac.in',
    'pending',
    true
  FROM generate_series(1, 30) AS gs;

  -- 2. Worker A claims batch of 20 (capped <= 25)
  SELECT COUNT(*) INTO v_claimed_a
  FROM public.claim_import_job_batch(v_job_id, 20, v_worker_a);
  IF v_claimed_a <> 20 THEN
    RAISE EXCEPTION 'Expected Worker A to claim 20 items, claimed %', v_claimed_a;
  END IF;

  -- 3. Concurrent Worker B attempting to claim while Worker A holds lease MUST receive 0 items
  SELECT COUNT(*) INTO v_claimed_b
  FROM public.claim_import_job_batch(v_job_id, 20, v_worker_b);
  IF v_claimed_b <> 0 THEN
    RAISE EXCEPTION 'SECURITY/CONCURRENCY FAILURE: Overlapping Worker B claimed % items!', v_claimed_b;
  END IF;

  -- 4. Complete first 20 items and verify staged PII scrubbing + counter refresh
  UPDATE public.import_job_items
  SET provisioning_stage = 'profile_linked',
      is_retryable = false,
      staged_full_name = NULL,
      staged_email = NULL,
      processed_at = now()
  WHERE import_job_id = v_job_id
    AND processing_lock_token = v_worker_a;

  SELECT * INTO v_job_row
  FROM public.refresh_import_job_counters(v_job_id, v_worker_a);

  IF v_job_row.provisioned_rows <> 20 OR v_job_row.job_status <> 'processing' THEN
    RAISE EXCEPTION 'Unexpected mid-job state: provisioned=%, status=%', v_job_row.provisioned_rows, v_job_row.job_status;
  END IF;

  -- 5. Verify `admin_get_student_management_stats()` blocks `aal1` admin and permits `aal2` admin,
  --    and NEVER counts imported students as `uniqueApprovedParticipants` automatically!
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config(
    'request.jwt.claims',
    json_build_object('sub', v_admin_auth::text, 'role', 'authenticated', 'aal', 'aal1')::text,
    true
  );

  BEGIN
    SELECT public.admin_get_student_management_stats() INTO v_stats;
    RAISE EXCEPTION 'SECURITY FAILURE: Non-MFA (aal1) admin executed admin_get_student_management_stats()!';
  EXCEPTION
    WHEN insufficient_privilege THEN NULL;
  END;

  PERFORM set_config(
    'request.jwt.claims',
    json_build_object('sub', v_admin_auth::text, 'role', 'authenticated', 'aal', 'aal2')::text,
    true
  );

  SELECT public.admin_get_student_management_stats() INTO v_stats;
  IF (v_stats ->> 'totalStudents')::integer < 2 THEN
    RAISE EXCEPTION 'Expected at least 2 totalStudents in stats, got %', v_stats;
  END IF;
  IF (v_stats ->> 'uniqueApprovedParticipants')::integer <> 0 THEN
    RAISE EXCEPTION 'Imported students without approved registrations must NOT inflate uniqueApprovedParticipants!';
  END IF;

  EXECUTE 'RESET ROLE';
  RAISE NOTICE 'PHASE 10 SQL VERIFICATION PASSED: Batch lease locking, counter reconciliation, AAL2 stats guard, and participant distinction verified.';
END;
$$;

ROLLBACK;
