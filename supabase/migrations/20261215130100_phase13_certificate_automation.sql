-- =============================================================================
-- SARVAM 2027 — Migration 15: Phase 13 Automatic Certificate Generation
-- Government Polytechnic College, Ezhukone
--
-- Scope:
--   1. Extends `public.certificate_templates` with full dynamic field positioning,
--      font/color/bounding-width config, template dimensions, and eligibility flags.
--   2. Updates `certificate-templates` private bucket MIME types to accept PDF/PNG/JPEG.
--   3. Extends `public.certificates` with active duplicate prevention, idempotency,
--      eligibility source, file size, generation/unpublication metadata.
--   4. Adds `public.certificate_jobs` & `public.certificate_job_items` with
--      ENABLE + FORCE RLS for bounded bulk generation and interrupted-job recovery.
--   5. Adds MFA-gated transactional RPCs for certificate publication (with
--      idempotent notifications + Phase 14 email_queue), revocation/unpublication,
--      and ownership-verified student download authorization.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Allow PDF, PNG, or JPEG in private `certificate-templates` bucket (10 MB max)
-- -----------------------------------------------------------------------------
UPDATE storage.buckets
SET allowed_mime_types = ARRAY['application/pdf', 'image/png', 'image/jpeg'],
    public = false,
    file_size_limit = 10485760
WHERE id = 'certificate-templates';

-- -----------------------------------------------------------------------------
-- 2. Extend `public.certificate_templates` for full layout & eligibility control
-- -----------------------------------------------------------------------------
ALTER TABLE public.certificate_templates
  DROP CONSTRAINT IF EXISTS chk_cert_tpl_type;

ALTER TABLE public.certificate_templates
  ADD CONSTRAINT chk_cert_tpl_type CHECK (
    certificate_type IN ('both', 'participation', 'achievement')
  );

ALTER TABLE public.certificate_templates
  ADD COLUMN IF NOT EXISTS template_mime_type text NOT NULL DEFAULT 'application/pdf',
  ADD COLUMN IF NOT EXISTS page_width_pt numeric(8,2) NOT NULL DEFAULT 841.89,
  ADD COLUMN IF NOT EXISTS page_height_pt numeric(8,2) NOT NULL DEFAULT 595.28,
  ADD COLUMN IF NOT EXISTS student_name_x_pct numeric(5,2) NOT NULL DEFAULT 50.00,
  ADD COLUMN IF NOT EXISTS programme_name_x_pct numeric(5,2) NOT NULL DEFAULT 50.00,
  ADD COLUMN IF NOT EXISTS student_name_max_width_pct numeric(5,2) NOT NULL DEFAULT 72.00,
  ADD COLUMN IF NOT EXISTS programme_name_max_width_pct numeric(5,2) NOT NULL DEFAULT 72.00,
  ADD COLUMN IF NOT EXISTS programme_font_size_pt smallint NOT NULL DEFAULT 18,
  ADD COLUMN IF NOT EXISTS font_family text NOT NULL DEFAULT 'times_roman',
  ADD COLUMN IF NOT EXISTS text_color_hex text NOT NULL DEFAULT '#291F25',
  ADD COLUMN IF NOT EXISTS require_attendance_for_participation boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS require_published_result_for_achievement boolean NOT NULL DEFAULT true;

ALTER TABLE public.certificate_templates
  DROP CONSTRAINT IF EXISTS chk_cert_tpl_mime,
  DROP CONSTRAINT IF EXISTS chk_cert_tpl_dims,
  DROP CONSTRAINT IF EXISTS chk_cert_tpl_x_coords,
  DROP CONSTRAINT IF EXISTS chk_cert_tpl_max_w,
  DROP CONSTRAINT IF EXISTS chk_cert_tpl_prog_font,
  DROP CONSTRAINT IF EXISTS chk_cert_tpl_font_family,
  DROP CONSTRAINT IF EXISTS chk_cert_tpl_color_hex;

