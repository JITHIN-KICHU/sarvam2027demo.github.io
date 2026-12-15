-- =============================================================================
-- SARVAM 2027 — Migration 03: Festival Management & Participation Tables
-- Tables:
--   6.  public.festival_settings
--   7.  public.programme_categories
--   8.  public.programmes
--   9.  public.programme_schedules
--   10. public.registrations
--   11. public.registration_members
--   12. public.attendance
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 6. Festival Settings (Singleton Row id = 1; Public vs Internal Columns)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.festival_settings (
  id smallint PRIMARY KEY DEFAULT 1,
  festival_name text NOT NULL DEFAULT 'SARVAM 2027',
  subtitle text NOT NULL DEFAULT 'Arts Festival',
  college_name text NOT NULL DEFAULT 'Government Polytechnic College, Ezhukone',
  venue_name text NOT NULL DEFAULT 'GPC Ezhukone',
  timezone text NOT NULL DEFAULT 'Asia/Kolkata',
  start_date date,
  end_date date,
  dates_label text NOT NULL DEFAULT 'Dates TBA',
  schedule_published boolean NOT NULL DEFAULT false,
  guidelines_published boolean NOT NULL DEFAULT false,
  general_guidelines jsonb NOT NULL DEFAULT '[]'::jsonb,
  registration_state text NOT NULL DEFAULT 'closed',
  -- Internal operational settings (revoked from `anon` role in Migration 08)
  result_publication_mode text NOT NULL DEFAULT 'review',
  certificate_eligibility_mode text NOT NULL DEFAULT 'attendance',
  optional_email_registration boolean NOT NULL DEFAULT true,
  optional_email_schedule boolean NOT NULL DEFAULT true,
  optional_email_announcements boolean NOT NULL DEFAULT false,
  emergency_pause_non_essential boolean NOT NULL DEFAULT false,
  updated_by uuid REFERENCES public.administrator_profiles(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_festival_singleton CHECK (id = 1),
  CONSTRAINT chk_festival_timezone CHECK (timezone = 'Asia/Kolkata'),
  CONSTRAINT chk_festival_date_range CHECK (
    end_date IS NULL OR start_date IS NULL OR end_date >= start_date
  ),
  CONSTRAINT chk_festival_registration_state CHECK (
    registration_state IN ('closed', 'open', 'paused')
  ),
  CONSTRAINT chk_festival_result_pub_mode CHECK (
    result_publication_mode IN ('review', 'paused')
  ),
  CONSTRAINT chk_festival_cert_mode CHECK (
    certificate_eligibility_mode IN ('attendance', 'winners')
  )
);

-- -----------------------------------------------------------------------------
-- 7. Programme Categories (Supports Unlimited Admin-Defined Categories)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.programme_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL UNIQUE,
  description text NOT NULL DEFAULT '',
  artwork_path text NOT NULL DEFAULT 'assets/category-art/default.svg',
  icon_path text NOT NULL DEFAULT 'assets/icons/trophy.svg',
  display_order integer NOT NULL DEFAULT 1,
  availability_status text NOT NULL DEFAULT 'active',
  created_by uuid REFERENCES public.administrator_profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_category_slug_format CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  CONSTRAINT chk_category_name_nonempty CHECK (btrim(name) <> ''),
  CONSTRAINT chk_category_display_order CHECK (display_order >= 1),
  CONSTRAINT chk_category_availability CHECK (availability_status IN ('active', 'archived'))
);

-- -----------------------------------------------------------------------------
-- 8. Programmes (Dynamic Individual & Group Competitions)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.programmes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  category_id uuid NOT NULL REFERENCES public.programme_categories(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  participation_type text NOT NULL,
  min_group_size smallint NOT NULL DEFAULT 1,
  max_group_size smallint NOT NULL DEFAULT 1,
  eligibility_notes text NOT NULL DEFAULT '',
  rules_text text NOT NULL DEFAULT '',
  participant_limit integer,
  registration_opens_at timestamptz,
  registration_deadline timestamptz,
  registration_status text NOT NULL DEFAULT 'closed',
  publication_status text NOT NULL DEFAULT 'draft',
  is_featured boolean NOT NULL DEFAULT false,
  thumbnail_storage_path text,
  default_venue text,
  created_by uuid REFERENCES public.administrator_profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_programme_slug_format CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  CONSTRAINT chk_programme_name_nonempty CHECK (btrim(name) <> ''),
  CONSTRAINT chk_programme_participation_type CHECK (participation_type IN ('individual', 'group')),
  CONSTRAINT chk_programme_group_sizes CHECK (
    (participation_type = 'individual' AND min_group_size = 1 AND max_group_size = 1)
    OR (participation_type = 'group' AND min_group_size >= 2 AND max_group_size >= min_group_size)
  ),
  CONSTRAINT chk_programme_participant_limit CHECK (
    participant_limit IS NULL OR participant_limit >= 1
  ),
  CONSTRAINT chk_programme_reg_window CHECK (
    registration_deadline IS NULL
    OR registration_opens_at IS NULL
    OR registration_deadline > registration_opens_at
  ),
  CONSTRAINT chk_programme_reg_status CHECK (
    registration_status IN ('closed', 'open', 'paused', 'closed_deadline')
  ),
  CONSTRAINT chk_programme_pub_status CHECK (
    publication_status IN ('draft', 'published', 'archived')
  )
);

