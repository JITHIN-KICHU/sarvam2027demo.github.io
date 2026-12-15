-- =============================================================================
-- SARVAM 2027 — Phase 09 Authentication, Token Cutoff & 6-Role RLS Test Suite
-- =============================================================================
-- Run inside Supabase SQL Editor (Development / Staging project) AFTER applying
-- Migrations 01 through 11 (`20261213090100_phase09_auth_security_controls.sql`).
-- Executes entirely inside `BEGIN; ... ROLLBACK;` so ZERO synthetic records persist.
--
-- Verifies all 6 required Section 11 actor contexts & Section 5 token invariants:
--   1. Anonymous public user (`anon`) -> blocked from all private student/admin tables
--   2. Unactivated student (`pending_activation` / `otp_pending`) -> 0 private rows
--   3. Activated student presenting a STALE pre-activation JWT (`iat < min_valid_token_iat`) -> BLOCKED
--   4. Activated student presenting a fresh post-activation JWT (`iat >= min_valid_token_iat`) -> reads own profile/certs/notifs ONLY; cross-student read, academic UPDATE, & admin self-assignment BLOCKED
--   5. Inactive student (`account_status = 'inactive'`) -> 0 private rows
--   6. Administrator at `aal1` (without MFA) vs `aal2` (with verified TOTP MFA) -> `aal1` BLOCKED from management & `record_admin_mfa_verification()`; `aal2` PERMITTED & audited
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_auth_student_1 uuid := '11111111-1111-4111-8111-111111111101';
  v_auth_student_2 uuid := '22222222-2222-4222-8222-222222222202';
  v_auth_inactive  uuid := '33333333-3333-4333-8333-333333333303';
  v_auth_admin     uuid := '44444444-4444-4444-8444-444444444404';
  v_stu_1_id       uuid;
  v_stu_2_id       uuid;
  v_stu_inact_id   uuid;
  v_admin_id       uuid;
  v_prog_cat_id    uuid;
  v_prog_id        uuid;
  v_count          integer;
  v_rl_allowed     boolean;
