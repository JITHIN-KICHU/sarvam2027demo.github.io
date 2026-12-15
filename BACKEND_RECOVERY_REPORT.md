# SARVAM 2027 — Backend Integration Recovery Report

**Date:** 2026-12-15  
**Connected Supabase Project:** `https://dbdcctzjxbsbkjpxvkly.supabase.co`  
**Hosting Target:** Vercel (static `public/`) + Supabase PostgreSQL / Auth / Storage / Realtime / Edge Functions (zero Cloudflare, zero React/Next.js)

---

## 1. Executive Summary — Confirmed Root Causes

Live diagnostic probing against `dbdcctzjxbsbkjpxvkly.supabase.co` and codebase inspection identified **five exact root causes** explaining why Administrator Login succeeded while Student Creation and Admin Dashboard operations failed:

1. **Zero Supabase Edge Functions Deployed (`HTTP 404 NOT_FOUND`) — Primary Cause of Add Student Failure**
   - Live `OPTIONS`/`POST` probes confirmed **all 7 existing Edge Functions return `404 {"code":"NOT_FOUND"}`**: `auth-service`, `admin-students`, `admin-festival`, `admin-results`, `admin-certificates`, `admin-email`, `ai-assistant`.
   - Clicking **Add Student** in `admin/students.html` sends `POST /functions/v1/admin-students` (`action: 'create-student'`), which immediately fails with `404`.
2. **Missing Explicit `service_role` & Post-Migration-08 `authenticated` Table Grants (`HTTP 403 / SQLSTATE 42501`)**
   - Because Automatic API Grants were disabled during Supabase project creation, live server-key reads against `public.administrator_profiles` and `public.departments` returned:
     `403 {"code":"42501","message":"permission denied for table administrator_profiles"}`.
   - Even after deploying Edge Functions, every privileged query using `SUPABASE_SECRET_KEY` would fail until explicit least-privilege grants are applied.
   - **Prepared Fix (Awaiting Approval per Section 4):** Created `supabase/migrations/20261215150100_recovery_explicit_grants.sql` (Migration 17) granting explicit `service_role` permissions and RLS-protected `authenticated` grants on `certificate_jobs`, `certificate_job_items`, and `email_webhook_events` without weakening RLS (`31/31` tables remain `ENABLE + FORCE RLS`) or granting `anon` access to private tables.
3. **Five Disconnected Admin Modules & Two Public Read Adapters**
   - `admin/announcements.html`, `admin/gallery.html`, `admin/notifications.html`, `admin/settings.html`, `admin/system-status.html`, and 2 export buttons on `admin/import-export.html` still carried `data-admin-pending` / `data-admin-form-pending` placeholders, and `fetchGalleryPageData()` / `fetchAnnouncementsPageData()` in `public/js/data-service.js` returned static empty arrays.
   - **Fixed:** Built MFA-gated Edge Function `supabase/functions/admin-content/index.ts`, wired `public/js/pages/admin-content.js` + `admin-modules.js` + all 6 admin HTML pages (`0` pending placeholders remaining across all `16` admin pages), and connected `data-service.js` to `v_public_announcements` and `v_public_gallery`.
4. **Missing `npm run dev` Script in `package.json`**
   - `package.json` had no `dev` script despite Vite being installed.
   - **Fixed:** Added `"dev": "vite public --host 127.0.0.1 --port 8080"` and verified `HTTP 200` on both `/index.html` and `/admin/students.html`.
5. **Pending Server Secrets, Auth & Provider Configuration**
   - `STUDENT_INITIAL_TEMP_PASSWORD` (required by `admin-students` for student creation) is not set yet in `.env.local` or Supabase Function Secrets.
   - Remote Supabase Auth still has `disable_signup: false` (must be disabled).
   - Initial admin `kichusyt@gmail.com` is active in `public.administrator_profiles` (`chief_coordinator`) with `factors: []` — must complete TOTP MFA enrollment at `admin/mfa.html` to obtain `aal2`.
   - Brevo `GET /v3/account` returned `HTTP 401` on current `.env.local` key and `BREVO_SENDER_EMAIL` uses `gmail.com` (requires valid Brevo v3 API key + verified non-personal sender domain).

---

## 2. Module-by-Module Recovery Classification

