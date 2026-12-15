-- =============================================================================
-- SARVAM 2027 — Migration 17: Explicit Least-Privilege Grants Recovery
-- Government Polytechnic College, Ezhukone
--
-- ROOT CAUSE ADDRESSED:
--   Automatic API grants were disabled during initial Supabase project creation.
--   Consequently, PostgreSQL did not automatically grant `service_role` access
--   to `public.*` tables/views/sequences, causing server-side Edge Functions
--   using `SUPABASE_SECRET_KEY` to fail with HTTP 403 / SQLSTATE 42501
--   ("permission denied for table administrator_profiles").
--
-- SECURITY GUARANTEES:
--   - Does NOT disable or relax Row Level Security (`ENABLE + FORCE RLS` remains
--     enforced on all 31 tables).
--   - Does NOT grant `anon` access to any private table.
--   - `service_role` is strictly server-only (used exclusively inside Edge
--     Functions after independent JWT + active-admin + MFA `aal2` verification).
--   - `authenticated` receives explicit grants ONLY on RLS-protected tables
--     where row policies enforce strict ownership or `is_mfa_verified_admin()`.
-- =============================================================================

BEGIN;

-- 1. Schema usage
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

-- 2. Explicit `service_role` grants for server-side Edge Functions
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO service_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO service_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO service_role;

-- 3. Explicit `authenticated` grants on RLS-protected tables added in Migrations 13–16
--    (All protected by `ENABLE + FORCE RLS` + `is_mfa_verified_admin()` policies;
--     `public.auth_rate_limits` remains strictly `service_role`-only.)
GRANT SELECT, INSERT, UPDATE, DELETE ON public.certificate_jobs TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.certificate_job_items TO authenticated;
GRANT SELECT ON public.email_webhook_events TO authenticated;

-- 4. Explicit `SELECT` on all 7 public-safe views for `service_role` alongside `anon, authenticated`
GRANT SELECT ON public.v_public_festival_settings TO anon, authenticated, service_role;
GRANT SELECT ON public.v_public_programmes TO anon, authenticated, service_role;
GRANT SELECT ON public.v_public_schedules TO anon, authenticated, service_role;
GRANT SELECT ON public.v_public_results TO anon, authenticated, service_role;
GRANT SELECT ON public.v_public_department_standings TO anon, authenticated, service_role;
GRANT SELECT ON public.v_public_announcements TO anon, authenticated, service_role;
GRANT SELECT ON public.v_public_gallery TO anon, authenticated, service_role;

-- 5. Ensure PostgREST reloads schema & grants immediately
NOTIFY pgrst, 'reload schema';

COMMIT;