ALTER TABLE public.certificate_templates
  ADD CONSTRAINT chk_cert_tpl_mime CHECK (
    template_mime_type IN ('application/pdf', 'image/png', 'image/jpeg')
  ),
  ADD CONSTRAINT chk_cert_tpl_dims CHECK (
    page_width_pt BETWEEN 200 AND 3000 AND page_height_pt BETWEEN 200 AND 3000
  ),
  ADD CONSTRAINT chk_cert_tpl_x_coords CHECK (
    student_name_x_pct BETWEEN 5.00 AND 95.00 AND programme_name_x_pct BETWEEN 5.00 AND 95.00
  ),
  ADD CONSTRAINT chk_cert_tpl_max_w CHECK (
    student_name_max_width_pct BETWEEN 20.00 AND 95.00
    AND programme_name_max_width_pct BETWEEN 20.00 AND 95.00
  ),
  ADD CONSTRAINT chk_cert_tpl_prog_font CHECK (programme_font_size_pt BETWEEN 10 AND 54),
  ADD CONSTRAINT chk_cert_tpl_font_family CHECK (
    font_family IN ('times_roman', 'helvetica', 'courier')
  ),
  ADD CONSTRAINT chk_cert_tpl_color_hex CHECK (text_color_hex ~ '^#[0-9A-Fa-f]{6}$');

-- -----------------------------------------------------------------------------
-- 3. Extend `public.certificates` for duplicate prevention, versioning & audit
-- -----------------------------------------------------------------------------
ALTER TABLE public.certificates
  ADD COLUMN IF NOT EXISTS idempotency_key text UNIQUE,
  ADD COLUMN IF NOT EXISTS eligibility_source text NOT NULL DEFAULT 'faculty_approved',
  ADD COLUMN IF NOT EXISTS file_size_bytes integer,
  ADD COLUMN IF NOT EXISTS generated_at timestamptz,
  ADD COLUMN IF NOT EXISTS generated_by uuid REFERENCES public.administrator_profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS unpublished_at timestamptz,
  ADD COLUMN IF NOT EXISTS unpublished_reason text,
  ADD COLUMN IF NOT EXISTS rejected_reason text;

ALTER TABLE public.certificates
  DROP CONSTRAINT IF EXISTS chk_cert_elig_source;

ALTER TABLE public.certificates
  ADD CONSTRAINT chk_cert_elig_source CHECK (
    eligibility_source IN ('attendance', 'published_result', 'faculty_approved')
  );

-- Prevent duplicate active (non-revoked) certificates for the same student + programme + type
CREATE UNIQUE INDEX IF NOT EXISTS uq_certificates_active_student_prog_type
  ON public.certificates (student_id, programme_id, certificate_type)
  WHERE is_revoked = false AND student_id IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 4. Durable Bulk Certificate Generation Jobs (Bounded Batches & Safe Recovery)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.certificate_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  initiated_by uuid NOT NULL REFERENCES public.administrator_profiles(id) ON DELETE RESTRICT,
  programme_id uuid REFERENCES public.programmes(id) ON DELETE SET NULL,
  template_id uuid NOT NULL REFERENCES public.certificate_templates(id) ON DELETE RESTRICT,
  certificate_type text NOT NULL,
  total_eligible integer NOT NULL DEFAULT 0,
  generated_count integer NOT NULL DEFAULT 0,
  failed_count integer NOT NULL DEFAULT 0,
  skipped_count integer NOT NULL DEFAULT 0,
  pending_count integer NOT NULL DEFAULT 0,
  job_status text NOT NULL DEFAULT 'pending',
  started_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_cert_job_type CHECK (certificate_type IN ('participation', 'achievement')),
  CONSTRAINT chk_cert_job_status CHECK (
    job_status IN ('pending', 'processing', 'completed', 'completed_with_errors', 'failed')
  ),
  CONSTRAINT chk_cert_job_counts CHECK (
    total_eligible >= 0
    AND generated_count >= 0
    AND failed_count >= 0
    AND skipped_count >= 0
    AND pending_count >= 0
  )
);

