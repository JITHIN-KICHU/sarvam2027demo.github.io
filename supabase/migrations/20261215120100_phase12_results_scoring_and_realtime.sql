-- =============================================================================
-- SARVAM 2027 — Migration 14 (Phase 12): Results Management, Configurable
--               Scoring Rules, Transactional Publication/Correction/Revocation,
--               Tie-Aware Department Standings & Certificate Review Readiness
-- =============================================================================
-- ZERO hardcoded point values or synthetic competition winners are inserted.
-- Official participating departments remain strictly CHE, EE, and ME.
-- =============================================================================

BEGIN;

-- =============================================================================
-- 1. Festival Settings: Manual Score Adjustment Policy Flag & Mixed-Group Rule
--    (Section 11 & 27: Manual adjustments disabled by default until approved)
-- =============================================================================
ALTER TABLE public.festival_settings
  ADD COLUMN IF NOT EXISTS manual_adjustments_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS mixed_group_scoring_mode text NOT NULL DEFAULT 'leader_department';

ALTER TABLE public.festival_settings
  DROP CONSTRAINT IF EXISTS chk_festival_mixed_group_scoring;

ALTER TABLE public.festival_settings
  ADD CONSTRAINT chk_festival_mixed_group_scoring
  CHECK (mixed_group_scoring_mode IN ('leader_department', 'require_same_department', 'no_department_points'));

-- =============================================================================
-- 2. Enhance `scoring_rules` for Programme Exceptions, Personal Points & Versions
--    (Sections 7, 11, 20: Programme-specific overrides + rule version snapshots)
-- =============================================================================
ALTER TABLE public.scoring_rules
  DROP CONSTRAINT IF EXISTS uq_scoring_rule_type_position;