| Module | Status | Root Cause / Issue | Correction Applied | Actual Test Result / Blocker |
|---|---|---|---|---|
| **Public Website Views** (`index`, `events`, `live-score`, `results`, `schedule`, `gallery`, `announcements`, `about`) | **PASS** | `gallery` & `announcements` returned empty placeholders | Connected `data-service.js` to `v_public_gallery` + `v_public_announcements` | Live `ANON GET` returned `HTTP 200` on all 7 `v_public_*` views + `public_get_homepage_festival_stats`; private tables rejected `anon` (`HTTP 401/42501`) |
| **Local Dev Server (`npm run dev`)** | **PASS** | Missing `dev` script in `package.json` | Added Vite `public` dev script on `127.0.0.1:8080` | Verified `HTTP 200` on `/index.html` and `/admin/students.html` |
| **Admin Login & Profile Registry** | **PASS** | `administrator_profiles` linked (`kichusyt@gmail.com`, `chief_coordinator`) | Verified Auth user + active DB row | Auth login works; user must complete TOTP enrollment on `admin/mfa.html` for `aal2` |
| **Student Management (`admin-students`: Add, Edit, List, CSV Import, Activate/Deactivate/Delete)** | **BLOCKED** | `admin-students` not deployed (`404`), `service_role` missing grants (`403`), `STUDENT_INITIAL_TEMP_PASSWORD` unset | Prepared Migration 17 explicit grants; improved `404` diagnostic message in `supabase-client.js`; verified rollback safety in `admin-students` | Code & Chrome UI **PASS**; live Add Student **BLOCKED** pending Migration 17 approval + deploying `admin-students` + setting `STUDENT_INITIAL_TEMP_PASSWORD` |
| **Student Auth (`auth-service`: PRN Login, OTP, Activation, Recovery)** | **BLOCKED** | `auth-service` returns `404`; `disable_signup: false`; Brevo `401` | Preserved secure Phase 09 implementation; prepared Migration 17 | **BLOCKED** pending Migration 17 + `auth-service` deploy + Brevo v3 key + disabling public signup |
| **Dashboard Statistics** | **BLOCKED** | Depends on deployed `admin-students`, `admin-festival`, `admin-results`, `admin-certificates` | All 4 API calls wired cleanly | **BLOCKED** on Edge Function deployment + Migration 17 |
| **Programmes, Categories, Registrations, Schedule, Attendance** (`admin-festival`) | **BLOCKED** | `admin-festival` returns `404`; `service_role` grants missing | Preserved MFA-gated `admin-festival`; prepared Migration 17 | **BLOCKED** on Migration 17 + `admin-festival` deploy |
| **Results & Live Scores** (`admin-results` + Realtime) | **BLOCKED** | `admin-results` returns `404`; `service_role` grants missing; faculty scoring rules unconfigured | Preserved `admin-results` + `realtime-scores.js`; prepared Migration 17 | **BLOCKED** on Migration 17 + `admin-results` deploy + faculty scoring rule entry |
| **Certificate Automation** (`admin-certificates`) | **BLOCKED** | `admin-certificates` returns `404`; original certificate template missing | Prepared Migration 17 (`certificate_jobs` grants); verified `admin/certificates.html` | **BLOCKED** on Migration 17 + deploy + uploading original certificate template |
| **Gallery, Announcements, Notifications, Settings, System Status, Import/Export** (`admin-content`) | **BLOCKED** | 13 pending UI placeholders (`data-admin-pending` / `data-admin-form-pending`) + no backend handler | Created MFA-gated `supabase/functions/admin-content/index.ts`, `public/js/pages/admin-content.js`, wired all 6 pages (`0` pending placeholders left) | Headless Chrome **9/9 PASS** (`0` JS errors, `0` pending); live writes **BLOCKED** on Migration 17 + `admin-content` deploy |
| **Brevo Email Automation** (`admin-email`) | **BLOCKED** | `admin-email` returns `404`; live `GET /v3/account` returned `HTTP 401`; sender on `gmail.com` | Preserved atomic `SKIP LOCKED` worker & replay-safe webhook; prepared Migration 17 | **BLOCKED** on valid Brevo v3 API key, verified non-personal sender domain, Migration 17, and `admin-email` deploy |
| **Gemini AI Assistant** (`ai-assistant`) | **BLOCKED** | `ai-assistant` returns `404` on remote Supabase | Model verified live (`gemini-flash-lite-latest`, EN/ML/Injection **PASS**) | Live Gemini API **PASS**; browser-to-Edge-Function **BLOCKED** on `ai-assistant` deploy |
| **Audit Logs** | **BLOCKED** | Depends on `admin-students` (`list-audit-logs`) + `service_role` grants | Preserved immutable audit logging | **BLOCKED** on Migration 17 + `admin-students` deploy |

---

