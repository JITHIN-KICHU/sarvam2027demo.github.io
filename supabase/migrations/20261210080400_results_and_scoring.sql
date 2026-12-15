-- =============================================================================
-- SARVAM 2027 — Migration 04: Results & Department Scoring Architecture
-- Tables:
--   13. public.scoring_rules
--   14. public.results
--   15. public.result_recipients
--   16. public.score_adjustments
--
-- CRITICAL DESIGN RULE (Section 16):
-- Department totals are derived strictly from published `public.results` rows
-- (one row per winning registration — preventing accidental per-member point
-- multiplication on group events) plus published `public.score_adjustments`.
-- Zero uncontrolled manual score counter columns exist anywhere in the schema.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 13. Configurable Scoring Rules (No Hardcoded Point Values Assumed)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.scoring_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_name text NOT NULL UNIQUE,
  participation_type text NOT NULL,
  position_code text NOT NULL,
  position_label text NOT NULL,
  points_value integer NOT NULL,
  group_award_mode text NOT NULL DEFAULT 'per_entry',
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES public.administrator_profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_scoring_rule_type_position UNIQUE (participation_type, position_code),
  CONSTRAINT chk_scoring_rule_name CHECK (btrim(rule_name) <> ''),
  CONSTRAINT chk_scoring_participation_type CHECK (participation_type IN ('individual', 'group')),
  CONSTRAINT chk_scoring_position_code CHECK (
    position_code IN ('1st', '2nd', '3rd', 'grade_a', 'grade_b', 'grade_c', 'special')
  ),
  CONSTRAINT chk_scoring_points_nonneg CHECK (points_value >= 0),
  CONSTRAINT chk_scoring_group_award_mode CHECK (group_award_mode IN ('per_entry', 'per_member'))
);

-- -----------------------------------------------------------------------------
-- 14. Official Competition Results (Draft / Review / Published / Unpublished)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  programme_id uuid NOT NULL,
  registration_id uuid NOT NULL,
  department_code text NOT NULL REFERENCES public.departments(code) ON UPDATE RESTRICT ON DELETE RESTRICT,
  scoring_rule_id uuid REFERENCES public.scoring_rules(id) ON DELETE SET NULL,
  position_code text NOT NULL,
  position_label text NOT NULL,
  public_winner_display text NOT NULL,
  awarded_points integer NOT NULL DEFAULT 0,
  result_status text NOT NULL DEFAULT 'draft',
  notes text,
  published_at timestamptz,
  published_by uuid REFERENCES public.administrator_profiles(id) ON DELETE RESTRICT,
  created_by uuid REFERENCES public.administrator_profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_results_registration_prog
    FOREIGN KEY (registration_id, programme_id)
    REFERENCES public.registrations(id, programme_id)
    ON DELETE RESTRICT,
  CONSTRAINT uq_results_programme_registration UNIQUE (programme_id, registration_id),
  CONSTRAINT chk_results_position_code CHECK (
    position_code IN ('1st', '2nd', '3rd', 'grade_a', 'grade_b', 'grade_c', 'special')
  ),
  CONSTRAINT chk_results_position_label_nonempty CHECK (btrim(position_label) <> ''),
  CONSTRAINT chk_results_winner_display_nonempty CHECK (btrim(public_winner_display) <> ''),
  CONSTRAINT chk_results_points_nonneg CHECK (awarded_points >= 0),
  CONSTRAINT chk_results_status CHECK (
    result_status IN ('draft', 'review', 'published', 'unpublished')
  ),
  CONSTRAINT chk_results_publication_audit CHECK (
    result_status <> 'published' OR (published_at IS NOT NULL AND published_by IS NOT NULL)
  )
);

-- -----------------------------------------------------------------------------
-- 15. Result Recipients (Maps Individual/Group Students Without Multiplying Dept Score)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.result_recipients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  result_id uuid NOT NULL REFERENCES public.results(id) ON DELETE CASCADE,
  student_id uuid REFERENCES public.student_profiles(id) ON DELETE SET NULL,
  department_code text NOT NULL REFERENCES public.departments(code) ON UPDATE RESTRICT ON DELETE RESTRICT,
  personal_points integer NOT NULL DEFAULT 0,
  recipient_name_snapshot text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_result_recipient UNIQUE (result_id, student_id),
  CONSTRAINT chk_recipient_points_nonneg CHECK (personal_points >= 0),
  CONSTRAINT chk_recipient_snapshot_nonempty CHECK (btrim(recipient_name_snapshot) <> '')
);

-- -----------------------------------------------------------------------------
-- 16. Score Adjustments (Authorized Audit-Logged Corrections Only)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.score_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  department_code text NOT NULL REFERENCES public.departments(code) ON UPDATE RESTRICT ON DELETE RESTRICT,
  related_result_id uuid REFERENCES public.results(id) ON DELETE RESTRICT,
  points_delta integer NOT NULL,
  reason text NOT NULL,
  approval_status text NOT NULL DEFAULT 'published',
  authorized_by uuid NOT NULL REFERENCES public.administrator_profiles(id) ON DELETE RESTRICT,
  audit_log_id uuid REFERENCES public.audit_logs(id) ON DELETE RESTRICT,
  published_at timestamptz DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_score_adj_nonzero CHECK (points_delta <> 0),
  CONSTRAINT chk_score_adj_reason_min_len CHECK (char_length(btrim(reason)) >= 10),
  CONSTRAINT chk_score_adj_status CHECK (approval_status IN ('draft', 'published', 'revoked'))
);

COMMIT;
