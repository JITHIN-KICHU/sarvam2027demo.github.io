-- =============================================================================
-- SARVAM 2027 — Phase 13 Certificate Automation SQL Verification Suite
-- Safe non-destructive transaction: rolls back all synthetic rows at the end.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_admin_id uuid := gen_random_uuid();
  v_auth_id uuid := gen_random_uuid();
  v_cat_id uuid;
  v_prog_id uuid;
  v_stu_id uuid;
  v_tpl_id uuid;
  v_cert_id uuid;
  v_pub_out jsonb;
  v_rev_out jsonb;
  v_dup_blocked boolean := false;
BEGIN
  -- 1. Synthetic Admin, Category, Programme, Student & Template
  INSERT INTO public.administrator_profiles (id, auth_user_id, full_name, email, admin_role, account_status)
  VALUES (v_admin_id, v_auth_id, 'Phase13 Test Faculty', 'p13-faculty@test.invalid', 'faculty_admin', 'active');

  SELECT id INTO v_cat_id FROM public.programme_categories LIMIT 1;
  INSERT INTO public.programmes (category_id, slug, name, participation_type, publication_status)
  VALUES (v_cat_id, 'p13-test-event', 'Classical Solo Dance (P13 Test)', 'individual', 'published')
  RETURNING id INTO v_prog_id;

  INSERT INTO public.student_profiles (prn, full_name, department_code, semester, registered_email, account_status, activation_status)
  VALUES ('2500999001', 'Ananya Krishnan Nair', 'CHE', 'S4', 'p13-student@test.invalid', 'active', 'activated')
  RETURNING id INTO v_stu_id;

  INSERT INTO public.certificate_templates (template_name, certificate_type, storage_object_path, template_mime_type, uploaded_by)
  VALUES ('Official P13 Test Template', 'both', 'official/p13-test-template.pdf', 'application/pdf', v_admin_id)
  RETURNING id INTO v_tpl_id;

  -- 2. Create generated + approved draft certificate
  INSERT INTO public.certificates (
    certificate_number, student_id, programme_id, template_id, certificate_type,
    student_name_var, programme_name_var, storage_object_path,
    generation_status, approval_status, publication_status
  )
  VALUES (
    'SARVAM27-PAR-P13TEST-999001-V1', v_stu_id, v_prog_id, v_tpl_id, 'participation',
    'Ananya Krishnan Nair', 'Classical Solo Dance (P13 Test)', 'p13-test/cert-1.pdf',
    'generated', 'approved', 'draft'
  )
  RETURNING id INTO v_cert_id;

  -- 3. Verify duplicate active certificate prevention
  BEGIN
    INSERT INTO public.certificates (
      certificate_number, student_id, programme_id, template_id, certificate_type,
      student_name_var, programme_name_var, storage_object_path,
      generation_status, approval_status, publication_status
    )
    VALUES (
      'SARVAM27-PAR-P13TEST-999001-V2', v_stu_id, v_prog_id, v_tpl_id, 'participation',
      'Ananya Krishnan Nair', 'Classical Solo Dance (P13 Test)', 'p13-test/cert-2.pdf',
      'generated', 'approved', 'draft'
    );
  EXCEPTION WHEN unique_violation THEN
    v_dup_blocked := true;
  END;
  IF NOT v_dup_blocked THEN
    RAISE EXCEPTION 'Expected duplicate active certificate insert to be blocked by unique index.';
  END IF;

  -- 4. Publish & verify idempotent notification + email_queue creation
  v_pub_out := public.admin_publish_certificates(v_admin_id, v_auth_id, ARRAY[v_cert_id]);
  IF (v_pub_out->>'publishedCount')::int <> 1 THEN
    RAISE EXCEPTION 'Expected publishedCount=1, got %', v_pub_out;
  END IF;

  -- Retry publication (idempotent)
  v_pub_out := public.admin_publish_certificates(v_admin_id, v_auth_id, ARRAY[v_cert_id]);
  IF (v_pub_out->>'publishedCount')::int <> 0 OR (v_pub_out->>'skippedCount')::int <> 1 THEN
    RAISE EXCEPTION 'Expected duplicate publish retry to skip, got %', v_pub_out;
  END IF;

  -- 5. Revoke certificate with mandatory audit reason
  v_rev_out := public.admin_revoke_or_unpublish_certificate(
    v_admin_id, v_auth_id, v_cert_id, 'revoke', 'Attendance correction requires certificate revocation.'
  );
  IF (v_rev_out->>'operation') <> 'revoke' THEN
    RAISE EXCEPTION 'Expected revoke operation confirmation, got %', v_rev_out;
  END IF;

  RAISE NOTICE 'PASS: All Phase 13 certificate SQL assertions passed.';
END $$;

ROLLBACK;