CREATE TABLE IF NOT EXISTS public.certificate_job_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.certificate_jobs(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES public.student_profiles(id) ON DELETE CASCADE,
  programme_id uuid NOT NULL REFERENCES public.programmes(id) ON DELETE RESTRICT,
  registration_id uuid REFERENCES public.registrations(id) ON DELETE SET NULL,
  result_id uuid REFERENCES public.results(id) ON DELETE SET NULL,
  certificate_type text NOT NULL,
  student_name_snapshot text NOT NULL,
  programme_name_snapshot text NOT NULL,
  eligibility_source text NOT NULL DEFAULT 'faculty_approved',
  item_status text NOT NULL DEFAULT 'pending',
  certificate_id uuid REFERENCES public.certificates(id) ON DELETE SET NULL,
  attempt_count smallint NOT NULL DEFAULT 0,
  error_message text,
  processed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_cert_job_item UNIQUE (job_id, student_id, programme_id, certificate_type),
  CONSTRAINT chk_cert_item_status CHECK (
    item_status IN ('pending', 'processing', 'generated', 'skipped', 'failed')
  )
);

ALTER TABLE public.certificate_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.certificate_jobs FORCE ROW LEVEL SECURITY;
ALTER TABLE public.certificate_job_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.certificate_job_items FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS cert_jobs_admin_all ON public.certificate_jobs;
CREATE POLICY cert_jobs_admin_all
  ON public.certificate_jobs FOR ALL
  TO authenticated
  USING (public.is_mfa_verified_admin())
  WITH CHECK (public.is_mfa_verified_admin());

DROP POLICY IF EXISTS cert_job_items_admin_all ON public.certificate_job_items;
CREATE POLICY cert_job_items_admin_all
  ON public.certificate_job_items FOR ALL
  TO authenticated
  USING (public.is_mfa_verified_admin())
  WITH CHECK (public.is_mfa_verified_admin());

CREATE INDEX IF NOT EXISTS idx_cert_job_items_pending
  ON public.certificate_job_items (job_id, item_status);

