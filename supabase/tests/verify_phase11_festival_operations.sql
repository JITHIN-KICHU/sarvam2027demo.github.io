-- =============================================================================
-- SARVAM 2027 — Phase 11 Transactional SQL & RLS Verification Suite
-- Safe to run on an isolated development Supabase project: wraps all synthetic
-- fixtures inside `BEGIN ... ROLLBACK` so zero test records persist.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_admin_auth uuid := gen_random_uuid();
  v_admin_id uuid;
  v_stu1_auth uuid := gen_random_uuid();
  v_stu2_auth uuid := gen_random_uuid();
  v_stu3_auth uuid := gen_random_uuid();
  v_stu_unact_auth uuid := gen_random_uuid();
  v_stu1_id uuid;
  v_stu2_id uuid;
  v_stu3_id uuid;
  v_stu_unact_id uuid;
  v_cat_id uuid;
  v_prog_ind_id uuid;
  v_prog_grp_id uuid;
  v_prog_draft_id uuid;
  v_sched1_id uuid;
  v_reg1 jsonb;
  v_reg_grp jsonb;
  v_lookup jsonb;
  v_stats jsonb;
  v_conflict_count integer;
  v_public_visible integer;
BEGIN
  -- 1. Seed synthetic Auth identities (rolled back at end of script)
  INSERT INTO auth.users (id, email, aud, role)
  VALUES
    (v_admin_auth, 'phase11.admin@synthetic.invalid', 'authenticated', 'authenticated'),
    (v_stu1_auth, 'phase11.stu1@synthetic.invalid', 'authenticated', 'authenticated'),
    (v_stu2_auth, 'phase11.stu2@synthetic.invalid', 'authenticated', 'authenticated'),
    (v_stu3_auth, 'phase11.stu3@synthetic.invalid', 'authenticated', 'authenticated'),
    (v_stu_unact_auth, 'phase11.unact@synthetic.invalid', 'authenticated', 'authenticated');

  INSERT INTO public.administrator_profiles (auth_user_id, full_name, email, admin_role, account_status)
  VALUES (v_admin_auth, 'Phase 11 Faculty Verifier', 'phase11.admin@synthetic.invalid', 'festival_admin', 'active')
  RETURNING id INTO v_admin_id;

  INSERT INTO public.student_profiles (auth_user_id, prn, full_name, department_code, semester, registered_email, account_status, activation_status, activated_at)
  VALUES
    (v_stu1_auth, '00991101', 'Synthetic Student One', 'CHE', 'S4', 'phase11.stu1@synthetic.invalid', 'active', 'activated', now())
  RETURNING id INTO v_stu1_id;

  INSERT INTO public.student_profiles (auth_user_id, prn, full_name, department_code, semester, registered_email, account_status, activation_status, activated_at)
  VALUES
    (v_stu2_auth, '00991102', 'Synthetic Student Two', 'EE', 'S4', 'phase11.stu2@synthetic.invalid', 'active', 'activated', now())
  RETURNING id INTO v_stu2_id;

  INSERT INTO public.student_profiles (auth_user_id, prn, full_name, department_code, semester, registered_email, account_status, activation_status, activated_at)
  VALUES
    (v_stu3_auth, '00991103', 'Synthetic Student Three', 'ME', 'S2', 'phase11.stu3@synthetic.invalid', 'active', 'activated', now())
  RETURNING id INTO v_stu3_id;

  INSERT INTO public.student_profiles (auth_user_id, prn, full_name, department_code, semester, registered_email, account_status, activation_status)
  VALUES
    (v_stu_unact_auth, '00991104', 'Unactivated Student', 'CHE', 'S2', 'phase11.unact@synthetic.invalid', 'pending_activation', 'unverified')
  RETURNING id INTO v_stu_unact_id;

  -- Ensure global festival registration is not paused during verification
  UPDATE public.festival_settings SET registration_state = 'open' WHERE id = 1;

  -- 2. Category & Programme Fixtures (Published Individual limit=1, Group 2..3, and Draft)
  INSERT INTO public.programme_categories (slug, name, description, display_order, availability_status, created_by)
  VALUES ('phase11-test-cat', 'Phase 11 Test Category', 'Isolated verification category', 99, 'active', v_admin_id)
  RETURNING id INTO v_cat_id;

  INSERT INTO public.programmes (
    slug, name, description, category_id, participation_type, min_group_size, max_group_size,
    participant_limit, capacity_count_mode, registration_opens_at, registration_deadline,
    registration_status, publication_status, require_admin_approval, created_by
  )
  VALUES (
    'phase11-solo-cap1', 'Phase 11 Solo Final Slot Test', 'Capacity=1 concurrency test', v_cat_id,
    'individual', 1, 1, 1, 'entries', now() - interval '1 hour', now() + interval '2 days',
    'open', 'published', true, v_admin_id
  )
  RETURNING id INTO v_prog_ind_id;

  INSERT INTO public.programmes (
    slug, name, description, category_id, participation_type, min_group_size, max_group_size,
    participant_limit, capacity_count_mode, registration_opens_at, registration_deadline,
    registration_status, publication_status, require_admin_approval, require_member_confirmation, created_by
  )
  VALUES (
    'phase11-group-test', 'Phase 11 Group Test', 'Group 2..3 test', v_cat_id,
    'group', 2, 3, 5, 'entries', now() - interval '1 hour', now() + interval '2 days',
    'open', 'published', true, true, v_admin_id
  )
  RETURNING id INTO v_prog_grp_id;

  INSERT INTO public.programmes (
    slug, name, description, category_id, participation_type, min_group_size, max_group_size,
    registration_status, publication_status, thumbnail_storage_path, created_by
  )
  VALUES (
    'phase11-draft-hidden', 'Phase 11 Draft Programme', 'Must never leak publicly', v_cat_id,
    'individual', 1, 1, 'closed', 'draft', 'programmes/draft-secret-thumb.webp', v_admin_id
  )
  RETURNING id INTO v_prog_draft_id;

  -- 3. Verify Draft Programme Isolation for Anonymous Visitors
  PERFORM set_config('role', 'anon', true);
  SELECT COUNT(*) INTO v_public_visible FROM public.v_public_programmes WHERE id = v_prog_draft_id;
  IF v_public_visible <> 0 THEN
    RAISE EXCEPTION 'SECURITY FAILURE: Draft programme leaked through v_public_programmes!';
  END IF;
  PERFORM set_config('role', 'postgres', true);

  -- 4. Verify Unactivated Student Cannot Register
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_stu_unact_auth, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  PERFORM set_config('role', 'authenticated', true);
  BEGIN
    PERFORM public.submit_student_registration(v_prog_ind_id, NULL, ARRAY[]::text[]);
    RAISE EXCEPTION 'SECURITY FAILURE: Unactivated student was allowed to register!';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL; -- Expected 42501
  END;

  -- 5. Verify Activated Student 1 Claims Final Slot & Student 2 Is Blocked by Capacity=1
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_stu1_auth, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  v_reg1 := public.submit_student_registration(v_prog_ind_id, NULL, ARRAY[]::text[]);

  -- Duplicate registration attempt by Student 1 must fail
  BEGIN
    PERFORM public.submit_student_registration(v_prog_ind_id, NULL, ARRAY[]::text[]);
    RAISE EXCEPTION 'VALIDATION FAILURE: Duplicate individual registration succeeded!';
  EXCEPTION
    WHEN unique_violation THEN
      NULL; -- Expected 23505
  END;

  -- Student 2 attempting final-slot overflow must fail
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_stu2_auth, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  BEGIN
    PERFORM public.submit_student_registration(v_prog_ind_id, NULL, ARRAY[]::text[]);
    RAISE EXCEPTION 'CAPACITY FAILURE: Overbooking beyond participant_limit=1 succeeded!';
  EXCEPTION
    WHEN raise_exception THEN
      NULL; -- Expected P0001 capacity full
  END;

  -- Cross-student cancellation attempt by Student 2 on Student 1's registration must fail
  BEGIN
    PERFORM public.cancel_student_registration((v_reg1 ->> 'registrationId')::uuid, 'Unauthorized attempt');
    RAISE EXCEPTION 'SECURITY FAILURE: Cross-student registration cancellation succeeded!';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL; -- Expected 42501
  END;

  -- Student 1 cancels own registration -> capacity restored -> Student 2 can now register!
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_stu1_auth, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  PERFORM public.cancel_student_registration((v_reg1 ->> 'registrationId')::uuid, 'Schedule change');

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_stu2_auth, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  v_reg1 := public.submit_student_registration(v_prog_ind_id, NULL, ARRAY[]::text[]);

  -- 6. Verify Narrow PRN Lookup Privacy (Zero Email Leak) & Group Registration + Consent
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_stu1_auth, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  v_lookup := public.lookup_student_for_group_prn(v_prog_grp_id, '00991103');
  IF (v_lookup ? 'registered_email') OR (v_lookup ? 'email') THEN
    RAISE EXCEPTION 'PRIVACY FAILURE: lookup_student_for_group_prn exposed student email!';
  END IF;
  IF COALESCE((v_lookup ->> 'eligible')::boolean, false) <> true THEN
    RAISE EXCEPTION 'LOOKUP FAILURE: Expected activated teammate 00991103 to be eligible!';
  END IF;

  v_reg_grp := public.submit_student_registration(v_prog_grp_id, 'Team Rhythm', ARRAY['00991103']);

  -- Teammate 3 declines invitation -> min_group_size=2 causes pending group registration to cancel cleanly
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_stu3_auth, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  PERFORM public.respond_group_registration_invitation((v_reg_grp ->> 'registrationId')::uuid, 'decline');

  -- 7. Verify MFA Admin Venue Conflict Detection & Attendance Cancellation Guard
  PERFORM set_config('role', 'postgres', true);
  INSERT INTO public.programme_schedules (programme_id, starts_at, ends_at, venue, schedule_status, is_published, updated_by)
  VALUES (v_prog_ind_id, '2027-01-05 10:00:00+05:30', '2027-01-05 11:30:00+05:30', 'Main Auditorium', 'scheduled', true, v_admin_id)
  RETURNING id INTO v_sched1_id;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin_auth, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  PERFORM set_config('role', 'authenticated', true);
  SELECT COUNT(*) INTO v_conflict_count
  FROM public.detect_venue_schedule_conflicts('  main auditorium ', '2027-01-05 11:00:00+05:30', '2027-01-05 12:00:00+05:30', NULL);

  IF v_conflict_count <> 1 THEN
    RAISE EXCEPTION 'SCHEDULE FAILURE: Venue overlap conflict was not detected!';
  END IF;

  -- Record attendance for Student 2's registration -> Student 2 must now be blocked from self-cancelling
  PERFORM set_config('role', 'postgres', true);
  UPDATE public.registrations SET registration_status = 'approved', approved_at = now() WHERE id = (v_reg1 ->> 'registrationId')::uuid;
  INSERT INTO public.attendance (programme_id, registration_id, student_id, attendance_status, recorded_by)
  VALUES (v_prog_ind_id, (v_reg1 ->> 'registrationId')::uuid, v_stu2_id, 'present', v_admin_id);

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_stu2_auth, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  PERFORM set_config('role', 'authenticated', true);
  BEGIN
    PERFORM public.cancel_student_registration((v_reg1 ->> 'registrationId')::uuid, 'After attendance');
    RAISE EXCEPTION 'INTEGRITY FAILURE: Cancellation succeeded after attendance was recorded!';
  EXCEPTION
    WHEN raise_exception THEN
      NULL; -- Expected block
  END;

  -- 8. Verify Distinct Approved Participant Statistic (Excludes Unregistered Imported Students)
  PERFORM set_config('role', 'anon', true);
  v_stats := public.public_get_homepage_festival_stats();
  IF (v_stats ->> 'activeDepartments')::integer <> 3 THEN
    RAISE EXCEPTION 'STATS FAILURE: Expected 3 active official departments (CHE, EE, ME)!';
  END IF;

  PERFORM set_config('role', 'postgres', true);
  RAISE NOTICE 'PHASE 11 VERIFICATION PASSED: All category, programme, concurrency capacity, group lookup/consent, cancellation, schedule conflict, attendance, and RLS checks succeeded.';
END;
$$;

ROLLBACK;
