-- =============================================================================
-- SARVAM 2027 — Migration 11 (Phase 09): Authentication Security Controls,
--               Stateless Pre-Activation Token Cutoff, Serverless Rate Limiting,
--               Global Session Revocation & Admin AAL2 MFA Audit Recording
-- =============================================================================
-- Narrowly scoped additive migration preserving all Phase 08 tables, constraints,
-- indexes, views, Storage buckets, and RLS policies.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Student Profile Post-Activation & Password-Rotation Token Cutoff Columns
-- -----------------------------------------------------------------------------
ALTER TABLE public.student_profiles
  ADD COLUMN IF NOT EXISTS min_valid_token_iat bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS password_updated_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_student_min_valid_token_iat'
      AND conrelid = 'public.student_profiles'::regclass
  ) THEN
    ALTER TABLE public.student_profiles
      ADD CONSTRAINT chk_student_min_valid_token_iat
      CHECK (min_valid_token_iat >= 0);
  END IF;
END;
$$;

COMMENT ON COLUMN public.student_profiles.min_valid_token_iat IS
  'Minimum JWT iat (Unix epoch seconds) accepted by RLS for this student. Prevents pre-activation temporary tokens and pre-reset tokens from accessing private data after activation or password rotation.';

-- -----------------------------------------------------------------------------
-- 2. Account Activation Bound Caller Token Hash & Setup Expiry Columns
-- -----------------------------------------------------------------------------
ALTER TABLE public.account_activation
  ADD COLUMN IF NOT EXISTS challenge_token_hash text,
  ADD COLUMN IF NOT EXISTS setup_expires_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_activation_challenge_token_hash'
      AND conrelid = 'public.account_activation'::regclass
  ) THEN
    ALTER TABLE public.account_activation
      ADD CONSTRAINT chk_activation_challenge_token_hash
      CHECK (challenge_token_hash IS NULL OR char_length(challenge_token_hash) >= 32);
  END IF;
END;
$$;

COMMENT ON COLUMN public.account_activation.challenge_token_hash IS
  'SHA-256 hash of the bound caller proof (activationToken during OTP stage; rotated to passwordSetupToken upon OTP consumption). Raw tokens are never stored.';

-- -----------------------------------------------------------------------------
-- 3. Persistent Backend-Only Serverless Authentication Rate Limit Table & RPC
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.auth_rate_limits (
  scope text NOT NULL,
  subject_hash text NOT NULL,
  window_started_at timestamptz NOT NULL DEFAULT now(),
  hit_count integer NOT NULL DEFAULT 1,
  blocked_until timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (scope, subject_hash),
  CONSTRAINT chk_auth_rl_scope CHECK (btrim(scope) <> ''),
  CONSTRAINT chk_auth_rl_subject_hash CHECK (char_length(subject_hash) >= 32),
  CONSTRAINT chk_auth_rl_hit_count CHECK (hit_count >= 0)
);

COMMENT ON TABLE public.auth_rate_limits IS
  'Backend-only rate-limiting buckets for PRN login, OTP verification, OTP resend, and password recovery. Stores salted SHA-256 subject hashes only.';

CREATE INDEX IF NOT EXISTS idx_auth_rate_limits_updated_at
  ON public.auth_rate_limits (updated_at);

ALTER TABLE public.auth_rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auth_rate_limits FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.auth_rate_limits FROM PUBLIC, anon, authenticated;

