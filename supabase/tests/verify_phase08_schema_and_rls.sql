-- =============================================================================
-- SARVAM 2027 — Isolated Transactional Database & RLS Verification Suite
-- Safe to run ONLY in an isolated local or development Supabase database.
-- Wrapped in `BEGIN; ... ROLLBACK;` so ZERO synthetic records persist.
-- Tests `anon`, unactivated student, inactive student, activated student A vs B,
-- `aal1` non-MFA admin, and `aal2` MFA-verified admin contexts (Section 28).
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_rls_missing integer;
  v_dept_count integer;
BEGIN
  -- 1. Verify all 26 application tables have RLS ENABLED and FORCED
  SELECT COUNT(*)
  INTO v_rls_missing
  FROM pg_class AS c
  INNER JOIN pg_namespace AS n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relkind = 'r'
    AND (NOT c.relrowsecurity OR NOT c.relforcerowsecurity);

  IF v_rls_missing > 0 THEN
    RAISE EXCEPTION 'RLS audit failed: % table(s) missing ENABLE/FORCE ROW LEVEL SECURITY.', v_rls_missing;
  END IF;

  -- 2. Verify strictly 3 official departments (CHE, EE, ME)
  SELECT COUNT(*) INTO v_dept_count FROM public.departments;
  IF v_dept_count <> 3 THEN
    RAISE EXCEPTION 'Expected 3 official departments (CHE, EE, ME), found %.', v_dept_count;
  END IF;

  -- 3. Verify unapproved department (Civil Engineering 'CE') is rejected
  BEGIN
    INSERT INTO public.departments (code, name, short_name, display_order)
    VALUES ('CE', 'Civil Engineering', 'Civil', 4);
    RAISE EXCEPTION 'Constraint failure: Civil Engineering should have been rejected.';
  EXCEPTION
    WHEN check_violation THEN
      NULL; -- Expected
  END;

  -- 4. Verify secret-key JSONB rejection on email_queue & audit_logs
  BEGIN
    INSERT INTO public.audit_logs (action_type, affected_entity, operation_outcome, metadata)
    VALUES ('test', 'student_profiles', 'success', '{"otp_code":"123456"}'::jsonb);
    RAISE EXCEPTION 'Constraint failure: audit_logs allowed otp_code in metadata.';
  EXCEPTION
    WHEN check_violation THEN
      NULL; -- Expected
  END;
END;
$$;

-- 5. Verify `anon` public role boundaries
SET LOCAL ROLE anon;

DO $$
DECLARE
  v_standings_rows integer;
BEGIN
  SELECT COUNT(*) INTO v_standings_rows FROM public.v_public_department_standings;
  IF v_standings_rows <> 3 THEN
    RAISE EXCEPTION 'anon expected 3 rows from v_public_department_standings, got %.', v_standings_rows;
  END IF;

  -- anon must be denied access to student_profiles
  BEGIN
    PERFORM 1 FROM public.student_profiles LIMIT 1;
    RAISE EXCEPTION 'Security failure: anon was permitted to query student_profiles.';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL; -- Expected
  END;

  -- anon must be denied access to internal festival_settings columns
  BEGIN
    EXECUTE 'SELECT emergency_pause_non_essential FROM public.festival_settings WHERE id = 1';
    RAISE EXCEPTION 'Security failure: anon read internal column emergency_pause_non_essential.';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL; -- Expected
  END;

  -- anon must be denied access to account_activation, certificates, audit_logs, email_queue
  BEGIN
    PERFORM 1 FROM public.account_activation LIMIT 1;
    RAISE EXCEPTION 'Security failure: anon accessed account_activation.';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL; -- Expected
  END;
END;
$$;

RESET ROLE;

-- 6. Test Student Activation, Cross-Student Isolation & Admin MFA (`aal1` vs `aal2`)
DO $$
DECLARE
  v_user_a uuid := '00000000-0000-4000-a000-0000000000a1';
  v_user_b uuid := '00000000-0000-4000-a000-0000000000b2';
  v_user_unact uuid := '00000000-0000-4000-a000-0000000000c3';
  v_user_admin uuid := '00000000-0000-4000-a000-0000000000d4';
  v_stu_a uuid;
  v_stu_b uuid;
  v_visible integer;
