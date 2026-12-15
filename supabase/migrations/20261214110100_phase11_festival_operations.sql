-- =============================================================================
-- SARVAM 2027 — Migration 13 (Phase 11): Programme Management, Transactional
--               Individual & Group Registration, Concurrency Capacity Locks,
--               Schedule Conflict Detection, Attendance & Draft Media Isolation
-- =============================================================================

BEGIN;

-- =============================================================================
-- 1. Tighten `programme-media` Storage Bucket Against Draft Thumbnail Leaks
--    (Section 9 & 26: Unpublished programme images must never be publicly accessible)
-- =============================================================================
UPDATE storage.buckets
SET public = false,
    file_size_limit = 2097152, -- 2 MB
    allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp']
WHERE id = 'programme-media';

DROP POLICY IF EXISTS sarvam_programme_media_public_read ON storage.objects;
DROP POLICY IF EXISTS sarvam_programme_media_published_read ON storage.objects;

CREATE POLICY sarvam_programme_media_published_read
  ON storage.objects FOR SELECT
  TO anon, authenticated
  USING (
    bucket_id = 'programme-media'
    AND (
      EXISTS (
        SELECT 1
        FROM public.programmes AS p
        INNER JOIN public.programme_categories AS c
          ON c.id = p.category_id
        WHERE p.thumbnail_storage_path = storage.objects.name
          AND p.publication_status = 'published'
          AND c.availability_status = 'active'
      )
      OR public.is_mfa_verified_admin()
    )
  );

-- =============================================================================
-- 2. Configurable Programme Capacity, Group Eligibility & Consent Controls
--    (Sections 11–14: Explicit capacity mode & configurable group policy)
-- =============================================================================
ALTER TABLE public.programmes
  ADD COLUMN IF NOT EXISTS capacity_count_mode text NOT NULL DEFAULT 'entries',
  ADD COLUMN IF NOT EXISTS same_department_group_only boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS require_admin_approval boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS require_member_confirmation boolean NOT NULL DEFAULT false;

ALTER TABLE public.programmes
  DROP CONSTRAINT IF EXISTS chk_programme_capacity_mode;

ALTER TABLE public.programmes
  ADD CONSTRAINT chk_programme_capacity_mode
  CHECK (capacity_count_mode IN ('entries', 'participants'));

ALTER TABLE public.registration_members
  ADD COLUMN IF NOT EXISTS member_consent_status text NOT NULL DEFAULT 'confirmed',
  ADD COLUMN IF NOT EXISTS consented_at timestamptz;

ALTER TABLE public.registration_members
  DROP CONSTRAINT IF EXISTS chk_reg_member_consent_status;

ALTER TABLE public.registration_members
  ADD CONSTRAINT chk_reg_member_consent_status
  CHECK (member_consent_status IN ('pending_member', 'confirmed', 'declined'));

-- Allow group teammates to view their own group registration's status even after
-- cancellation or rejection (when `is_active` is set to false to release capacity).
CREATE OR REPLACE FUNCTION public.student_is_member_of_registration(p_registration_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.registration_members AS rm
    WHERE rm.registration_id = p_registration_id
      AND rm.student_id = public.current_activated_student_id()
  );
$$;