ALTER TABLE public.scoring_rules
  ADD COLUMN IF NOT EXISTS programme_id uuid REFERENCES public.programmes(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS personal_points_mode text NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS personal_points_value integer,
  ADD COLUMN IF NOT EXISTS require_present_attendance boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS rule_version integer NOT NULL DEFAULT 1;

ALTER TABLE public.scoring_rules
  DROP CONSTRAINT IF EXISTS chk_scoring_personal_points_mode,
  DROP CONSTRAINT IF EXISTS chk_scoring_personal_points_val,
  DROP CONSTRAINT IF EXISTS chk_scoring_rule_version;

ALTER TABLE public.scoring_rules
  ADD CONSTRAINT chk_scoring_personal_points_mode
    CHECK (personal_points_mode IN ('full', 'custom', 'none')),
  ADD CONSTRAINT chk_scoring_personal_points_val
    CHECK (personal_points_value IS NULL OR personal_points_value >= 0),
  ADD CONSTRAINT chk_scoring_rule_version
    CHECK (rule_version >= 1);

-- One global default rule per (participation_type, position_code); optional per-programme override
CREATE UNIQUE INDEX IF NOT EXISTS uq_scoring_rule_global_type_pos
  ON public.scoring_rules (participation_type, position_code)
  WHERE programme_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_scoring_rule_programme_pos
  ON public.scoring_rules (programme_id, position_code)
  WHERE programme_id IS NOT NULL;

-- =============================================================================
-- 3. Enhance `results`, `score_adjustments` & `certificates` for Audit & Phase 13
--    (Sections 7, 14, 25, 26, 27, 30)
-- =============================================================================
ALTER TABLE public.results
  ADD COLUMN IF NOT EXISTS scoring_rule_version integer,
  ADD COLUMN IF NOT EXISTS scoring_rule_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS attendance_verified boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS counts_toward_department_total boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS revision_number integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS publication_idempotency_key text,
  ADD COLUMN IF NOT EXISTS last_corrected_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_corrected_by uuid REFERENCES public.administrator_profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS correction_reason text,
  ADD COLUMN IF NOT EXISTS unpublished_reason text,
  ADD COLUMN IF NOT EXISTS revoked_at timestamptz,
  ADD COLUMN IF NOT EXISTS revoked_by uuid REFERENCES public.administrator_profiles(id) ON DELETE SET NULL;

ALTER TABLE public.results
  DROP CONSTRAINT IF EXISTS chk_results_status,
  DROP CONSTRAINT IF EXISTS chk_results_revision_positive;

ALTER TABLE public.results
  ADD CONSTRAINT chk_results_status
    CHECK (result_status IN ('draft', 'review', 'published', 'unpublished', 'revoked')),
  ADD CONSTRAINT chk_results_revision_positive
    CHECK (revision_number >= 1);

-- Ensure column-level SELECT grant on `public.results` for `anon` remains strictly public-safe
GRANT SELECT (
  id,
  programme_id,
  department_code,
  position_code,
  position_label,
  public_winner_display,
  awarded_points,
  counts_toward_department_total,
  result_status,
  published_at
) ON TABLE public.results TO anon;

ALTER TABLE public.score_adjustments
  ADD COLUMN IF NOT EXISTS related_programme_id uuid REFERENCES public.programmes(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS idempotency_key text UNIQUE,
  ADD COLUMN IF NOT EXISTS revoked_at timestamptz,
  ADD COLUMN IF NOT EXISTS revoked_by uuid REFERENCES public.administrator_profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS revoked_reason text;

-- Phase 13 Readiness: Flag associated certificates when a published result is corrected/unpublished/revoked
ALTER TABLE public.certificates
  ADD COLUMN IF NOT EXISTS requires_result_review boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS result_review_note text;

CREATE INDEX IF NOT EXISTS idx_results_published_prog_pos
  ON public.results (programme_id, position_code, published_at DESC)
  WHERE result_status = 'published';

CREATE INDEX IF NOT EXISTS idx_score_adjustments_published_dept
  ON public.score_adjustments (department_code, published_at DESC)
  WHERE approval_status = 'published';

-- =============================================================================
-- 4. Authoritative Public Views (`security_invoker = true`)
--    Single source of truth for department totals & tie-aware rankings!
-- =============================================================================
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
  CASE WHEN r.counts_toward_department_total THEN r.awarded_points ELSE 0 END AS awarded_points,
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

CREATE OR REPLACE VIEW public.v_public_department_standings
WITH (security_invoker = true)
AS
WITH result_totals AS (
  SELECT
    r.department_code,
    COALESCE(
      SUM(CASE WHEN r.counts_toward_department_total THEN r.awarded_points ELSE 0 END),
      0
    )::integer AS result_points,
    COUNT(*)::integer AS published_result_count,
    MAX(r.published_at) AS latest_result_at
  FROM public.results AS r
  INNER JOIN public.programmes AS p
    ON p.id = r.programme_id
  WHERE r.result_status = 'published'
    AND p.publication_status = 'published'
  GROUP BY r.department_code
),
adjustment_totals AS (
  SELECT
    sa.department_code,
    COALESCE(SUM(sa.points_delta), 0)::integer AS adjustment_points,
    COUNT(*)::integer AS published_adjustment_count,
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
    COALESCE(at.published_adjustment_count, 0) AS published_adjustment_count,
    GREATEST(rt.latest_result_at, at.latest_adjustment_at) AS updated_at
  FROM public.departments AS d
  LEFT JOIN result_totals AS rt
    ON rt.department_code = d.code
  LEFT JOIN adjustment_totals AS at
    ON at.department_code = d.code
  WHERE d.is_active = true
    AND d.code IN ('CHE', 'EE', 'ME')
),
global_state AS (
  SELECT
    BOOL_OR(points > 0) AS any_positive_points,
    BOOL_OR(published_result_count > 0 OR published_adjustment_count > 0) AS has_published_results,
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

GRANT SELECT ON public.v_public_results TO anon, authenticated;
GRANT SELECT ON public.v_public_department_standings TO anon, authenticated;

-- =============================================================================
-- 5. Internal Helper: Compute Recipient Personal Points Without Multiplying Dept Score
-- =============================================================================
CREATE OR REPLACE FUNCTION public.compute_recipient_personal_points(
  p_participation_type text,
  p_awarded_points integer,
  p_personal_points_mode text,
  p_personal_points_value integer
)
RETURNS integer
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, public
AS $$
  SELECT CASE
    WHEN COALESCE(p_personal_points_mode, 'none') = 'custom'
      THEN GREATEST(0, COALESCE(p_personal_points_value, 0))
    WHEN COALESCE(p_personal_points_mode, 'none') = 'full'
      THEN GREATEST(0, COALESCE(p_awarded_points, 0))
    ELSE 0
  END;
$$;

REVOKE ALL ON FUNCTION public.compute_recipient_personal_points(text, integer, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.compute_recipient_personal_points(text, integer, text, integer) TO authenticated, service_role;

-- =============================================================================
-- 6. Transactional Draft Result Save / Update RPC (`admin_save_draft_result`)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.admin_save_draft_result(
  p_admin_id uuid,
  p_actor_auth_user_id uuid,
  p_programme_id uuid,
  p_registration_id uuid,
  p_position_code text,
  p_position_label text DEFAULT NULL,
  p_scoring_rule_id uuid DEFAULT NULL,
  p_override_points integer DEFAULT NULL,
  p_workflow_state text DEFAULT 'draft',
  p_notes text DEFAULT NULL,
  p_result_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_prog public.programmes%ROWTYPE;
  v_reg public.registrations%ROWTYPE;
  v_rule public.scoring_rules%ROWTYPE;
  v_has_rule boolean := false;
  v_settings RECORD;
  v_pos_code text := lower(btrim(COALESCE(p_position_code, '')));
  v_pos_label text;
  v_state text := CASE WHEN p_workflow_state = 'review' THEN 'review' ELSE 'draft' END;
  v_points integer;
  v_personal_pts integer := 0;
  v_winner_display text;
  v_owner_name text;
  v_distinct_depts integer := 1;
  v_counts_dept boolean := true;
  v_present_count integer := 0;
  v_active_member_count integer := 0;
  v_attendance_verified boolean := false;
  v_saved_id uuid;
  v_existing_status text;
  v_rule_snapshot jsonb := '{}'::jsonb;
BEGIN
  IF current_user <> 'service_role' AND NOT public.is_mfa_verified_admin() THEN
    RAISE EXCEPTION 'MFA-verified administrator session required.' USING ERRCODE = '42501';
  END IF;

  IF p_admin_id IS NULL OR p_programme_id IS NULL OR p_registration_id IS NULL THEN
    RAISE EXCEPTION 'Programme, registration, and administrator identifiers are required.' USING ERRCODE = '22023';
  END IF;

  IF v_pos_code NOT IN ('1st', '2nd', '3rd', 'grade_a', 'grade_b', 'grade_c', 'special') THEN
    RAISE EXCEPTION 'Unsupported award position code: %', v_pos_code USING ERRCODE = '22023';
  END IF;

  v_pos_label := COALESCE(
    NULLIF(btrim(COALESCE(p_position_label, '')), ''),
    CASE v_pos_code
      WHEN '1st' THEN 'First Position'
      WHEN '2nd' THEN 'Second Position'
      WHEN '3rd' THEN 'Third Position'
      WHEN 'grade_a' THEN 'A Grade'
      WHEN 'grade_b' THEN 'B Grade'
      WHEN 'grade_c' THEN 'C Grade'
      ELSE 'Special Award'
    END
  );

  SELECT * INTO v_settings FROM public.festival_settings WHERE id = 1;

  -- Lock programme row to serialize concurrent result edits/publications
  SELECT * INTO v_prog
  FROM public.programmes
  WHERE id = p_programme_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Selected programme not found.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_reg
  FROM public.registrations
  WHERE id = p_registration_id
    AND programme_id = p_programme_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Registration does not belong to the selected programme.' USING ERRCODE = '22023';
  END IF;

  IF v_reg.registration_status NOT IN ('approved', 'registered', 'participated', 'completed') THEN
    RAISE EXCEPTION 'Only approved/eligible registrations may receive competition awards (current status: %).',
      v_reg.registration_status USING ERRCODE = 'P0001';
  END IF;

  -- Resolve approved scoring rule (programme-specific override first, then global rule)
  IF p_scoring_rule_id IS NOT NULL THEN
    SELECT * INTO v_rule
    FROM public.scoring_rules
    WHERE id = p_scoring_rule_id
      AND is_active = true
      AND participation_type = v_prog.participation_type
      AND (programme_id IS NULL OR programme_id = p_programme_id);
    v_has_rule := FOUND;
  ELSE
    SELECT * INTO v_rule
    FROM public.scoring_rules
    WHERE is_active = true
      AND participation_type = v_prog.participation_type
      AND position_code = v_pos_code
      AND (programme_id = p_programme_id OR programme_id IS NULL)
    ORDER BY (programme_id IS NOT NULL) DESC
    LIMIT 1;
    v_has_rule := FOUND;
  END IF;

  IF NOT v_has_rule AND p_override_points IS NULL THEN
    RAISE EXCEPTION 'No active scoring rule is configured for % % (%). Configure an official scoring rule first.',
      v_prog.participation_type, v_pos_label, v_pos_code USING ERRCODE = 'P0001';
  END IF;

  v_points := COALESCE(p_override_points, v_rule.points_value);
  IF v_points IS NULL OR v_points < 0 OR v_points > 1000 THEN
    RAISE EXCEPTION 'Awarded points must be a non-negative integer within approved bounds.' USING ERRCODE = '22023';
  END IF;

  -- Inspect active members, historical departments & attendance
  SELECT
    COUNT(*)::integer,
    COUNT(DISTINCT rm.department_code)::integer
  INTO v_active_member_count, v_distinct_depts
  FROM public.registration_members AS rm
  WHERE rm.registration_id = p_registration_id
    AND rm.is_active = true;

  IF v_active_member_count = 0 THEN
    RAISE EXCEPTION 'Registration has no active eligible student members.' USING ERRCODE = 'P0001';
  END IF;

  SELECT COUNT(*)::integer
  INTO v_present_count
  FROM public.attendance AS a
  WHERE a.programme_id = p_programme_id
    AND a.registration_id = p_registration_id
    AND a.attendance_status = 'present';

  v_attendance_verified := (v_present_count > 0);
  IF v_has_rule AND v_rule.require_present_attendance AND NOT v_attendance_verified THEN
    RAISE EXCEPTION 'The active scoring rule requires confirmed Present attendance before awarding this position.' USING ERRCODE = 'P0001';
  END IF;

  -- Mixed-department group rule enforcement (never multiplies group points by member count!)
  IF v_prog.participation_type = 'group' AND v_distinct_depts > 1 THEN
    IF COALESCE(v_settings.mixed_group_scoring_mode, 'leader_department') = 'require_same_department' THEN
      RAISE EXCEPTION 'Mixed-department team cannot receive department points under current festival settings.' USING ERRCODE = 'P0001';
    ELSIF v_settings.mixed_group_scoring_mode = 'no_department_points' THEN
      v_counts_dept := false;
    END IF;
  END IF;

  -- Build public-safe winner display (no PRN or email exposed publicly per Section 19)
  SELECT rm.member_name_snapshot
  INTO v_owner_name
  FROM public.registration_members AS rm
  WHERE rm.registration_id = p_registration_id
    AND rm.is_active = true
  ORDER BY (rm.member_role = 'leader') DESC, rm.added_at ASC
  LIMIT 1;

  IF v_prog.participation_type = 'group' THEN
    v_winner_display := COALESCE(NULLIF(btrim(COALESCE(v_reg.team_name, '')), ''), v_owner_name || ' & Team');
  ELSE
    v_winner_display := COALESCE(v_owner_name, 'Approved Participant');
  END IF;

  IF v_has_rule THEN
    v_personal_pts := public.compute_recipient_personal_points(
      v_prog.participation_type,
      v_points,
      v_rule.personal_points_mode,
      v_rule.personal_points_value
    );
    v_rule_snapshot := jsonb_build_object(
      'ruleId', v_rule.id,
      'ruleName', v_rule.rule_name,
      'ruleVersion', v_rule.rule_version,
      'rulePoints', v_rule.points_value,
      'groupAwardMode', 'per_entry',
      'personalPointsMode', v_rule.personal_points_mode,
      'personalPointsValue', v_personal_pts
    );
  ELSE
    v_rule_snapshot := jsonb_build_object(
      'ruleId', NULL,
      'ruleName', 'Admin Explicit Exception',
      'rulePoints', v_points,
      'groupAwardMode', 'per_entry',
      'personalPointsMode', 'none',
      'personalPointsValue', 0
    );
  END IF;

  -- Check if a result already exists for (programme_id, registration_id) or p_result_id
  SELECT id, result_status
  INTO v_saved_id, v_existing_status
  FROM public.results
  WHERE (p_result_id IS NOT NULL AND id = p_result_id)
     OR (programme_id = p_programme_id AND registration_id = p_registration_id)
  ORDER BY (id = p_result_id) DESC
  LIMIT 1
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing_status = 'published' THEN
      RAISE EXCEPTION 'This result is already published. Use the Authorized Result Correction workflow instead of overwriting a published result.' USING ERRCODE = 'P0001';
    END IF;

    UPDATE public.results
    SET registration_id = p_registration_id,
        department_code = v_reg.department_code,
        scoring_rule_id = CASE WHEN v_has_rule THEN v_rule.id ELSE NULL END,
        scoring_rule_version = CASE WHEN v_has_rule THEN v_rule.rule_version ELSE NULL END,
        scoring_rule_snapshot = v_rule_snapshot,
        position_code = v_pos_code,
        position_label = v_pos_label,
        public_winner_display = v_winner_display,
        awarded_points = v_points,
        counts_toward_department_total = v_counts_dept,
        attendance_verified = v_attendance_verified,
        result_status = v_state,
        notes = NULLIF(btrim(COALESCE(p_notes, '')), '')
    WHERE id = v_saved_id;
  ELSE
    INSERT INTO public.results (
      programme_id,
      registration_id,
      department_code,
      scoring_rule_id,
      scoring_rule_version,
      scoring_rule_snapshot,
      position_code,
      position_label,
      public_winner_display,
      awarded_points,
      counts_toward_department_total,
      attendance_verified,
      result_status,
      notes,
      created_by
    )
    VALUES (
      p_programme_id,
      p_registration_id,
      v_reg.department_code,
      CASE WHEN v_has_rule THEN v_rule.id ELSE NULL END,
      CASE WHEN v_has_rule THEN v_rule.rule_version ELSE NULL END,
      v_rule_snapshot,
      v_pos_code,
      v_pos_label,
      v_winner_display,
      v_points,
      v_counts_dept,
      v_attendance_verified,
      v_state,
      NULLIF(btrim(COALESCE(p_notes, '')), ''),
      p_admin_id
    )
    RETURNING id INTO v_saved_id;
  END IF;

  -- Synchronize `result_recipients` using historical member snapshots (never multiplying dept points!)
  DELETE FROM public.result_recipients WHERE result_id = v_saved_id;

  INSERT INTO public.result_recipients (
    result_id,
    student_id,
    department_code,
    personal_points,
    recipient_name_snapshot
  )
  SELECT
    v_saved_id,
    rm.student_id,
    rm.department_code,
    v_personal_pts,
    rm.member_name_snapshot
  FROM public.registration_members AS rm
  WHERE rm.registration_id = p_registration_id
    AND rm.is_active = true;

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
    p_admin_id,
    p_actor_auth_user_id,
    'result_draft_saved',
    'results',
    v_saved_id::text,
    'success',
    jsonb_build_object(
      'programmeId', p_programme_id,
      'programmeName', v_prog.name,
      'positionCode', v_pos_code,
      'departmentCode', v_reg.department_code,
      'awardedPoints', v_points,
      'workflowState', v_state
    )
  );

  RETURN jsonb_build_object(
    'resultId', v_saved_id,
    'programmeId', p_programme_id,
    'registrationId', p_registration_id,
    'departmentCode', v_reg.department_code,
    'positionCode', v_pos_code,
    'positionLabel', v_pos_label,
    'winnerDisplay', v_winner_display,
    'awardedPoints', v_points,
    'personalPoints', v_personal_pts,
    'resultStatus', v_state
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_save_draft_result(uuid, uuid, uuid, uuid, text, text, uuid, integer, text, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_save_draft_result(uuid, uuid, uuid, uuid, text, text, uuid, integer, text, text, uuid) TO authenticated, service_role;

-- =============================================================================
-- 7. Transactional Idempotent Result Publication RPC (`admin_publish_programme_results`)
--    (Sections 13, 14, 29: Row lock, idempotent retry safety, notifications, audit)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.admin_publish_programme_results(
  p_admin_id uuid,
  p_actor_auth_user_id uuid,
  p_programme_id uuid,
  p_result_ids uuid[] DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_now timestamptz := pg_catalog.now();
  v_prog public.programmes%ROWTYPE;
  v_settings RECORD;
  v_res RECORD;
  v_rec RECORD;
  v_published_count integer := 0;
  v_already_published integer := 0;
  v_notif_count integer := 0;
  v_clean_idem text := NULLIF(btrim(COALESCE(p_idempotency_key, '')), '');
BEGIN
  IF current_user <> 'service_role' AND NOT public.is_mfa_verified_admin() THEN
    RAISE EXCEPTION 'MFA-verified administrator session required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_settings FROM public.festival_settings WHERE id = 1;
  IF FOUND AND v_settings.result_publication_mode = 'paused' THEN
    RAISE EXCEPTION 'Public result publication is currently held by festival settings.' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_prog
  FROM public.programmes
  WHERE id = p_programme_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Programme not found.' USING ERRCODE = '22023';
  END IF;

  IF v_prog.publication_status <> 'published' THEN
    RAISE EXCEPTION 'Publish the programme itself before publishing its official competition results.' USING ERRCODE = 'P0001';
  END IF;

  FOR v_res IN
    SELECT
      r.*,
      reg.registration_status AS current_reg_status
    FROM public.results AS r
    INNER JOIN public.registrations AS reg
      ON reg.id = r.registration_id
    WHERE r.programme_id = p_programme_id
      AND (
        (p_result_ids IS NOT NULL AND r.id = ANY(p_result_ids))
        OR (p_result_ids IS NULL AND r.result_status IN ('draft', 'review', 'published'))
      )
    FOR UPDATE OF r
  LOOP
    -- Idempotent duplicate/retry guard: already published rows are never double-counted
    IF v_res.result_status = 'published' THEN
      v_already_published := v_already_published + 1;
      CONTINUE;
    END IF;

    IF v_res.result_status = 'revoked' THEN
      RAISE EXCEPTION 'Revoked result (%) cannot be republished directly; create or review a fresh draft.', v_res.id USING ERRCODE = 'P0001';
    END IF;

    IF v_res.current_reg_status NOT IN ('approved', 'registered', 'participated', 'completed') THEN
      RAISE EXCEPTION 'Cannot publish result for % because registration status is %.',
        v_res.public_winner_display, v_res.current_reg_status USING ERRCODE = 'P0001';
    END IF;

    UPDATE public.results
    SET result_status = 'published',
        published_at = v_now,
        published_by = p_admin_id,
        unpublished_reason = NULL,
        publication_idempotency_key = COALESCE(v_clean_idem, publication_idempotency_key)
    WHERE id = v_res.id;

    UPDATE public.registrations
    SET registration_status = 'completed'
    WHERE id = v_res.registration_id
      AND registration_status IN ('approved', 'registered', 'participated');

    v_published_count := v_published_count + 1;

    -- Emit idempotent in-app notifications & prepare future Phase 14 email_queue rows
    FOR v_rec IN
      SELECT
        rr.student_id,
        rr.personal_points,
        sp.full_name,
        sp.registered_email
      FROM public.result_recipients AS rr
      LEFT JOIN public.student_profiles AS sp
        ON sp.id = rr.student_id
      WHERE rr.result_id = v_res.id
        AND rr.student_id IS NOT NULL
    LOOP
      INSERT INTO public.notifications (
        recipient_student_id,
        notification_type,
        title,
        message,
        related_programme_id,
        related_result_id,
        action_path,
        idempotency_key
      )
      VALUES (
        v_rec.student_id,
        'results',
        'Official Result Published: ' || v_prog.name,
        'Congratulations! You achieved ' || v_res.position_label || ' in ' || v_prog.name ||
          ' (' || v_res.department_code || ': +' ||
          (CASE WHEN v_res.counts_toward_department_total THEN v_res.awarded_points ELSE 0 END)::text ||
          ' dept pts' ||
          (CASE WHEN v_rec.personal_points > 0 THEN ', +' || v_rec.personal_points::text || ' personal pts' ELSE '' END) || ').',
        p_programme_id,
        v_res.id,
        'student/scores.html',
        'res_published:' || v_res.id::text || ':rev' || v_res.revision_number::text || ':' || v_rec.student_id::text
      )
      ON CONFLICT (idempotency_key) DO NOTHING;

      v_notif_count := v_notif_count + 1;

      IF COALESCE(v_settings.emergency_pause_non_essential, false) = false
         AND COALESCE(v_rec.registered_email, '') ~* '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$' THEN
        INSERT INTO public.email_queue (
          idempotency_key,
          recipient_student_id,
          recipient_email,
          email_category,
          priority_tier,
          related_programme_id,
          related_result_id,
          template_variables
        )
        VALUES (
          'email_res_pub:' || v_res.id::text || ':rev' || v_res.revision_number::text || ':' || v_rec.student_id::text,
          v_rec.student_id,
          v_rec.registered_email,
          'results_publication',
          'standard',
          p_programme_id,
          v_res.id,
          jsonb_build_object(
            'student_name', COALESCE(v_rec.full_name, 'Student'),
            'programme_name', v_prog.name,
            'position_label', v_res.position_label
          )
        )
        ON CONFLICT (idempotency_key) DO NOTHING;
      END IF;
    END LOOP;
  END LOOP;

  IF v_published_count = 0 AND v_already_published = 0 THEN
    RAISE EXCEPTION 'No eligible draft or review results found to publish for this programme.' USING ERRCODE = 'P0001';
  END IF;

  IF v_published_count > 0 THEN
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
      p_admin_id,
      p_actor_auth_user_id,
      'results_published',
      'results',
      v_prog.slug,
      'success',
      jsonb_build_object(
        'programmeId', p_programme_id,
        'programmeName', v_prog.name,
        'publishedCount', v_published_count,
        'alreadyPublishedCount', v_already_published,
        'notificationsCreated', v_notif_count
      )
    );
  END IF;

  RETURN jsonb_build_object(
    'programmeId', p_programme_id,
    'programmeName', v_prog.name,
    'publishedCount', v_published_count,
    'alreadyPublishedCount', v_already_published,
    'notificationsCreated', v_notif_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_publish_programme_results(uuid, uuid, uuid, uuid[], text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_publish_programme_results(uuid, uuid, uuid, uuid[], text) TO authenticated, service_role;

-- =============================================================================
-- 8. Transactional Published-Result Correction RPC (`admin_correct_published_result`)
--    (Section 25: Reverses previous contribution in-place — never adds on top!)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.admin_correct_published_result(
  p_admin_id uuid,
  p_actor_auth_user_id uuid,
  p_result_id uuid,
  p_registration_id uuid,
  p_position_code text,
  p_position_label text,
  p_scoring_rule_id uuid,
  p_override_points integer,
  p_reason text,
  p_notes text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_now timestamptz := pg_catalog.now();
  v_clean_reason text := btrim(COALESCE(p_reason, ''));
  v_old public.results%ROWTYPE;
  v_prog public.programmes%ROWTYPE;
  v_reg public.registrations%ROWTYPE;
  v_rule public.scoring_rules%ROWTYPE;
  v_has_rule boolean := false;
  v_pos_code text := lower(btrim(COALESCE(p_position_code, '')));
  v_pos_label text;
  v_new_points integer;
  v_personal_pts integer := 0;
  v_owner_name text;
  v_new_winner text;
  v_new_rev integer;
  v_old_recipient_ids uuid[];
  v_flagged_certs integer := 0;
  v_sid uuid;
BEGIN
  IF current_user <> 'service_role' AND NOT public.is_mfa_verified_admin() THEN
    RAISE EXCEPTION 'MFA-verified administrator session required.' USING ERRCODE = '42501';
  END IF;

  IF char_length(v_clean_reason) < 10 THEN
    RAISE EXCEPTION 'Result correction requires an official reason of at least 10 characters.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_old
  FROM public.results
  WHERE id = p_result_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Published result record not found.' USING ERRCODE = '22023';
  END IF;

  IF v_old.result_status <> 'published' THEN
    RAISE EXCEPTION 'Only currently published results use the published-result correction workflow.' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_prog
  FROM public.programmes
  WHERE id = v_old.programme_id
  FOR UPDATE;

  SELECT * INTO v_reg
  FROM public.registrations
  WHERE id = COALESCE(p_registration_id, v_old.registration_id)
    AND programme_id = v_old.programme_id
  FOR UPDATE;

  IF NOT FOUND OR v_reg.registration_status NOT IN ('approved', 'registered', 'participated', 'completed') THEN
    RAISE EXCEPTION 'Replacement registration is invalid or not approved for this programme.' USING ERRCODE = 'P0001';
  END IF;

  IF v_pos_code NOT IN ('1st', '2nd', '3rd', 'grade_a', 'grade_b', 'grade_c', 'special') THEN
    RAISE EXCEPTION 'Invalid award position code.' USING ERRCODE = '22023';
  END IF;

  v_pos_label := COALESCE(NULLIF(btrim(COALESCE(p_position_label, '')), ''), v_old.position_label);

  IF p_scoring_rule_id IS NOT NULL THEN
    SELECT * INTO v_rule
    FROM public.scoring_rules
    WHERE id = p_scoring_rule_id
      AND is_active = true
      AND participation_type = v_prog.participation_type;
    v_has_rule := FOUND;
  ELSE
    SELECT * INTO v_rule
    FROM public.scoring_rules
    WHERE is_active = true
      AND participation_type = v_prog.participation_type
      AND position_code = v_pos_code
      AND (programme_id = v_prog.id OR programme_id IS NULL)
    ORDER BY (programme_id IS NOT NULL) DESC
    LIMIT 1;
    v_has_rule := FOUND;
  END IF;

  v_new_points := COALESCE(p_override_points, CASE WHEN v_has_rule THEN v_rule.points_value ELSE v_old.awarded_points END);
  IF v_new_points < 0 OR v_new_points > 1000 THEN
    RAISE EXCEPTION 'Corrected points value must be between 0 and 1000.' USING ERRCODE = '22023';
  END IF;

  IF v_has_rule THEN
    v_personal_pts := public.compute_recipient_personal_points(
      v_prog.participation_type,
      v_new_points,
      v_rule.personal_points_mode,
      v_rule.personal_points_value
    );
  END IF;

  SELECT ARRAY_AGG(DISTINCT student_id) FILTER (WHERE student_id IS NOT NULL)
  INTO v_old_recipient_ids
  FROM public.result_recipients
  WHERE result_id = p_result_id;

  SELECT rm.member_name_snapshot
  INTO v_owner_name
  FROM public.registration_members AS rm
  WHERE rm.registration_id = v_reg.id
    AND rm.is_active = true
  ORDER BY (rm.member_role = 'leader') DESC, rm.added_at ASC
  LIMIT 1;

  v_new_winner := CASE
    WHEN v_prog.participation_type = 'group'
      THEN COALESCE(NULLIF(btrim(COALESCE(v_reg.team_name, '')), ''), COALESCE(v_owner_name, 'Team') || ' & Team')
    ELSE COALESCE(v_owner_name, 'Approved Participant')
  END;

  v_new_rev := v_old.revision_number + 1;

  -- Atomic in-place update reverses old contribution and applies corrected contribution
  UPDATE public.results
  SET registration_id = v_reg.id,
      department_code = v_reg.department_code,
      scoring_rule_id = CASE WHEN v_has_rule THEN v_rule.id ELSE scoring_rule_id END,
      scoring_rule_version = CASE WHEN v_has_rule THEN v_rule.rule_version ELSE scoring_rule_version END,
      position_code = v_pos_code,
      position_label = v_pos_label,
      public_winner_display = v_new_winner,
      awarded_points = v_new_points,
      notes = COALESCE(NULLIF(btrim(COALESCE(p_notes, '')), ''), notes),
      revision_number = v_new_rev,
      last_corrected_at = v_now,
      last_corrected_by = p_admin_id,
      correction_reason = v_clean_reason
  WHERE id = p_result_id;

  DELETE FROM public.result_recipients WHERE result_id = p_result_id;

  INSERT INTO public.result_recipients (
    result_id,
    student_id,
    department_code,
    personal_points,
    recipient_name_snapshot
  )
  SELECT
    p_result_id,
    rm.student_id,
    rm.department_code,
    v_personal_pts,
    rm.member_name_snapshot
  FROM public.registration_members AS rm
  WHERE rm.registration_id = v_reg.id
    AND rm.is_active = true;

  -- Flag any associated certificates for Phase 13 review
  UPDATE public.certificates
  SET requires_result_review = true,
      result_review_note = 'Associated competition result was corrected on ' || v_now::text || ': ' || left(v_clean_reason, 160)
  WHERE result_id = p_result_id
     OR (programme_id = v_prog.id AND certificate_type = 'achievement' AND registration_id IN (v_old.registration_id, v_reg.id));
  GET DIAGNOSTICS v_flagged_certs = ROW_COUNT;

  -- Notify affected (previous + updated) student recipients
  FOR v_sid IN
    SELECT DISTINCT s_id
    FROM (
      SELECT unnest(COALESCE(v_old_recipient_ids, ARRAY[]::uuid[])) AS s_id
      UNION
      SELECT rr.student_id AS s_id FROM public.result_recipients AS rr WHERE rr.result_id = p_result_id AND rr.student_id IS NOT NULL
    ) AS affected
    WHERE s_id IS NOT NULL
  LOOP
    INSERT INTO public.notifications (
      recipient_student_id,
      notification_type,
      title,
      message,
      related_programme_id,
      related_result_id,
      action_path,
      idempotency_key
    )
    VALUES (
      v_sid,
      'results',
      'Official Result Corrected: ' || v_prog.name,
      'An authorized faculty correction was published for ' || v_prog.name || ' (' || v_pos_label || '). Reason: ' || left(v_clean_reason, 140),
      v_prog.id,
      p_result_id,
      'student/scores.html',
      'res_corrected:' || p_result_id::text || ':rev' || v_new_rev::text || ':' || v_sid::text
    )
    ON CONFLICT (idempotency_key) DO NOTHING;
  END LOOP;

  INSERT INTO public.audit_logs (
    admin_id,
    actor_auth_user_id,
    action_type,
    affected_entity,
    record_id,
    operation_outcome,
    correction_reason,
    metadata
  )
  VALUES (
    p_admin_id,
    p_actor_auth_user_id,
    'result_corrected',
    'results',
    p_result_id::text,
    'success',
    v_clean_reason,
    jsonb_build_object(
      'programmeName', v_prog.name,
      'revisionNumber', v_new_rev,
      'previous', jsonb_build_object(
        'registrationId', v_old.registration_id,
        'departmentCode', v_old.department_code,
        'positionCode', v_old.position_code,
        'winnerDisplay', v_old.public_winner_display,
        'awardedPoints', v_old.awarded_points
      ),
      'updated', jsonb_build_object(
        'registrationId', v_reg.id,
        'departmentCode', v_reg.department_code,
        'positionCode', v_pos_code,
        'winnerDisplay', v_new_winner,
        'awardedPoints', v_new_points
      ),
      'flaggedCertificatesForReview', v_flagged_certs
    )
  );

  RETURN jsonb_build_object(
    'resultId', p_result_id,
    'revisionNumber', v_new_rev,
    'previousDepartment', v_old.department_code,
    'previousPoints', v_old.awarded_points,
    'updatedDepartment', v_reg.department_code,
    'updatedPoints', v_new_points,
    'flaggedCertificates', v_flagged_certs
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_correct_published_result(uuid, uuid, uuid, uuid, text, text, uuid, integer, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_correct_published_result(uuid, uuid, uuid, uuid, text, text, uuid, integer, text, text) TO authenticated, service_role;

-- =============================================================================
-- 9. Transactional Unpublication & Revocation RPC (`admin_unpublish_or_revoke_result`)
--    (Section 26: Preserves history, reverses points, flags certificates, audits)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.admin_unpublish_or_revoke_result(
  p_admin_id uuid,
  p_actor_auth_user_id uuid,
  p_result_id uuid,
  p_operation text,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_now timestamptz := pg_catalog.now();
  v_op text := lower(btrim(COALESCE(p_operation, '')));
  v_clean_reason text := btrim(COALESCE(p_reason, ''));
  v_old public.results%ROWTYPE;
  v_prog_name text;
  v_target_status text;
  v_new_rev integer;
  v_flagged_certs integer := 0;
  v_sid uuid;
BEGIN
  IF current_user <> 'service_role' AND NOT public.is_mfa_verified_admin() THEN
    RAISE EXCEPTION 'MFA-verified administrator session required.' USING ERRCODE = '42501';
  END IF;

  IF v_op NOT IN ('unpublish', 'revoke') THEN
    RAISE EXCEPTION 'Operation must be unpublish or revoke.' USING ERRCODE = '22023';
  END IF;

  IF char_length(v_clean_reason) < 10 THEN
    RAISE EXCEPTION 'A mandatory reason of at least 10 characters is required.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_old
  FROM public.results
  WHERE id = p_result_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Result record not found.' USING ERRCODE = '22023';
  END IF;

  SELECT name INTO v_prog_name FROM public.programmes WHERE id = v_old.programme_id;

  v_target_status := CASE WHEN v_op = 'revoke' THEN 'revoked' ELSE 'unpublished' END;
  IF v_old.result_status = v_target_status THEN
    RETURN jsonb_build_object('resultId', p_result_id, 'resultStatus', v_target_status, 'alreadyInState', true);
  END IF;

  v_new_rev := v_old.revision_number + 1;

  UPDATE public.results
  SET result_status = v_target_status,
      revision_number = v_new_rev,
      unpublished_reason = v_clean_reason,
      revoked_at = CASE WHEN v_target_status = 'revoked' THEN v_now ELSE revoked_at END,
      revoked_by = CASE WHEN v_target_status = 'revoked' THEN p_admin_id ELSE revoked_by END
  WHERE id = p_result_id;

  -- Flag any linked certificates for Phase 13 review
  UPDATE public.certificates
  SET requires_result_review = true,
      result_review_note = 'Associated result ' || v_target_status || ' on ' || v_now::text || ': ' || left(v_clean_reason, 160)
  WHERE result_id = p_result_id
     OR (programme_id = v_old.programme_id AND registration_id = v_old.registration_id AND certificate_type = 'achievement');
  GET DIAGNOSTICS v_flagged_certs = ROW_COUNT;

  IF v_old.result_status = 'published' THEN
    FOR v_sid IN
      SELECT DISTINCT rr.student_id
      FROM public.result_recipients AS rr
      WHERE rr.result_id = p_result_id
        AND rr.student_id IS NOT NULL
    LOOP
      INSERT INTO public.notifications (
        recipient_student_id,
        notification_type,
        title,
        message,
        related_programme_id,
        related_result_id,
        action_path,
        idempotency_key
      )
      VALUES (
        v_sid,
        'results',
        CASE WHEN v_target_status = 'revoked' THEN 'Result Revoked: ' ELSE 'Result Withdrawn for Review: ' END || COALESCE(v_prog_name, 'Competition'),
        'The previously published result for ' || COALESCE(v_prog_name, 'competition') || ' was ' || v_target_status || ' by faculty (' || left(v_clean_reason, 130) || ').',
        v_old.programme_id,
        p_result_id,
        'student/scores.html',
        'res_' || v_target_status || ':' || p_result_id::text || ':rev' || v_new_rev::text || ':' || v_sid::text
      )
      ON CONFLICT (idempotency_key) DO NOTHING;
    END LOOP;
  END IF;

  INSERT INTO public.audit_logs (
    admin_id,
    actor_auth_user_id,
    action_type,
    affected_entity,
    record_id,
    operation_outcome,
    correction_reason,
    metadata
  )
  VALUES (
    p_admin_id,
    p_actor_auth_user_id,
    'result_' || v_target_status,
    'results',
    p_result_id::text,
    'success',
    v_clean_reason,
    jsonb_build_object(
      'programmeName', v_prog_name,
      'previousStatus', v_old.result_status,
      'newStatus', v_target_status,
      'reversedDepartment', v_old.department_code,
      'reversedPoints', CASE WHEN v_old.result_status = 'published' THEN v_old.awarded_points ELSE 0 END,
      'flaggedCertificatesForReview', v_flagged_certs
    )
  );

  RETURN jsonb_build_object(
    'resultId', p_result_id,
    'resultStatus', v_target_status,
    'reversedDepartment', v_old.department_code,
    'reversedPoints', CASE WHEN v_old.result_status = 'published' THEN v_old.awarded_points ELSE 0 END,
    'flaggedCertificates', v_flagged_certs
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_unpublish_or_revoke_result(uuid, uuid, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_unpublish_or_revoke_result(uuid, uuid, uuid, text, text) TO authenticated, service_role;

-- =============================================================================
-- 10. Authorized Manual Score Adjustments & Audited Retrospective Recalculation
--     (Sections 7 & 27)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.admin_create_score_adjustment(
  p_admin_id uuid,
  p_actor_auth_user_id uuid,
  p_department_code text,
  p_points_delta integer,
  p_reason text,
  p_related_programme_id uuid DEFAULT NULL,
  p_related_result_id uuid DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_dept text := upper(btrim(COALESCE(p_department_code, '')));
  v_reason text := btrim(COALESCE(p_reason, ''));
  v_idem text := NULLIF(btrim(COALESCE(p_idempotency_key, '')), '');
  v_enabled boolean := false;
  v_existing_id uuid;
  v_audit_id uuid;
  v_adj_id uuid;
BEGIN
  IF current_user <> 'service_role' AND NOT public.is_mfa_verified_admin() THEN
    RAISE EXCEPTION 'MFA-verified administrator session required.' USING ERRCODE = '42501';
  END IF;

  SELECT manual_adjustments_enabled INTO v_enabled FROM public.festival_settings WHERE id = 1;
  IF COALESCE(v_enabled, false) = false THEN
    RAISE EXCEPTION 'Manual department score adjustments are disabled until explicitly enabled by faculty policy.' USING ERRCODE = 'P0001';
  END IF;

  IF v_dept NOT IN ('CHE', 'EE', 'ME') THEN
    RAISE EXCEPTION 'Department must be CHE, EE, or ME.' USING ERRCODE = '22023';
  END IF;

  IF p_points_delta IS NULL OR p_points_delta = 0 OR ABS(p_points_delta) > 500 THEN
    RAISE EXCEPTION 'Points adjustment delta must be a non-zero integer between -500 and +500.' USING ERRCODE = '22023';
  END IF;

  IF char_length(v_reason) < 10 THEN
    RAISE EXCEPTION 'Score adjustment requires an official justification of at least 10 characters.' USING ERRCODE = '22023';
  END IF;

  IF v_idem IS NOT NULL THEN
    SELECT id INTO v_existing_id FROM public.score_adjustments WHERE idempotency_key = v_idem;
    IF FOUND THEN
      RETURN jsonb_build_object('adjustmentId', v_existing_id, 'idempotentDuplicate', true);
    END IF;
  END IF;

  -- Guard against accidental double-counting with an already-corrected result
  IF p_related_result_id IS NOT NULL THEN
    IF EXISTS (
      SELECT 1
      FROM public.results AS r
      WHERE r.id = p_related_result_id
        AND r.last_corrected_at IS NOT NULL
        AND r.last_corrected_at > pg_catalog.now() - interval '10 minutes'
    ) THEN
      RAISE EXCEPTION 'The referenced result was already corrected in-place within the last 10 minutes. Do not add a duplicate manual adjustment for the same correction.' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  INSERT INTO public.audit_logs (
    admin_id,
    actor_auth_user_id,
    action_type,
    affected_entity,
    record_id,
    operation_outcome,
    correction_reason,
    metadata
  )
  VALUES (
    p_admin_id,
    p_actor_auth_user_id,
    'manual_score_adjustment_created',
    'score_adjustments',
    v_dept,
    'success',
    v_reason,
    jsonb_build_object(
      'departmentCode', v_dept,
      'pointsDelta', p_points_delta,
      'relatedProgrammeId', p_related_programme_id,
      'relatedResultId', p_related_result_id
    )
  )
  RETURNING id INTO v_audit_id;

  INSERT INTO public.score_adjustments (
    department_code,
    related_programme_id,
    related_result_id,
    points_delta,
    reason,
    approval_status,
    authorized_by,
    audit_log_id,
    idempotency_key,
    published_at
  )
  VALUES (
    v_dept,
    p_related_programme_id,
    p_related_result_id,
    p_points_delta,
    v_reason,
    'published',
    p_admin_id,
    v_audit_id,
    v_idem,
    pg_catalog.now()
  )
  RETURNING id INTO v_adj_id;

  RETURN jsonb_build_object(
    'adjustmentId', v_adj_id,
    'auditLogId', v_audit_id,
    'departmentCode', v_dept,
    'pointsDelta', p_points_delta
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_create_score_adjustment(uuid, uuid, text, integer, text, uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_create_score_adjustment(uuid, uuid, text, integer, text, uuid, uuid, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.admin_recalculate_results_from_rule(
  p_admin_id uuid,
  p_actor_auth_user_id uuid,
  p_scoring_rule_id uuid,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_clean_reason text := btrim(COALESCE(p_reason, ''));
  v_rule public.scoring_rules%ROWTYPE;
  v_personal_pts integer;
  v_updated_count integer := 0;
BEGIN
  IF current_user <> 'service_role' AND NOT public.is_mfa_verified_admin() THEN
    RAISE EXCEPTION 'MFA-verified administrator session required.' USING ERRCODE = '42501';
  END IF;

  IF char_length(v_clean_reason) < 10 THEN
    RAISE EXCEPTION 'Retrospective score recalculation requires an audit reason of at least 10 characters.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_rule FROM public.scoring_rules WHERE id = p_scoring_rule_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Scoring rule not found.' USING ERRCODE = '22023';
  END IF;

  v_personal_pts := public.compute_recipient_personal_points(
    v_rule.participation_type,
    v_rule.points_value,
    v_rule.personal_points_mode,
    v_rule.personal_points_value
  );

  UPDATE public.results
  SET awarded_points = v_rule.points_value,
      scoring_rule_version = v_rule.rule_version,
      revision_number = revision_number + 1,
      last_corrected_at = pg_catalog.now(),
      last_corrected_by = p_admin_id,
      correction_reason = v_clean_reason
  WHERE scoring_rule_id = p_scoring_rule_id
    AND result_status IN ('draft', 'review', 'published');
  GET DIAGNOSTICS v_updated_count = ROW_COUNT;

  UPDATE public.result_recipients AS rr
  SET personal_points = v_personal_pts
  FROM public.results AS r
  WHERE rr.result_id = r.id
    AND r.scoring_rule_id = p_scoring_rule_id
    AND r.result_status IN ('draft', 'review', 'published');

  INSERT INTO public.audit_logs (
    admin_id,
    actor_auth_user_id,
    action_type,
    affected_entity,
    record_id,
    operation_outcome,
    correction_reason,
    metadata
  )
  VALUES (
    p_admin_id,
    p_actor_auth_user_id,
    'scoring_rule_retrospective_recalculation',
    'scoring_rules',
    v_rule.rule_name,
    'success',
    v_clean_reason,
    jsonb_build_object(
      'ruleId', v_rule.id,
      'ruleVersion', v_rule.rule_version,
      'newPointsValue', v_rule.points_value,
      'recalculatedResults', v_updated_count
    )
  );

  RETURN jsonb_build_object('ruleId', v_rule.id, 'recalculatedResults', v_updated_count);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_recalculate_results_from_rule(uuid, uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_recalculate_results_from_rule(uuid, uuid, uuid, text) TO authenticated, service_role;

-- =============================================================================
-- 11. Faculty Dashboard Results & Scoring Analytics RPC (Section 28)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.admin_get_phase12_analytics()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_pub_results integer := 0;
  v_draft_results integer := 0;
  v_revoked_results integer := 0;
  v_completed_comps integer := 0;
  v_pending_pub_comps integer := 0;
  v_manual_enabled boolean := false;
  v_pub_mode text := 'review';
  v_standings jsonb := '[]'::jsonb;
  v_recent_pubs jsonb := '[]'::jsonb;
  v_recent_corrs jsonb := '[]'::jsonb;
BEGIN
  IF current_user <> 'service_role' AND NOT public.is_mfa_verified_admin() THEN
    RAISE EXCEPTION 'MFA-verified administrator session required.' USING ERRCODE = '42501';
  END IF;

  SELECT
    COUNT(*) FILTER (WHERE result_status = 'published')::integer,
    COUNT(*) FILTER (WHERE result_status IN ('draft', 'review'))::integer,
    COUNT(*) FILTER (WHERE result_status IN ('unpublished', 'revoked'))::integer,
    COUNT(DISTINCT programme_id) FILTER (WHERE result_status = 'published')::integer,
    COUNT(DISTINCT programme_id) FILTER (WHERE result_status IN ('draft', 'review'))::integer
  INTO v_pub_results, v_draft_results, v_revoked_results, v_completed_comps, v_pending_pub_comps
  FROM public.results;

  SELECT manual_adjustments_enabled, result_publication_mode
  INTO v_manual_enabled, v_pub_mode
  FROM public.festival_settings
  WHERE id = 1;

  SELECT COALESCE(jsonb_agg(row_to_json(s)), '[]'::jsonb)
  INTO v_standings
  FROM public.v_public_department_standings AS s;

  SELECT COALESCE(jsonb_agg(row_to_json(rp)), '[]'::jsonb)
  INTO v_recent_pubs
  FROM (
    SELECT
      r.id,
      p.name AS programme_name,
      r.position_label,
      r.public_winner_display,
      r.department_code,
      r.awarded_points,
      r.published_at
    FROM public.results AS r
    INNER JOIN public.programmes AS p ON p.id = r.programme_id
    WHERE r.result_status = 'published'
    ORDER BY r.published_at DESC NULLS LAST
    LIMIT 6
  ) AS rp;

  SELECT COALESCE(jsonb_agg(row_to_json(rc)), '[]'::jsonb)
  INTO v_recent_corrs
  FROM (
    SELECT
      al.id,
      al.action_type,
      al.record_id,
      al.correction_reason,
      al.created_at,
      ap.full_name AS admin_name
    FROM public.audit_logs AS al
    LEFT JOIN public.administrator_profiles AS ap ON ap.id = al.admin_id
    WHERE al.action_type IN (
      'result_corrected',
      'result_unpublished',
      'result_revoked',
      'manual_score_adjustment_created',
      'manual_score_adjustment_revoked',
      'scoring_rule_retrospective_recalculation'
    )
    ORDER BY al.created_at DESC
    LIMIT 6
  ) AS rc;

  RETURN jsonb_build_object(
    'publishedResultsCount', COALESCE(v_pub_results, 0),
    'draftResultsCount', COALESCE(v_draft_results, 0),
    'unpublishedOrRevokedCount', COALESCE(v_revoked_results, 0),
    'completedCompetitionsCount', COALESCE(v_completed_comps, 0),
    'pendingResultPublicationCount', COALESCE(v_pending_pub_comps, 0),
    'manualAdjustmentsEnabled', COALESCE(v_manual_enabled, false),
    'resultPublicationMode', COALESCE(v_pub_mode, 'review'),
    'standings', v_standings,
    'recentPublications', v_recent_pubs,
    'recentCorrections', v_recent_corrs
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_get_phase12_analytics() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_get_phase12_analytics() TO authenticated, service_role;

COMMIT;