-- Atomic sliding/fixed-window rate-limit consumer restricted strictly to service_role
CREATE OR REPLACE FUNCTION public.consume_auth_rate_limit(
  p_scope text,
  p_subject_hash text,
  p_max_hits integer,
  p_window_seconds integer,
  p_cooldown_seconds integer DEFAULT 60
)
RETURNS TABLE (
  allowed boolean,
  remaining integer,
  retry_after_seconds integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_now timestamptz := pg_catalog.now();
  v_row public.auth_rate_limits%ROWTYPE;
  v_new_hits integer;
  v_block_until timestamptz;
BEGIN
  IF btrim(COALESCE(p_scope, '')) = '' OR char_length(COALESCE(p_subject_hash, '')) < 32 THEN
    RAISE EXCEPTION 'Valid rate-limit scope and hashed subject are required.' USING ERRCODE = '22023';
  END IF;

  IF p_max_hits < 1 OR p_window_seconds < 1 THEN
    RAISE EXCEPTION 'Rate-limit thresholds must be positive.' USING ERRCODE = '22023';
  END IF;

  -- Opportunistic cleanup of stale buckets (> 24 hours old)
  DELETE FROM public.auth_rate_limits
  WHERE updated_at < (v_now - interval '24 hours');

  SELECT *
  INTO v_row
  FROM public.auth_rate_limits AS arl
  WHERE arl.scope = p_scope
    AND arl.subject_hash = p_subject_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.auth_rate_limits (
      scope,
      subject_hash,
      window_started_at,
      hit_count,
      blocked_until,
      updated_at
    )
    VALUES (
      p_scope,
      p_subject_hash,
      v_now,
      1,
      NULL,
      v_now
    );

    RETURN QUERY SELECT true, GREATEST(0, p_max_hits - 1), 0;
    RETURN;
  END IF;

  -- Active cooldown block check
  IF v_row.blocked_until IS NOT NULL AND v_row.blocked_until > v_now THEN
    RETURN QUERY SELECT
      false,
      0,
      GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_row.blocked_until - v_now)))::integer);
    RETURN;
  END IF;

  -- Window expired -> reset bucket
  IF v_row.window_started_at + make_interval(secs => p_window_seconds) <= v_now THEN
    UPDATE public.auth_rate_limits
    SET window_started_at = v_now,
        hit_count = 1,
        blocked_until = NULL,
        updated_at = v_now
    WHERE scope = p_scope
      AND subject_hash = p_subject_hash;

    RETURN QUERY SELECT true, GREATEST(0, p_max_hits - 1), 0;
    RETURN;
  END IF;

  -- Increment within active window
  v_new_hits := v_row.hit_count + 1;
  IF v_new_hits > p_max_hits THEN
    v_block_until := v_now + make_interval(secs => GREATEST(1, p_cooldown_seconds));
    UPDATE public.auth_rate_limits
    SET hit_count = v_new_hits,
        blocked_until = v_block_until,
        updated_at = v_now
    WHERE scope = p_scope
      AND subject_hash = p_subject_hash;

    RETURN QUERY SELECT
      false,
      0,
      GREATEST(1, p_cooldown_seconds);
    RETURN;
  END IF;

  UPDATE public.auth_rate_limits
  SET hit_count = v_new_hits,
      updated_at = v_now
  WHERE scope = p_scope
    AND subject_hash = p_subject_hash;

  RETURN QUERY SELECT true, GREATEST(0, p_max_hits - v_new_hits), 0;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_auth_rate_limit(text, text, integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_auth_rate_limit(text, text, integer, integer, integer) TO service_role;

-- -----------------------------------------------------------------------------
-- 4. Upgrade `current_activated_student_id()` with Stateless JWT `iat` Cutoff
-- -----------------------------------------------------------------------------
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
    AND (
      sp.min_valid_token_iat = 0
      OR COALESCE((auth.jwt() ->> 'iat')::bigint, -1) >= sp.min_valid_token_iat
    )
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.current_activated_student_id() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.current_activated_student_id() TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 5. Global Session Revocation & Token Cutoff Helper (Backend `service_role` Only)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.revoke_all_user_sessions(p_auth_user_id uuid)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_cutoff_iat bigint := EXTRACT(EPOCH FROM date_trunc('second', pg_catalog.now()))::bigint + 1;
BEGIN
  IF p_auth_user_id IS NULL THEN
    RAISE EXCEPTION 'Target auth_user_id is required.' USING ERRCODE = '22023';
  END IF;

  -- Advance stateless JWT iat cutoff on student profile (if linked)
  UPDATE public.student_profiles
  SET min_valid_token_iat = GREATEST(min_valid_token_iat, v_cutoff_iat)
  WHERE auth_user_id = p_auth_user_id;

  -- Purge active GoTrue refresh-token sessions in auth.sessions where permitted
  BEGIN
    DELETE FROM auth.sessions
    WHERE user_id = p_auth_user_id;
  EXCEPTION
    WHEN insufficient_privilege OR undefined_table THEN
      -- Handled additionally via GoTrue Admin API signOut + min_valid_token_iat cutoff
      NULL;
  END;

  RETURN v_cutoff_iat;
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_all_user_sessions(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_all_user_sessions(uuid) TO service_role;

-- -----------------------------------------------------------------------------
-- 6. Administrator TOTP MFA (`aal2`) Verification Stamp & Audit Trail Helper
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_admin_mfa_verification()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_admin_id uuid;
BEGIN
  IF NOT public.is_mfa_verified_admin() THEN
    RAISE EXCEPTION 'MFA-verified (aal2) active administrator session required.' USING ERRCODE = '42501';
  END IF;

  UPDATE public.administrator_profiles
  SET last_mfa_verified_at = pg_catalog.now()
  WHERE auth_user_id = auth.uid()
    AND account_status = 'active'
  RETURNING id INTO v_admin_id;

  IF v_admin_id IS NULL THEN
    RAISE EXCEPTION 'Active administrator profile not found.' USING ERRCODE = '42501';
  END IF;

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
    v_admin_id,
    auth.uid(),
    'admin_mfa_verified',
    'administrator_profiles',
    v_admin_id::text,
    'success',
    jsonb_build_object('aal', public.current_jwt_aal())
  );

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.record_admin_mfa_verification() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_admin_mfa_verification() TO authenticated;

COMMIT;
