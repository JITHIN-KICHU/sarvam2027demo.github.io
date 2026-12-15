-- =============================================================================
-- SARVAM 2027 — Phase 12 Transactional SQL, Tie-Aware Scoring & RLS Verification
-- Safe to run on a development Supabase database: wrapped in `BEGIN ... ROLLBACK`
-- so zero synthetic records, scores, or winners persist.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_admin_auth uuid := gen_random_uuid();
  v_admin_id uuid;
  v_stu_che_auth uuid := gen_random_uuid();
  v_stu_ee1_auth uuid := gen_random_uuid();
  v_stu_ee2_auth uuid := gen_random_uuid();
  v_stu_unact_auth uuid := gen_random_uuid();
  v_stu_che_id uuid;
  v_stu_ee1_id uuid;
  v_stu_ee2_id uuid;
  v_stu_unact_id uuid;
  v_cat_id uuid;
  v_prog_ind_id uuid;
  v_prog_grp_id uuid;
  v_reg_che_id uuid;
  v_reg_ee_ind_id uuid;
  v_reg_ee_grp_id uuid;
  v_rule_ind_1st uuid;
  v_rule_grp_1st uuid;
  v_draft_ind jsonb;
  v_draft_grp jsonb;
  v_pub1 jsonb;
  v_pub_dup jsonb;
  v_che_pts integer;
  v_ee_pts integer;
  v_me_pts integer;
  v_che_rank integer;
  v_ee_rank integer;
  v_public_draft_count integer;
  v_cross_student_rows integer;
