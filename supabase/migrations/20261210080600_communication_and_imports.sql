-- =============================================================================
-- SARVAM 2027 — Migration 06: Communication & Student CSV Import Tables
-- Tables:
--   22. public.notifications
--   23. public.email_templates
--   24. public.email_queue
--   25. public.email_delivery_logs
--   26. public.import_jobs
--   27. public.import_job_items
-- (Note: 26 domain tables total across Identity, Festival, Participation,
--  Results/Scoring, Certificates, Content, Communication, and Import Tracking.)
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 22. In-App Student Notifications
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_student_id uuid NOT NULL REFERENCES public.student_profiles(id) ON DELETE CASCADE,
  notification_type text NOT NULL,
  title text NOT NULL,
  message text NOT NULL,
  related_programme_id uuid REFERENCES public.programmes(id) ON DELETE SET NULL,
  related_result_id uuid REFERENCES public.results(id) ON DELETE SET NULL,
  related_certificate_id uuid REFERENCES public.certificates(id) ON DELETE SET NULL,
  action_path text,
  is_read boolean NOT NULL DEFAULT false,
  read_at timestamptz,
  delivery_status text NOT NULL DEFAULT 'delivered',
  retry_count smallint NOT NULL DEFAULT 0,
  error_info text,
  idempotency_key text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz DEFAULT now(),
  CONSTRAINT chk_notif_type CHECK (
    notification_type IN (
      'registration',
      'schedule',
      'results',
      'certificate',
      'security',
      'announcement'
    )
  ),
  CONSTRAINT chk_notif_title_nonempty CHECK (btrim(title) <> ''),
  CONSTRAINT chk_notif_message_nonempty CHECK (btrim(message) <> ''),
  CONSTRAINT chk_notif_delivery_status CHECK (
    delivery_status IN ('queued', 'delivered', 'failed')
  ),
  CONSTRAINT chk_notif_retry_nonneg CHECK (retry_count >= 0)
);

-- -----------------------------------------------------------------------------
-- 23. Transactional Email Templates (All 8 Required Categories)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.email_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email_category text NOT NULL UNIQUE,
  is_mandatory boolean NOT NULL DEFAULT false,
  is_enabled boolean NOT NULL DEFAULT true,
  subject_template text NOT NULL,
  body_text_template text NOT NULL,
  updated_by uuid REFERENCES public.administrator_profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_email_tpl_category CHECK (
    email_category IN (
      'account_verification',
      'password_recovery',
      'password_reset_confirmation',
      'password_change_confirmation',
      'results_publication',
      'certificate_publication',
      'registration_confirmation',
      'schedule_update'
    )
  ),
  CONSTRAINT chk_email_tpl_subject_nonempty CHECK (btrim(subject_template) <> ''),
  CONSTRAINT chk_email_tpl_body_nonempty CHECK (btrim(body_text_template) <> ''),
  CONSTRAINT chk_mandatory_email_always_enabled CHECK (NOT is_mandatory OR is_enabled = true)
);

-- -----------------------------------------------------------------------------
-- 24. Email Delivery Queue (Prioritizes Security Emails; Never Stores OTPs/Secrets)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.email_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key text NOT NULL UNIQUE,
  recipient_student_id uuid REFERENCES public.student_profiles(id) ON DELETE SET NULL,
  recipient_email text NOT NULL,
  email_category text NOT NULL,
  priority_tier text NOT NULL DEFAULT 'standard',
  related_programme_id uuid REFERENCES public.programmes(id) ON DELETE SET NULL,
  related_result_id uuid REFERENCES public.results(id) ON DELETE SET NULL,
  related_certificate_id uuid REFERENCES public.certificates(id) ON DELETE SET NULL,
  template_variables jsonb NOT NULL DEFAULT '{}'::jsonb,
  delivery_status text NOT NULL DEFAULT 'queued',
  retry_count smallint NOT NULL DEFAULT 0,
  max_retries smallint NOT NULL DEFAULT 3,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_email_queue_idempotency CHECK (btrim(idempotency_key) <> ''),
  CONSTRAINT chk_email_queue_recipient_format CHECK (
    recipient_email ~* '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$'
  ),
  CONSTRAINT chk_email_queue_category CHECK (
    email_category IN (
      'account_verification',
      'password_recovery',
      'password_reset_confirmation',
      'password_change_confirmation',
      'results_publication',
      'certificate_publication',
      'registration_confirmation',
      'schedule_update'
    )
  ),
  CONSTRAINT chk_email_queue_priority CHECK (
    priority_tier IN ('critical_security', 'high', 'standard')
  ),
  CONSTRAINT chk_email_queue_status CHECK (
    delivery_status IN ('queued', 'processing', 'sent', 'failed', 'cancelled')
  ),
  CONSTRAINT chk_email_queue_retries CHECK (
    retry_count >= 0 AND max_retries BETWEEN 0 AND 10
  ),
  CONSTRAINT chk_email_queue_no_secrets CHECK (
    NOT (
      template_variables ?| ARRAY[
        'password',
        'temp_password',
        'new_password',
        'otp',
        'otp_code',
        'recovery_token',
        'secret_key'
      ]
    )
  )
);

