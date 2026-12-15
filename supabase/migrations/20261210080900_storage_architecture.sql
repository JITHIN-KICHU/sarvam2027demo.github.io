-- =============================================================================
-- SARVAM 2027 — Migration 09: Supabase Storage Bucket & Object RLS Architecture
-- Logical Buckets (Section 18):
--   1. `programme-media`       (Public read; 2 MB JPEG/PNG/WEBP; MFA Admin write)
--   2. `gallery-media`         (Private by default; 5 MB JPEG/PNG/WEBP; published-row read)
--   3. `certificate-templates` (Private; 10 MB PDF; MFA Admin only)
--   4. `certificates`          (Private; 5 MB PDF; ownership-verified published student read)
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Provision Logical Buckets with Strict MIME & File-Size Limits
-- -----------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  (
    'programme-media',
    'programme-media',
    true,
    2097152, -- 2 MB
    ARRAY['image/jpeg', 'image/png', 'image/webp']
  ),
  (
    'gallery-media',
    'gallery-media',
    false, -- Private by default so unpublished/draft photos cannot be guessed by URL
    5242880, -- 5 MB
    ARRAY['image/jpeg', 'image/png', 'image/webp']
  ),
  (
    'certificate-templates',
    'certificate-templates',
    false, -- Strictly private administrator-only bucket
    10485760, -- 10 MB
    ARRAY['application/pdf']
  ),
  (
    'certificates',
    'certificates',
    false, -- Strictly private ownership-verified student certificate bucket
    5242880, -- 5 MB
    ARRAY['application/pdf']
  )
ON CONFLICT (id) DO UPDATE
SET public = EXCLUDED.public,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

-- -----------------------------------------------------------------------------
-- 2. Storage Object RLS Policies (`storage.objects`)
-- -----------------------------------------------------------------------------

-- 2.1 `programme-media`: Public read; MFA-verified administrator upload/replace/delete
DROP POLICY IF EXISTS sarvam_programme_media_public_read ON storage.objects;
CREATE POLICY sarvam_programme_media_public_read
  ON storage.objects FOR SELECT
  TO anon, authenticated
  USING (bucket_id = 'programme-media');

DROP POLICY IF EXISTS sarvam_programme_media_admin_insert ON storage.objects;
CREATE POLICY sarvam_programme_media_admin_insert
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (bucket_id = 'programme-media' AND public.is_mfa_verified_admin());

DROP POLICY IF EXISTS sarvam_programme_media_admin_update ON storage.objects;
CREATE POLICY sarvam_programme_media_admin_update
  ON storage.objects FOR UPDATE
  TO authenticated
  USING (bucket_id = 'programme-media' AND public.is_mfa_verified_admin())
  WITH CHECK (bucket_id = 'programme-media' AND public.is_mfa_verified_admin());

DROP POLICY IF EXISTS sarvam_programme_media_admin_delete ON storage.objects;
CREATE POLICY sarvam_programme_media_admin_delete
  ON storage.objects FOR DELETE
  TO authenticated
  USING (bucket_id = 'programme-media' AND public.is_mfa_verified_admin());

-- 2.2 `gallery-media`: Read only when referenced by a PUBLISHED `public.gallery_media`
--     or `public.gallery_albums` record (or by MFA-verified admin). Prevents draft path guessing.
DROP POLICY IF EXISTS sarvam_gallery_media_published_read ON storage.objects;
CREATE POLICY sarvam_gallery_media_published_read
  ON storage.objects FOR SELECT
  TO anon, authenticated
  USING (
    bucket_id = 'gallery-media'
    AND (
      EXISTS (
        SELECT 1
        FROM public.gallery_media AS gm
        WHERE gm.publication_status = 'published'
          AND (gm.storage_object_path = storage.objects.name OR gm.thumbnail_storage_path = storage.objects.name)
      )
      OR EXISTS (
        SELECT 1
        FROM public.gallery_albums AS ga
        WHERE ga.publication_status = 'published'
          AND ga.cover_storage_path = storage.objects.name
      )
    )
  );

DROP POLICY IF EXISTS sarvam_gallery_media_admin_all ON storage.objects;
CREATE POLICY sarvam_gallery_media_admin_all
  ON storage.objects FOR ALL
  TO authenticated
  USING (bucket_id = 'gallery-media' AND public.is_mfa_verified_admin())
  WITH CHECK (bucket_id = 'gallery-media' AND public.is_mfa_verified_admin());

-- 2.3 `certificate-templates`: MFA-verified administrator access ONLY
DROP POLICY IF EXISTS sarvam_cert_templates_admin_all ON storage.objects;
CREATE POLICY sarvam_cert_templates_admin_all
  ON storage.objects FOR ALL
  TO authenticated
  USING (bucket_id = 'certificate-templates' AND public.is_mfa_verified_admin())
  WITH CHECK (bucket_id = 'certificate-templates' AND public.is_mfa_verified_admin());

-- 2.4 `certificates`: Ownership-verified activated student read ONLY on approved,
--     published, non-revoked certificate records matching `storage_object_path`.
--     Guessing another student's file path is blocked at the database policy layer.
DROP POLICY IF EXISTS sarvam_certificates_owner_read ON storage.objects;
CREATE POLICY sarvam_certificates_owner_read
  ON storage.objects FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'certificates'
    AND EXISTS (
      SELECT 1
      FROM public.certificates AS c
      WHERE c.storage_object_path = storage.objects.name
        AND c.student_id = public.current_activated_student_id()
        AND c.generation_status = 'generated'
        AND c.approval_status = 'approved'
        AND c.publication_status = 'published'
        AND c.is_revoked = false
    )
  );

DROP POLICY IF EXISTS sarvam_certificates_admin_all ON storage.objects;
CREATE POLICY sarvam_certificates_admin_all
  ON storage.objects FOR ALL
  TO authenticated
  USING (bucket_id = 'certificates' AND public.is_mfa_verified_admin())
  WITH CHECK (bucket_id = 'certificates' AND public.is_mfa_verified_admin());

COMMIT;
