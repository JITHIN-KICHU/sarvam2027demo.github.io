-- =============================================================================
-- SARVAM 2027 — Migration 08: Security Helper Functions, Deny-by-Default Grants,
--               Row Level Security (RLS), Public-Safe Views & Selective Realtime
-- =============================================================================

BEGIN;

-- =============================================================================
-- 1. Trusted Role & Assurance Helper Functions (Safe `search_path`)
-- =============================================================================

-- Reads Authentication Assurance Level (`aal1` or `aal2`) from the verified JWT.
CREATE OR REPLACE FUNCTION public.current_jwt_aal()
RETURNS text
LANGUAGE sql
STABLE
SET search_path = pg_catalog, public
AS $$
  SELECT COALESCE(auth.jwt() ->> 'aal', 'aal1');
$$;

REVOKE ALL ON FUNCTION public.current_jwt_aal() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.current_jwt_aal() TO authenticated, service_role;

-- True iff the caller has an active trusted `administrator_profiles` record.
-- Never trusts user-editable JWT `user_metadata`.
CREATE OR REPLACE FUNCTION public.is_active_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.administrator_profiles AS ap
    WHERE ap.auth_user_id = auth.uid()
      AND ap.account_status = 'active'
  );
$$;

REVOKE ALL ON FUNCTION public.is_active_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_active_admin() TO authenticated, service_role;

-- True iff the caller is an active administrator AND has completed TOTP MFA (`aal2`).
CREATE OR REPLACE FUNCTION public.is_mfa_verified_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT public.is_active_admin() AND public.current_jwt_aal() = 'aal2';
$$;

REVOKE ALL ON FUNCTION public.is_mfa_verified_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_mfa_verified_admin() TO authenticated, service_role;

-- Returns `student_profiles.id` ONLY when the caller's student account is BOTH
-- `account_status = 'active'` AND `activation_status = 'activated'`.
-- Unactivated (temporary-password) or deactivated students receive NULL.
CREATE OR REPLACE FUNCTION public.current_activated_student_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT sp.id
  FROM public.student_profiles AS sp
  WHERE sp.auth_user_id = auth.uid()
    AND sp.account_status = 'active'
    AND sp.activation_status = 'activated'
    AND sp.anonymized_at IS NULL
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.current_activated_student_id() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.current_activated_student_id() TO authenticated, service_role;