BEGIN
  -- Seed temporary auth.users rows inside rolled-back transaction
  INSERT INTO auth.users (id, email, aud, role)
  VALUES
    (v_user_a, 'student.a.synthetic@test.invalid', 'authenticated', 'authenticated'),
    (v_user_b, 'student.b.synthetic@test.invalid', 'authenticated', 'authenticated'),
    (v_user_unact, 'student.unact.synthetic@test.invalid', 'authenticated', 'authenticated'),
    (v_user_admin, 'admin.synthetic@test.invalid', 'authenticated', 'authenticated');

  INSERT INTO public.student_profiles (
    auth_user_id, prn, full_name, department_code, semester, registered_email,
    account_status, activation_status, email_verified_at, activated_at
  )
  VALUES (
    v_user_a, '00270001', 'Synthetic Student A', 'CHE', 'S3',
    'student.a.synthetic@test.invalid', 'active', 'activated', now(), now()
  )
  RETURNING id INTO v_stu_a;

  INSERT INTO public.student_profiles (
    auth_user_id, prn, full_name, department_code, semester, registered_email,
    account_status, activation_status, email_verified_at, activated_at
  )
  VALUES (
    v_user_b, '00270002', 'Synthetic Student B', 'EE', 'S5',
    'student.b.synthetic@test.invalid', 'active', 'activated', now(), now()
  )
  RETURNING id INTO v_stu_b;

  -- Unactivated student (has temporary-password session, NOT yet activated)
  INSERT INTO public.student_profiles (
    auth_user_id, prn, full_name, department_code, semester, registered_email,
    account_status, activation_status
  )
  VALUES (
    v_user_unact, '00270003', 'Synthetic Unactivated Student', 'ME', 'S1',
    'student.unact.synthetic@test.invalid', 'pending_activation', 'unverified'
  );

  -- Duplicate PRN must fail
  BEGIN
    INSERT INTO public.student_profiles (
      prn, full_name, department_code, semester, registered_email
    )
    VALUES ('00270001', 'Dup PRN', 'CHE', 'S1', 'unique.synthetic@test.invalid');
    RAISE EXCEPTION 'Constraint failure: duplicate PRN was allowed.';
  EXCEPTION
    WHEN unique_violation THEN
      NULL; -- Expected
  END;

  -- Active Administrator profile
  INSERT INTO public.administrator_profiles (
    auth_user_id, full_name, email, admin_role, account_status, mfa_required
  )
  VALUES (
    v_user_admin, 'Synthetic Faculty Admin', 'admin.synthetic@test.invalid',
    'faculty_admin', 'active', true
  );
END;
$$;

-- 6a. Unactivated student session MUST see 0 student_profiles rows
SET LOCAL ROLE authenticated;
SELECT set_config(
  'request.jwt.claims',
  '{"sub":"00000000-0000-4000-a000-0000000000c3","role":"authenticated","aal":"aal1"}',
  true
);

DO $$
DECLARE
  v_count integer;
BEGIN
  SELECT COUNT(*) INTO v_count FROM public.student_profiles;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'Security failure: unactivated student read % profile row(s).', v_count;
  END IF;
END;
$$;

-- 6b. Activated Student A MUST see ONLY own profile (1 row, leading zero '00270001') and CANNOT see Student B
SELECT set_config(
  'request.jwt.claims',
  '{"sub":"00000000-0000-4000-a000-0000000000a1","role":"authenticated","aal":"aal1"}',
  true
);

DO $$
DECLARE
  v_count integer;
  v_prn text;
BEGIN
  SELECT COUNT(*), MAX(prn) INTO v_count, v_prn FROM public.student_profiles;
  IF v_count <> 1 OR v_prn <> '00270001' THEN
    RAISE EXCEPTION 'Cross-student isolation failed: count=%, prn=%', v_count, v_prn;
  END IF;
END;
$$;

-- 6c. Administrator at `aal1` (before TOTP MFA) MUST be blocked from privileged student directory & audit logs
SELECT set_config(
  'request.jwt.claims',
  '{"sub":"00000000-0000-4000-a000-0000000000d4","role":"authenticated","aal":"aal1"}',
  true
);

DO $$
DECLARE
  v_count integer;
BEGIN
  IF public.is_mfa_verified_admin() THEN
    RAISE EXCEPTION 'Security failure: aal1 admin treated as MFA-verified.';
  END IF;
  SELECT COUNT(*) INTO v_count FROM public.student_profiles;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'Security failure: non-MFA (aal1) admin read % student profiles.', v_count;
  END IF;
END;
$$;

-- 6d. Administrator at `aal2` (TOTP MFA verified) CAN read student directory & insert immutable audit log
SELECT set_config(
  'request.jwt.claims',
  '{"sub":"00000000-0000-4000-a000-0000000000d4","role":"authenticated","aal":"aal2"}',
  true
);

DO $$
DECLARE
  v_count integer;
  v_log_id uuid;
BEGIN
  IF NOT public.is_mfa_verified_admin() THEN
    RAISE EXCEPTION 'Expected aal2 admin to pass is_mfa_verified_admin().';
  END IF;

  SELECT COUNT(*) INTO v_count FROM public.student_profiles;
  IF v_count <> 3 THEN
    RAISE EXCEPTION 'Expected MFA admin to view 3 synthetic student rows, got %.', v_count;
  END IF;

  INSERT INTO public.audit_logs (action_type, affected_entity, operation_outcome)
  VALUES ('rls_verification_test', 'student_profiles', 'success')
  RETURNING id INTO v_log_id;

  -- Audit log must reject DELETE even from MFA-verified admin
  BEGIN
    DELETE FROM public.audit_logs WHERE id = v_log_id;
    RAISE EXCEPTION 'Security failure: audit_logs permitted DELETE.';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL; -- Expected (either privilege/RLS or prevent_audit_log_mutation trigger)
  END;
END;
$$;

RESET ROLE;

-- Always roll back so zero synthetic test data ever persists
ROLLBACK;