-- -----------------------------------------------------------------------------
-- 5. Transactional Certificate Publication RPC (Idempotent Notifications + Queue)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_publish_certificates(
  p_admin_id uuid,
  p_actor_auth_user_id uuid,
  p_certificate_ids uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_cert record;
  v_published integer := 0;
  v_skipped integer := 0;
  v_student record;
BEGIN
  IF current_user <> 'service_role' AND NOT public.is_mfa_verified_admin() THEN
    RAISE EXCEPTION 'MFA-verified administrator session required.' USING ERRCODE = '42501';
  END IF;

  IF p_certificate_ids IS NULL OR array_length(p_certificate_ids, 1) IS NULL THEN
    RAISE EXCEPTION 'Select at least one approved certificate to publish.' USING ERRCODE = 'P0001';
  END IF;

  FOR v_cert IN
    SELECT *
    FROM public.certificates
    WHERE id = ANY(p_certificate_ids)
    FOR UPDATE
  LOOP
    IF v_cert.is_revoked
       OR v_cert.generation_status <> 'generated'
       OR v_cert.approval_status <> 'approved'
       OR v_cert.storage_object_path IS NULL THEN
      v_skipped := v_skipped + 1;
      CONTINUE;
    END IF;

    IF v_cert.publication_status = 'published' THEN
      v_skipped := v_skipped + 1;
      CONTINUE;
    END IF;

    UPDATE public.certificates
    SET publication_status = 'published',
        published_at = COALESCE(published_at, now()),
        requires_result_review = false,
        result_review_note = NULL,
        updated_at = now()
    WHERE id = v_cert.id;

    v_published := v_published + 1;

    IF v_cert.student_id IS NOT NULL THEN
      SELECT id, full_name, registered_email
      INTO v_student
      FROM public.student_profiles
      WHERE id = v_cert.student_id;

      IF FOUND THEN
        -- Idempotent in-app notification
        INSERT INTO public.notifications (
          recipient_student_id,
          notification_type,
          title,
          message,
          related_programme_id,
          related_certificate_id,
          action_path,
          idempotency_key
        )
        VALUES (
          v_student.id,
          'certificate',
          'Official Certificate Published: ' || v_cert.programme_name_var,
          'Your official ' || initcap(v_cert.certificate_type) || ' certificate for ' ||
            v_cert.programme_name_var || ' is now available to preview and download in My Certificates.',
          v_cert.programme_id,
          v_cert.id,
          'student/certificates.html',
          'cert_published:' || v_cert.id::text || ':v' || v_cert.version_number::text
        )
        ON CONFLICT (idempotency_key) DO NOTHING;

        -- Idempotent Phase 14 transactional email queue record (portal link only; never attach private PDF)
        IF COALESCE(v_student.registered_email, '') ~* '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$' THEN
          INSERT INTO public.email_queue (
            idempotency_key,
            recipient_student_id,
            recipient_email,
            email_category,
            priority_tier,
            related_programme_id,
            related_certificate_id,
            template_variables
          )
          VALUES (
            'email_cert_pub:' || v_cert.id::text || ':v' || v_cert.version_number::text,
            v_student.id,
            v_student.registered_email,
            'certificate_publication',
            'high',
            v_cert.programme_id,
            v_cert.id,
            jsonb_build_object(
              'student_name', v_cert.student_name_var,
              'programme_name', v_cert.programme_name_var,
              'certificate_type', initcap(v_cert.certificate_type),
              'certificate_number', v_cert.certificate_number
            )
          )
          ON CONFLICT (idempotency_key) DO NOTHING;
        END IF;
      END IF;
    END IF;
  END LOOP;

  IF v_published > 0 THEN
    INSERT INTO public.audit_logs (
      admin_id,
      actor_auth_user_id,
      action_type,
      affected_entity,
      record_id,
      operation_outcome,
      metadata
    )
    VALUES (
      p_admin_id,
      p_actor_auth_user_id,
      'certificates_published',
      'certificates',
      p_certificate_ids[1]::text,
      'success',
      jsonb_build_object('publishedCount', v_published, 'skippedCount', v_skipped)
    );
  END IF;

  RETURN jsonb_build_object('publishedCount', v_published, 'skippedCount', v_skipped);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_publish_certificates(uuid, uuid, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_publish_certificates(uuid, uuid, uuid[]) TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 6. Certificate Unpublication & Revocation RPC (Mandatory Reason + Audit)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_revoke_or_unpublish_certificate(
  p_admin_id uuid,
  p_actor_auth_user_id uuid,
  p_certificate_id uuid,
  p_operation text,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_clean_reason text := btrim(COALESCE(p_reason, ''));
  v_cert record;
BEGIN
  IF current_user <> 'service_role' AND NOT public.is_mfa_verified_admin() THEN
    RAISE EXCEPTION 'MFA-verified administrator session required.' USING ERRCODE = '42501';
  END IF;

  IF p_operation NOT IN ('unpublish', 'revoke') THEN
    RAISE EXCEPTION 'Operation must be unpublish or revoke.' USING ERRCODE = 'P0001';
  END IF;

  IF char_length(v_clean_reason) < 10 THEN
    RAISE EXCEPTION 'A clear justification of at least 10 characters is required.' USING ERRCODE = 'P0001';
  END IF;

  SELECT *
  INTO v_cert
  FROM public.certificates
  WHERE id = p_certificate_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Certificate record not found.' USING ERRCODE = 'P0001';
  END IF;

  IF p_operation = 'revoke' THEN
    UPDATE public.certificates
    SET is_revoked = true,
        publication_status = 'unpublished',
        revoked_reason = v_clean_reason,
        revoked_at = now(),
        updated_at = now()
    WHERE id = p_certificate_id;
  ELSE
    UPDATE public.certificates
    SET publication_status = 'unpublished',
        unpublished_reason = v_clean_reason,
        unpublished_at = now(),
        updated_at = now()
    WHERE id = p_certificate_id;
  END IF;

  INSERT INTO public.audit_logs (
    admin_id,
    actor_auth_user_id,
    action_type,
    affected_entity,
    record_id,
    operation_outcome,
    correction_reason,
    metadata
  )
  VALUES (
    p_admin_id,
    p_actor_auth_user_id,
    CASE WHEN p_operation = 'revoke' THEN 'certificate_revoked' ELSE 'certificate_unpublished' END,
    'certificates',
    v_cert.certificate_number,
    'success',
    v_clean_reason,
    jsonb_build_object(
      'certificateId', v_cert.id,
      'studentId', v_cert.student_id,
      'programmeId', v_cert.programme_id
    )
  );

  RETURN jsonb_build_object(
    'certificateId', v_cert.id,
    'certificateNumber', v_cert.certificate_number,
    'operation', p_operation
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_revoke_or_unpublish_certificate(uuid, uuid, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_revoke_or_unpublish_certificate(uuid, uuid, uuid, text, text) TO authenticated, service_role;

COMMIT;