-- Narrow controlled function allowing an activated student to mark ONLY their own
-- notification as read without granting direct UPDATE on `public.notifications`.
CREATE OR REPLACE FUNCTION public.mark_own_notification_read(p_notification_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_student_id uuid;
  v_updated integer;
BEGIN
  IF p_notification_id IS NULL THEN
    RAISE EXCEPTION 'Notification identifier is required.' USING ERRCODE = '22023';
  END IF;

  v_student_id := public.current_activated_student_id();
  IF v_student_id IS NULL THEN
    RAISE EXCEPTION 'Active verified student session required.' USING ERRCODE = '42501';
  END IF;

  UPDATE public.notifications
  SET is_read = true,
      read_at = COALESCE(read_at, pg_catalog.now())
  WHERE id = p_notification_id
    AND recipient_student_id = v_student_id;

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated > 0;
END;
$$;

REVOKE ALL ON FUNCTION public.mark_own_notification_read(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mark_own_notification_read(uuid) TO authenticated;

-- Controlled administrator reader for full `festival_settings` (including internal
-- email/publication/emergency operational flags hidden from public & student roles).
CREATE OR REPLACE FUNCTION public.admin_get_festival_settings()
RETURNS SETOF public.festival_settings
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NOT public.is_mfa_verified_admin() THEN
    RAISE EXCEPTION 'MFA-verified administrator session required.' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT *
  FROM public.festival_settings
  WHERE id = 1;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_get_festival_settings() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_get_festival_settings() TO authenticated;

-- =============================================================================
-- 2. Enable & Force Row Level Security on ALL Application Tables (Deny-by-Default)
-- =============================================================================
ALTER TABLE public.departments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.departments FORCE ROW LEVEL SECURITY;

ALTER TABLE public.student_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_profiles FORCE ROW LEVEL SECURITY;

ALTER TABLE public.administrator_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.administrator_profiles FORCE ROW LEVEL SECURITY;

ALTER TABLE public.account_activation ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_activation FORCE ROW LEVEL SECURITY;

ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs FORCE ROW LEVEL SECURITY;

ALTER TABLE public.festival_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.festival_settings FORCE ROW LEVEL SECURITY;

ALTER TABLE public.programme_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.programme_categories FORCE ROW LEVEL SECURITY;

ALTER TABLE public.programmes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.programmes FORCE ROW LEVEL SECURITY;

ALTER TABLE public.programme_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.programme_schedules FORCE ROW LEVEL SECURITY;

ALTER TABLE public.registrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.registrations FORCE ROW LEVEL SECURITY;

ALTER TABLE public.registration_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.registration_members FORCE ROW LEVEL SECURITY;

ALTER TABLE public.attendance ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance FORCE ROW LEVEL SECURITY;

ALTER TABLE public.scoring_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scoring_rules FORCE ROW LEVEL SECURITY;

ALTER TABLE public.results ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.results FORCE ROW LEVEL SECURITY;

ALTER TABLE public.result_recipients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.result_recipients FORCE ROW LEVEL SECURITY;

ALTER TABLE public.score_adjustments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.score_adjustments FORCE ROW LEVEL SECURITY;

ALTER TABLE public.certificate_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.certificate_templates FORCE ROW LEVEL SECURITY;

ALTER TABLE public.certificates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.certificates FORCE ROW LEVEL SECURITY;

ALTER TABLE public.announcements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.announcements FORCE ROW LEVEL SECURITY;

ALTER TABLE public.gallery_albums ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gallery_albums FORCE ROW LEVEL SECURITY;

ALTER TABLE public.gallery_media ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gallery_media FORCE ROW LEVEL SECURITY;

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications FORCE ROW LEVEL SECURITY;

ALTER TABLE public.email_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_templates FORCE ROW LEVEL SECURITY;

ALTER TABLE public.email_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_queue FORCE ROW LEVEL SECURITY;

ALTER TABLE public.email_delivery_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_delivery_logs FORCE ROW LEVEL SECURITY;

ALTER TABLE public.import_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.import_jobs FORCE ROW LEVEL SECURITY;

ALTER TABLE public.import_job_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.import_job_items FORCE ROW LEVEL SECURITY;

-- =============================================================================
-- 3. Explicit Table & Column Privilege Hardening (Least Privilege)
-- =============================================================================
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, authenticated;

-- Public (`anon`) receives SELECT ONLY on approved public tables & public columns
GRANT SELECT ON TABLE public.departments TO anon;
GRANT SELECT (
  id,
  festival_name,
  subtitle,
  college_name,
  venue_name,
  timezone,
  start_date,
  end_date,
  dates_label,
  schedule_published,
  guidelines_published,
  general_guidelines,
  registration_state,
  updated_at
) ON TABLE public.festival_settings TO anon;
GRANT SELECT ON TABLE public.programme_categories TO anon;
GRANT SELECT ON TABLE public.programmes TO anon;
GRANT SELECT ON TABLE public.programme_schedules TO anon;
GRANT SELECT (
  id,
  programme_id,
  department_code,
  position_code,
  position_label,
  public_winner_display,
  awarded_points,
  result_status,
  published_at
) ON TABLE public.results TO anon;
GRANT SELECT (
  id,
  department_code,
  points_delta,
  approval_status,
  published_at
) ON TABLE public.score_adjustments TO anon;
GRANT SELECT (
  id,
  title,
  summary,
  body,
  category,
  priority,
  target_audience,
  publication_status,
  published_at
) ON TABLE public.announcements TO anon;
GRANT SELECT ON TABLE public.gallery_albums TO anon;
GRANT SELECT ON TABLE public.gallery_media TO anon;

-- `authenticated` receives grants gated strictly by RLS policies below:
-- Note: `account_activation` has ZERO grants to `anon` or `authenticated` (trusted backend only!).
GRANT SELECT ON TABLE public.departments TO authenticated;
GRANT SELECT (
  id,
  festival_name,
  subtitle,
  college_name,
  venue_name,
  timezone,
  start_date,
  end_date,
  dates_label,
  schedule_published,
  guidelines_published,
  general_guidelines,
  registration_state,
  updated_at
) ON TABLE public.festival_settings TO authenticated;
GRANT UPDATE ON TABLE public.festival_settings TO authenticated;

GRANT SELECT, INSERT, UPDATE ON TABLE public.student_profiles TO authenticated;
GRANT SELECT ON TABLE public.administrator_profiles TO authenticated;
GRANT SELECT, INSERT ON TABLE public.audit_logs TO authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.programme_categories TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.programmes TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.programme_schedules TO authenticated;

GRANT SELECT, INSERT, UPDATE ON TABLE public.registrations TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.registration_members TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.attendance TO authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.scoring_rules TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.results TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.result_recipients TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.score_adjustments TO authenticated;

GRANT SELECT, INSERT, UPDATE ON TABLE public.certificate_templates TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.certificates TO authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.announcements TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.gallery_albums TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.gallery_media TO authenticated;

GRANT SELECT, INSERT ON TABLE public.notifications TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.email_templates TO authenticated;
GRANT SELECT ON TABLE public.email_queue TO authenticated;
GRANT SELECT ON TABLE public.email_delivery_logs TO authenticated;
GRANT SELECT ON TABLE public.import_jobs TO authenticated;
GRANT SELECT ON TABLE public.import_job_items TO authenticated;

-- =============================================================================
-- 4. Row Level Security Policies
-- =============================================================================

-- 4.1 Departments
DROP POLICY IF EXISTS departments_public_read ON public.departments;
CREATE POLICY departments_public_read
  ON public.departments FOR SELECT
  TO anon, authenticated
  USING (is_active = true);

DROP POLICY IF EXISTS departments_admin_read_all ON public.departments;
CREATE POLICY departments_admin_read_all
  ON public.departments FOR SELECT
  TO authenticated
  USING (public.is_mfa_verified_admin());

-- 4.2 Student Profiles (Activated students read ONLY own row; ZERO student UPDATE/DELETE)
DROP POLICY IF EXISTS student_profiles_own_read ON public.student_profiles;
CREATE POLICY student_profiles_own_read
  ON public.student_profiles FOR SELECT
  TO authenticated
  USING (id = public.current_activated_student_id());

DROP POLICY IF EXISTS student_profiles_admin_select ON public.student_profiles;
CREATE POLICY student_profiles_admin_select
  ON public.student_profiles FOR SELECT
  TO authenticated
  USING (public.is_mfa_verified_admin());

DROP POLICY IF EXISTS student_profiles_admin_insert ON public.student_profiles;
CREATE POLICY student_profiles_admin_insert
  ON public.student_profiles FOR INSERT
  TO authenticated
  WITH CHECK (public.is_mfa_verified_admin());

DROP POLICY IF EXISTS student_profiles_admin_update ON public.student_profiles;
CREATE POLICY student_profiles_admin_update
  ON public.student_profiles FOR UPDATE
  TO authenticated
  USING (public.is_mfa_verified_admin())
  WITH CHECK (public.is_mfa_verified_admin());

-- 4.3 Administrator Profiles (Active admin reads own profile; MFA admin reads directory)
DROP POLICY IF EXISTS admin_profiles_self_read ON public.administrator_profiles;
CREATE POLICY admin_profiles_self_read
  ON public.administrator_profiles FOR SELECT
  TO authenticated
  USING (auth_user_id = auth.uid() AND account_status = 'active');

DROP POLICY IF EXISTS admin_profiles_mfa_read_all ON public.administrator_profiles;
CREATE POLICY admin_profiles_mfa_read_all
  ON public.administrator_profiles FOR SELECT
  TO authenticated
  USING (public.is_mfa_verified_admin());

-- 4.4 Account Activation Challenges: NO anon/authenticated policies (backend Edge Function only)

-- 4.5 Audit Logs (MFA-verified admin SELECT & INSERT only; ZERO UPDATE or DELETE)
DROP POLICY IF EXISTS audit_logs_admin_read ON public.audit_logs;
CREATE POLICY audit_logs_admin_read
  ON public.audit_logs FOR SELECT
  TO authenticated
  USING (public.is_mfa_verified_admin());

DROP POLICY IF EXISTS audit_logs_admin_insert ON public.audit_logs;
CREATE POLICY audit_logs_admin_insert
  ON public.audit_logs FOR INSERT
  TO authenticated
  WITH CHECK (public.is_mfa_verified_admin());

-- 4.6 Festival Settings (Public columns readable via column grant; updates require MFA admin)
DROP POLICY IF EXISTS festival_settings_public_read ON public.festival_settings;
CREATE POLICY festival_settings_public_read
  ON public.festival_settings FOR SELECT
  TO anon, authenticated
  USING (id = 1);

DROP POLICY IF EXISTS festival_settings_admin_update ON public.festival_settings;
CREATE POLICY festival_settings_admin_update
  ON public.festival_settings FOR UPDATE
  TO authenticated
  USING (public.is_mfa_verified_admin())
  WITH CHECK (id = 1 AND public.is_mfa_verified_admin());

-- 4.7 Programme Categories
DROP POLICY IF EXISTS categories_public_read ON public.programme_categories;
CREATE POLICY categories_public_read
  ON public.programme_categories FOR SELECT
  TO anon, authenticated
  USING (availability_status = 'active');

DROP POLICY IF EXISTS categories_admin_all ON public.programme_categories;
CREATE POLICY categories_admin_all
  ON public.programme_categories FOR ALL
  TO authenticated
  USING (public.is_mfa_verified_admin())
  WITH CHECK (public.is_mfa_verified_admin());

-- 4.8 Programmes
DROP POLICY IF EXISTS programmes_public_read ON public.programmes;
CREATE POLICY programmes_public_read
  ON public.programmes FOR SELECT
  TO anon, authenticated
  USING (publication_status = 'published');

DROP POLICY IF EXISTS programmes_admin_all ON public.programmes;
CREATE POLICY programmes_admin_all
  ON public.programmes FOR ALL
  TO authenticated
  USING (public.is_mfa_verified_admin())
  WITH CHECK (public.is_mfa_verified_admin());

-- 4.9 Programme Schedules
DROP POLICY IF EXISTS schedules_public_read ON public.programme_schedules;
CREATE POLICY schedules_public_read
  ON public.programme_schedules FOR SELECT
  TO anon, authenticated
  USING (
    is_published = true
    AND EXISTS (
      SELECT 1
      FROM public.programmes AS p
      WHERE p.id = programme_schedules.programme_id
        AND p.publication_status = 'published'
    )
  );

DROP POLICY IF EXISTS schedules_admin_all ON public.programme_schedules;
CREATE POLICY schedules_admin_all
  ON public.programme_schedules FOR ALL
  TO authenticated
  USING (public.is_mfa_verified_admin())
  WITH CHECK (public.is_mfa_verified_admin());

-- 4.10 Registrations & Registration Members
-- Helper check avoiding policy recursion when evaluating team membership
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
      AND rm.is_active = true
  );
$$;

REVOKE ALL ON FUNCTION public.student_is_member_of_registration(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.student_is_member_of_registration(uuid) TO authenticated;

DROP POLICY IF EXISTS registrations_student_own_read ON public.registrations;
CREATE POLICY registrations_student_own_read
  ON public.registrations FOR SELECT
  TO authenticated
  USING (
    owner_student_id = public.current_activated_student_id()
    OR public.student_is_member_of_registration(id)
  );

DROP POLICY IF EXISTS registrations_admin_all ON public.registrations;
CREATE POLICY registrations_admin_all
  ON public.registrations FOR ALL
  TO authenticated
  USING (public.is_mfa_verified_admin())
  WITH CHECK (public.is_mfa_verified_admin());

DROP POLICY IF EXISTS reg_members_student_own_read ON public.registration_members;
CREATE POLICY reg_members_student_own_read
  ON public.registration_members FOR SELECT
  TO authenticated
  USING (
    student_id = public.current_activated_student_id()
    OR public.student_is_member_of_registration(registration_id)
  );

DROP POLICY IF EXISTS reg_members_admin_all ON public.registration_members;
CREATE POLICY reg_members_admin_all
  ON public.registration_members FOR ALL
  TO authenticated
  USING (public.is_mfa_verified_admin())
  WITH CHECK (public.is_mfa_verified_admin());

-- 4.11 Attendance
DROP POLICY IF EXISTS attendance_student_own_read ON public.attendance;
CREATE POLICY attendance_student_own_read
  ON public.attendance FOR SELECT
  TO authenticated
  USING (student_id = public.current_activated_student_id());

DROP POLICY IF EXISTS attendance_admin_all ON public.attendance;
CREATE POLICY attendance_admin_all
  ON public.attendance FOR ALL
  TO authenticated
  USING (public.is_mfa_verified_admin())
  WITH CHECK (public.is_mfa_verified_admin());

-- 4.12 Scoring Rules (MFA admin managed; read-only for authenticated transparency if active)
DROP POLICY IF EXISTS scoring_rules_admin_all ON public.scoring_rules;
CREATE POLICY scoring_rules_admin_all
  ON public.scoring_rules FOR ALL
  TO authenticated
  USING (public.is_mfa_verified_admin())
  WITH CHECK (public.is_mfa_verified_admin());

-- 4.13 Results, Result Recipients & Score Adjustments
DROP POLICY IF EXISTS results_public_read_published ON public.results;
CREATE POLICY results_public_read_published
  ON public.results FOR SELECT
  TO anon, authenticated
  USING (result_status = 'published');

DROP POLICY IF EXISTS results_admin_all ON public.results;
CREATE POLICY results_admin_all
  ON public.results FOR ALL
  TO authenticated
  USING (public.is_mfa_verified_admin())
  WITH CHECK (public.is_mfa_verified_admin());

DROP POLICY IF EXISTS result_recipients_student_own_read ON public.result_recipients;
CREATE POLICY result_recipients_student_own_read
  ON public.result_recipients FOR SELECT
  TO authenticated
  USING (
    student_id = public.current_activated_student_id()
    AND EXISTS (
      SELECT 1
      FROM public.results AS r
      WHERE r.id = result_recipients.result_id
        AND r.result_status = 'published'
    )
  );

DROP POLICY IF EXISTS result_recipients_admin_all ON public.result_recipients;
CREATE POLICY result_recipients_admin_all
  ON public.result_recipients FOR ALL
  TO authenticated
  USING (public.is_mfa_verified_admin())
  WITH CHECK (public.is_mfa_verified_admin());

DROP POLICY IF EXISTS score_adjustments_public_read_published ON public.score_adjustments;
CREATE POLICY score_adjustments_public_read_published
  ON public.score_adjustments FOR SELECT
  TO anon, authenticated
  USING (approval_status = 'published');

DROP POLICY IF EXISTS score_adjustments_admin_all ON public.score_adjustments;
CREATE POLICY score_adjustments_admin_all
  ON public.score_adjustments FOR ALL
  TO authenticated
  USING (public.is_mfa_verified_admin())
  WITH CHECK (public.is_mfa_verified_admin());

-- 4.14 Certificate Templates & Certificates
DROP POLICY IF EXISTS cert_templates_admin_all ON public.certificate_templates;
CREATE POLICY cert_templates_admin_all
  ON public.certificate_templates FOR ALL
  TO authenticated
  USING (public.is_mfa_verified_admin())
  WITH CHECK (public.is_mfa_verified_admin());

DROP POLICY IF EXISTS certificates_student_own_published_read ON public.certificates;
CREATE POLICY certificates_student_own_published_read
  ON public.certificates FOR SELECT
  TO authenticated
  USING (
    student_id = public.current_activated_student_id()
    AND publication_status = 'published'
    AND approval_status = 'approved'
    AND is_revoked = false
  );

DROP POLICY IF EXISTS certificates_admin_all ON public.certificates;
CREATE POLICY certificates_admin_all
  ON public.certificates FOR ALL
  TO authenticated
  USING (public.is_mfa_verified_admin())
  WITH CHECK (public.is_mfa_verified_admin());

-- 4.15 Announcements
DROP POLICY IF EXISTS announcements_public_read ON public.announcements;
CREATE POLICY announcements_public_read
  ON public.announcements FOR SELECT
  TO anon, authenticated
  USING (publication_status = 'published' AND target_audience = 'public');

DROP POLICY IF EXISTS announcements_student_targeted_read ON public.announcements;
CREATE POLICY announcements_student_targeted_read
  ON public.announcements FOR SELECT
  TO authenticated
  USING (
    publication_status = 'published'
    AND public.current_activated_student_id() IS NOT NULL
    AND (
      target_audience = 'students'
      OR EXISTS (
        SELECT 1
        FROM public.student_profiles AS sp
        WHERE sp.id = public.current_activated_student_id()
          AND sp.department_code = announcements.target_audience
      )
    )
  );

DROP POLICY IF EXISTS announcements_admin_all ON public.announcements;
CREATE POLICY announcements_admin_all
  ON public.announcements FOR ALL
  TO authenticated
  USING (public.is_mfa_verified_admin())
  WITH CHECK (public.is_mfa_verified_admin());

-- 4.16 Gallery Albums & Gallery Media
DROP POLICY IF EXISTS gallery_albums_public_read ON public.gallery_albums;
CREATE POLICY gallery_albums_public_read
  ON public.gallery_albums FOR SELECT
  TO anon, authenticated
  USING (publication_status = 'published');

DROP POLICY IF EXISTS gallery_albums_admin_all ON public.gallery_albums;
CREATE POLICY gallery_albums_admin_all
  ON public.gallery_albums FOR ALL
  TO authenticated
  USING (public.is_mfa_verified_admin())
  WITH CHECK (public.is_mfa_verified_admin());

DROP POLICY IF EXISTS gallery_media_public_read ON public.gallery_media;
CREATE POLICY gallery_media_public_read
  ON public.gallery_media FOR SELECT
  TO anon, authenticated
  USING (publication_status = 'published');

DROP POLICY IF EXISTS gallery_media_admin_all ON public.gallery_media;
CREATE POLICY gallery_media_admin_all
  ON public.gallery_media FOR ALL
  TO authenticated
  USING (public.is_mfa_verified_admin())
  WITH CHECK (public.is_mfa_verified_admin());

-- 4.17 Notifications, Email Templates/Queue/Logs & Import Jobs
DROP POLICY IF EXISTS notifications_student_own_read ON public.notifications;
CREATE POLICY notifications_student_own_read
  ON public.notifications FOR SELECT
  TO authenticated
  USING (recipient_student_id = public.current_activated_student_id());

DROP POLICY IF EXISTS notifications_admin_read_insert ON public.notifications;
CREATE POLICY notifications_admin_read_insert
  ON public.notifications FOR ALL
  TO authenticated
  USING (public.is_mfa_verified_admin())
  WITH CHECK (public.is_mfa_verified_admin());

DROP POLICY IF EXISTS email_templates_admin_all ON public.email_templates;
CREATE POLICY email_templates_admin_all
  ON public.email_templates FOR ALL
  TO authenticated
  USING (public.is_mfa_verified_admin())
  WITH CHECK (public.is_mfa_verified_admin());

DROP POLICY IF EXISTS email_queue_admin_read ON public.email_queue;
CREATE POLICY email_queue_admin_read
  ON public.email_queue FOR SELECT
  TO authenticated
  USING (public.is_mfa_verified_admin());

DROP POLICY IF EXISTS email_logs_admin_read ON public.email_delivery_logs;
CREATE POLICY email_logs_admin_read
  ON public.email_delivery_logs FOR SELECT
  TO authenticated
  USING (public.is_mfa_verified_admin());

DROP POLICY IF EXISTS import_jobs_admin_read ON public.import_jobs;
CREATE POLICY import_jobs_admin_read
  ON public.import_jobs FOR SELECT
  TO authenticated
  USING (public.is_mfa_verified_admin());

DROP POLICY IF EXISTS import_job_items_admin_read ON public.import_job_items;
CREATE POLICY import_job_items_admin_read
  ON public.import_job_items FOR SELECT
  TO authenticated
  USING (public.is_mfa_verified_admin());

-- =============================================================================
-- 5. Public-Safe Read Views (`security_invoker = true` — Never Bypasses RLS!)
--    Also serve as the ONLY data sources permitted for the Gemini AI Assistant.
-- =============================================================================

CREATE OR REPLACE VIEW public.v_public_festival_settings
WITH (security_invoker = true)
AS
SELECT
  fs.festival_name,
  fs.subtitle,
  fs.college_name,
  fs.venue_name,
  fs.timezone,
  fs.start_date,
  fs.end_date,
  fs.dates_label,
  fs.schedule_published,
  fs.guidelines_published,
  fs.general_guidelines,
  fs.registration_state,
  fs.updated_at
FROM public.festival_settings AS fs
WHERE fs.id = 1;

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
  p.default_venue
FROM public.programmes AS p
INNER JOIN public.programme_categories AS c
  ON c.id = p.category_id
WHERE p.publication_status = 'published'
  AND c.availability_status = 'active';

CREATE OR REPLACE VIEW public.v_public_schedules
WITH (security_invoker = true)
AS
SELECT
  ps.id,
  ps.programme_id,
  p.slug AS programme_slug,
  p.name AS programme_name,
  p.participation_type,
  c.slug AS category_slug,
  c.name AS category_name,
  ps.starts_at,
  ps.ends_at,
  (ps.starts_at AT TIME ZONE 'Asia/Kolkata')::date AS schedule_date_ist,
  ps.venue,
  ps.schedule_status,
  ps.previous_starts_at,
  ps.previous_venue,
  ps.reschedule_reason
FROM public.programme_schedules AS ps
INNER JOIN public.programmes AS p
  ON p.id = ps.programme_id
INNER JOIN public.programme_categories AS c
  ON c.id = p.category_id
WHERE ps.is_published = true
  AND p.publication_status = 'published'
  AND c.availability_status = 'active';

CREATE OR REPLACE VIEW public.v_public_results
WITH (security_invoker = true)
AS
SELECT
  r.id,
  r.programme_id,
  p.slug AS programme_slug,
  p.name AS programme_name,
  p.participation_type,
  c.slug AS category_slug,
  c.name AS category_name,
  r.department_code,
  d.name AS department_name,
  d.short_name AS department_short_name,
  r.position_code,
  r.position_label,
  r.public_winner_display,
  r.awarded_points,
  r.published_at
FROM public.results AS r
INNER JOIN public.programmes AS p
  ON p.id = r.programme_id
INNER JOIN public.programme_categories AS c
  ON c.id = p.category_id
INNER JOIN public.departments AS d
  ON d.code = r.department_code
WHERE r.result_status = 'published'
  AND p.publication_status = 'published';

-- Tie-aware derived department standings (never invents 1st/2nd/3rd at 0 points)
CREATE OR REPLACE VIEW public.v_public_department_standings
WITH (security_invoker = true)
AS
WITH result_totals AS (
  SELECT
    r.department_code,
    COALESCE(SUM(r.awarded_points), 0)::integer AS result_points,
    COUNT(*)::integer AS published_result_count,
    MAX(r.published_at) AS latest_result_at
  FROM public.results AS r
  WHERE r.result_status = 'published'
  GROUP BY r.department_code
),
adjustment_totals AS (
  SELECT
    sa.department_code,
    COALESCE(SUM(sa.points_delta), 0)::integer AS adjustment_points,
    MAX(sa.published_at) AS latest_adjustment_at
  FROM public.score_adjustments AS sa
  WHERE sa.approval_status = 'published'
  GROUP BY sa.department_code
),
combined AS (
  SELECT
    d.code,
    d.name,
    d.short_name,
    d.display_order,
    GREATEST(
      0,
      COALESCE(rt.result_points, 0) + COALESCE(at.adjustment_points, 0)
    )::integer AS points,
    COALESCE(rt.published_result_count, 0) AS published_result_count,
    GREATEST(rt.latest_result_at, at.latest_adjustment_at) AS updated_at
  FROM public.departments AS d
  LEFT JOIN result_totals AS rt
    ON rt.department_code = d.code
  LEFT JOIN adjustment_totals AS at
    ON at.department_code = d.code
  WHERE d.is_active = true
),
global_state AS (
  SELECT
    BOOL_OR(points > 0) AS any_positive_points,
    BOOL_OR(published_result_count > 0) AS has_published_results,
    MAX(updated_at) AS last_updated_at
  FROM combined
)
SELECT
  c.code,
  c.name,
  c.short_name,
  c.display_order,
  c.points,
  CASE
    WHEN gs.has_published_results AND gs.any_positive_points
      THEN RANK() OVER (ORDER BY c.points DESC)::integer
    ELSE NULL
  END AS official_rank,
  COALESCE(gs.has_published_results, false) AS has_published_results,
  gs.last_updated_at AS updated_at
FROM combined AS c
CROSS JOIN global_state AS gs
ORDER BY
  CASE WHEN gs.has_published_results AND gs.any_positive_points THEN c.points ELSE 0 END DESC,
  c.display_order ASC;

CREATE OR REPLACE VIEW public.v_public_announcements
WITH (security_invoker = true)
AS
SELECT
  a.id,
  a.title,
  a.summary,
  a.body,
  a.category,
  a.priority,
  a.published_at
FROM public.announcements AS a
WHERE a.publication_status = 'published'
  AND a.target_audience = 'public';

CREATE OR REPLACE VIEW public.v_public_gallery
WITH (security_invoker = true)
AS
SELECT
  gm.id,
  gm.album_id,
  ga.slug AS album_slug,
  ga.title AS album_title,
  gm.programme_id,
  gm.category_slug,
  gm.media_type,
  gm.title,
  gm.caption,
  gm.storage_object_path,
  gm.thumbnail_storage_path,
  gm.external_video_url,
  gm.is_highlight,
  gm.display_order,
  gm.published_at
FROM public.gallery_media AS gm
LEFT JOIN public.gallery_albums AS ga
  ON ga.id = gm.album_id
WHERE gm.publication_status = 'published'
  AND (gm.album_id IS NULL OR ga.publication_status = 'published');

GRANT SELECT ON public.v_public_festival_settings TO anon, authenticated;
GRANT SELECT ON public.v_public_programmes TO anon, authenticated;
GRANT SELECT ON public.v_public_schedules TO anon, authenticated;
GRANT SELECT ON public.v_public_results TO anon, authenticated;
GRANT SELECT ON public.v_public_department_standings TO anon, authenticated;
GRANT SELECT ON public.v_public_announcements TO anon, authenticated;
GRANT SELECT ON public.v_public_gallery TO anon, authenticated;

-- =============================================================================
-- 6. Selective Supabase Realtime Configuration (Section 16 & 24)
--    Publishes ONLY public-safe score change tables (`results`, `score_adjustments`).
--    Private tables (`student_profiles`, `certificates`, `account_activation`, etc.)
--    are strictly excluded from Realtime broadcasts.
-- =============================================================================
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'results'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.results;
    END IF;

    IF NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'score_adjustments'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.score_adjustments;
    END IF;
  END IF;
END;
$$;

COMMIT;
