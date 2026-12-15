# SARVAM 2027 — Phase 09.1: Interrupted Authentication Recovery & Verification Report

**Project**: SARVAM 2027 — Official Arts Festival Management System, Government Polytechnic College, Ezhukone  
**Phase**: Phase 09.1 — Interrupted Authentication Recovery and Verification  
**Inspection & Recovery Timestamp**: `2026-12-13` (`Asia/Kolkata`)  
**Finalized Hosting & Stack**: HTML5, Plain CSS3, Vanilla JavaScript (ES Modules), Supabase (PostgreSQL, Auth, Realtime, Storage, Edge Functions), Vercel Static Hosting (`outputDirectory: "public"`), Brevo Transactional Email  
**Final Phase 09 Status**: **`BLOCKED`** *(All Phase 09 frontend, SQL security controls, RLS policies, and Deno Edge Function implementations are complete and locally/browser-verified; live end-to-end OTP, recovery email, and remote database role execution remain blocked strictly by manual Supabase Dashboard, Supabase CLI deployment, and Brevo credential configuration documented in Section 12.)*

---

## 1. Original Implementation Status (At Interruption)

Inspection of the workspace filesystem timestamps, Git commit history (`9808eac`), `.env*` metadata, and live remote Supabase endpoints (`/auth/v1/settings`, `/rest/v1/`, `/storage/v1/bucket`, `/auth/v1/admin/users`, `/functions/v1/*`) established the exact point of interruption:

