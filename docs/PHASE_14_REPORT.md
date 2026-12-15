# SARVAM 2027 — Phase 14 Completion Report (Brevo Email Automation & Notifications)

**Phase:** Phase 14 — Brevo Transactional Email Automation & Student In-App Notifications  
**Institution:** Government Polytechnic College, Ezhukone (`CHE`, `EE`, `ME`)  
**Date:** 2026-12-15  
**Phase 14 Status:** **BLOCKED** *(Migration 16, branded HTML/text templates, atomic queue worker, replay-safe webhook processor, faculty email console, and student notification controls are complete and verified offline; live end-to-end Brevo queue dispatch & webhook delivery tracking remain blocked by manual remote Supabase deployment + Brevo sender/webhook secret configuration. Live Brevo account read probe results are recorded in the combined test run.)*

---

## 1. Brevo Configuration & Security
- **Preserved Phase 09 Auth Emails:** `supabase/functions/_shared/brevo.ts` preserved intact (activation OTP, password recovery, password reset confirmation, password change confirmation) with default display name updated to **`SARVAM 2027 — GPC Ezhukone`**.
- **Secret Isolation:** `BREVO_API_KEY`, `BREVO_SENDER_EMAIL`, `BREVO_SENDER_NAME`, `BREVO_WEBHOOK_SECRET`, and `EMAIL_WORKER_CRON_SECRET` are strictly server-side; zero keys appear in frontend JavaScript or committed files.
- **No Secrets in Queue Logs:** `chk_email_queue_no_secrets` and template sanitization strip any password/OTP/token/secret fields.

## 2. Implemented Architecture
- **Migration 16:** `supabase/migrations/20261215140100_phase14_brevo_email_automation.sql`
  - Extended `public.email_queue` to separate provider acceptance (`accepted`) from webhook-confirmed delivery (`delivered`), `retry_scheduled`, and `permanently_failed`.
  - Added `public.email_webhook_events` (`ENABLE + FORCE RLS`) for replay-safe Brevo webhook deduplication.
  - Added `claim_email_queue_batch(p_worker_id, p_batch_size)` (`FOR UPDATE SKIP LOCKED`, recovers interrupted jobs > 5 min stale, enforces priority order `critical_security > high > standard`, respects `emergency_pause_non_essential` without ever pausing security/mandatory emails).
  - Added `apply_brevo_webhook_event(...)` and student ownership UPDATE RLS (`notifications_student_mark_read`) for `Mark as Read` / `Mark All as Read`.
- **Branded Templates:** `supabase/functions/_shared/email-templates.ts` — responsive Burgundy (`#8D2948`) & White HTML + plain-text envelopes for `results_publication`, `certificate_publication`, `registration_confirmation`, `schedule_update`, `programme_cancellation`, and `announcement_notice`. Dynamic variables escaped via `escapeHtml()`; portal links only (never attaches private certificate PDFs).
- **Edge Function:** `supabase/functions/admin-email/index.ts` — MFA (`aal2`) admin console actions (`email-overview` with live `GET /v3/account` quota probe, `save-email-policy`, `save-email-template`, `process-queue-batch`, `retry-failed-emails`, `preview-template`), plus constant-time secret-verified `brevo-webhook` and `cron-process-queue` handlers.
- **Frontend:** Connected `public/admin/email.html`, `public/js/pages/admin-email.js`, `public/js/pages/admin-modules.js`, `public/js/student-data.js`, and `public/js/pages/student-notifications.js`.

## 3. Live Provider Discovery & Remaining Blockers
- **Live Read-Only Brevo Inspection (`GET https://api.brevo.com/v3/account`):**
  - Returned **`HTTP 401`** with the current `.env.local` `BREVO_API_KEY` (verify whether key is expired/revoked or an SMTP key `xsmtpsib-` instead of a Transactional v3 API key `xkeysib-`).
  - Configured `BREVO_SENDER_EMAIL` currently uses **`gmail.com`** — per Section 22, do not use a personal Gmail address as the public production sender; configure a verified production sender domain (SPF/DKIM) in Brevo.
  - Zero test or mass emails were dispatched to students.
- **Remaining Blockers:**
  1. Replace/verify `BREVO_API_KEY` (valid v3 Transactional Email key) and configure a verified non-personal production sender domain in Brevo.
  2. Apply migrations `01`–`16` and deploy `admin-email` on remote Supabase.
  3. Configure `BREVO_WEBHOOK_SECRET` and `EMAIL_WORKER_CRON_SECRET` in Supabase Function secrets and register the Brevo transactional webhook endpoint.
  4. Execute a single-recipient approved test email check after deployment.
