-- =============================================================================
-- SARVAM 2027 — Migration 07: Performance Indexes, Uniqueness & Triggers
-- Optimized for ~600 registered students and ~50 concurrent festival users.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Case-Insensitive Email Uniqueness & Partial Business-Rule Unique Indexes
-- -----------------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS uq_student_profiles_email_lower
  ON public.student_profiles (lower(registered_email));

CREATE UNIQUE INDEX IF NOT EXISTS uq_admin_profiles_email_lower
  ON public.administrator_profiles (lower(email));

-- Prevent duplicate active individual/team-owner registrations for the same programme
CREATE UNIQUE INDEX IF NOT EXISTS uq_active_registration_owner_programme
  ON public.registrations (programme_id, owner_student_id)
  WHERE owner_student_id IS NOT NULL AND registration_status NOT IN ('cancelled', 'rejected');

-- Prevent a student from being an active member on multiple entries in the same programme
CREATE UNIQUE INDEX IF NOT EXISTS uq_active_member_per_programme
  ON public.registration_members (programme_id, student_id)
  WHERE student_id IS NOT NULL AND is_active = true;

-- Prevent duplicate non-revoked certificates of the same type per student & programme
CREATE UNIQUE INDEX IF NOT EXISTS uq_active_certificate_owner_prog_type
  ON public.certificates (student_id, programme_id, certificate_type)
  WHERE student_id IS NOT NULL AND is_revoked = false;

-- -----------------------------------------------------------------------------
-- 2. Targeted Lookup & RLS Policy Indexes (Section 24)
-- -----------------------------------------------------------------------------
-- Identity & RLS policy lookups
CREATE INDEX IF NOT EXISTS idx_student_profiles_dept_sem_status
  ON public.student_profiles (department_code, semester, account_status);

CREATE INDEX IF NOT EXISTS idx_student_profiles_auth_active
  ON public.student_profiles (auth_user_id)
  WHERE account_status = 'active' AND activation_status = 'activated';

CREATE INDEX IF NOT EXISTS idx_admin_profiles_auth_active
  ON public.administrator_profiles (auth_user_id)
  WHERE account_status = 'active';