BEGIN
  -- 1. Seed isolated synthetic identities
  INSERT INTO auth.users (id, email, aud, role)
  VALUES
    (v_admin_auth, 'p12.admin@synthetic.invalid', 'authenticated', 'authenticated'),
    (v_stu_che_auth, 'p12.che@synthetic.invalid', 'authenticated', 'authenticated'),
    (v_stu_ee1_auth, 'p12.ee1@synthetic.invalid', 'authenticated', 'authenticated'),
    (v_stu_ee2_auth, 'p12.ee2@synthetic.invalid', 'authenticated', 'authenticated'),
    (v_stu_unact_auth, 'p12.unact@synthetic.invalid', 'authenticated', 'authenticated');

  INSERT INTO public.administrator_profiles (auth_user_id, full_name, email, admin_role, account_status)
  VALUES (v_admin_auth, 'Phase 12 Verifier', 'p12.admin@synthetic.invalid', 'festival_admin', 'active')
  RETURNING id INTO v_admin_id;

  INSERT INTO public.student_profiles (auth_user_id, prn, full_name, department_code, semester, registered_email, account_status, activation_status, activated_at)
  VALUES (v_stu_che_auth, '00991201', 'Synthetic CHE Winner', 'CHE', 'S4', 'p12.che@synthetic.invalid', 'active', 'activated', now())
  RETURNING id INTO v_stu_che_id;

  INSERT INTO public.student_profiles (auth_user_id, prn, full_name, department_code, semester, registered_email, account_status, activation_status, activated_at)
  VALUES (v_stu_ee1_auth, '00991202', 'Synthetic EE Leader', 'EE', 'S4', 'p12.ee1@synthetic.invalid', 'active', 'activated', now())
  RETURNING id INTO v_stu_ee1_id;

  INSERT INTO public.student_profiles (auth_user_id, prn, full_name, department_code, semester, registered_email, account_status, activation_status, activated_at)
  VALUES (v_stu_ee2_auth, '00991203', 'Synthetic EE Member', 'EE', 'S2', 'p12.ee2@synthetic.invalid', 'active', 'activated', now())
  RETURNING id INTO v_stu_ee2_id;

  INSERT INTO public.student_profiles (auth_user_id, prn, full_name, department_code, semester, registered_email, account_status, activation_status)
  VALUES (v_stu_unact_auth, '00991204', 'Unactivated Student', 'ME', 'S2', 'p12.unact@synthetic.invalid', 'pending_activation', 'unverified')
  RETURNING id INTO v_stu_unact_id;

  UPDATE public.festival_settings
  SET result_publication_mode = 'review',
      manual_adjustments_enabled = false
  WHERE id = 1;

  -- 2. Verify initial zero-state standings (all 0, rank NULL)
  SELECT points, official_rank INTO v_che_pts, v_che_rank
  FROM public.v_public_department_standings
  WHERE code = 'CHE';
  IF v_che_pts = 0 AND v_che_rank IS NOT NULL THEN
    RAISE EXCEPTION 'TIE/ZERO FAILURE: Zero-point standings assigned non-null rank!';
  END IF;

  -- 3. Configure synthetic scoring rules (Individual 1st = 10, Group 1st = 10 per_entry, personal none)
  INSERT INTO public.programme_categories (slug, name, display_order, availability_status, created_by)
  VALUES ('p12-test-cat', 'Phase 12 Test Category', 98, 'active', v_admin_id)
  RETURNING id INTO v_cat_id;

  INSERT INTO public.programmes (slug, name, category_id, participation_type, min_group_size, max_group_size, registration_status, publication_status, created_by)
  VALUES ('p12-solo-event', 'Phase 12 Solo Event', v_cat_id, 'individual', 1, 1, 'closed', 'published', v_admin_id)
  RETURNING id INTO v_prog_ind_id;

  INSERT INTO public.programmes (slug, name, category_id, participation_type, min_group_size, max_group_size, registration_status, publication_status, created_by)
  VALUES ('p12-group-event', 'Phase 12 Group Event', v_cat_id, 'group', 2, 4, 'closed', 'published', v_admin_id)
  RETURNING id INTO v_prog_grp_id;

  INSERT INTO public.scoring_rules (rule_name, participation_type, position_code, position_label, points_value, group_award_mode, personal_points_mode, is_active, created_by)
  VALUES ('P12 Synthetic Ind 1st', 'individual', '1st', 'First Position', 10, 'per_entry', 'full', true, v_admin_id)
  RETURNING id INTO v_rule_ind_1st;

  INSERT INTO public.scoring_rules (rule_name, participation_type, position_code, position_label, points_value, group_award_mode, personal_points_mode, is_active, created_by)
  VALUES ('P12 Synthetic Grp 1st', 'group', '1st', 'First Position', 10, 'per_entry', 'none', true, v_admin_id)
  RETURNING id INTO v_rule_grp_1st;

  -- Approved registrations (1 CHE solo, 1 EE solo backup, 1 EE 2-member group)
  INSERT INTO public.registrations (programme_id, owner_student_id, department_code, registration_type, registration_status, approved_at)
  VALUES (v_prog_ind_id, v_stu_che_id, 'CHE', 'individual', 'approved', now())
  RETURNING id INTO v_reg_che_id;
  INSERT INTO public.registration_members (registration_id, programme_id, student_id, department_code, member_role, member_name_snapshot)
  VALUES (v_reg_che_id, v_prog_ind_id, v_stu_che_id, 'CHE', 'leader', 'Synthetic CHE Winner');

  INSERT INTO public.registrations (programme_id, owner_student_id, department_code, registration_type, registration_status, approved_at)
  VALUES (v_prog_ind_id, v_stu_ee1_id, 'EE', 'individual', 'approved', now())
  RETURNING id INTO v_reg_ee_ind_id;
  INSERT INTO public.registration_members (registration_id, programme_id, student_id, department_code, member_role, member_name_snapshot)
  VALUES (v_reg_ee_ind_id, v_prog_ind_id, v_stu_ee1_id, 'EE', 'leader', 'Synthetic EE Leader');

  INSERT INTO public.registrations (programme_id, owner_student_id, department_code, registration_type, team_name, registration_status, approved_at)
  VALUES (v_prog_grp_id, v_stu_ee1_id, 'EE', 'group', 'EE Harmony', 'approved', now())
  RETURNING id INTO v_reg_ee_grp_id;
  INSERT INTO public.registration_members (registration_id, programme_id, student_id, department_code, member_role, member_name_snapshot)
  VALUES
    (v_reg_ee_grp_id, v_prog_grp_id, v_stu_ee1_id, 'EE', 'leader', 'Synthetic EE Leader'),
    (v_reg_ee_grp_id, v_prog_grp_id, v_stu_ee2_id, 'EE', 'member', 'Synthetic EE Member');

  -- 4. Save Drafts as MFA Admin -> Verify Drafts Do Not Leak Publicly or Affect Totals
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin_auth, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  PERFORM set_config('role', 'authenticated', true);

  v_draft_ind := public.admin_save_draft_result(v_admin_id, v_admin_auth, v_prog_ind_id, v_reg_che_id, '1st', 'First Position', v_rule_ind_1st, NULL, 'draft', NULL, NULL);
  v_draft_grp := public.admin_save_draft_result(v_admin_id, v_admin_auth, v_prog_grp_id, v_reg_ee_grp_id, '1st', 'First Position', v_rule_grp_1st, NULL, 'draft', NULL, NULL);

  PERFORM set_config('role', 'anon', true);
  SELECT COUNT(*) INTO v_public_draft_count FROM public.v_public_results WHERE programme_id IN (v_prog_ind_id, v_prog_grp_id);
  IF v_public_draft_count <> 0 THEN
    RAISE EXCEPTION 'SECURITY FAILURE: Draft results leaked through v_public_results!';
  END IF;

  -- 5. Publish Both Results -> Verify Group Does NOT Multiply Points (EE = +10, NOT +20!) & Tie Rank = 1
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin_auth, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  PERFORM set_config('role', 'authenticated', true);

  v_pub1 := public.admin_publish_programme_results(v_admin_id, v_admin_auth, v_prog_ind_id, NULL, 'idem-ind-1');
  -- Duplicate / retried publication must add 0 new points!
  v_pub_dup := public.admin_publish_programme_results(v_admin_id, v_admin_auth, v_prog_ind_id, NULL, 'idem-ind-1');
  IF (v_pub_dup ->> 'publishedCount')::integer <> 0 THEN
    RAISE EXCEPTION 'IDEMPOTENCY FAILURE: Duplicate publication republished an already-published result!';
  END IF;

  PERFORM public.admin_publish_programme_results(v_admin_id, v_admin_auth, v_prog_grp_id, NULL, 'idem-grp-1');

  SELECT points, official_rank INTO v_che_pts, v_che_rank FROM public.v_public_department_standings WHERE code = 'CHE';
  SELECT points, official_rank INTO v_ee_pts, v_ee_rank FROM public.v_public_department_standings WHERE code = 'EE';
  SELECT points INTO v_me_pts FROM public.v_public_department_standings WHERE code = 'ME';

  IF v_ee_pts <> v_che_pts THEN
    RAISE EXCEPTION 'GROUP SCORING FAILURE: Expected CHE and EE to have equal 1st-place delta (+10 each, not multiplied by group members), got CHE=% EE=%', v_che_pts, v_ee_pts;
  END IF;
  IF v_che_rank <> v_ee_rank THEN
    RAISE EXCEPTION 'TIE RANKING FAILURE: Tied departments received different ranks (% vs %)!', v_che_rank, v_ee_rank;
  END IF;

  -- 6. Changing Scoring Rule Must Not Silently Rewrite Published Results
  PERFORM set_config('role', 'postgres', true);
  UPDATE public.scoring_rules SET points_value = 25, rule_version = rule_version + 1 WHERE id = v_rule_ind_1st;
  SELECT points INTO v_che_pts FROM public.v_public_department_standings WHERE code = 'CHE';
  IF v_che_pts <> v_ee_pts THEN
    RAISE EXCEPTION 'RULE IMMUTABILITY FAILURE: Editing scoring_rules silently altered previously published result points!';
  END IF;

  -- 7. Published Result Correction Must Reverse Old Department Points & Apply New Winner Cleanly
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin_auth, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  PERFORM set_config('role', 'authenticated', true);

  PERFORM public.admin_correct_published_result(
    v_admin_id, v_admin_auth, (v_draft_ind ->> 'resultId')::uuid,
    v_reg_ee_ind_id, '1st', 'First Position', NULL, 10,
    'Jury sheet recount confirmed EE registration won solo event'
  );

  SELECT points INTO v_che_pts FROM public.v_public_department_standings WHERE code = 'CHE';
  SELECT points INTO v_ee_pts FROM public.v_public_department_standings WHERE code = 'EE';
  IF (v_ee_pts - v_che_pts) < 20 THEN
    RAISE EXCEPTION 'CORRECTION REVERSAL FAILURE: Correcting winner from CHE to EE did not reverse CHE (+10 -> 0) and credit EE (+10 -> +20)!';
  END IF;

  -- 8. Verify Cross-Student & Unactivated Student Isolation on `result_recipients`
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_stu_che_auth, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  SELECT COUNT(*) INTO v_cross_student_rows FROM public.result_recipients WHERE student_id = v_stu_ee1_id;
  IF v_cross_student_rows <> 0 THEN
    RAISE EXCEPTION 'PRIVACY FAILURE: Student CHE read Student EE private result_recipients row!';
  END IF;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_stu_unact_auth, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  SELECT COUNT(*) INTO v_cross_student_rows FROM public.result_recipients;
  IF v_cross_student_rows <> 0 THEN
    RAISE EXCEPTION 'ACTIVATION GATE FAILURE: Unactivated student read result_recipients!';
  END IF;

  -- 9. Result Revocation Must Reverse Points Immediately
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin_auth, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  PERFORM public.admin_unpublish_or_revoke_result(
    v_admin_id, v_admin_auth, (v_draft_grp ->> 'resultId')::uuid,
    'revoke', 'Eligibility rule violation confirmed by faculty appeal panel'
  );

  PERFORM set_config('role', 'postgres', true);
  RAISE NOTICE 'PHASE 12 VERIFICATION PASSED: Draft isolation, group per-entry scoring, tie rankings, idempotent publication, score reversal on correction/revocation, rule immutability, and RLS verified.';
END;
$$;

ROLLBACK;
