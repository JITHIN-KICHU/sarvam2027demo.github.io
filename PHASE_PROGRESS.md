# SARVAM 2027 — Phase Progress & Handover Log

## Current Phase
- **Active Milestone:** Critical Backend Integration Repair, Admin MFA UI Correction & GitHub Pages Readiness (Post-Phase 15)
- **Overall Status:** **CORE AUTH, STUDENT PROVISIONING, DIRECTORY, BREVO OTP & GITHUB PAGES COMPATIBILITY VERIFIED (9 / 9 E2E PASS)**
- **Last Updated:** 2026-12-15

## Confirmed Repairs Completed & Verified Live
1. **Admin MFA UI Correction (`public/admin/mfa.html`, `public/css/admin.css`, `public/js/pages/admin-mfa.js`):**
   - Separated first-time TOTP QR enrollment and returning-administrator status card into two distinct UI states driven strictly by genuine Supabase MFA status (`listFactors()` / `enroll()`).
   - Verified zero overflow, `>= 24px` spacing, 6 aligned OTP boxes, single `Back to Admin Login` action, and vertical scroll reachability across `1280x720`, `1366x768`, and `1920x1080`.
2. **Migration 17 Applied Live (`supabase/migrations/20261215150100_recovery_explicit_grants.sql`):**
   - Restored explicit `service_role` and RLS-guarded `authenticated` grants on `dbdcctzjxbsbkjpxvkly.supabase.co` while preserving `ENABLE + FORCE RLS` across all 31 tables (`anon` remains blocked `401` on all private tables).
3. **Edge Functions Deployed & Verified Live:**
   - Deployed `admin-students` (`ACTIVE`, `verify_jwt: false`, internal JWT + active admin + `aal2` MFA enforcement) with `email_confirm: true` fix for `mailer_autoconfirm: false`, duplicate/permission error differentiation, and orphan Auth rollback.
   - Deployed `auth-service` (`ACTIVE`, `verify_jwt: false`, PRN login + Brevo OTP activation + personal password setup + change password) with sanitized Brevo delivery error telemetry.
4. **Frontend Error Handling & Auth-Gate Hardening:**
   - Updated `public/js/supabase-client.js`, `public/js/admin-shell.js`, and `public/js/pages/admin-students.js` with accurate per-service error mapping, `ready` AAL2 gate before directory fetch, and double-submit modal guards.
5. **GitHub Pages Trial Deployment Readiness:**
   - Verified `0` root-anchored `/...` paths across all `public/` assets and `manifest.webmanifest`, live subpath loading under `/sarvam2027demo.github.io/` (`0` 404s, `0` broken images, `0` JS errors), and live Edge Function CORS (`OPTIONS 204`, `Access-Control-Allow-Origin: https://jithin-kichu.github.io`).
   - Added `public/.nojekyll` and `.github/workflows/deploy-pages.yml` to publish `public/` via GitHub Actions.

## Database & Edge Function Status
- **Remote Database (`dbdcctzjxbsbkjpxvkly.supabase.co`):** All **17 / 17 migrations applied live** (`31` RLS-forced tables, `7` public-safe views, `4` storage buckets, `3` departments `CHE`/`EE`/`ME`, `disable_signup = true`).
- **Remote Edge Functions Deployed (3 / 8):** `admin-students` (`ACTIVE`), `auth-service` (`ACTIVE`), `ai-assistant` (`ACTIVE` — live Gemini `gemini-flash-lite-latest` verified in English, Malayalam, CORS, and sensitive-input guard).
- **Remaining Local Edge Functions Ready to Deploy When Approved (5 / 8):** `admin-festival`, `admin-results`, `admin-certificates`, `admin-email`, `admin-content`.

## Live Phase 4 End-to-End Verification Summary (`9 / 9 PASS`)
- CORS preflight (`OPTIONS 204`) & unauthenticated guard (`401`): **PASS**
- Genuine Admin Login + `AAL1` block (`403 MFA_REQUIRED`) + real TOTP `AAL2`: **PASS**
- Manual Add Student (leading-zero PRN preserved, dup PRN `409`, invalid email `400`): **PASS**
- Directory Retrieval (`list-students`, `get-student`) & Supabase Auth consistency: **PASS**
- Student PRN Login + Live Brevo OTP Email Delivery (`HTTP 201` + `provider_message_id`): **PASS**
- First-Login OTP Verification + Temp Reuse Block (`400`) + Activation + Post-Activation PRN Login + Authenticated Change Password (`confirmEmailSent: true`): **PASS**
- CSV Bulk Import (`preview-csv-conflicts`, `create-import-job`, `process-import-batch` with mixed valid/invalid/duplicate rows): **PASS**
- Edit & Delete Student Account + Auth Removal (`404`): **PASS**
- Headless Chrome UI Provisioning + `Page.reload()` Persistence (`0` console/JS errors): **PASS**
- All synthetic test records cleaned up; zero secrets stored in frontend or Git.
