-- =============================================================================
-- SARVAM 2027 — Migration 10: Official Initialization Data Only
-- Legitimate static festival initialization records:
--   1. The 3 official GPC Ezhukone participating departments (`CHE`, `EE`, `ME`)
--   2. Singleton `festival_settings` row (`SARVAM 2027`, `Asia/Kolkata`, `Dates TBA`)
--   3. Default `programme_categories` mapped to supplied frontend category artwork
--   4. Default `email_templates` skeletons for the 8 required email categories
--
-- STRICT RESTRICTION (Section 8):
-- ZERO fake students, administrators, programmes, registrations, schedules,
-- results, scores, certificates, announcements, or gallery items are inserted.
-- =============================================================================

BEGIN;

-- 1. Official Participating Departments (CHE, EE, ME ONLY — No Civil Engineering)
INSERT INTO public.departments (code, name, short_name, display_order, is_active)
VALUES
  ('CHE', 'Computer Hardware Engineering', 'Computer Hardware', 1, true),
  ('EE', 'Electrical Engineering', 'Electrical Engineering', 2, true),
  ('ME', 'Mechanical Engineering', 'Mechanical Engineering', 3, true)
ON CONFLICT (code) DO UPDATE
SET name = EXCLUDED.name,
    short_name = EXCLUDED.short_name,
    display_order = EXCLUDED.display_order,
    is_active = EXCLUDED.is_active;

-- 2. Singleton Festival Configuration Row (Closed pre-launch state, Dates TBA)
INSERT INTO public.festival_settings (
  id,
  festival_name,
  subtitle,
  college_name,
  venue_name,
  timezone,
  dates_label,
  schedule_published,
  guidelines_published,
  registration_state,
  result_publication_mode,
  certificate_eligibility_mode
)
VALUES (
  1,
  'SARVAM 2027',
  'Arts Festival',
  'Government Polytechnic College, Ezhukone',
  'GPC Ezhukone',
  'Asia/Kolkata',
  'Dates TBA',
  false,
  false,
  'closed',
  'review',
  'attendance'
)
ON CONFLICT (id) DO NOTHING;

-- 3. Default Programme Categories (Matching supplied `public/assets/category-art/` assets)
INSERT INTO public.programme_categories (slug, name, artwork_path, icon_path, display_order, availability_status)
VALUES
  ('music', 'Music', 'assets/category-art/music.webp', 'assets/icons/music.svg', 1, 'active'),
  ('dance', 'Dance', 'assets/category-art/dance.webp', 'assets/icons/art.svg', 2, 'active'),
  ('drama', 'Drama', 'assets/category-art/drama.webp', 'assets/icons/film.svg', 3, 'active'),
  ('fine-arts', 'Fine Arts', 'assets/category-art/fine-arts.webp', 'assets/icons/art.svg', 4, 'active'),
  ('literary', 'Literary', 'assets/category-art/literary.webp', 'assets/icons/book.svg', 5, 'active'),
  ('other', 'Other Events', 'assets/category-art/other.webp', 'assets/icons/trophy.svg', 6, 'active')
ON CONFLICT (slug) DO UPDATE
SET name = EXCLUDED.name,
    artwork_path = EXCLUDED.artwork_path,
    icon_path = EXCLUDED.icon_path,
    display_order = EXCLUDED.display_order;

-- 4. Official Email Template Skeletons (All 8 Required Categories)
INSERT INTO public.email_templates (email_category, is_mandatory, is_enabled, subject_template, body_text_template)
VALUES
  (
    'account_verification',
    true,
    true,
    'SARVAM 2027 — Verify Your College Email Address',
    'Dear {{student_name}}, enter your single-use verification code in the SARVAM 2027 portal within 5 minutes to activate your account.'
  ),
  (
    'password_recovery',
    true,
    true,
    'SARVAM 2027 — Password Recovery Request',
    'A password recovery link was requested for your SARVAM 2027 student account at Government Polytechnic College, Ezhukone.'
  ),
  (
    'password_reset_confirmation',
    true,
    true,
    'SARVAM 2027 — Password Reset Confirmation',
    'Your SARVAM 2027 account password was reset successfully. Contact your department coordinator immediately if you did not authorize this change.'
  ),
  (
    'password_change_confirmation',
    true,
    true,
    'SARVAM 2027 — Security Notice: Password Updated',
    'Your SARVAM 2027 personal password was updated from your authenticated student profile.'
  ),
  (
    'results_publication',
    true,
    true,
    'SARVAM 2027 — Official Competition Results Published',
    'Dear {{student_name}}, official results for {{programme_name}} have been published on the SARVAM 2027 portal.'
  ),
  (
    'certificate_publication',
    true,
    true,
    'SARVAM 2027 — Certificate Available in Your Portal',
    'Dear {{student_name}}, your verified certificate for {{programme_name}} is now available in your private SARVAM 2027 Certificate Wallet.'
  ),
  (
    'registration_confirmation',
    false,
    true,
    'SARVAM 2027 — Programme Registration Received',
    'Dear {{student_name}}, your registration for {{programme_name}} has been recorded in the SARVAM 2027 portal.'
  ),
  (
    'schedule_update',
    false,
    true,
    'SARVAM 2027 — Programme Schedule Update',
    'Dear {{student_name}}, please check the updated schedule and venue details for {{programme_name}} in the SARVAM 2027 portal.'
  )
ON CONFLICT (email_category) DO NOTHING;

COMMIT;