BEGIN
  -- Seed transient auth.users stubs inside rolled-back transaction
  INSERT INTO auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  VALUES
    (v_auth_student_1, 'authenticated', 'authenticated', 'stu1.test@gpcezhukone.ac.in', '{}'::jsonb, '{}'::jsonb, now(), now()),
    (v_auth_student_2, 'authenticated', 'authenticated', 'stu2.test@gpcezhukone.ac.in', '{}'::jsonb, '{}'::jsonb, now(), now()),
    (v_auth_inactive,  'authenticated', 'authenticated', 'inact.test@gpcezhukone.ac.in', '{}'::jsonb, '{}'::jsonb, now(), now()),
    (v_auth_admin,     'authenticated', 'authenticated', 'admin.test@gpcezhukone.ac.in', '{}'::jsonb, '{}'::jsonb, now(), now());

  -- Student 1 starts UNACTIVATED (simulating shared temporary password stage)
  INSERT INTO public.student_profiles (
    auth_user_id, prn, full_name, department_code, semester, registered_email,
    account_status, activation_status, min_valid_token_iat
  )
  VALUES (
    v_auth_student_1, 'TEST09001', 'Test Student One', 'CHE', 'S4', 'stu1.test@gpcezhukone.ac.in',
    'pending_activation', 'otp_pending', 0
  )
  RETURNING id INTO v_stu_1_id;

  -- Student 2 is ACTIVATED with min_valid_token_iat = 1797175200
  INSERT INTO public.student_profiles (
    auth_user_id, prn, full_name, department_code, semester, registered_email,
    account_status, activation_status, email_verified_at, activated_at, min_valid_token_iat
  )
  VALUES (
    v_auth_student_2, 'TEST09002', 'Test Student Two', 'EE', 'S2', 'stu2.test@gpcezhukone.ac.in',
    'active', 'activated', now(), now(), 1797175200
  )
  RETURNING id INTO v_stu_2_id;

  -- Student 3 was previously activated, then DEACTIVATED (`inactive`)
  INSERT INTO public.student_profiles (
    auth_user_id, prn, full_name, department_code, semester, registered_email,
    account_status, activation_status, email_verified_at, activated_at, deactivated_at, min_valid_token_iat
  )
  VALUES (
    v_auth_inactive, 'TEST09003', 'Inactive Student', 'ME', 'S6', 'inact.test@gpcezhukone.ac.in',
    'inactive', 'activated', now(), now(), now(), 1797175200
  )
  RETURNING id INTO v_stu_inact_id;

  -- Active Faculty Administrator (MFA Mandatory)
  INSERT INTO public.administrator_profiles (
    auth_user_id, full_name, email, admin_role, department_code, account_status, mfa_required
  )
  VALUES (
    v_auth_admin, 'Test Faculty Coordinator', 'admin.test@gpcezhukone.ac.in', 'faculty_admin', 'CHE', 'active', true
  )
  RETURNING id INTO v_admin_id;

  -- Seed a sample published certificate owned strictly by Student 2
  SELECT id INTO v_prog_cat_id FROM public.programme_categories WHERE slug = 'music' LIMIT 1;
  INSERT INTO public.programmes (
    slug, name, category_id, participation_type, min_group_size, max_group_size,
    registration_status, publication_status
  )
  VALUES ('test-classical-vocal', 'Test Classical Vocal', v_prog_cat_id, 'individual', 1, 1, 'closed', 'published')
  RETURNING id INTO v_prog_id;

  INSERT INTO public.certificates (
    certificate_number, student_id, programme_id, certificate_type,
    student_name_var, programme_name_var,
    storage_object_path, generation_status, approval_status, publication_status, is_revoked, published_at
  )
  VALUES (
    'SARVAM-2027-TEST-0001', v_stu_2_id, v_prog_id, 'participation',
    'Test Student Two', 'Test Classical Vocal',
    '2027/EE/test-cert.pdf', 'generated', 'approved', 'published', false, now()
  );

  -- Verify rate-limit RPC works under service_role
  SELECT allowed INTO v_rl_allowed
  FROM public.consume_auth_rate_limit(
    'test_login',
    '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    1,
    60,
    60
  );
  IF v_rl_allowed IS NOT TRUE THEN
    RAISE EXCEPTION 'First rate-limit hit should be allowed';
  END IF;

  SELECT allowed INTO v_rl_allowed
  FROM public.consume_auth_rate_limit(
    'test_login',
    '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    1,
    60,
    60
  );
  IF v_rl_allowed IS NOT FALSE THEN
    RAISE EXCEPTION 'Second rate-limit hit exceeding p_max_hits=1 must be blocked';
  END IF;

  -- ===========================================================================
  -- ACTOR 1: Anonymous Public User (`anon`)
  -- ===========================================================================
  EXECUTE 'SET LOCAL ROLE anon';
  PERFORM set_config('request.jwt.claims', '{}', true);

  BEGIN
    SELECT COUNT(*) INTO v_count FROM public.student_profiles;
    RAISE EXCEPTION 'SECURITY FAILURE: anon was permitted to query student_profiles!';
  EXCEPTION
    WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    SELECT COUNT(*) INTO v_count FROM public.account_activation;
    RAISE EXCEPTION 'SECURITY FAILURE: anon was permitted to query account_activation!';
  EXCEPTION
    WHEN insufficient_privilege THEN NULL;
  END;

  -- ===========================================================================
  -- ACTOR 2: Unactivated Student (Temporary Password Session Before OTP + Setup)
  -- ===========================================================================
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config(
    'request.jwt.claims',
    json_build_object('sub', v_auth_student_1::text, 'role', 'authenticated', 'aal', 'aal1', 'iat', 1797175100)::text,
    true
  );

  SELECT COUNT(*) INTO v_count FROM public.student_profiles;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'SECURITY FAILURE: Unactivated student read % student_profiles rows!', v_count;
  END IF;

  SELECT COUNT(*) INTO v_count FROM public.certificates;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'SECURITY FAILURE: Unactivated student read % certificate rows!', v_count;
  END IF;

  -- ===========================================================================
  -- ACTOR 3: Activated Student Replaying Stale Pre-Activation JWT (`iat < cutoff`)
  -- ===========================================================================
  EXECUTE 'RESET ROLE';
  UPDATE public.student_profiles
  SET account_status = 'active',
      activation_status = 'activated',
      email_verified_at = now(),
      activated_at = now(),
      min_valid_token_iat = 1797175200
  WHERE id = v_stu_1_id;

  EXECUTE 'SET LOCAL ROLE authenticated';
  -- Replay pre-activation JWT issued at iat = 1797175100 (< 1797175200)
  PERFORM set_config(
    'request.jwt.claims',
    json_build_object('sub', v_auth_student_1::text, 'role', 'authenticated', 'aal', 'aal1', 'iat', 1797175100)::text,
    true
  );

  SELECT COUNT(*) INTO v_count FROM public.student_profiles;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'SECURITY FAILURE: Pre-activation JWT token gained access after activation!';
  END IF;

  -- ===========================================================================
  -- ACTOR 4: Activated Student With Fresh Post-Activation JWT (`iat >= cutoff`)
  -- ===========================================================================
  PERFORM set_config(
    'request.jwt.claims',
    json_build_object('sub', v_auth_student_1::text, 'role', 'authenticated', 'aal', 'aal1', 'iat', 1797175205)::text,
    true
  );

  SELECT COUNT(*) INTO v_count FROM public.student_profiles;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Expected activated Student 1 to read exactly 1 own profile row, got %', v_count;
  END IF;

  -- Cross-student private certificate check: Student 1 must see 0 of Student 2's certificates
  SELECT COUNT(*) INTO v_count FROM public.certificates;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'SECURITY FAILURE: Student 1 accessed Student 2 private certificate!';
  END IF;

  -- Student 1 cannot modify official academic fields (PRN, full_name, department_code, semester)
  UPDATE public.student_profiles SET semester = 'S6' WHERE id = v_stu_1_id;
  -- With zero student UPDATE policy, RLS silently matches 0 rows or raises; verify unchanged:
  SELECT COUNT(*) INTO v_count FROM public.student_profiles WHERE id = v_stu_1_id AND semester = 'S6';
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'SECURITY FAILURE: Student modified official semester!';
  END IF;

  -- Student 1 cannot self-assign administrator privileges
  BEGIN
    INSERT INTO public.administrator_profiles (auth_user_id, full_name, email, admin_role)
    VALUES (v_auth_student_1, 'Rogue Student', 'stu1.test@gpcezhukone.ac.in', 'faculty_admin');
    RAISE EXCEPTION 'SECURITY FAILURE: Student inserted into administrator_profiles!';
  EXCEPTION
    WHEN insufficient_privilege THEN NULL;
  END;

  -- Student 2 with valid post-activation JWT reads own published certificate
  PERFORM set_config(
    'request.jwt.claims',
    json_build_object('sub', v_auth_student_2::text, 'role', 'authenticated', 'aal', 'aal1', 'iat', 1797175210)::text,
    true
  );
  SELECT COUNT(*) INTO v_count FROM public.certificates;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Expected Student 2 to read 1 own certificate, got %', v_count;
  END IF;

  -- ===========================================================================
  -- ACTOR 5: Inactive Student (`account_status = 'inactive'`)
  -- ===========================================================================
  PERFORM set_config(
    'request.jwt.claims',
    json_build_object('sub', v_auth_inactive::text, 'role', 'authenticated', 'aal', 'aal1', 'iat', 1797175220)::text,
    true
  );
  SELECT COUNT(*) INTO v_count FROM public.student_profiles;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'SECURITY FAILURE: Inactive student read % profile rows!', v_count;
  END IF;

  -- ===========================================================================
  -- ACTOR 6A: Administrator WITHOUT MFA (`aal1`)
  -- ===========================================================================
  PERFORM set_config(
    'request.jwt.claims',
    json_build_object('sub', v_auth_admin::text, 'role', 'authenticated', 'aal', 'aal1', 'iat', 1797175230)::text,
    true
  );

  -- Can read own administrator_profiles row for MFA gate check, NOT student directory
  SELECT COUNT(*) INTO v_count FROM public.student_profiles;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'SECURITY FAILURE: Non-MFA (aal1) admin read student_profiles!';
  END IF;

  BEGIN
    PERFORM public.record_admin_mfa_verification();
    RAISE EXCEPTION 'SECURITY FAILURE: Non-MFA (aal1) admin executed record_admin_mfa_verification()!';
  EXCEPTION
    WHEN insufficient_privilege THEN NULL;
  END;

  -- ===========================================================================
  -- ACTOR 6B: Administrator WITH Verified TOTP MFA (`aal2`)
  -- ===========================================================================
  PERFORM set_config(
    'request.jwt.claims',
    json_build_object('sub', v_auth_admin::text, 'role', 'authenticated', 'aal', 'aal2', 'iat', 1797175240)::text,
    true
  );

  SELECT COUNT(*) INTO v_count FROM public.student_profiles;
  IF v_count < 3 THEN
    RAISE EXCEPTION 'Expected MFA-verified (aal2) admin to read student directory, got %', v_count;
  END IF;

  PERFORM public.record_admin_mfa_verification();

  SELECT COUNT(*) INTO v_count
  FROM public.audit_logs
  WHERE admin_id = v_admin_id
    AND action_type = 'admin_mfa_verified';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Expected 1 admin_mfa_verified audit log entry, got %', v_count;
  END IF;

  EXECUTE 'RESET ROLE';
  RAISE NOTICE 'PHASE 09 VERIFICATION PASSED: All 6 actor contexts, pre-activation token cutoff, rate limits, and MFA audit controls enforced.';
END;
$$;

ROLLBACK;