CREATE INDEX IF NOT EXISTS idx_account_activation_student_status
  ON public.account_activation (student_id, status, expires_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created_desc
  ON public.audit_logs (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_entity_record
  ON public.audit_logs (affected_entity, record_id);

-- Programmes & schedules
CREATE INDEX IF NOT EXISTS idx_programmes_category_pub
  ON public.programmes (category_id, publication_status);

CREATE INDEX IF NOT EXISTS idx_programmes_published_featured
  ON public.programmes (publication_status, is_featured, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_programme_schedules_pub_starts
  ON public.programme_schedules (is_published, starts_at ASC);

CREATE INDEX IF NOT EXISTS idx_programme_schedules_programme
  ON public.programme_schedules (programme_id, starts_at ASC);

-- Registrations & attendance
CREATE INDEX IF NOT EXISTS idx_registrations_owner_status
  ON public.registrations (owner_student_id, registration_status, submitted_at DESC);

CREATE INDEX IF NOT EXISTS idx_registrations_prog_status
  ON public.registrations (programme_id, registration_status);

CREATE INDEX IF NOT EXISTS idx_registrations_dept
  ON public.registrations (department_code, registration_status);

CREATE INDEX IF NOT EXISTS idx_reg_members_student
  ON public.registration_members (student_id, is_active);

CREATE INDEX IF NOT EXISTS idx_attendance_prog_status
  ON public.attendance (programme_id, attendance_status);

CREATE INDEX IF NOT EXISTS idx_attendance_student
  ON public.attendance (student_id);

-- Results, standings & certificates
CREATE INDEX IF NOT EXISTS idx_results_status_dept
  ON public.results (result_status, department_code, published_at DESC);

CREATE INDEX IF NOT EXISTS idx_results_programme_status
  ON public.results (programme_id, result_status);

CREATE INDEX IF NOT EXISTS idx_result_recipients_student
  ON public.result_recipients (student_id);

CREATE INDEX IF NOT EXISTS idx_score_adjustments_status_dept
  ON public.score_adjustments (approval_status, department_code);

CREATE INDEX IF NOT EXISTS idx_certificates_student_pub
  ON public.certificates (student_id, publication_status, is_revoked);

CREATE INDEX IF NOT EXISTS idx_certificates_programme
  ON public.certificates (programme_id, certificate_type);

-- Content, notifications, email queue & CSV imports
CREATE INDEX IF NOT EXISTS idx_announcements_pub_audience
  ON public.announcements (publication_status, target_audience, published_at DESC);

CREATE INDEX IF NOT EXISTS idx_gallery_albums_pub_order
  ON public.gallery_albums (publication_status, display_order ASC);

CREATE INDEX IF NOT EXISTS idx_gallery_media_pub_order
  ON public.gallery_media (publication_status, album_id, display_order ASC);

CREATE INDEX IF NOT EXISTS idx_notifications_recipient_unread
  ON public.notifications (recipient_student_id, is_read, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_email_queue_dispatch
  ON public.email_queue (delivery_status, priority_tier, next_attempt_at ASC)
  WHERE delivery_status IN ('queued', 'processing');

CREATE INDEX IF NOT EXISTS idx_email_logs_queue
  ON public.email_delivery_logs (email_queue_id, attempt_number ASC);

CREATE INDEX IF NOT EXISTS idx_import_job_items_job_stage
  ON public.import_job_items (import_job_id, provisioning_stage);

-- -----------------------------------------------------------------------------
-- 3. `updated_at` Maintenance & Immutable Audit Log Triggers
-- -----------------------------------------------------------------------------
DROP TRIGGER IF EXISTS trg_student_profiles_updated_at ON public.student_profiles;
CREATE TRIGGER trg_student_profiles_updated_at
  BEFORE UPDATE ON public.student_profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_administrator_profiles_updated_at ON public.administrator_profiles;
CREATE TRIGGER trg_administrator_profiles_updated_at
  BEFORE UPDATE ON public.administrator_profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_festival_settings_updated_at ON public.festival_settings;
CREATE TRIGGER trg_festival_settings_updated_at
  BEFORE UPDATE ON public.festival_settings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_programme_categories_updated_at ON public.programme_categories;
CREATE TRIGGER trg_programme_categories_updated_at
  BEFORE UPDATE ON public.programme_categories
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_programmes_updated_at ON public.programmes;
CREATE TRIGGER trg_programmes_updated_at
  BEFORE UPDATE ON public.programmes
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_programme_schedules_updated_at ON public.programme_schedules;
CREATE TRIGGER trg_programme_schedules_updated_at
  BEFORE UPDATE ON public.programme_schedules
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_registrations_updated_at ON public.registrations;
CREATE TRIGGER trg_registrations_updated_at
  BEFORE UPDATE ON public.registrations
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_scoring_rules_updated_at ON public.scoring_rules;
CREATE TRIGGER trg_scoring_rules_updated_at
  BEFORE UPDATE ON public.scoring_rules
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_results_updated_at ON public.results;
CREATE TRIGGER trg_results_updated_at
  BEFORE UPDATE ON public.results
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_certificate_templates_updated_at ON public.certificate_templates;
CREATE TRIGGER trg_certificate_templates_updated_at
  BEFORE UPDATE ON public.certificate_templates
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_certificates_updated_at ON public.certificates;
CREATE TRIGGER trg_certificates_updated_at
  BEFORE UPDATE ON public.certificates
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_announcements_updated_at ON public.announcements;
CREATE TRIGGER trg_announcements_updated_at
  BEFORE UPDATE ON public.announcements
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_gallery_albums_updated_at ON public.gallery_albums;
CREATE TRIGGER trg_gallery_albums_updated_at
  BEFORE UPDATE ON public.gallery_albums
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_gallery_media_updated_at ON public.gallery_media;
CREATE TRIGGER trg_gallery_media_updated_at
  BEFORE UPDATE ON public.gallery_media
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_email_templates_updated_at ON public.email_templates;
CREATE TRIGGER trg_email_templates_updated_at
  BEFORE UPDATE ON public.email_templates
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_email_queue_updated_at ON public.email_queue;
CREATE TRIGGER trg_email_queue_updated_at
  BEFORE UPDATE ON public.email_queue
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_import_jobs_updated_at ON public.import_jobs;
CREATE TRIGGER trg_import_jobs_updated_at
  BEFORE UPDATE ON public.import_jobs
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Immutable append-only audit log protection (blocks UPDATE and DELETE)
DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON public.audit_logs;
CREATE TRIGGER trg_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON public.audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.prevent_audit_log_mutation();

COMMIT;
