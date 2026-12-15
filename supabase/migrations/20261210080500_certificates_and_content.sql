-- =============================================================================
-- SARVAM 2027 — Migration 05: Certificates & Content Management Tables
-- Tables:
--   17. public.certificate_templates
--   18. public.certificates
--   19. public.announcements
--   20. public.gallery_albums
--   21. public.gallery_media
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 17. Certificate Templates (Private Storage Reference & Dynamic Coordinates)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.certificate_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_name text NOT NULL UNIQUE,
  certificate_type text NOT NULL,
  storage_object_path text NOT NULL UNIQUE,
  text_alignment text NOT NULL DEFAULT 'center',
  font_size_pt smallint NOT NULL DEFAULT 24,
  student_name_y_pct numeric(5,2) NOT NULL DEFAULT 48.00,
  programme_name_y_pct numeric(5,2) NOT NULL DEFAULT 60.00,
  is_active boolean NOT NULL DEFAULT true,
  uploaded_by uuid REFERENCES public.administrator_profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_cert_tpl_name CHECK (btrim(template_name) <> ''),
  CONSTRAINT chk_cert_tpl_type CHECK (certificate_type IN ('participation', 'achievement')),
  CONSTRAINT chk_cert_tpl_path CHECK (btrim(storage_object_path) <> ''),
  CONSTRAINT chk_cert_tpl_align CHECK (text_alignment IN ('left', 'center', 'right')),
  CONSTRAINT chk_cert_tpl_font_size CHECK (font_size_pt BETWEEN 10 AND 64),
  CONSTRAINT chk_cert_tpl_y_coords CHECK (
    student_name_y_pct BETWEEN 5.00 AND 95.00
    AND programme_name_y_pct BETWEEN 5.00 AND 95.00
  )
);

-- -----------------------------------------------------------------------------
-- 18. Certificates (Private Ownership-Verified Storage; Never Public URLs)
--     Variable fields per Section 17: `student_name_var`, `programme_name_var`.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.certificates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  certificate_number text NOT NULL UNIQUE,
  student_id uuid REFERENCES public.student_profiles(id) ON DELETE SET NULL,
  programme_id uuid NOT NULL REFERENCES public.programmes(id) ON DELETE RESTRICT,
  registration_id uuid REFERENCES public.registrations(id) ON DELETE SET NULL,
  result_id uuid REFERENCES public.results(id) ON DELETE SET NULL,
  template_id uuid REFERENCES public.certificate_templates(id) ON DELETE RESTRICT,
  certificate_type text NOT NULL,
  student_name_var text NOT NULL,
  programme_name_var text NOT NULL,
  storage_object_path text UNIQUE,
  version_number smallint NOT NULL DEFAULT 1,
  generation_status text NOT NULL DEFAULT 'pending',
  approval_status text NOT NULL DEFAULT 'pending',
  publication_status text NOT NULL DEFAULT 'draft',
  is_revoked boolean NOT NULL DEFAULT false,
  revoked_reason text,
  revoked_at timestamptz,
  published_at timestamptz,
  approved_by uuid REFERENCES public.administrator_profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_cert_number_nonempty CHECK (btrim(certificate_number) <> ''),
  CONSTRAINT chk_cert_type CHECK (certificate_type IN ('participation', 'achievement')),
  CONSTRAINT chk_cert_vars_nonempty CHECK (
    btrim(student_name_var) <> '' AND btrim(programme_name_var) <> ''
  ),
  CONSTRAINT chk_cert_version CHECK (version_number >= 1),
  CONSTRAINT chk_cert_gen_status CHECK (generation_status IN ('pending', 'generated', 'failed')),
  CONSTRAINT chk_cert_approval_status CHECK (approval_status IN ('pending', 'approved', 'rejected')),
  CONSTRAINT chk_cert_pub_status CHECK (publication_status IN ('draft', 'published', 'unpublished')),
  CONSTRAINT chk_cert_publish_requires_generated_approved CHECK (
    publication_status <> 'published'
    OR (
      generation_status = 'generated'
      AND approval_status = 'approved'
      AND storage_object_path IS NOT NULL
      AND published_at IS NOT NULL
    )
  )
);

-- -----------------------------------------------------------------------------
-- 19. Official Festival Announcements
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.announcements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  summary text NOT NULL DEFAULT '',
  body text NOT NULL,
  category text NOT NULL DEFAULT 'general',
  priority text NOT NULL DEFAULT 'normal',
  target_audience text NOT NULL DEFAULT 'public',
  publication_status text NOT NULL DEFAULT 'draft',
  scheduled_publish_at timestamptz,
  published_at timestamptz,
  created_by uuid REFERENCES public.administrator_profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_ann_title_nonempty CHECK (btrim(title) <> ''),
  CONSTRAINT chk_ann_body_nonempty CHECK (btrim(body) <> ''),
  CONSTRAINT chk_ann_category CHECK (category IN ('general', 'registration', 'schedule', 'results')),
  CONSTRAINT chk_ann_priority CHECK (priority IN ('normal', 'important', 'urgent')),
  CONSTRAINT chk_ann_audience CHECK (
    target_audience IN ('public', 'students', 'CHE', 'EE', 'ME')
  ),
  CONSTRAINT chk_ann_pub_status CHECK (
    publication_status IN ('draft', 'scheduled', 'published', 'unpublished')
  )
);

-- -----------------------------------------------------------------------------
-- 20. Gallery Albums
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.gallery_albums (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  programme_id uuid REFERENCES public.programmes(id) ON DELETE SET NULL,
  cover_storage_path text,
  display_order integer NOT NULL DEFAULT 1,
  publication_status text NOT NULL DEFAULT 'draft',
  published_at timestamptz,
  created_by uuid REFERENCES public.administrator_profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_album_slug_format CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  CONSTRAINT chk_album_title_nonempty CHECK (btrim(title) <> ''),
  CONSTRAINT chk_album_order CHECK (display_order >= 1),
  CONSTRAINT chk_album_pub_status CHECK (publication_status IN ('draft', 'published', 'archived'))
);

-- -----------------------------------------------------------------------------
-- 21. Gallery Media (Authorized Festival Photos & Approved Video Links Only)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.gallery_media (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  album_id uuid REFERENCES public.gallery_albums(id) ON DELETE SET NULL,
  programme_id uuid REFERENCES public.programmes(id) ON DELETE SET NULL,
  category_slug text,
  media_type text NOT NULL,
  title text NOT NULL,
  caption text NOT NULL DEFAULT '',
  storage_object_path text,
  thumbnail_storage_path text,
  external_video_url text,
  is_highlight boolean NOT NULL DEFAULT false,
  display_order integer NOT NULL DEFAULT 1,
  publication_status text NOT NULL DEFAULT 'draft',
  published_at timestamptz,
  uploaded_by uuid REFERENCES public.administrator_profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_gallery_media_type CHECK (media_type IN ('photo', 'video')),
  CONSTRAINT chk_gallery_title_nonempty CHECK (btrim(title) <> ''),
  CONSTRAINT chk_gallery_video_https CHECK (
    external_video_url IS NULL OR external_video_url ~* '^https://'
  ),
  CONSTRAINT chk_gallery_source_present CHECK (
    (media_type = 'photo' AND storage_object_path IS NOT NULL)
    OR (media_type = 'video' AND external_video_url IS NOT NULL)
  ),
  CONSTRAINT chk_gallery_order CHECK (display_order >= 1),
  CONSTRAINT chk_gallery_pub_status CHECK (
    publication_status IN ('draft', 'published', 'unpublished')
  )
);

COMMIT;
