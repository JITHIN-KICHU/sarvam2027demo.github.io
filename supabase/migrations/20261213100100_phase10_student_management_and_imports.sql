-- =============================================================================
-- SARVAM 2027 — Migration 12 (Phase 10): Durable Bulk Student Import Locking,
--               Temporary Staging Hygiene, Dependency Inspection & Admin Stats
-- =============================================================================
-- Narrowly scoped additive migration extending `import_jobs` and `import_job_items`
-- for bounded batch processing (~20-25 rows/batch), `FOR UPDATE SKIP LOCKED`
-- concurrency protection, orphan-Auth reconciliation, and accurate dashboard counts.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Extend `public.import_jobs` With Explicit Progress Counters & Worker Lease
-- -----------------------------------------------------------------------------
ALTER TABLE public.import_jobs
  ADD COLUMN IF NOT EXISTS processed_rows integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS duplicate_rows integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS skipped_rows integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS worker_lock_token uuid,
  ADD COLUMN IF NOT EXISTS worker_locked_until timestamptz;

ALTER TABLE public.import_jobs
  DROP CONSTRAINT IF EXISTS chk_import_job_status;

ALTER TABLE public.import_jobs
  ADD CONSTRAINT chk_import_job_status CHECK (
    job_status IN (
      'pending',
      'validating',
      'processing',
      'completed',
      'completed_with_errors',
      'failed',
      'cancelled'
    )
  );

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_import_extra_counts'
      AND conrelid = 'public.import_jobs'::regclass
  ) THEN
    ALTER TABLE public.import_jobs
      ADD CONSTRAINT chk_import_extra_counts CHECK (
        processed_rows >= 0
        AND duplicate_rows >= 0
        AND skipped_rows >= 0
      );
  END IF;
END;
$$;

-- -----------------------------------------------------------------------------
-- 2. Extend `public.import_job_items` For Bounded Server Batching & Orphan Safety
--    Note: `staged_full_name` and `staged_email` are temporary operational columns
--    that are scrubbed to NULL immediately once a row is provisioned or cancelled.
-- -----------------------------------------------------------------------------
ALTER TABLE public.import_job_items
  ADD COLUMN IF NOT EXISTS staged_full_name text,
  ADD COLUMN IF NOT EXISTS staged_email text,
  ADD COLUMN IF NOT EXISTS is_retryable boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS auth_created_by_job boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS processing_lock_token uuid,
  ADD COLUMN IF NOT EXISTS processing_locked_at timestamptz;

ALTER TABLE public.import_job_items
  DROP CONSTRAINT IF EXISTS chk_import_item_stage;

ALTER TABLE public.import_job_items
  ADD CONSTRAINT chk_import_item_stage CHECK (
    provisioning_stage IN (
      'pending',
      'processing',
      'validation_failed',
      'duplicate_skipped',
      'auth_created',
      'profile_linked',
      'reconciled',
      'failed',
      'cancelled'
    )
  );

CREATE INDEX IF NOT EXISTS idx_student_profiles_active_directory
  ON public.student_profiles (created_at DESC)
  WHERE anonymized_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_student_profiles_prn_pattern
  ON public.student_profiles (lower(prn) text_pattern_ops)
  WHERE anonymized_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_student_profiles_name_lower
  ON public.student_profiles (lower(full_name))
  WHERE anonymized_at IS NULL;

-- -----------------------------------------------------------------------------
-- 3. Atomic Batch Claimer (`FOR UPDATE SKIP LOCKED`) — Prevents Worker Overlap
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.claim_import_job_batch(
  p_job_id uuid,
  p_batch_size integer DEFAULT 20,
  p_worker_token uuid DEFAULT gen_random_uuid()
)
RETURNS SETOF public.import_job_items
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_now timestamptz := pg_catalog.now();
  v_limit integer := LEAST(GREATEST(COALESCE(p_batch_size, 20), 1), 25);
  v_job public.import_jobs%ROWTYPE;