1. **Phases 01–07.1 (Frontend & AI Assistant)**: Fully implemented and intact across all 41 HTML pages (`8` public, `6` student auth, `9` student portal, `18` desktop-only faculty admin), including the repaired shared *"May I Help You?"* AI assistant interface and Phase 06 motion system.
2. **Phase 08 (Database Architecture Foundation)**: Present locally in the working tree (`vercel.json`, `.vercelignore`, `supabase/config.toml`, 10 SQL migrations `20261210080100`–`20261210081000`, `supabase/tests/verify_phase08_schema_and_rls.sql`, and `public/js/supabase-client.js`), uncommitted after `9808eac`.
3. **Point of Interruption (`2026-12-10T14:26:01Z`)**: Real Supabase project credentials (`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, and server-only `SUPABASE_SECRET_KEY`) had been pasted directly into tracked `.env.example` without creating `.env.local`, and AI model usage credits were exhausted **before any Phase 09 Edge Functions, Phase 09 SQL token/rate-limit migrations, frontend Supabase Auth wiring, or remote Supabase database migrations were executed**.

---

## 2. Completed Functionality Found Before Recovery

- **Frontend Auth UI Shells & Input Validators (Phase 03/05)**:
  - Public student login layout (`public/student/login.html`) with PRN text preservation (leading zeros intact), password visibility toggle, and zero forbidden shortcuts to password-change, OTP, setup, reset, or dashboard screens.
  - Locked direct-URL gate shells on `verify-otp.html`, `activate-account.html`, `reset-password.html`, `change-password.html`, `privacy-security.html`, and `admin/mfa.html`.
  - Browser-safe singleton Supabase client foundation (`public/js/supabase-client.js`) with `isForbiddenPrivilegedKey()` rejecting `sb_secret_*` and `service_role` keys in browser JavaScript.
- **Local Phase 08 SQL Schema Foundation**:
  - 27 domain tables with `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY`, `public.current_activated_student_id()`, `public.is_active_admin()`, `public.is_mfa_verified_admin()`, 4 Storage bucket definitions, and official `CHE`/`EE`/`ME` seed definitions.
- **Live Remote Supabase Project Provisioned**:
  - Remote Supabase project reachable over HTTPS (`HTTP 200` on `/auth/v1/settings`, `/rest/v1/`, `/storage/v1/bucket`, `/auth/v1/admin/users`), with Email Auth provider enabled and all social/anonymous providers disabled.

---

## 3. Incomplete Functionality Found & Requirement Classification

Every Phase 09 requirement was classified using the six mandated status categories both **before recovery** (at interruption) and **after Phase 09.1 recovery**:

| Phase 09 Requirement | Status Found Before Recovery | Status After Phase 09.1 Recovery | Verification Basis |
| --- | --- | --- | --- |
| **4.1** Genuine browser-safe Supabase connection (`config.js` + `supabase-client.js`) | `Partially implemented` | `Completed and tested` | Live HTTPS connection verified in Headless Chrome against remote Supabase Auth (`/auth/v1/token`). |
| **4.2** PRN-based student login & server-side PRN-to-identity resolution | `Not implemented` | `Blocked by manual configuration` | Implemented in `supabase/functions/auth-service/index.ts` (`action: 'login'`) + `public/js/pages/auth-login.js`; awaits CLI deployment of `auth-service` & remote SQL migration execution. |
| **4.3** Disabled public student/admin self-registration | `Blocked by manual configuration` | `Blocked by manual configuration` | Configured locally in `supabase/config.toml` (`enable_signup = false`), but live probe of `/auth/v1/settings` confirmed remote project still has `"disable_signup": false`. |
| **4.4** Invalid credential & inactive student restrictions | `Partially implemented` | `Blocked by manual configuration` | Implemented in `auth-service` + RLS (`account_status = 'active'`); awaits remote migration + Edge Function deployment for live DB test. |
| **4.5** Authenticated student profile retrieval, protected dashboard, session management & logout | `Not implemented` | `Completed and tested` *(route guard & client wiring)* / `Blocked by manual configuration` *(live DB profile row test)* | Unauthenticated redirect guard (`student/dashboard.html` → `student/login.html`), `onAuthStateChange`, and `signOut()` verified in Headless Chrome. |
| **5.1** First-time activation (`PRN + temp password → Email OTP → Personal password → Activation`) | `Not implemented` | `Blocked by manual configuration` | Complete flow implemented across `auth-service`, `auth-login.js`, `auth-otp.js`, and `auth-activate.js`; zero Supabase JWT issued prior to activation; blocked on Edge deployment & Brevo credentials. |
| **5.2** CSPRNG 6-digit OTP hashing, 5-min expiry, 60s resend cooldown, 5-attempt cap, single-use & ownership binding | `Partially implemented` *(table only)* | `Completed and tested` *(crypto & schema)* / `Blocked by manual configuration` *(live E2E)* | `_shared/crypto.ts` verified in Node 24; `challenge_token_hash` & step-up token rotation added in Migration 11. |
| **5.3** Rejection of shared temporary password as personal password | `Not implemented` | `Implemented but not tested` *(live)* | Implemented in `auth-service` (`complete-activation` isolated `signInWithPassword` check returning `TEMP_PASSWORD_REUSE_FORBIDDEN`). |
| **5.4** Invalidation of previous temporary sessions & stateless pre-activation JWTs after activation | `Partially implemented` | `Implemented but not tested` *(live remote DB)* | `revoke_all_user_sessions()` + `student_profiles.min_valid_token_iat` cutoff enforced inside `current_activated_student_id()` in Migration 11 and covered in `verify_phase09_auth_and_rls.sql`. |
| **6.1** Forgot Password, recovery link validation, expired link handling & Reset Password | `Not implemented` *(backend)* | `Completed and tested` *(forged/direct URL blocking)* / `Blocked by manual configuration` *(live email round-trip)* | Direct URL and forged `?token_hash=...` verified blocked & scrubbed in Headless Chrome; backend `amr` recovery claim verification implemented in `auth-service`. |
| **6.2** Guarantee that password recovery cannot bypass mandatory account activation | `Not implemented` | `Implemented but not tested` *(live remote DB)* | Enforced in both `request-password-recovery`, `validate-recovery-session`, and `complete-password-reset` (`activation_status === 'activated'` strictly required). |
| **6.3** Authenticated Change Password exclusively inside `Profile → Privacy & Security` with current-password verification | `Partially implemented` *(UI shell)* | `Completed and tested` *(route exclusivity)* / `Blocked by manual configuration` *(live Edge execution)* | Standalone `student/change-password.html` permanently disabled; `student-privacy-security.js` wired to `auth-service` (`action: 'change-password'`). |
| **6.4** Password reset & password change confirmation emails | `Not implemented` | `Blocked by manual configuration` | Implemented via `_shared/brevo.ts` (`password_reset_confirmation`, `password_change_confirmation`); blocked on `BREVO_API_KEY` & verified sender configuration. |
| **7.1** Authorized administrator login, `administrator_profiles` check & student exclusion | `Not implemented` *(backend)* | `Completed and tested` *(live invalid-credential rejection & route guard)* / `Blocked by manual configuration` *(live admin row test)* | Live Supabase Auth credential check on `admin/login.html` and unauthenticated `/admin/dashboard.html` redirect verified in Headless Chrome. |
| **7.2** Administrator TOTP MFA enrollment, 6-digit verification & AAL2 enforcement | `Partially implemented` *(RLS policies)* | `Completed and tested` *(direct URL lock & no fake QR)* / `Blocked by manual configuration` *(live admin enrollment)* | Real `mfa.listFactors`, `mfa.enroll`, `mfa.challengeAndVerify`, `getAuthenticatorAssuranceLevel() === 'aal2'`, and `record_admin_mfa_verification()` implemented in `admin-mfa.js`, `admin-shell.js`, and Migration 11. |
| **8.1** Brevo SMTP / API configuration, quota check & delivery verification | `Blocked by manual configuration` | `Blocked by manual configuration` | `BREVO_API_KEY` and `BREVO_SENDER_EMAIL` are placeholders locally; honest `503 EMAIL_DELIVERY_UNAVAILABLE` enforced so the system never falsely claims emails were sent. |
| **9.1** Database migrations (`01`–`11`) applied to remote Supabase PostgreSQL | `Blocked by manual configuration` | `Blocked by manual configuration` | All 11 migrations (`28` RLS-forced tables) verified locally; remote PostgREST currently exposes `0` tables (`PGRST205`). |
| **10.1** Authentication Edge Function (`auth-service`) deployment | `Not implemented` | `Blocked by manual configuration` | Implemented under `supabase/functions/auth-service/` & `_shared/`; `supabase` CLI is not installed on this workstation to deploy remotely. |
| **11.1** Six-actor RLS & token-cutoff security verification | `Partially implemented` | `Implemented but not tested` *(on remote DB)* | Complete transactional SQL test suite written in `supabase/tests/verify_phase09_auth_and_rls.sql`; ready to run in Supabase SQL Editor immediately after Migrations `01`–`11`. |
| **12.1** Phases 01–07.1 frontend, mobile nav, motion & AI assistant regression verification | `Completed and tested` | `Completed and tested` | Verified in Headless Chrome (`1440x900`, `390x844`, `320x720`) with `0` console exceptions and `0` horizontal overflow. |
| **13.1** Credential protection across `.env*`, Git history, and `public/` Vercel output | `Implemented incorrectly` *(secret in `.env.example`)* | `Completed and tested` | Remediated: working secrets moved to gitignored `.env.local`, `.env.example` sanitized to 100% placeholders, `128` tracked/deployable files scanned with `0` leaked secrets. |

---

## 4. Defects Discovered

1. **Unapplied Remote Phase 08 Schema (`PGRST205` on all tables/views)**: Live PostgREST OpenAPI inspection (`GET /rest/v1/`) returned `0` tables, `0` views, `0` Storage buckets, and `0` Auth users on the remote Supabase project.
2. **Missing Phase 09 Backend & Frontend Auth Integration**: Zero `supabase/functions/` directory existed, `public/js/config.js` had blank public Supabase URL/key strings, and all student/admin auth controllers (`auth-login.js`, `auth-otp.js`, `auth-activate.js`, `auth-forgot.js`, `auth-reset.js`, `student-privacy-security.js`, `admin-login.js`, `admin-mfa.js`, `student-shell.js`, `admin-shell.js`) were still in Phase 03–05 static standby mode with `setTimeout` placeholder notices.
3. **Asynchronous Startup Event-Listener Race (Caught & Fixed During Browser E2E Testing)**: In the initial Phase 09 wiring of `auth-login.js` and `admin-login.js`, `await`ing the background Supabase CDN session check before attaching `form.addEventListener('submit', ...)` left a ~1-second startup window during which rapid submission could miss custom validation. Both controllers were refactored so all `input` and `submit` listeners attach synchronously before background session checks run.

---

## 5. Security Issues Discovered

1. **CRITICAL — Server-Only `SUPABASE_SECRET_KEY` Placed in Tracked `.env.example`**:
   - Non-printing regex inspection found a live `sb_secret_*` privileged key on Line 30 of `.env.example` (alongside real `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` on Lines 17–18), while `.env.local` did not exist.
   - **Git Impact Check**: Verified via programmatic commit-patch scan across Git history (`1` commit: `9808eac`) that **no secret was ever committed to Git or pushed to any remote**.
   - **Rotation Recommendation**: Although uncommitted and now moved to gitignored `.env.local`, rotating `SUPABASE_SECRET_KEY` in **Supabase Dashboard → Project Settings → API Keys** (and updating `.env.local` + Edge Function Secrets) is recommended as standard credential hygiene.
2. **HIGH — Public Self-Registration Enabled on Remote Supabase Project (`disable_signup: false`)**:
   - Live query to `GET /auth/v1/settings` returned `"disable_signup": false`. Until disabled in the Supabase Dashboard (**Authentication → Sign In / Providers → Allow new users to sign up → OFF**), direct calls to GoTrue `/auth/v1/signup` with the public publishable key could create unlinked `auth.users` rows (though PostgreSQL RLS still denies them all `student_profiles` and `administrator_profiles` access).
3. **HIGH — Stateless Pre-Activation JWT Access-Token Survival Window**:
   - In Phase 08's `current_activated_student_id()`, RLS checked `account_status = 'active' AND activation_status = 'activated'` without checking token issuance time (`iat`). If an attacker knowing a student's PRN and shared temporary password minted a 1-hour JWT before the student activated their account, that pre-activation JWT could have gained RLS access during its remaining TTL once the student completed activation.
   - **Fixed in Two Layers**:
     1. `auth-service` (`action: 'login'`) **never returns a Supabase JWT `access_token` for unactivated accounts** (immediately revoking the transient password-check session and issuing only a SHA-256-hashed bound `activationToken`).
     2. Migration 11 adds `student_profiles.min_valid_token_iat` enforced inside `public.current_activated_student_id()` and `public.revoke_all_user_sessions()`, immediately invalidating all pre-activation and pre-reset JWTs at the PostgreSQL RLS layer.
4. **MEDIUM — Potential Activation Challenge Enumeration Without Bound Caller Token**:
   - Relying on `activation_tx_id` (UUID) alone without a separate high-entropy secret token would leave challenge state tied to a single identifier. Migration 11 adds `account_activation.challenge_token_hash` (256-bit CSPRNG `activationToken` rotated single-use into `passwordSetupToken` upon OTP verification) verified via constant-time `timingSafeEqualHex`.

---

## 6. Corrections Implemented

1. **Credential Isolation & Browser-Safe Public Config**:
   - Preserved local working credentials in gitignored `.env.local` (verified via `git check-ignore -v .env.local`), restored `.env.example` to 100% safe placeholders, and configured **only** browser-safe `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` (`sb_publishable_*`) in `public/js/config.js`.
2. **Additive Phase 09 SQL Security Migration (`20261213090100_phase09_auth_security_controls.sql`)**:
   - Added `min_valid_token_iat` and `password_updated_at` to `public.student_profiles`.
   - Added `challenge_token_hash` and `setup_expires_at` to `public.account_activation`.
   - Created RLS-forced backend-only table `public.auth_rate_limits` and atomic `service_role` RPC `public.consume_auth_rate_limit(...)`.
   - Upgraded `public.current_activated_student_id()` to enforce `min_valid_token_iat`.
   - Created `public.revoke_all_user_sessions(uuid)` (`service_role`) and `public.record_admin_mfa_verification()` (`authenticated`, `aal2` MFA-verified admins only).
3. **Unified Authentication Edge Function (`supabase/functions/auth-service/`)**:
   - Implemented all 10 authentication & security actions (`login`, `activation-status`, `resend-otp`, `verify-otp`, `complete-activation`, `request-password-recovery`, `validate-recovery-session`, `complete-password-reset`, `change-password`, `admin-password-recovery`) with unbiased CSPRNG 6-digit OTPs, SHA-256 hashing, constant-time comparisons, persistent DB rate limiting, temporary-password reuse rejection (`TEMP_PASSWORD_REUSE_FORBIDDEN`), activation-bypass prevention (`ACTIVATION_BYPASS_BLOCKED`), strict `APP_BASE_URL` CORS allowlisting, and honest Brevo telemetry logging without secret leakage.
4. **Complete Student & Faculty Administrator Frontend Auth Wiring**:
   - Connected PRN login, server-verified OTP countdown/resend, personal password activation, privacy-preserving Forgot Password, single-use `?token_hash` Reset Password (with URL parameter scrubbing), protected Student Portal route guards, live student profile & notification badge hydration, genuine logout, exclusive authenticated Change Password inside `student/privacy-security.html`, Faculty Admin login with student/inactive exclusion, real Supabase TOTP MFA QR enrollment & 6-digit `aal2` verification (`admin/mfa.html`), and `aal2` guard enforcement across all 16 admin pages (`admin-shell.js`).

---

## 7. Files Created

- `.env.local` *(gitignored local environment file; never committed or deployed)*
- `supabase/migrations/20261213090100_phase09_auth_security_controls.sql`
- `supabase/tests/verify_phase09_auth_and_rls.sql`
- `supabase/functions/_shared/cors.ts`
- `supabase/functions/_shared/crypto.ts`
- `supabase/functions/_shared/brevo.ts`
- `supabase/functions/auth-service/index.ts`
- `docs/PHASE_09_RECOVERY_REPORT.md`

---

## 8. Files Modified

- `.env.example` *(sanitized to 100% safe placeholders)*
- `supabase/config.toml` *(added `[functions.auth-service]` with `verify_jwt = false` for opaque `sb_publishable_*` pre-login calls)*
- `supabase/README.md` *(updated directory index for Migration 11, Phase 09 RLS tests, and `auth-service` Edge Function)*
- `public/js/config.js` *(configured browser-safe `SUPABASE_PUBLIC_CONFIG` public URL and `sb_publishable_*` key only)*
- `public/js/supabase-client.js` *(added `invokeEdgeFunction`, `getCurrentSession`, `signOutCurrentSession`, and `PGRST205` error normalization)*
- `public/js/auth-utils.js` *(added Phase 09 alert states, secret-free `sessionStorage` activation stage helpers, and shared `bindSixDigitInputGrid`)*
- `public/js/student-data.js` *(connected RLS-protected `student_profiles` + `departments` + `notifications` queries)*
- `public/js/student-shell.js` *(enforced authenticated activated student route protection, `onAuthStateChange`, and genuine Supabase logout)*
- `public/js/admin-shell.js` *(enforced active `administrator_profiles` + `aal2` TOTP MFA guard, live admin sidebar profile, and genuine logout)*
- `public/js/pages/auth-login.js`
- `public/js/pages/auth-otp.js`
- `public/js/pages/auth-activate.js`
- `public/js/pages/auth-forgot.js`
- `public/js/pages/auth-reset.js`
- `public/js/pages/auth-change-password.js`
- `public/js/pages/student-privacy-security.js`
- `public/js/pages/admin-login.js`
- `public/js/pages/admin-mfa.js`

---

## 9. Migration Status

| # | Migration Filename | Local Status | Remote Database Status |
| --- | --- | --- | --- |
| 01 | `20261210080100_extensions_and_helpers.sql` | Present & audited | **Unapplied** |
| 02 | `20261210080200_identity_and_administration.sql` | Present & audited | **Unapplied** |
| 03 | `20261210080300_festival_and_participation.sql` | Present & audited | **Unapplied** |
| 04 | `20261210080400_results_and_scoring.sql` | Present & audited | **Unapplied** |
| 05 | `20261210080500_certificates_and_content.sql` | Present & audited | **Unapplied** |
| 06 | `20261210080600_communication_and_imports.sql` | Present & audited | **Unapplied** |
| 07 | `20261210080700_indexes_and_triggers.sql` | Present & audited | **Unapplied** |
| 08 | `20261210080800_security_functions_views_and_rls.sql` | Present & audited | **Unapplied** |
| 09 | `20261210080900_storage_architecture.sql` | Present & audited | **Unapplied** |
| 10 | `20261210081000_official_seed_data.sql` | Present & audited | **Unapplied** |
| 11 | `20261213090100_phase09_auth_security_controls.sql` | Created in Phase 09.1 & audited | **Unapplied** |

*Note: `supabase`, `psql`, and `docker` CLIs are not installed on this workstation, and no direct PostgreSQL password/URI or Supabase Management PAT was present in the environment, so remote DDL execution could not be performed automatically.*

---

## 10. Edge Function Deployment Status

| Edge Function | Source Path | Local Status | Remote Status (`/functions/v1/*`) |
| --- | --- | --- | --- |
| `auth-service` | `supabase/functions/auth-service/index.ts` (+ `_shared/{cors,crypto,brevo}.ts`) | Implemented & verified in Node 24 | **Not Deployed (`HTTP 404`)** — requires Supabase CLI deployment & secrets |

*No duplicate Vercel Serverless Functions (`api/`) were created, preserving Supabase Edge Functions as the single privileged backend execution layer.*

---

## 11. Actual Test Results

### A. Executed & Passed Automated Verifications
1. **Frontend ES Module, Import & Client Security Audit (`42` modules)**: **PASSED**
   - `isSupabaseConfigured() === true`; `isForbiddenPrivilegedKey()` rejected `sb_secret_*` and `service_role` JWTs; all 42 `public/js/` modules and relative imports resolved cleanly.
2. **SQL Schema & RLS Policy Structural Audit (`11` migrations, `28` tables)**: **PASSED**
   - Verified `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY` on all 28 `public` tables, `min_valid_token_iat` cutoff in `current_activated_student_id()`, `consume_auth_rate_limit()`, `revoke_all_user_sessions()`, and `record_admin_mfa_verification()`.
3. **Edge Function Cryptographic, CORS & Brevo Honesty Tests (Node v24 TypeScript Execution)**: **PASSED**
   - Verified 50 CSPRNG 6-digit OTP samples (`/^\d{6}$/`), 256-bit opaque token entropy, SHA-256 + `timingSafeEqualHex`, email masking (`ji***t@gpcezhukone.ac.in`), CORS rejection of untrusted origins (`https://evil-attacker.example.org`), and honest `BREVO_NOT_CONFIGURED` reporting when Brevo keys are placeholders.
4. **Credential Protection & Vercel Output Scan (`128` tracked/deployable files + Git history)**: **PASSED**
   - `0` privileged secret keys (`sb_secret_*`, `service_role`), `0` Brevo/SMTP/Gemini keys, `0` database passwords, and `0` student CSV records in `public/`, `.env.example`, or Git commits.
5. **Headless Chrome E2E & Live Supabase Auth Regression Suite (`1440x900`, `390x844`, `320x720`)**: **PASSED**
   - Public homepage desktop & mobile: `0` JS errors, `0` horizontal overflow, Kathakali & blended college hero artwork intact, mobile bottom nav visible, *"May I Help You?"* AI launcher & chat panel functional.
   - `student/login.html`: `0` forbidden links/shortcuts, `0` AI assistant, leading-zero PRN (`00240105`) preserved, empty-field validation active, honest error alert displayed when `auth-service` is undeployed (`0` fake logins).
   - Direct URL access blocked (`fieldset.disabled === true`) on all 5 protected stages: `student/verify-otp.html`, `student/activate-account.html`, `student/reset-password.html?token_hash=forged_token&type=recovery` (forged query parameters scrubbed from URL), `student/change-password.html`, and `admin/mfa.html` (`0` fake QR images).
   - Unauthenticated route guards verified: `/student/dashboard.html` → `/student/login.html?reason=auth_required&redirect=dashboard.html`; `/student/privacy-security.html` → `/student/login.html?reason=auth_required&redirect=privacy-security.html`; `/admin/dashboard.html` → `/admin/login.html?error=auth_required`.
   - Live Supabase Auth round-trip on `admin/login.html`: invalid faculty credentials rejected by live remote GoTrue `/auth/v1/token` with `Invalid Login Credentials`; narrow-screen desktop recommendation verified at `390x844`.
   - Student Portal layout regression at `1440x900` and `320x720`: `0` overflow on `student/scores.html`, AI assistant active on `student/dashboard.html` and excluded on `student/privacy-security.html`.

### B. Explicitly Unverified Operations (Blocked by Manual Configuration)
- **Live Remote SQL Execution of `verify_phase08_schema_and_rls.sql` & `verify_phase09_auth_and_rls.sql`**: *Unverified on remote DB* until Migrations `01`–`11` are run in the Supabase SQL Editor.
- **Live Brevo Email Delivery (Activation OTP, Password Recovery, Reset Confirmation, Change Confirmation)**: *Unverified* — `BREVO_API_KEY` and verified `BREVO_SENDER_EMAIL` are not configured yet; zero test emails were claimed or sent.
- **Live End-to-End Provisioned Test Student Activation & Provisioned Admin TOTP Enrollment**: *Unverified* — requires applying Migrations `01`–`11`, deploying `auth-service`, configuring Brevo secrets, and creating one isolated test student + one authorized faculty admin record.

---

## 12. Manual Configuration Requirements (Exact Steps to Unblock `PASS`)

1. **(Recommended Security Hygiene) Rotate `SUPABASE_SECRET_KEY`**:
   - In **Supabase Dashboard → Project Settings → API Keys**, rotate the `sb_secret_*` key that was previously placed in `.env.example`, and update `.env.local` privately.
2. **Disable Public Self-Registration & Enforce Auth Settings in Supabase Dashboard**:
   - Go to **Authentication → Sign In / Providers** (or **User Signups**):
     - Turn **Allow new users to sign up** **OFF** (so `/auth/v1/settings` reports `"disable_signup": true`).
     - Set **Minimum password length** to **`12`**.
   - Go to **Authentication → Multi-Factor Auth**: confirm **TOTP (App Authenticator)** is **Enabled**.
   - Go to **Authentication → URL Configuration**: set **Site URL** to your canonical `APP_BASE_URL` (or `http://localhost:8080` for local testing) and add `http://localhost:8080/student/reset-password.html` and `https://<your-domain>.vercel.app/student/reset-password.html` under **Redirect URLs**.
3. **Apply SQL Migrations `01` Through `11` in Exact Order**:
   - In **Supabase Dashboard → SQL Editor**, execute each file in `supabase/migrations/` in numerical order (`20261210080100_...` through `20261213090100_phase09_auth_security_controls.sql`).
   - Run `supabase/tests/verify_phase08_schema_and_rls.sql` and `supabase/tests/verify_phase09_auth_and_rls.sql` in the SQL Editor (on your development/staging project) and confirm `PHASE 09 VERIFICATION PASSED` (`BEGIN ... ROLLBACK` leaves zero test data).
4. **Configure Brevo Verified Sender & Custom SMTP**:
   - Verify your institutional sender domain/address (`DKIM`/`SPF`) in Brevo.
   - Configure **Supabase Dashboard → Authentication → SMTP Settings → Enable Custom SMTP** (`smtp-relay.brevo.com`, port `587`) so GoTrue's built-in 2-emails/hour limit is lifted.
   - Check remaining Brevo daily quota (Free tier: 300 emails/day) before sending any test emails, and test **only** with approved test email addresses (never the official 600-student list).
5. **Install Supabase CLI, Set Edge Function Secrets & Deploy `auth-service`**:
   ```powershell
   npx supabase login
   npx supabase link --project-ref <your-project-ref>
   npx supabase secrets set SUPABASE_SECRET_KEY=<your-sb-secret-key> SUPABASE_PUBLISHABLE_KEY=<your-sb-publishable-key> BREVO_API_KEY=<your-brevo-api-key> BREVO_SENDER_EMAIL=<verified-sender-email> BREVO_SENDER_NAME="SARVAM 2027 Arts Festival" APP_BASE_URL=<your-app-base-url>
   npx supabase functions deploy auth-service --no-verify-jwt
   ```
6. **Provision First Authorized Faculty Administrator (No Default Credentials)**:
   - Create the faculty administrator user in **Supabase Dashboard → Authentication → Users → Add User** (with a strong personal password), then insert their trusted role row in SQL Editor:
     ```sql
     INSERT INTO public.administrator_profiles (auth_user_id, full_name, email, admin_role, account_status, mfa_required)
     VALUES ('<auth-user-uuid>', '<Faculty Full Name>', '<faculty-email>', 'chief_coordinator', 'active', true);
     ```
   - Sign in at `/admin/login.html` and complete TOTP authenticator enrollment at `/admin/mfa.html`.

---

## 13. Remaining Blockers

1. Remote Supabase database currently has `0` applied migrations (`20261210080100`–`20261213090100` pending execution in SQL Editor or via linked `supabase db push`).
2. Remote Supabase Auth still has `"disable_signup": false` in Dashboard settings.
3. Edge Function `auth-service` is awaiting deployment (`npx supabase functions deploy auth-service --no-verify-jwt`) and Edge Function secret configuration.
4. Brevo API & verified sender credentials (`BREVO_API_KEY`, `BREVO_SENDER_EMAIL`) are not configured yet, blocking live OTP and password recovery/confirmation email delivery verification.

**Final Phase 09 Status**: **`BLOCKED`**
