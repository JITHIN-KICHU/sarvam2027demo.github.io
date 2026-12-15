# SARVAM 2027 — Phase 10 Report: Bulk Student Provisioning & Student Management

**Final status: `BLOCKED`** — all Phase 10 code is implemented and verified offline (CSV rules, security structure, browser regression). Live provisioning, MFA-gated management, and RLS/SQL tests could not be run because the remote Supabase project still has none of the migrations or Edge Functions applied (manual steps in §9).

## 1. Phase 09 prerequisite verification (actual, 2026-12-13)
| Check | Result |
| --- | --- |
| Supabase reachable | Yes (Auth endpoint answers) |
| Remote migrations applied | **No** — PostgREST exposes 0 tables/views |
| `auth-service` / `admin-students` deployed | **No** (`/functions/v1/auth-service` → 404) |
| Public signup disabled | **No** — `disable_signup: false` |
| Admin accounts / TOTP enrolled | None (0 auth users, 0 tables) |
| Brevo configured | No (placeholder) |
| `STUDENT_INITIAL_TEMP_PASSWORD` set | No |
| Local Phase 09 controls (token cutoff, AAL2, OTP activation) | Implemented, offline-verified (see `PHASE_09_RECOVERY_REPORT.md`) |

Consequence: per the Phase 10 rule "do not bypass Phase 09 security", the Edge Function **refuses to provision** (HTTP 503/412) unless (a) the secret exists (≥12 chars, non-placeholder), (b) `min_valid_token_iat` schema is present, (c) public signup is disabled. No Auth accounts were created and the official CSV was not imported.

## 2. Functionality implemented
- **Edge Function `admin-students`** (21 actions): `dashboard-stats`, `list-students` (server pagination/search/filters), `get-student`, `preview-csv-conflicts`, `create-import-job`, `process-import-batch`, `get-import-job`, `list-import-jobs`, `retry-import-job`, `cancel-import-job`, `add-student`, `edit-student`, `deactivate-student`, `reactivate-student`, `initiate-student-recovery`, `inspect-delete`, `delete-student`, `bulk-action`, `export-students`, `list-audit-logs`.
- **Authorization on every action** (before any branch): valid JWT → active `administrator_profiles` row → `aal2` claim. Students, anonymous, `aal1` admins and inactive admins get 401/403.
- **Server-side CSV re-validation** (`_shared/csv.ts`): BOM, quotes, reordered columns, CR/LF/CRLF, blank rows, leading-zero PRNs (text), CHE/EE/ME only, S1–S6, duplicate PRN/email, 5 MB and 1000-row limits.
- **Frontend** (existing UI kept): live table with server pagination, search, 4 filters, selection; Add/Edit/View; Deactivate/Reactivate; Initiate Recovery; Delete (inspects dependencies, requires typing the PRN); bulk operations; export (all/filtered/selected); CSV preview with server conflict check, rejected-row acknowledgement, validation-error report download, Confirm Import, real-counter progress bar, import history with Resume / Retry Failed / Failed-record report; dashboard KPIs and audit-log page now read real data; mock "pending" handlers removed.

## 3. Files
**Created:** `supabase/migrations/20261213100100_phase10_student_management_and_imports.sql`, `supabase/functions/admin-students/index.ts`, `supabase/functions/_shared/csv.ts`, `supabase/tests/verify_phase10_student_management.sql`, `public/js/admin-api.js`, `docs/PHASE_10_REPORT.md`.
**Modified:** `public/js/pages/admin-students.js` (rewritten), `public/admin/students.html`, `public/js/pages/admin-dashboard.js`, `public/js/pages/admin-modules.js`, `public/admin/audit-logs.html`, `public/admin/import-export.html`, `supabase/config.toml`, `.env.example` (placeholder only), `supabase/tests/verify_phase09_auth_and_rls.sql` (fixed a non-existent column in test data).

## 4. Architecture decisions
- **Batching:** browser loops `process-import-batch` (20 rows, max 25); each call is one bounded server invocation, concurrency 3, no unbounded `Promise.all`, nothing relies on background work. Closing the tab is safe — Resume continues from persisted state.
- **No double-processing:** `claim_import_job_batch()` takes a 60 s job lease and claims rows with `FOR UPDATE SKIP LOCKED`; rows stuck in `processing` >90 s are recovered.
- **Progress** comes only from `refresh_import_job_counters()` (counts of `import_job_items`) — no timers.
- **Auth/DB consistency:** checkpoint `auth_created` is persisted *before* the profile insert; retry reuses that Auth user (never creates a second). Orphan Auth users are deleted only if `app_metadata` ownership marker matches the item and no profile links to them. Existing profile for the PRN is never attached to a different Auth user.
- **Initial credential:** read only from server secret `STUDENT_INITIAL_TEMP_PASSWORD`; never in browser JS, tables, audit logs, reports, or exports. Accounts are created `pending_activation`/`unverified`, `email_confirm:false`; **zero emails are sent at import**. Phase 09 activation (PRN → email OTP → personal password, temp-password reuse rejected, old sessions invalidated by `min_valid_token_iat`) is unchanged. *Residual risk (documented, unchanged from the approved workflow):* a shared temporary password remains a weaker design than per-student invitations; the OTP-to-registered-email step prevents access to private data. Recommended future change: per-student random passwords.
- **Staged PII:** `staged_full_name/staged_email` exist only until a row is provisioned/cancelled/skipped, and are scrubbed on completion and by the batch claimer after 24 h. Raw CSV is not stored.
- **Edit:** PRN immutable (400 `PRN_IMMUTABLE`). Email change needs a ≥10-char reason, updates Auth, invalidates OTP challenges, revokes sessions, resets to unverified/pending activation.
- **Deactivate:** revokes sessions, Auth ban (reversible), profile `inactive` (RLS then returns no private rows even for old tokens). **Reactivate:** lifts ban; restores `active` only if previously activated + email verified, otherwise `pending_activation`.
- **Delete:** always removes the Auth identity, OTP challenges and notifications. No history → full delete. Published results / certificates / attendance → profile **anonymized and retained** (name snapshots in results/certificates keep standings intact), and the outcome is reported per student.
- **Recovery:** only for activated, active students; rate-limited; never bypasses activation; admins never see passwords/OTPs.
- **Participants:** `uniqueApprovedParticipants` counts only students with approved registrations — imported students are not participants.
- **Audit:** import start/complete/retry/cancel, create, edit, email correction, (de)activation, recovery, delete, bulk ops, export — secret keys stripped before write.