-- -----------------------------------------------------------------------------
-- 9. Programme Schedules (Official Slots; Asia/Kolkata Display)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.programme_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  programme_id uuid NOT NULL REFERENCES public.programmes(id) ON DELETE CASCADE,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  venue text NOT NULL,
  schedule_status text NOT NULL DEFAULT 'scheduled',
  is_published boolean NOT NULL DEFAULT false,
  previous_starts_at timestamptz,
  previous_venue text,
  reschedule_reason text,
  updated_by uuid REFERENCES public.administrator_profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_schedule_time_order CHECK (ends_at > starts_at),
  CONSTRAINT chk_schedule_venue_nonempty CHECK (btrim(venue) <> ''),
  CONSTRAINT chk_schedule_status CHECK (
    schedule_status IN ('scheduled', 'ongoing', 'rescheduled', 'completed', 'cancelled')
  )
);

-- -----------------------------------------------------------------------------
-- 10. Registrations (Individual & Group Entries; Retains Historical Integrity)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.registrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  programme_id uuid NOT NULL REFERENCES public.programmes(id) ON DELETE RESTRICT,
  owner_student_id uuid REFERENCES public.student_profiles(id) ON DELETE SET NULL,
  department_code text NOT NULL REFERENCES public.departments(code) ON UPDATE RESTRICT ON DELETE RESTRICT,
  registration_type text NOT NULL,
  team_name text,
  registration_status text NOT NULL DEFAULT 'pending',
  submitted_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  approved_at timestamptz,
  cancelled_at timestamptz,
  reviewed_by uuid REFERENCES public.administrator_profiles(id) ON DELETE SET NULL,
  review_notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_registrations_id_programme UNIQUE (id, programme_id),
  CONSTRAINT chk_registration_type CHECK (registration_type IN ('individual', 'group')),
  CONSTRAINT chk_registration_status CHECK (
    registration_status IN (
      'pending',
      'approved',
      'rejected',
      'registered',
      'participated',
      'completed',
      'cancelled'
    )
  )
);

-- -----------------------------------------------------------------------------
-- 11. Registration Members (Individual Owner & Group Team Members)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.registration_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  registration_id uuid NOT NULL,
  programme_id uuid NOT NULL,
  student_id uuid REFERENCES public.student_profiles(id) ON DELETE SET NULL,
  department_code text NOT NULL REFERENCES public.departments(code) ON UPDATE RESTRICT ON DELETE RESTRICT,
  member_role text NOT NULL DEFAULT 'member',
  member_name_snapshot text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  added_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_reg_members_registration_prog
    FOREIGN KEY (registration_id, programme_id)
    REFERENCES public.registrations(id, programme_id)
    ON DELETE CASCADE,
  CONSTRAINT uq_registration_member UNIQUE (registration_id, student_id),
  CONSTRAINT chk_reg_member_role CHECK (member_role IN ('leader', 'member')),
  CONSTRAINT chk_reg_member_snapshot_nonempty CHECK (btrim(member_name_snapshot) <> '')
);

-- -----------------------------------------------------------------------------
-- 12. Attendance (Recorded by Authorized Faculty Administrators Only)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.attendance (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  programme_id uuid NOT NULL,
  registration_id uuid NOT NULL,
  student_id uuid REFERENCES public.student_profiles(id) ON DELETE SET NULL,
  attendance_status text NOT NULL,
  recorded_by uuid NOT NULL REFERENCES public.administrator_profiles(id) ON DELETE RESTRICT,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  notes text,
  CONSTRAINT fk_attendance_registration_prog
    FOREIGN KEY (registration_id, programme_id)
    REFERENCES public.registrations(id, programme_id)
    ON DELETE RESTRICT,
  CONSTRAINT uq_attendance_entry UNIQUE (programme_id, registration_id, student_id),
  CONSTRAINT chk_attendance_status CHECK (attendance_status IN ('present', 'absent', 'excused'))
);

COMMIT;
