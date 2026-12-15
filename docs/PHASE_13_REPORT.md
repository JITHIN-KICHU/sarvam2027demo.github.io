# SARVAM 2027 — Phase 13 Completion Report (Certificate Automation)

**Phase:** Phase 13 — Automatic PDF Certificate Generation & Private Student Wallet  
**Institution:** Government Polytechnic College, Ezhukone (`CHE`, `EE`, `ME`)  
**Date:** 2026-12-15  
**Phase 13 Status:** **BLOCKED** *(PDF generation engine, database migration, MFA-gated Edge Function, admin console, and student certificate wallet are implemented and verified offline; live production certificate issuance is blocked by (1) missing original project-owner certificate template file in repository/storage, and (2) unapplied remote Supabase migrations `01`–`15` + Edge Function deployment.)*

---

## 1. Template Availability & Asset Honesty
- **Inspected Assets:** No original official certificate template PDF/PNG/JPEG exists in `public/` or project asset directories.
- **Compliance:** Zero unauthorized or fake certificate artwork was created, and zero fake production certificates were issued. The engine accepts the original PDF/PNG/JPEG template via private `certificate-templates` Storage upload and overlays ONLY `student_name` and `programme_name` while preserving exact original dimensions, aspect ratio, colors, logos, and signatures.

## 2. Implemented Functionality
- **Database Migration 15:** `supabase/migrations/20261215130100_phase13_certificate_automation.sql`
  - Extended `public.certificate_templates` with full dynamic X/Y positioning, bounding widths, font family/sizes, hex color, MIME type (`application/pdf | image/png | image/jpeg`), and eligibility flags (`require_attendance_for_participation`, `require_published_result_for_achievement`).
  - Added partial unique index `uq_certificates_active_student_prog_type` preventing duplicate active certificates for `(student_id, programme_id, certificate_type)`.
  - Added `public.certificate_jobs` and `public.certificate_job_items` (both with `ENABLE + FORCE RLS`) for bounded bulk generation and interrupted-job recovery.
  - Added `SECURITY DEFINER` RPCs (`SET search_path = pg_catalog, public`, `PUBLIC` revoked): `admin_publish_certificates` (creates idempotent student notifications + Phase 14 `email_queue` portal-link jobs) and `admin_revoke_or_unpublish_certificate` (mandatory 10+ char reason, audit-logged).
- **PDF Engine & Edge Function:**
  - `supabase/functions/_shared/certificate-pdf.ts`: Lightweight `pdf-lib` generator supporting PDF background reuse and high-res PNG/JPEG aspect-ratio preservation, embedded fonts, Unicode sanitization, and automatic long-name shrink-to-fit + balanced 2-line wrapping.
  - `supabase/functions/admin-certificates/index.ts`: Independent `aal2` MFA + active admin enforcement for all admin actions (`certificates-overview`, `upload-template`, `save-template-config`, `preview-template-sample`, `list-eligible-students`, `generate-individual`, `start-bulk-job`, `process-bulk-batch` capped at 10/batch, `preview-certificate`, `review-certificate`, `publish-certificates`, `unpublish-or-revoke-certificate`, `export-certificate-register`), plus ownership-verified `student-get-signed-download` issuing **120-second signed Storage URLs** (never public URLs; previously downloaded local PDFs cannot be remotely erased after revocation, documented in UI).
- **Frontend Modules:**
  - Connected `public/admin/certificates.html`, `public/js/pages/admin-certificates.js`, `public/js/pages/admin-modules.js`, `public/js/pages/admin-dashboard.js`, `public/js/student-data.js`, and `public/js/pages/student-certificates.js`.

## 3. Verification & Remaining Blockers
- **SQL Test Script:** `supabase/tests/verify_phase13_certificates.sql` (ready for execution once migrations `01`–`15` are applied).
- **Offline PDF Engine & Security Tests:** Verified in the Phase 13–15 test run (real `%PDF-` generation, long-name wrapping, duplicate prevention, MFA gate, storage privacy).
- **Remaining Blockers:**
  1. Project owner must supply/upload the official certificate template PDF/PNG/JPEG via Admin → Certificate Management.
  2. Faculty must confirm participation vs achievement eligibility rules before bulk generation.
  3. Apply migrations `01`–`15` and deploy `admin-certificates` on remote Supabase.