## 5. Tests actually run
**Offline script `scratch/verify_phase10_offline.mjs` — 25/25 passed:** valid CSV; BOM + reordered columns + blank rows; quoted commas/escaped quotes; CR-only endings; duplicate PRN/email; missing fields, Civil dept, bad semester/email; wrong column count; unclosed quote; missing heading; empty file; 600 synthetic rows (all valid, leading zeros intact, dept totals = 600, 5 ms); 1001-row and >5 MB limits; client/server parser parity; formula-injection-safe export; blank template has no rows; gate-before-actions, aal1/inactive rejection, no emails at import, no hardcoded/logged temp password, bounded concurrency, SKIP LOCKED + ownership-safe orphan cleanup; no secret in `public/`.
**Static audit:** 43 frontend modules, all imports resolve; 12 migrations, 28 tables with ENABLE+FORCE RLS; 134 files scanned, 0 credentials.
**Headless Chrome regression** (homepage desktop/mobile, AI assistant, student login, 5 protected auth stages, unauthenticated redirects including `/admin/students.html`, `/admin/audit-logs.html`, `/admin/import-export.html`, student portal, 320 px overflow): see result line in the final message of this phase.

## 6. NOT verified (blocked — no remote schema/functions/admin/MFA/secret)
Live account provisioning, interrupted-provisioning recovery, retry behaviour, partial-failure handling, duplicate-account prevention against real data, MFA/AAL1 rejection on the live function, RLS for unactivated/deactivated/cross-student users, deletion with real history, bulk operations, export, audit rows, dashboard counters, and the SQL suites `verify_phase09_auth_and_rls.sql` / `verify_phase10_student_management.sql`. These are written and ready but have **not** been executed; none are claimed as passed.

## 7. Known limitations
- Function source is TypeScript for Deno; it was structurally checked and its shared modules executed in Node, but not run on a Deno runtime or deployed.
- Import is driven by the open admin browser tab (resume is supported if it closes).
- Student export is capped at 1000 rows per request.
- Mid-import "Cancel" is available via the API (`cancel-import-job`) but has no dedicated button yet.

## 8. Deployment status
Nothing deployed, pushed, or applied remotely. `.env.local` (git-ignored) holds the project keys.

## 9. Manual steps to unblock (in order)
1. Supabase Dashboard → disable "Allow new users to sign up"; confirm TOTP MFA enabled; (recommended) rotate the secret key that was once in `.env.example`.
2. SQL Editor: run migrations `20261210080100` … `20261213100100` in order (12 files); then run both Phase 09 and Phase 10 test scripts on a **development** project and confirm the success notices.
3. Create the first faculty admin in Auth → Users, insert its `administrator_profiles` row (see Phase 09 report §12), sign in and enrol TOTP.
4. CLI: `npx supabase secrets set STUDENT_INITIAL_TEMP_PASSWORD=<strong 12+ char value> SUPABASE_SECRET_KEY=... SUPABASE_PUBLISHABLE_KEY=... APP_BASE_URL=... BREVO_API_KEY=... BREVO_SENDER_EMAIL=...` then `npx supabase functions deploy auth-service --no-verify-jwt` and `npx supabase functions deploy admin-students --no-verify-jwt`.
5. Test with 3–5 synthetic students using throw-away addresses (and a small synthetic CSV): import, interrupt and resume, retry, deactivate/reactivate, delete, export, check audit log.
6. **Production import (only after owner approval):** confirm steps 1–5 passed; sign in as MFA-verified admin; Students → Download template → fill with the official list (`prn,full_name,department,semester,email`); upload, review the server preview, acknowledge any rejected rows, Confirm Import; keep the tab open until status is *completed* (or Resume later); download the failed-record report and fix/retry. Do not commit the CSV. Students then activate themselves through PRN + email OTP (Brevo daily quota must cover OTP traffic; Free plan = 300/day, so stagger activation).

## 10. Phase boundary
Stopped after Phase 10. No programme, registration, attendance, scoring, certificate, or Gemini work was started. Awaiting approval for Phase 11.
