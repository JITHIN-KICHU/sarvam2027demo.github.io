-- =============================================================================
-- SARVAM 2027 — Migration 02: Identity & Administration Tables
-- Tables:
--   1. public.departments
--   2. public.student_profiles
--   3. public.administrator_profiles
--   4. public.account_activation
--   5. public.audit_logs
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Official Participating Departments (Strictly CHE, EE, ME only)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.departments (
  code text PRIMARY KEY,
  name text NOT NULL UNIQUE,
  short_name text NOT NULL,
  display_order smallint NOT NULL UNIQUE,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_departments_official_codes CHECK (code IN ('CHE', 'EE', 'ME')),
  CONSTRAINT chk_departments_name_nonempty CHECK (btrim(name) <> ''),
  CONSTRAINT chk_departments_short_name_nonempty CHECK (btrim(short_name) <> ''),
  CONSTRAINT chk_departments_display_order CHECK (display_order BETWEEN 1 AND 3)
);

COMMENT ON TABLE public.departments IS
  'Official participating departments of GPC Ezhukone for SARVAM 2027 (CHE, EE, ME only).';

-- -----------------------------------------------------------------------------
-- 2. Student Profiles (Provisioned by Faculty; ZERO password column)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.student_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_user_id uuid UNIQUE REFERENCES auth.users(id) ON DELETE SET NULL,
  prn text NOT NULL UNIQUE,
  full_name text NOT NULL,
  department_code text NOT NULL REFERENCES public.departments(code) ON UPDATE RESTRICT ON DELETE RESTRICT,
  semester text NOT NULL,
  registered_email text NOT NULL,
  account_status text NOT NULL DEFAULT 'pending_activation',
  activation_status text NOT NULL DEFAULT 'unverified',
  email_verified_at timestamptz,
  activated_at timestamptz,
  deactivated_at timestamptz,
  anonymized_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_student_prn_text_format CHECK (btrim(prn) <> '' AND prn !~ '\s'),
  CONSTRAINT chk_student_full_name_nonempty CHECK (btrim(full_name) <> ''),
  CONSTRAINT chk_student_valid_semester CHECK (semester IN ('S1', 'S2', 'S3', 'S4', 'S5', 'S6')),
  CONSTRAINT chk_student_email_format CHECK (registered_email ~* '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$'),
  CONSTRAINT chk_student_account_status CHECK (
    account_status IN ('pending_activation', 'active', 'inactive')
  ),
  CONSTRAINT chk_student_activation_status CHECK (
    activation_status IN ('unverified', 'otp_pending', 'otp_verified', 'activated')
  ),
  CONSTRAINT chk_student_activated_timestamp CHECK (
    activation_status <> 'activated' OR (activated_at IS NOT NULL AND email_verified_at IS NOT NULL)
  ),
  CONSTRAINT chk_student_active_requires_activated CHECK (
    account_status <> 'active' OR activation_status = 'activated'
  )
);

COMMENT ON TABLE public.student_profiles IS
  'Official student directory linked to Supabase Auth. PRN is stored as text preserving leading zeros. Passwords are never stored here.';

-- -----------------------------------------------------------------------------
-- 3. Administrator Profiles (Trusted Role Source; TOTP MFA Mandatory)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.administrator_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_user_id uuid NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE RESTRICT,
  full_name text NOT NULL,
  email text NOT NULL,
  admin_role text NOT NULL DEFAULT 'faculty_admin',
  department_code text REFERENCES public.departments(code) ON UPDATE RESTRICT ON DELETE RESTRICT,
  account_status text NOT NULL DEFAULT 'active',
  mfa_required boolean NOT NULL DEFAULT true,
  last_mfa_verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_admin_full_name_nonempty CHECK (btrim(full_name) <> ''),
  CONSTRAINT chk_admin_email_format CHECK (email ~* '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$'),
  CONSTRAINT chk_admin_role_values CHECK (admin_role IN ('faculty_admin', 'chief_coordinator')),
  CONSTRAINT chk_admin_account_status CHECK (account_status IN ('active', 'inactive')),
  CONSTRAINT chk_admin_mfa_mandatory CHECK (mfa_required = true)
);

COMMENT ON TABLE public.administrator_profiles IS
  'Trusted administrator role registry. Admin privileges never rely on user-editable JWT user_metadata.';

-- -----------------------------------------------------------------------------
-- 4. First-Time Account Activation Challenges (Hashed OTPs, Single-Use, Bound)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.account_activation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id uuid NOT NULL REFERENCES public.student_profiles(id) ON DELETE CASCADE,
  auth_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  activation_tx_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  otp_code_hash text NOT NULL,
  target_email_masked text NOT NULL,
  attempt_count smallint NOT NULL DEFAULT 0,
  max_attempts smallint NOT NULL DEFAULT 5,
  resend_available_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  completed_at timestamptz,
  status text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_activation_hash_length CHECK (char_length(otp_code_hash) >= 32),
  CONSTRAINT chk_activation_attempts_nonneg CHECK (attempt_count >= 0 AND max_attempts BETWEEN 1 AND 10),
  CONSTRAINT chk_activation_expiry_order CHECK (expires_at > created_at),
  CONSTRAINT chk_activation_status CHECK (
    status IN ('pending', 'verified', 'completed', 'expired', 'invalidated')
  ),
  CONSTRAINT chk_activation_single_use CHECK (
    status NOT IN ('verified', 'completed') OR consumed_at IS NOT NULL
  )
);

COMMENT ON TABLE public.account_activation IS
  'Backend-only first-login email ownership verification challenges. Stores cryptographic OTP hashes only.';

-- -----------------------------------------------------------------------------
-- 5. Administrative Audit Logs (Append-Only; Never Stores Secrets)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id uuid REFERENCES public.administrator_profiles(id) ON DELETE SET NULL,
  actor_auth_user_id uuid,
  action_type text NOT NULL,
  affected_entity text NOT NULL,
  record_id text,
  operation_outcome text NOT NULL DEFAULT 'success',
  correction_reason text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_audit_action_nonempty CHECK (btrim(action_type) <> ''),
  CONSTRAINT chk_audit_entity_nonempty CHECK (btrim(affected_entity) <> ''),
  CONSTRAINT chk_audit_outcome CHECK (operation_outcome IN ('success', 'rejected', 'failed')),
  CONSTRAINT chk_audit_no_secret_keys CHECK (
    NOT (
      metadata ?| ARRAY[
        'password',
        'new_password',
        'temp_password',
        'otp',
        'otp_code',
        'recovery_token',
        'secret_key',
        'service_role_key',
        'api_key'
      ]
    )
  )
);

COMMENT ON TABLE public.audit_logs IS
  'Immutable administrative audit trail. Protected against UPDATE and DELETE.';

COMMIT;