BEGIN
  IF p_job_id IS NULL OR p_worker_token IS NULL THEN
    RAISE EXCEPTION 'Job identifier and worker token are required.' USING ERRCODE = '22023';
  END IF;

  -- Scrub any abandoned temporary staged fields older than 24 hours across terminal/stale jobs
  UPDATE public.import_job_items AS iji
  SET staged_full_name = NULL,
      staged_email = NULL
  FROM public.import_jobs AS ij
  WHERE iji.import_job_id = ij.id
    AND (iji.staged_full_name IS NOT NULL OR iji.staged_email IS NOT NULL)
    AND (
      iji.provisioning_stage IN ('profile_linked', 'reconciled', 'cancelled', 'validation_failed', 'duplicate_skipped')
      OR ij.created_at < (v_now - interval '24 hours')
    );

  SELECT *
  INTO v_job
  FROM public.import_jobs
  WHERE id = p_job_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Import job not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_job.job_status IN ('completed', 'completed_with_errors', 'failed', 'cancelled') THEN
    RETURN;
  END IF;

  -- Prevent overlapping concurrent batch workers on the same job
  IF v_job.worker_lock_token IS NOT NULL
     AND v_job.worker_lock_token <> p_worker_token
     AND v_job.worker_locked_until IS NOT NULL
     AND v_job.worker_locked_until > v_now THEN
    RETURN;
  END IF;

  -- Recover any stale items stuck in `processing` for > 90 seconds from an interrupted worker
  UPDATE public.import_job_items
  SET provisioning_stage = CASE WHEN auth_user_id IS NOT NULL THEN 'auth_created' ELSE 'pending' END,
      processing_lock_token = NULL,
      processing_locked_at = NULL
  WHERE import_job_id = p_job_id
    AND provisioning_stage = 'processing'
    AND (processing_locked_at IS NULL OR processing_locked_at < (v_now - interval '90 seconds'));

  -- Acquire 60-second job lease
  UPDATE public.import_jobs
  SET job_status = 'processing',
      worker_lock_token = p_worker_token,
      worker_locked_until = v_now + interval '60 seconds'
  WHERE id = p_job_id;

  -- Atomically claim up to `v_limit` runnable items with SKIP LOCKED
  RETURN QUERY
  WITH claimed AS (
    SELECT i.id
    FROM public.import_job_items AS i
    WHERE i.import_job_id = p_job_id
      AND i.provisioning_stage IN ('pending', 'auth_created')
    ORDER BY i.row_number ASC
    LIMIT v_limit
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.import_job_items AS target
  SET provisioning_stage = 'processing',
      processing_lock_token = p_worker_token,
      processing_locked_at = v_now,
      attempt_count = target.attempt_count + 1
  FROM claimed
  WHERE target.id = claimed.id
  RETURNING target.*;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_import_job_batch(uuid, integer, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_import_job_batch(uuid, integer, uuid) TO service_role;

-- -----------------------------------------------------------------------------
-- 4. Recompute Genuine Import Job Progress & Finalize Terminal Status
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.refresh_import_job_counters(
  p_job_id uuid,
  p_release_worker_token uuid DEFAULT NULL
)
RETURNS public.import_jobs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_total integer := 0;
  v_provisioned integer := 0;
  v_failed integer := 0;
  v_duplicates integer := 0;
  v_validation_failed integer := 0;
  v_cancelled integer := 0;
  v_remaining integer := 0;
  v_processed integer := 0;
  v_skipped integer := 0;
  v_current_status text;
  v_next_status text;
  v_updated_job public.import_jobs%ROWTYPE;
BEGIN
  SELECT job_status INTO v_current_status
  FROM public.import_jobs
  WHERE id = p_job_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Import job not found.' USING ERRCODE = 'P0002';
  END IF;

  SELECT
    COUNT(*)::integer,
    COUNT(*) FILTER (WHERE provisioning_stage IN ('profile_linked', 'reconciled'))::integer,
    COUNT(*) FILTER (WHERE provisioning_stage = 'failed')::integer,
    COUNT(*) FILTER (WHERE provisioning_stage = 'duplicate_skipped')::integer,
    COUNT(*) FILTER (WHERE provisioning_stage = 'validation_failed')::integer,
    COUNT(*) FILTER (WHERE provisioning_stage = 'cancelled')::integer,
    COUNT(*) FILTER (WHERE provisioning_stage IN ('pending', 'processing', 'auth_created'))::integer
  INTO
    v_total,
    v_provisioned,
    v_failed,
    v_duplicates,
    v_validation_failed,
    v_cancelled,
    v_remaining
  FROM public.import_job_items
  WHERE import_job_id = p_job_id;

  v_skipped := v_duplicates + v_validation_failed + v_cancelled;
  v_processed := v_provisioned + v_failed + v_skipped;

  IF v_current_status = 'cancelled' THEN
    v_next_status := 'cancelled';
  ELSIF v_remaining > 0 THEN
    v_next_status := CASE WHEN v_provisioned > 0 OR v_failed > 0 THEN 'processing' ELSE v_current_status END;
  ELSE
    IF v_provisioned = 0 AND (v_failed > 0 OR v_validation_failed > 0) THEN
      v_next_status := 'failed';
    ELSIF v_failed > 0 OR v_duplicates > 0 OR v_validation_failed > 0 THEN
      v_next_status := 'completed_with_errors';
    ELSE
      v_next_status := 'completed';
    END IF;
  END IF;

  UPDATE public.import_jobs
  SET total_rows = GREATEST(total_rows, v_total),
      processed_rows = v_processed,
      provisioned_rows = v_provisioned,
      failed_rows = v_failed + v_validation_failed,
      duplicate_rows = v_duplicates,
      skipped_rows = v_skipped,
      job_status = v_next_status,
      completed_at = CASE
        WHEN v_next_status IN ('completed', 'completed_with_errors', 'failed', 'cancelled')
          THEN COALESCE(completed_at, pg_catalog.now())
        ELSE NULL
      END,
      worker_lock_token = CASE
        WHEN p_release_worker_token IS NULL OR worker_lock_token = p_release_worker_token THEN NULL
        ELSE worker_lock_token
      END,
      worker_locked_until = CASE
        WHEN p_release_worker_token IS NULL OR worker_lock_token = p_release_worker_token THEN NULL
        ELSE worker_locked_until
      END
  WHERE id = p_job_id
  RETURNING * INTO v_updated_job;

  RETURN v_updated_job;
END;
$$;

REVOKE ALL ON FUNCTION public.refresh_import_job_counters(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refresh_import_job_counters(uuid, uuid) TO service_role;

-- -----------------------------------------------------------------------------
-- 5. Accurate Admin Student & Festival Participant Statistics (MFA Admin Only)
--    Strictly distinguishes imported students from unique approved participants.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_get_student_management_stats()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_stats jsonb;
  v_unique_participants integer := 0;
BEGIN
  IF NOT public.is_mfa_verified_admin() AND current_user <> 'service_role' THEN
    RAISE EXCEPTION 'MFA-verified administrator session required.' USING ERRCODE = '42501';
  END IF;

  -- Distinct eligible students with approved programme registrations (never inflated by mere CSV import)
  SELECT COUNT(DISTINCT participant_id)::integer
  INTO v_unique_participants
  FROM (
    SELECT r.owner_student_id AS participant_id
    FROM public.registrations AS r
    WHERE r.owner_student_id IS NOT NULL
      AND r.registration_status = 'approved'
    UNION
    SELECT rm.student_id AS participant_id
    FROM public.registration_members AS rm
    INNER JOIN public.registrations AS r
      ON r.id = rm.registration_id
    WHERE rm.student_id IS NOT NULL
      AND rm.is_active = true
      AND r.registration_status = 'approved'
  ) AS distinct_participants;

  SELECT jsonb_build_object(
    'totalStudents', COUNT(*)::integer,
    'activeAccounts', COUNT(*) FILTER (WHERE account_status = 'active')::integer,
    'inactiveAccounts', COUNT(*) FILTER (WHERE account_status = 'inactive')::integer,
    'pendingActivationAccounts', COUNT(*) FILTER (WHERE account_status = 'pending_activation' OR activation_status <> 'activated')::integer,
    'activatedAccounts', COUNT(*) FILTER (WHERE activation_status = 'activated')::integer,
    'departmentCounts', jsonb_build_object(
      'CHE', COUNT(*) FILTER (WHERE department_code = 'CHE')::integer,
      'EE', COUNT(*) FILTER (WHERE department_code = 'EE')::integer,
      'ME', COUNT(*) FILTER (WHERE department_code = 'ME')::integer
    ),
    'uniqueApprovedParticipants', COALESCE(v_unique_participants, 0)
  )
  INTO v_stats
  FROM public.student_profiles
  WHERE anonymized_at IS NULL;

  RETURN v_stats;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_get_student_management_stats() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_get_student_management_stats() TO authenticated, service_role;

COMMIT;