## 3. Files Created & Modified During Recovery
- **Created:**
  - `supabase/migrations/20261215150100_recovery_explicit_grants.sql` (Migration 17 — awaiting approval before remote apply)
  - `supabase/functions/admin-content/index.ts`
  - `public/js/pages/admin-content.js`
  - `BACKEND_RECOVERY_REPORT.md`
- **Modified:**
  - `package.json` (`npm run dev` & `npm run preview`)
  - `supabase/config.toml` (registered `[functions.admin-content]`)
  - `public/js/supabase-client.js` (clearer `404` Edge Function undeployed message)
  - `public/js/admin-api.js` (`callAdminContent`)
  - `public/js/pages/admin-modules.js` (hooked Announcements, Gallery, Notifications, Settings, System Status, Certificate/Notification CSV exports)
  - `public/js/data-service.js` (connected `v_public_announcements` and `v_public_gallery`)
  - `public/admin/announcements.html`, `public/admin/gallery.html`, `public/admin/notifications.html`, `public/admin/settings.html`, `public/admin/system-status.html`, `public/admin/import-export.html`
  - `PHASE_PROGRESS.md`

---

## 4. Verification Executed
- **Repository Audit (`verify_phase09_unit_and_security.mjs`):** **PASS** — `47` frontend ES modules syntax & imports verified; `17` SQL migrations; `31/31` tables enforce `ENABLE + FORCE RLS`; `165` tracked files scanned with `0` leaked secrets.
- **Admin Placeholder Scan:** **PASS** — `ADMIN_PENDING_COUNT=0` across all `public/admin/*.html`.
- **Local Dev Server (`npm run dev`):** **PASS** — Vite serves `public/` on `http://127.0.0.1:8080` (`HTTP 200` verified).
- **Headless Chrome Regression (`verify_recovery_browser.mjs`):** **9/9 PASS** across `gallery.html`, `announcements.html`, `admin/students.html`, `admin/announcements.html`, `admin/gallery.html`, `admin/notifications.html`, `admin/settings.html`, `admin/system-status.html`, `admin/import-export.html` (`0` JS exceptions, `0` horizontal overflow, `0` pending placeholders).
- **Live Remote DB Security Verification:** Confirmed `ANON GET` returns `HTTP 200` on all 7 public views and `HTTP 401/42501` on all private tables (`student_profiles`, `administrator_profiles`, `audit_logs`, `email_queue`, `certificates`).

---

## 5. Exact Manual Actions / Approvals Required to Unblock Live Operations

1. **Approve Applying Migration 17 to Remote Supabase** *(restores `service_role` + RLS-guarded `authenticated` grants without weakening RLS)*. Reply **"apply migration 17"** and I can execute it immediately.
2. **Deploy All 8 Edge Functions & Set Secrets** (run locally after `npx supabase login` and `npx supabase link --project-ref dbdcctzjxbsbkjpxvkly`):
   ```powershell
   npx supabase secrets set SUPABASE_SECRET_KEY="<from-.env.local>" STUDENT_INITIAL_TEMP_PASSWORD="<min-12-char-secret>" BREVO_API_KEY="<valid-v3-key>" BREVO_SENDER_EMAIL="<verified-domain-email>" BREVO_SENDER_NAME="SARVAM 2027 — GPC Ezhukone" GEMINI_API_KEY="<from-.env.local>" GEMINI_MODEL="gemini-flash-lite-latest" APP_BASE_URL="http://127.0.0.1:8080"
   npx supabase functions deploy auth-service --no-verify-jwt
   npx supabase functions deploy admin-students --no-verify-jwt
   npx supabase functions deploy admin-festival --no-verify-jwt
   npx supabase functions deploy admin-results --no-verify-jwt
   npx supabase functions deploy admin-certificates --no-verify-jwt
   npx supabase functions deploy admin-email --no-verify-jwt
   npx supabase functions deploy admin-content --no-verify-jwt
   npx supabase functions deploy ai-assistant --no-verify-jwt
   ```
3. **Disable Public Email Signup** in **Supabase Dashboard → Authentication → Providers → Email** (`disable_signup = true`).
4. **Complete Admin TOTP MFA Enrollment** by signing into `http://127.0.0.1:8080/admin/login.html` with `kichusyt@gmail.com` and scanning the TOTP QR on `admin/mfa.html`. *(Note: Local frontend runs with `npm run dev`; Edge Functions run on Supabase remotely—or locally via `npx supabase functions serve` if Docker is installed.)*

*(No remote schema changes, Git pushes, or Vercel deployments were executed without approval.)*