REVOKE ALL ON FUNCTION public.student_is_member_of_registration(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.student_is_member_of_registration(uuid) TO authenticated;

-- Supporting index for fast active capacity & schedule conflict lookups
CREATE INDEX IF NOT EXISTS idx_registrations_prog_active_status
  ON public.registrations (programme_id, registration_status)
  WHERE registration_status NOT IN ('cancelled', 'rejected');

CREATE INDEX IF NOT EXISTS idx_schedules_venue_active_window
  ON public.programme_schedules (lower(btrim(venue)), starts_at, ends_at)
  WHERE schedule_status <> 'cancelled';

-- =============================================================================
-- 3. Authoritative Capacity Counter Helper (Zero Participant PII Exposed)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.get_programme_occupied_capacity(
  p_programme_id uuid,
  p_capacity_mode text DEFAULT 'entries'
)
RETURNS integer
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_is_published boolean;
  v_mode text;
  v_count integer := 0;
BEGIN
  IF p_programme_id IS NULL THEN
    RETURN 0;
  END IF;

  SELECT
    (p.publication_status = 'published' AND c.availability_status = 'active'),
    COALESCE(NULLIF(btrim(p_capacity_mode), ''), p.capacity_count_mode, 'entries')
  INTO v_is_published, v_mode
  FROM public.programmes AS p
  INNER JOIN public.programme_categories AS c
    ON c.id = p.category_id
  WHERE p.id = p_programme_id;

  IF NOT FOUND THEN
    RETURN 0;
  END IF;

  IF NOT v_is_published AND NOT public.is_mfa_verified_admin() THEN
    RETURN 0;
  END IF;

  IF v_mode = 'participants' THEN
    SELECT COUNT(*)::integer
    INTO v_count
    FROM public.registration_members AS rm
    INNER JOIN public.registrations AS r
      ON r.id = rm.registration_id
    WHERE rm.programme_id = p_programme_id
      AND rm.is_active = true
      AND r.registration_status NOT IN ('cancelled', 'rejected');
  ELSE
    SELECT COUNT(*)::integer
    INTO v_count
    FROM public.registrations AS r
    WHERE r.programme_id = p_programme_id
      AND r.registration_status NOT IN ('cancelled', 'rejected');
  END IF;

  RETURN COALESCE(v_count, 0);
END;
$$;

REVOKE ALL ON FUNCTION public.get_programme_occupied_capacity(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_programme_occupied_capacity(uuid, text) TO anon, authenticated, service_role;

-- Extend `v_public_programmes` cleanly (appending columns at end to preserve column positions)
CREATE OR REPLACE VIEW public.v_public_programmes
WITH (security_invoker = true)
AS
SELECT
  p.id,
  p.slug,
  p.name,
  p.description,
  c.slug AS category_slug,
  c.name AS category_name,
  c.artwork_path AS category_artwork_path,
  c.icon_path AS category_icon_path,
  p.participation_type,
  p.min_group_size,
  p.max_group_size,
  p.eligibility_notes,
  p.rules_text,
  p.participant_limit,
  p.registration_opens_at,
  p.registration_deadline,
  p.registration_status,
  p.is_featured,
  p.thumbnail_storage_path,
  p.default_venue,
  p.capacity_count_mode,
  p.same_department_group_only,
  p.require_admin_approval,
  p.require_member_confirmation,
  public.get_programme_occupied_capacity(p.id, p.capacity_count_mode) AS occupied_capacity
FROM public.programmes AS p
INNER JOIN public.programme_categories AS c
  ON c.id = p.category_id
WHERE p.publication_status = 'published'
  AND c.availability_status = 'active';

GRANT SELECT ON TABLE public.v_public_programmes TO anon, authenticated;

-- =============================================================================
-- 4. Public Homepage & Events Summary Statistics (Zero Private Rows Exposed)
--    (Section 23: Distinct approved participants only; imported students excluded)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.public_get_homepage_festival_stats()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_published_events integer := 0;
  v_approved_participants integer := 0;
  v_active_departments integer := 0;
BEGIN
  SELECT COUNT(*)::integer
  INTO v_published_events
  FROM public.programmes AS p
  INNER JOIN public.programme_categories AS c
    ON c.id = p.category_id
  WHERE p.publication_status = 'published'
    AND c.availability_status = 'active';

  SELECT COUNT(DISTINCT rm.student_id)::integer
  INTO v_approved_participants
  FROM public.registration_members AS rm
  INNER JOIN public.registrations AS r
    ON r.id = rm.registration_id
  WHERE rm.student_id IS NOT NULL
    AND rm.is_active = true
    AND r.registration_status IN ('approved', 'registered', 'participated', 'completed');

  SELECT COUNT(*)::integer
  INTO v_active_departments
  FROM public.departments AS d
  WHERE d.is_active = true
    AND d.code IN ('CHE', 'EE', 'ME');

  RETURN jsonb_build_object(
    'publishedEvents', COALESCE(v_published_events, 0),
    'approvedParticipants', COALESCE(v_approved_participants, 0),
    'activeDepartments', COALESCE(v_active_departments, 3)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.public_get_homepage_festival_stats() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.public_get_homepage_festival_stats() TO anon, authenticated, service_role;

-- =============================================================================
-- 5. Narrowly Scoped Authenticated PRN Lookup for Group Registration
--    (Section 13: Exact PRN only; rate-limited; NEVER returns email or directory)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.lookup_student_for_group_prn(
  p_programme_id uuid,
  p_prn text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_caller_id uuid;
  v_caller_dept text;
  v_clean_prn text;
  v_rate jsonb;
  v_prog public.programmes%ROWTYPE;
  v_target RECORD;
  v_already_registered boolean;
BEGIN
  v_caller_id := public.current_activated_student_id();
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Active verified student session required.' USING ERRCODE = '42501';
  END IF;

  v_clean_prn := btrim(COALESCE(p_prn, ''));
  IF v_clean_prn = '' OR char_length(v_clean_prn) > 64 OR v_clean_prn ~ '\s' THEN
    RAISE EXCEPTION 'Enter a valid Permanent Register Number (PRN).' USING ERRCODE = '22023';
  END IF;

  -- Prevent bulk PRN enumeration (max 30 lookups per 5 minutes per student)
  v_rate := public.consume_auth_rate_limit('group_prn_lookup:' || v_caller_id::text, 30, 300);
  IF COALESCE((v_rate ->> 'allowed')::boolean, false) = false THEN
    RAISE EXCEPTION 'Too many PRN lookup attempts. Please wait a few minutes.' USING ERRCODE = 'P0001';
  END IF;

  SELECT p.*
  INTO v_prog
  FROM public.programmes AS p
  INNER JOIN public.programme_categories AS c
    ON c.id = p.category_id
  WHERE p.id = p_programme_id
    AND p.publication_status = 'published'
    AND c.availability_status = 'active';

  IF NOT FOUND OR v_prog.participation_type <> 'group' THEN
    RAISE EXCEPTION 'Selected group programme is unavailable.' USING ERRCODE = '22023';
  END IF;

  SELECT sp.department_code
  INTO v_caller_dept
  FROM public.student_profiles AS sp
  WHERE sp.id = v_caller_id;

  SELECT
    sp.id,
    sp.prn,
    sp.full_name,
    sp.department_code,
    sp.account_status,
    sp.activation_status
  INTO v_target
  FROM public.student_profiles AS sp
  WHERE sp.prn = v_clean_prn
    AND sp.anonymized_at IS NULL
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'found', false,
      'eligible', false,
      'reason', 'No enrolled student record matches that PRN.'
    );
  END IF;

  IF v_target.id = v_caller_id THEN
    RETURN jsonb_build_object(
      'found', true,
      'prn', v_target.prn,
      'fullName', v_target.full_name,
      'departmentCode', v_target.department_code,
      'eligible', false,
      'reason', 'You are automatically included as the group leader.'
    );
  END IF;

  IF v_target.account_status <> 'active' OR v_target.activation_status <> 'activated' THEN
    RETURN jsonb_build_object(
      'found', true,
      'prn', v_target.prn,
      'fullName', v_target.full_name,
      'departmentCode', v_target.department_code,
      'eligible', false,
      'reason', 'Student has not completed mandatory SARVAM account activation yet.'
    );
  END IF;

  IF v_prog.same_department_group_only AND v_target.department_code <> v_caller_dept THEN
    RETURN jsonb_build_object(
      'found', true,
      'prn', v_target.prn,
      'fullName', v_target.full_name,
      'departmentCode', v_target.department_code,
      'eligible', false,
      'reason', 'This programme requires all group members to belong to the same department (' || v_caller_dept || ').'
    );
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.registration_members AS rm
    INNER JOIN public.registrations AS r
      ON r.id = rm.registration_id
    WHERE rm.programme_id = p_programme_id
      AND rm.student_id = v_target.id
      AND rm.is_active = true
      AND r.registration_status NOT IN ('cancelled', 'rejected')
  )
  INTO v_already_registered;

  IF v_already_registered THEN
    RETURN jsonb_build_object(
      'found', true,
      'prn', v_target.prn,
      'fullName', v_target.full_name,
      'departmentCode', v_target.department_code,
      'eligible', false,
      'reason', 'Student is already registered in another active entry for this programme.'
    );
  END IF;

  RETURN jsonb_build_object(
    'found', true,
    'prn', v_target.prn,
    'fullName', v_target.full_name,
    'departmentCode', v_target.department_code,
    'eligible', true,
    'reason', 'Eligible team member'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.lookup_student_for_group_prn(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.lookup_student_for_group_prn(uuid, text) TO authenticated;

-- =============================================================================
-- 6. Transaction-Safe Individual & Group Registration RPC (`FOR UPDATE` Lock)
--    (Sections 11–14, 24: Server clock, atomic capacity lock, notifications)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.submit_student_registration(
  p_programme_id uuid,
  p_team_name text DEFAULT NULL,
  p_member_prns text[] DEFAULT ARRAY[]::text[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_now timestamptz := pg_catalog.now();
  v_leader_id uuid;
  v_leader RECORD;
  v_settings RECORD;
  v_prog public.programmes%ROWTYPE;
  v_cat_status text;
  v_clean_team_name text;
  v_raw_prn text;
  v_norm_prns text[] := ARRAY[]::text[];
  v_member RECORD;
  v_team_size integer;
  v_occupied integer := 0;
  v_needed integer := 1;
  v_initial_status text;
  v_reg_id uuid;
  v_member_consent text;
BEGIN
  v_leader_id := public.current_activated_student_id();
  IF v_leader_id IS NULL THEN
    RAISE EXCEPTION 'Active verified student session required to register.' USING ERRCODE = '42501';
  END IF;

  IF p_programme_id IS NULL THEN
    RAISE EXCEPTION 'Programme identifier is required.' USING ERRCODE = '22023';
  END IF;

  SELECT
    sp.id,
    sp.prn,
    sp.full_name,
    sp.department_code,
    sp.registered_email
  INTO v_leader
  FROM public.student_profiles AS sp
  WHERE sp.id = v_leader_id
    AND sp.account_status = 'active'
    AND sp.activation_status = 'activated'
    AND sp.anonymized_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student profile is inactive or unactivated.' USING ERRCODE = '42501';
  END IF;

  SELECT
    fs.registration_state,
    fs.optional_email_registration,
    fs.emergency_pause_non_essential
  INTO v_settings
  FROM public.festival_settings AS fs
  WHERE fs.id = 1;

  IF FOUND AND v_settings.registration_state = 'paused' THEN
    RAISE EXCEPTION 'Festival registrations are temporarily paused by faculty administration.' USING ERRCODE = 'P0001';
  END IF;

  -- Acquire row-level exclusive lock on the programme row to serialize concurrent capacity checks
  SELECT p.*
  INTO v_prog
  FROM public.programmes AS p
  WHERE p.id = p_programme_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Programme not found.' USING ERRCODE = '22023';
  END IF;

  SELECT c.availability_status
  INTO v_cat_status
  FROM public.programme_categories AS c
  WHERE c.id = v_prog.category_id;

  IF v_prog.publication_status <> 'published' OR COALESCE(v_cat_status, 'archived') <> 'active' THEN
    RAISE EXCEPTION 'Programme is not published for student registration.' USING ERRCODE = 'P0001';
  END IF;

  IF v_prog.registration_status <> 'open' THEN
    RAISE EXCEPTION 'Registration is currently closed for this programme.' USING ERRCODE = 'P0001';
  END IF;

  IF v_prog.registration_opens_at IS NOT NULL AND v_now < v_prog.registration_opens_at THEN
    RAISE EXCEPTION 'Registration for this programme has not opened yet.' USING ERRCODE = 'P0001';
  END IF;

  IF v_prog.registration_deadline IS NOT NULL AND v_now > v_prog.registration_deadline THEN
    RAISE EXCEPTION 'The official registration deadline for this programme has passed.' USING ERRCODE = 'P0001';
  END IF;

  -- Check leader duplicate participation in this programme
  IF EXISTS (
    SELECT 1
    FROM public.registration_members AS rm
    INNER JOIN public.registrations AS r
      ON r.id = rm.registration_id
    WHERE rm.programme_id = p_programme_id
      AND rm.student_id = v_leader.id
      AND rm.is_active = true
      AND r.registration_status NOT IN ('cancelled', 'rejected')
  ) THEN
    RAISE EXCEPTION 'You already have an active registration in this programme.' USING ERRCODE = '23505';
  END IF;

  -- Clean & deduplicate member PRNs
  IF p_member_prns IS NOT NULL THEN
    FOREACH v_raw_prn IN ARRAY p_member_prns LOOP
      v_raw_prn := btrim(COALESCE(v_raw_prn, ''));
      IF v_raw_prn <> '' THEN
        IF v_raw_prn = v_leader.prn THEN
          RAISE EXCEPTION 'Do not add your own PRN again; you are automatically included as group leader.' USING ERRCODE = '22023';
        END IF;
        IF v_raw_prn = ANY(v_norm_prns) THEN
          RAISE EXCEPTION 'Duplicate team member PRN detected (%). Each member may be listed once.', v_raw_prn USING ERRCODE = '22023';
        END IF;
        v_norm_prns := array_append(v_norm_prns, v_raw_prn);
      END IF;
    END LOOP;
  END IF;

  IF v_prog.participation_type = 'individual' THEN
    IF COALESCE(array_length(v_norm_prns, 1), 0) > 0 THEN
      RAISE EXCEPTION 'Team members cannot be added to an individual competition.' USING ERRCODE = '22023';
    END IF;
    v_clean_team_name := NULL;
    v_team_size := 1;
  ELSE
    v_clean_team_name := NULLIF(btrim(COALESCE(p_team_name, '')), '');
    IF v_clean_team_name IS NULL OR char_length(v_clean_team_name) < 2 OR char_length(v_clean_team_name) > 100 THEN
      RAISE EXCEPTION 'Group registration requires a team name between 2 and 100 characters.' USING ERRCODE = '22023';
    END IF;

    v_team_size := 1 + COALESCE(array_length(v_norm_prns, 1), 0);
    IF v_team_size < v_prog.min_group_size OR v_team_size > v_prog.max_group_size THEN
      RAISE EXCEPTION 'Group size must be between % and % members (including leader).',
        v_prog.min_group_size, v_prog.max_group_size USING ERRCODE = '22023';
    END IF;
  END IF;

  -- Authoritative capacity check under `FOR UPDATE` programme lock
  IF v_prog.participant_limit IS NOT NULL THEN
    IF v_prog.capacity_count_mode = 'participants' THEN
      SELECT COUNT(*)::integer
      INTO v_occupied
      FROM public.registration_members AS rm
      INNER JOIN public.registrations AS r
        ON r.id = rm.registration_id
      WHERE rm.programme_id = p_programme_id
        AND rm.is_active = true
        AND r.registration_status NOT IN ('cancelled', 'rejected');
      v_needed := v_team_size;
    ELSE
      SELECT COUNT(*)::integer
      INTO v_occupied
      FROM public.registrations AS r
      WHERE r.programme_id = p_programme_id
        AND r.registration_status NOT IN ('cancelled', 'rejected');
      v_needed := 1;
    END IF;

    IF (v_occupied + v_needed) > v_prog.participant_limit THEN
      RAISE EXCEPTION 'Programme capacity has been reached (% / %).',
        v_occupied, v_prog.participant_limit USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF v_prog.require_admin_approval OR (v_prog.participation_type = 'group' AND v_prog.require_member_confirmation) THEN
    v_initial_status := 'pending';
  ELSE
    v_initial_status := 'approved';
  END IF;

  INSERT INTO public.registrations (
    programme_id,
    owner_student_id,
    department_code,
    registration_type,
    team_name,
    registration_status,
    submitted_at,
    approved_at
  )
  VALUES (
    p_programme_id,
    v_leader.id,
    v_leader.department_code,
    v_prog.participation_type,
    v_clean_team_name,
    v_initial_status,
    v_now,
    CASE WHEN v_initial_status = 'approved' THEN v_now ELSE NULL END
  )
  RETURNING id INTO v_reg_id;

  -- Insert leader membership
  INSERT INTO public.registration_members (
    registration_id,
    programme_id,
    student_id,
    department_code,
    member_role,
    member_name_snapshot,
    is_active,
    member_consent_status,
    consented_at
  )
  VALUES (
    v_reg_id,
    p_programme_id,
    v_leader.id,
    v_leader.department_code,
    'leader',
    v_leader.full_name,
    true,
    'confirmed',
    v_now
  );

  -- Validate and insert each group teammate inside the same atomic transaction
  IF v_prog.participation_type = 'group' AND COALESCE(array_length(v_norm_prns, 1), 0) > 0 THEN
    v_member_consent := CASE WHEN v_prog.require_member_confirmation THEN 'pending_member' ELSE 'confirmed' END;

    FOREACH v_raw_prn IN ARRAY v_norm_prns LOOP
      SELECT
        sp.id,
        sp.prn,
        sp.full_name,
        sp.department_code,
        sp.account_status,
        sp.activation_status
      INTO v_member
      FROM public.student_profiles AS sp
      WHERE sp.prn = v_raw_prn
        AND sp.anonymized_at IS NULL
      LIMIT 1;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Team member PRN % was not found in enrolled records.', v_raw_prn USING ERRCODE = '22023';
      END IF;

      IF v_member.account_status <> 'active' OR v_member.activation_status <> 'activated' THEN
        RAISE EXCEPTION 'Team member % (%) must activate their SARVAM account before joining a group.',
          v_member.full_name, v_member.prn USING ERRCODE = 'P0001';
      END IF;

      IF v_prog.same_department_group_only AND v_member.department_code <> v_leader.department_code THEN
        RAISE EXCEPTION 'Team member % (%) belongs to %, but this programme requires % department teams only.',
          v_member.full_name, v_member.prn, v_member.department_code, v_leader.department_code USING ERRCODE = 'P0001';
      END IF;

      IF EXISTS (
        SELECT 1
        FROM public.registration_members AS rm
        INNER JOIN public.registrations AS r
          ON r.id = rm.registration_id
        WHERE rm.programme_id = p_programme_id
          AND rm.student_id = v_member.id
          AND rm.is_active = true
          AND r.registration_status NOT IN ('cancelled', 'rejected')
      ) THEN
        RAISE EXCEPTION 'Team member % (%) is already registered in this programme.',
          v_member.full_name, v_member.prn USING ERRCODE = '23505';
      END IF;

      INSERT INTO public.registration_members (
        registration_id,
        programme_id,
        student_id,
        department_code,
        member_role,
        member_name_snapshot,
        is_active,
        member_consent_status,
        consented_at
      )
      VALUES (
        v_reg_id,
        p_programme_id,
        v_member.id,
        v_member.department_code,
        'member',
        v_member.full_name,
        true,
        v_member_consent,
        CASE WHEN v_member_consent = 'confirmed' THEN v_now ELSE NULL END
      );

      -- Notify added group member immediately
      INSERT INTO public.notifications (
        recipient_student_id,
        notification_type,
        title,
        message,
        related_programme_id,
        action_path,
        idempotency_key
      )
      VALUES (
        v_member.id,
        'registration',
        'Added to Group Registration: ' || v_prog.name,
        CASE
          WHEN v_prog.require_member_confirmation THEN
            v_leader.full_name || ' (' || v_leader.prn || ') invited you to team "' || v_clean_team_name || '" for ' || v_prog.name || '. Review and confirm in My Participation.'
          ELSE
            v_leader.full_name || ' (' || v_leader.prn || ') included you in team "' || v_clean_team_name || '" for ' || v_prog.name || ' (Status: ' || initcap(v_initial_status) || ').'
        END,
        p_programme_id,
        'student/participation.html',
        'reg_member_added:' || v_reg_id::text || ':' || v_member.id::text
      )
      ON CONFLICT (idempotency_key) DO NOTHING;
    END LOOP;
  END IF;

  -- In-app notification for submitting student
  INSERT INTO public.notifications (
    recipient_student_id,
    notification_type,
    title,
    message,
    related_programme_id,
    action_path,
    idempotency_key
  )
  VALUES (
    v_leader.id,
    'registration',
    CASE
      WHEN v_initial_status = 'approved' THEN 'Registration Approved: ' || v_prog.name
      ELSE 'Registration Received: ' || v_prog.name
    END,
    CASE
      WHEN v_initial_status = 'approved' THEN
        'Your ' || v_prog.participation_type || ' registration for ' || v_prog.name || ' is confirmed.'
      ELSE
        'Your ' || v_prog.participation_type || ' registration for ' || v_prog.name || ' has been received and is pending faculty review.'
    END,
    p_programme_id,
    'student/participation.html',
    'reg_submitted:' || v_reg_id::text
  )
  ON CONFLICT (idempotency_key) DO NOTHING;

  -- Prepare optional email queue record (reserved for Phase 14 worker; no mass sending here)
  IF COALESCE(v_settings.optional_email_registration, false) = true
     AND COALESCE(v_settings.emergency_pause_non_essential, false) = false
     AND v_leader.registered_email ~* '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$' THEN
    INSERT INTO public.email_queue (
      idempotency_key,
      recipient_student_id,
      recipient_email,
      email_category,
      priority_tier,
      related_programme_id,
      template_variables
    )
    VALUES (
      'reg_submitted_email:' || v_reg_id::text,
      v_leader.id,
      v_leader.registered_email,
      'registration_confirmation',
      'standard',
      p_programme_id,
      jsonb_build_object(
        'student_name', v_leader.full_name,
        'programme_name', v_prog.name,
        'registration_status', v_initial_status
      )
    )
    ON CONFLICT (idempotency_key) DO NOTHING;
  END IF;

  RETURN jsonb_build_object(
    'registrationId', v_reg_id,
    'programmeId', p_programme_id,
    'programmeName', v_prog.name,
    'participationType', v_prog.participation_type,
    'registrationStatus', v_initial_status,
    'teamSize', v_team_size
  );
END;
$$;

REVOKE ALL ON FUNCTION public.submit_student_registration(uuid, text, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_student_registration(uuid, text, text[]) TO authenticated;

-- =============================================================================
-- 7. Group Member Consent / Opt-Out RPC (Prevents Unauthorized Team Inclusion)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.respond_group_registration_invitation(
  p_registration_id uuid,
  p_decision text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_student_id uuid;
  v_decision text := lower(btrim(COALESCE(p_decision, '')));
  v_reg public.registrations%ROWTYPE;
  v_prog public.programmes%ROWTYPE;
  v_member public.registration_members%ROWTYPE;
  v_active_remaining integer := 0;
  v_now timestamptz := pg_catalog.now();
BEGIN
  v_student_id := public.current_activated_student_id();
  IF v_student_id IS NULL THEN
    RAISE EXCEPTION 'Active verified student session required.' USING ERRCODE = '42501';
  END IF;

  IF v_decision NOT IN ('confirm', 'decline') THEN
    RAISE EXCEPTION 'Decision must be confirm or decline.' USING ERRCODE = '22023';
  END IF;

  SELECT *
  INTO v_reg
  FROM public.registrations
  WHERE id = p_registration_id
  FOR UPDATE;

  IF NOT FOUND OR v_reg.registration_type <> 'group' THEN
    RAISE EXCEPTION 'Group registration not found.' USING ERRCODE = '22023';
  END IF;

  IF v_reg.registration_status NOT IN ('pending', 'approved') THEN
    RAISE EXCEPTION 'This group registration can no longer be modified.' USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (SELECT 1 FROM public.attendance WHERE registration_id = p_registration_id)
     OR EXISTS (SELECT 1 FROM public.result_recipients rr JOIN public.results r ON r.id = rr.result_id WHERE r.programme_id = v_reg.programme_id AND rr.student_id = v_student_id) THEN
    RAISE EXCEPTION 'Recorded attendance or competition results prevent modifying membership.' USING ERRCODE = 'P0001';
  END IF;

  SELECT *
  INTO v_prog
  FROM public.programmes
  WHERE id = v_reg.programme_id;

  IF v_prog.registration_deadline IS NOT NULL AND v_now > v_prog.registration_deadline THEN
    RAISE EXCEPTION 'Registration deadline has passed.' USING ERRCODE = 'P0001';
  END IF;

  SELECT *
  INTO v_member
  FROM public.registration_members
  WHERE registration_id = p_registration_id
    AND student_id = v_student_id
    AND is_active = true
  FOR UPDATE;

  IF NOT FOUND OR v_member.member_role = 'leader' THEN
    RAISE EXCEPTION 'Only invited group members can confirm or decline team membership.' USING ERRCODE = '42501';
  END IF;

  IF v_decision = 'confirm' THEN
    UPDATE public.registration_members
    SET member_consent_status = 'confirmed',
        consented_at = COALESCE(consented_at, v_now)
    WHERE id = v_member.id;

    RETURN jsonb_build_object('registrationId', p_registration_id, 'memberStatus', 'confirmed', 'registrationStatus', v_reg.registration_status);
  END IF;

  -- Decline / opt-out removes active membership slot for this student
  UPDATE public.registration_members
  SET member_consent_status = 'declined',
      is_active = false
  WHERE id = v_member.id;

  SELECT COUNT(*)::integer
  INTO v_active_remaining
  FROM public.registration_members
  WHERE registration_id = p_registration_id
    AND is_active = true;

  IF v_active_remaining < v_prog.min_group_size THEN
    UPDATE public.registrations
    SET registration_status = 'cancelled',
        cancelled_at = v_now,
        review_notes = 'Cancelled automatically: team size dropped below minimum after member opt-out.'
    WHERE id = p_registration_id;

    UPDATE public.registration_members
    SET is_active = false
    WHERE registration_id = p_registration_id;

    IF v_reg.owner_student_id IS NOT NULL THEN
      INSERT INTO public.notifications (
        recipient_student_id,
        notification_type,
        title,
        message,
        related_programme_id,
        action_path,
        idempotency_key
      )
      VALUES (
        v_reg.owner_student_id,
        'registration',
        'Group Registration Cancelled: ' || v_prog.name,
        'A team member declined participation, reducing team "' || COALESCE(v_reg.team_name, '') || '" below the minimum size (' || v_prog.min_group_size || ').',
        v_prog.id,
        'student/participation.html',
        'reg_group_declined_cancel:' || p_registration_id::text
      )
      ON CONFLICT (idempotency_key) DO NOTHING;
    END IF;

    RETURN jsonb_build_object('registrationId', p_registration_id, 'memberStatus', 'declined', 'registrationStatus', 'cancelled');
  END IF;

  RETURN jsonb_build_object('registrationId', p_registration_id, 'memberStatus', 'declined', 'registrationStatus', v_reg.registration_status);
END;
$$;

REVOKE ALL ON FUNCTION public.respond_group_registration_invitation(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.respond_group_registration_invitation(uuid, text) TO authenticated;

-- =============================================================================
-- 8. Secure Student Registration Cancellation RPC (Capacity Restoration)
--    (Section 17: Ownership check, deadline check, attendance/result guard)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.cancel_student_registration(
  p_registration_id uuid,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_student_id uuid;
  v_now timestamptz := pg_catalog.now();
  v_reg public.registrations%ROWTYPE;
  v_prog public.programmes%ROWTYPE;
  v_member RECORD;
  v_clean_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
BEGIN
  v_student_id := public.current_activated_student_id();
  IF v_student_id IS NULL THEN
    RAISE EXCEPTION 'Active verified student session required.' USING ERRCODE = '42501';
  END IF;

  IF p_registration_id IS NULL THEN
    RAISE EXCEPTION 'Registration identifier is required.' USING ERRCODE = '22023';
  END IF;

  SELECT *
  INTO v_reg
  FROM public.registrations
  WHERE id = p_registration_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Registration record not found.' USING ERRCODE = '22023';
  END IF;

  IF v_reg.owner_student_id IS DISTINCT FROM v_student_id THEN
    RAISE EXCEPTION 'Only the registration owner or group leader may cancel this registration.' USING ERRCODE = '42501';
  END IF;

  IF v_reg.registration_status IN ('cancelled', 'rejected') THEN
    RAISE EXCEPTION 'This registration is already %.', v_reg.registration_status USING ERRCODE = 'P0001';
  END IF;

  IF v_reg.registration_status IN ('participated', 'completed') THEN
    RAISE EXCEPTION 'Completed or participated entries cannot be cancelled.' USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (SELECT 1 FROM public.attendance AS a WHERE a.registration_id = p_registration_id) THEN
    RAISE EXCEPTION 'Cancellation is blocked because official attendance has already been recorded.' USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.result_recipients AS rr
    INNER JOIN public.results AS r
      ON r.id = rr.result_id
    WHERE r.programme_id = v_reg.programme_id
      AND rr.student_id IN (
        SELECT rm.student_id
        FROM public.registration_members AS rm
        WHERE rm.registration_id = p_registration_id
          AND rm.student_id IS NOT NULL
      )
  ) THEN
    RAISE EXCEPTION 'Cancellation is blocked because official competition results reference this entry.' USING ERRCODE = 'P0001';
  END IF;

  SELECT *
  INTO v_prog
  FROM public.programmes
  WHERE id = v_reg.programme_id
  FOR UPDATE;

  IF v_prog.registration_deadline IS NOT NULL AND v_now > v_prog.registration_deadline THEN
    RAISE EXCEPTION 'The cancellation window closed when the registration deadline passed.' USING ERRCODE = 'P0001';
  END IF;

  -- Notify active members before deactivating membership flags
  FOR v_member IN
    SELECT DISTINCT rm.student_id
    FROM public.registration_members AS rm
    WHERE rm.registration_id = p_registration_id
      AND rm.student_id IS NOT NULL
      AND rm.is_active = true
  LOOP
    INSERT INTO public.notifications (
      recipient_student_id,
      notification_type,
      title,
      message,
      related_programme_id,
      action_path,
      idempotency_key
    )
    VALUES (
      v_member.student_id,
      'registration',
      'Registration Cancelled: ' || v_prog.name,
      'Your registration for ' || v_prog.name || ' was cancelled' ||
        CASE WHEN v_clean_reason IS NOT NULL THEN ' (' || left(v_clean_reason, 120) || ').' ELSE '.' END,
      v_prog.id,
      'student/participation.html',
      'reg_student_cancelled:' || p_registration_id::text || ':' || v_member.student_id::text || ':' || extract(epoch FROM v_now)::bigint::text
    )
    ON CONFLICT (idempotency_key) DO NOTHING;
  END LOOP;

  UPDATE public.registrations
  SET registration_status = 'cancelled',
      cancelled_at = v_now,
      review_notes = COALESCE(v_clean_reason, review_notes, 'Cancelled by student before deadline.')
  WHERE id = p_registration_id;

  UPDATE public.registration_members
  SET is_active = false
  WHERE registration_id = p_registration_id;

  RETURN jsonb_build_object(
    'registrationId', p_registration_id,
    'programmeId', v_prog.id,
    'programmeName', v_prog.name,
    'registrationStatus', 'cancelled'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_student_registration(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cancel_student_registration(uuid, text) TO authenticated;

-- =============================================================================
-- 9. Venue Schedule Overlap Conflict Detector (Section 18)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.detect_venue_schedule_conflicts(
  p_venue text,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_exclude_schedule_id uuid DEFAULT NULL
)
RETURNS TABLE (
  schedule_id uuid,
  programme_id uuid,
  programme_name text,
  venue text,
  starts_at timestamptz,
  ends_at timestamptz,
  schedule_status text,
  is_published boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_norm_venue text := lower(btrim(COALESCE(p_venue, '')));
BEGIN
  IF NOT public.is_mfa_verified_admin() AND current_user <> 'service_role' THEN
    RAISE EXCEPTION 'MFA-verified administrator session required.' USING ERRCODE = '42501';
  END IF;

  IF v_norm_venue = '' OR p_starts_at IS NULL OR p_ends_at IS NULL OR p_ends_at <= p_starts_at THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    ps.id AS schedule_id,
    ps.programme_id,
    p.name AS programme_name,
    ps.venue,
    ps.starts_at,
    ps.ends_at,
    ps.schedule_status,
    ps.is_published
  FROM public.programme_schedules AS ps
  INNER JOIN public.programmes AS p
    ON p.id = ps.programme_id
  WHERE lower(btrim(ps.venue)) = v_norm_venue
    AND ps.schedule_status <> 'cancelled'
    AND (p_exclude_schedule_id IS NULL OR ps.id <> p_exclude_schedule_id)
    AND ps.starts_at < p_ends_at
    AND ps.ends_at > p_starts_at
  ORDER BY ps.starts_at ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.detect_venue_schedule_conflicts(text, timestamptz, timestamptz, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.detect_venue_schedule_conflicts(text, timestamptz, timestamptz, uuid) TO authenticated, service_role;

-- =============================================================================
-- 10. Faculty Admin Phase 11 Dashboard & Module Operational Counters
--     (Section 23: Distinct approved participants; imported students excluded)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.admin_get_phase11_dashboard_stats()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_now timestamptz := pg_catalog.now();
  v_total_prog integer := 0;
  v_pub_prog integer := 0;
  v_draft_prog integer := 0;
  v_arch_prog integer := 0;
  v_open_reg_prog integer := 0;
  v_total_reg integer := 0;
  v_pending_reg integer := 0;
  v_approved_reg integer := 0;
  v_rejected_reg integer := 0;
  v_cancelled_reg integer := 0;
  v_unique_participants integer := 0;
  v_att_eligible integer := 0;
  v_att_present integer := 0;
  v_att_absent integer := 0;
  v_att_excused integer := 0;
BEGIN
  IF NOT public.is_mfa_verified_admin() AND current_user <> 'service_role' THEN
    RAISE EXCEPTION 'MFA-verified administrator session required.' USING ERRCODE = '42501';
  END IF;

  SELECT
    COUNT(*)::integer,
    COUNT(*) FILTER (WHERE publication_status = 'published')::integer,
    COUNT(*) FILTER (WHERE publication_status = 'draft')::integer,
    COUNT(*) FILTER (WHERE publication_status = 'archived')::integer,
    COUNT(*) FILTER (
      WHERE publication_status = 'published'
        AND registration_status = 'open'
        AND (registration_opens_at IS NULL OR registration_opens_at <= v_now)
        AND (registration_deadline IS NULL OR registration_deadline >= v_now)
    )::integer
  INTO v_total_prog, v_pub_prog, v_draft_prog, v_arch_prog, v_open_reg_prog
  FROM public.programmes;

  SELECT
    COUNT(*)::integer,
    COUNT(*) FILTER (WHERE registration_status = 'pending')::integer,
    COUNT(*) FILTER (WHERE registration_status IN ('approved', 'registered', 'participated', 'completed'))::integer,
    COUNT(*) FILTER (WHERE registration_status = 'rejected')::integer,
    COUNT(*) FILTER (WHERE registration_status = 'cancelled')::integer
  INTO v_total_reg, v_pending_reg, v_approved_reg, v_rejected_reg, v_cancelled_reg
  FROM public.registrations;

  SELECT COUNT(DISTINCT rm.student_id)::integer
  INTO v_unique_participants
  FROM public.registration_members AS rm
  INNER JOIN public.registrations AS r
    ON r.id = rm.registration_id
  WHERE rm.student_id IS NOT NULL
    AND rm.is_active = true
    AND r.registration_status IN ('approved', 'registered', 'participated', 'completed');

  SELECT COUNT(*)::integer
  INTO v_att_eligible
  FROM public.registration_members AS rm
  INNER JOIN public.registrations AS r
    ON r.id = rm.registration_id
  WHERE rm.student_id IS NOT NULL
    AND rm.is_active = true
    AND r.registration_status IN ('approved', 'registered', 'participated', 'completed');

  SELECT
    COUNT(*) FILTER (WHERE attendance_status = 'present')::integer,
    COUNT(*) FILTER (WHERE attendance_status = 'absent')::integer,
    COUNT(*) FILTER (WHERE attendance_status = 'excused')::integer
  INTO v_att_present, v_att_absent, v_att_excused
  FROM public.attendance;

  RETURN jsonb_build_object(
    'totalProgrammes', COALESCE(v_total_prog, 0),
    'publishedProgrammes', COALESCE(v_pub_prog, 0),
    'draftProgrammes', COALESCE(v_draft_prog, 0),
    'archivedProgrammes', COALESCE(v_arch_prog, 0),
    'openRegistrations', COALESCE(v_open_reg_prog, 0),
    'totalRegistrations', COALESCE(v_total_reg, 0),
    'pendingApprovals', COALESCE(v_pending_reg, 0),
    'approvedRegistrations', COALESCE(v_approved_reg, 0),
    'rejectedRegistrations', COALESCE(v_rejected_reg, 0),
    'cancelledRegistrations', COALESCE(v_cancelled_reg, 0),
    'uniqueApprovedParticipants', COALESCE(v_unique_participants, 0),
    'attendance', jsonb_build_object(
      'eligibleParticipants', COALESCE(v_att_eligible, 0),
      'presentCount', COALESCE(v_att_present, 0),
      'absentCount', COALESCE(v_att_absent, 0),
      'excusedCount', COALESCE(v_att_excused, 0),
      'markedTotal', COALESCE(v_att_present, 0) + COALESCE(v_att_absent, 0) + COALESCE(v_att_excused, 0)
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_get_phase11_dashboard_stats() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_get_phase11_dashboard_stats() TO authenticated, service_role;

-- =============================================================================
-- 11. Selective Realtime Publication for `programme_schedules` & `programmes`
--     (Section 19: Narrowly scoped Realtime; RLS strictly gates published rows!)
-- =============================================================================
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'programmes'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.programmes;
    END IF;

    IF NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'programme_schedules'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.programme_schedules;
    END IF;
  END IF;
END;
$$;

COMMIT;