-- -----------------------------------------------------------------------------
-- 25. Email Delivery Logs (Per-Attempt Provider Telemetry; Zero Secrets/OTPs)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.email_delivery_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email_queue_id uuid NOT NULL REFERENCES public.email_queue(id) ON DELETE CASCADE,
  attempt_number smallint NOT NULL,
  provider_name text NOT NULL DEFAULT 'brevo',
  provider_message_id text,
  delivery_outcome text NOT NULL,
  http_status smallint,
  error_summary text,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_email_log_attempt CHECK (attempt_number >= 1),
  CONSTRAINT chk_email_log_outcome CHECK (
    delivery_outcome IN ('sent', 'bounced', 'rate_limited', 'failed')
  )
);

-- -----------------------------------------------------------------------------
-- 26. Bulk Student CSV Import Jobs (~600 Student Batch Tracking)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.import_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  initiated_by uuid NOT NULL REFERENCES public.administrator_profiles(id) ON DELETE RESTRICT,
  source_filename text NOT NULL,
  file_checksum_sha256 text NOT NULL,
  total_rows integer NOT NULL DEFAULT 0,
  valid_rows integer NOT NULL DEFAULT 0,
  provisioned_rows integer NOT NULL DEFAULT 0,
  failed_rows integer NOT NULL DEFAULT 0,
  job_status text NOT NULL DEFAULT 'validating',
  started_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  summary_report jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_import_filename CHECK (btrim(source_filename) <> ''),
  CONSTRAINT chk_import_checksum CHECK (char_length(file_checksum_sha256) >= 32),
  CONSTRAINT chk_import_counts CHECK (
    total_rows BETWEEN 0 AND 1000
    AND valid_rows >= 0
    AND provisioned_rows >= 0
    AND failed_rows >= 0
  ),
  CONSTRAINT chk_import_job_status CHECK (
    job_status IN (
      'validating',
      'processing',
      'completed',
      'completed_with_errors',
      'failed',
      'cancelled'
    )
  )
);

-- -----------------------------------------------------------------------------
-- 27. Import Job Items (Per-Student Auth + Profile Reconciliation Tracking)
--     Does NOT persist raw CSV rows or temporary passwords.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.import_job_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  import_job_id uuid NOT NULL REFERENCES public.import_jobs(id) ON DELETE CASCADE,
  row_number integer NOT NULL,
  idempotency_key text NOT NULL UNIQUE,
  prn text NOT NULL,
  department_code text,
  semester text,
  target_email_masked text,
  auth_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  student_profile_id uuid REFERENCES public.student_profiles(id) ON DELETE SET NULL,
  provisioning_stage text NOT NULL DEFAULT 'pending',
  attempt_count smallint NOT NULL DEFAULT 0,
  error_message text,
  processed_at timestamptz,
  CONSTRAINT uq_import_job_row UNIQUE (import_job_id, row_number),
  CONSTRAINT chk_import_item_row_num CHECK (row_number >= 2),
  CONSTRAINT chk_import_item_stage CHECK (
    provisioning_stage IN (
      'pending',
      'validation_failed',
      'auth_created',
      'profile_linked',
      'reconciled',
      'failed'
    )
  ),
  CONSTRAINT chk_import_item_attempts CHECK (attempt_count >= 0)
);

COMMIT;
