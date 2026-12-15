# SARVAM 2027 — Phase 08: Supabase Database Architecture & Backend Foundation

**Institution**: Government Polytechnic College, Ezhukone  
**Target Scale**: ~600 Registered Students • ~50 Concurrent Festival Users • 3 Participating Departments (`CHE`, `EE`, `ME`)  
**Finalized Stack**: HTML5, Plain CSS3, Vanilla JavaScript (ES Modules), Supabase (PostgreSQL 15+, Auth, Realtime, Storage, Edge Functions), Vercel Hosting, Brevo Email, Gemini API (Server-Side Proxy)

---

## 1. Architectural Overview & Key Decisions

1. **Vercel Static Hosting + Supabase Edge Functions**:
   - The frontend remains 100% framework-free vanilla HTML/CSS/JS inside `public/`, configured for static Vercel deployment via [vercel.json](file:///c:/Users/ACER/OneDrive/Documents/Antigravity/SARVAM%20COLLEGE%20WEBPAGE/vercel.json) (`outputDirectory: "public"`, `framework: null`, `cleanUrls: false`) so all 41 existing routes and relative asset paths work unmodified.
   - [.vercelignore](file:///c:/Users/ACER/OneDrive/Documents/Antigravity/SARVAM%20COLLEGE%20WEBPAGE/.vercelignore) and [.gitignore](file:///c:/Users/ACER/OneDrive/Documents/Antigravity/SARVAM%20COLLEGE%20WEBPAGE/.gitignore) exclude `supabase/`, `docs/`, `design-references/`, `.env*`, `*.csv`, and `*.sql` from public web output.
   - Privileged Supabase operations (PRN-to-Auth lookup, ~600-row CSV provisioning, OTP challenge hashing/verification, private PDF certificate signing, Brevo dispatch, Gemini proxy) are assigned to **Supabase Edge Functions** rather than duplicating backend logic across multiple platforms.
2. **Consistent Timezone Handling (`Asia/Kolkata`)**:
   - Every timestamp column uses `timestamptz` (stored in UTC by PostgreSQL) and `festival_settings.timezone` is pinned via `CHECK (timezone = 'Asia/Kolkata')`. Public schedule views derive IST local dates via `(starts_at AT TIME ZONE 'Asia/Kolkata')::date`.
3. **PRN-Based Identity & Activation Isolation (Zero Password Columns)**:
   - `student_profiles.prn` is `text NOT NULL UNIQUE` (`CHECK (btrim(prn) <> '' AND prn !~ '\s')`), preserving leading zeros without assuming a fixed PRN length.
   - Because Supabase Auth authenticates natively with email/UUID rather than PRN, `student_profiles` is completely hidden from `anon`, preventing public PRN-to-email enumeration. In Phase 09, a rate-limited Edge Function resolves PRN server-side during sign-in.
   - `public.current_activated_student_id()` returns a student's UUID **only** when `account_status = 'active' AND activation_status = 'activated'`. A temporary password session before email OTP verification and mandatory personal password setup receives `NULL` from RLS checks and cannot read or modify private student data.
4. **Derived Department Standings & Group Point Protection**:
   - Zero manual department score counter columns exist. `v_public_department_standings` derives totals dynamically from `SUM(results.awarded_points) WHERE result_status = 'published'` plus `SUM(score_adjustments.points_delta) WHERE approval_status = 'published'`.
   - `results` stores **one row per winning registration** (`UNIQUE (programme_id, registration_id)`), while `result_recipients` links individual or group team members for personal `My Scores` and Achievement Certificates — guaranteeing a 6-member group win never multiplies department points by 6.
   - Tied departments share identical `RANK() OVER (ORDER BY points DESC)` values, and when all departments have `0` points (`has_published_results = false`), `official_rank` evaluates to `NULL`.
5. **Cross-Programme Integrity & Non-Destructive Retention**:
   - `registrations` defines `UNIQUE (id, programme_id)`, referenced by composite foreign keys on `registration_members`, `attendance`, and `results`, making cross-programme mismatches impossible.
   - Historical tables (`registrations`, `registration_members`, `attendance`, `result_recipients`, `certificates`, `audit_logs`) use `ON DELETE SET NULL` or `ON DELETE RESTRICT` plus immutable name snapshots (`member_name_snapshot`, `recipient_name_snapshot`, `student_name_var`) so deactivating or deleting/anonymizing a student never corrupts published competition results, department standings, or audit logs.

---

## 2. Entity Relationship Diagram (ERD)

```mermaid
erDiagram
    departments ||--o{ student_profiles : "belongs_to"
    departments ||--o{ administrator_profiles : "coordinates"
    departments ||--o{ registrations : "represents"
    departments ||--o{ results : "credits_once"
    departments ||--o{ score_adjustments : "adjusts"

    student_profiles ||--o{ account_activation : "verifies"
    student_profiles ||--o{ registrations : "owns"
    student_profiles ||--o{ registration_members : "participates_in"
    student_profiles ||--o{ attendance : "attends"
    student_profiles ||--o{ result_recipients : "achieves"
    student_profiles ||--o{ certificates : "owns"
    student_profiles ||--o{ notifications : "receives"
    student_profiles ||--o{ email_queue : "addressed_to"
    student_profiles ||--o{ import_job_items : "reconciles"

    administrator_profiles ||--o{ audit_logs : "records"
    administrator_profiles ||--o{ festival_settings : "updates"
    administrator_profiles ||--o{ programme_categories : "manages"
    administrator_profiles ||--o{ programmes : "manages"
    administrator_profiles ||--o{ attendance : "marks"
    administrator_profiles ||--o{ results : "publishes"
    administrator_profiles ||--o{ score_adjustments : "authorizes"
    administrator_profiles ||--o{ import_jobs : "initiates"

    programme_categories ||--o{ programmes : "categorizes"
    programmes ||--o{ programme_schedules : "scheduled_at"
    programmes ||--o{ registrations : "accepts"
    programmes ||--o{ certificates : "awards"
    programmes ||--o{ gallery_albums : "featured_in"
    programmes ||--o{ gallery_media : "tagged_in"

    registrations ||--o{ registration_members : "lists_members"
    registrations ||--o{ attendance : "tracks"
    registrations ||--o{ results : "earns_placement"

    scoring_rules ||--o{ results : "governs"
    results ||--o{ result_recipients : "credits_members"
    results ||--o{ score_adjustments : "corrects"
    audit_logs ||--o{ score_adjustments : "justifies"

    certificate_templates ||--o{ certificates : "formats"
    gallery_albums ||--o{ gallery_media : "contains"
    email_queue ||--o{ email_delivery_logs : "logs_attempts"
    import_jobs ||--o{ import_job_items : "tracks_rows"
```

---

## 3. Database Table Documentation (27 Domain Tables)

### Group A — Identity & Administration (`20261210080200_identity_and_administration.sql`)
| # | Table | PK | Purpose & Key Columns | Critical Constraints & Retention |
| --- | --- | --- | --- | --- |
| 1 | `departments` | `code` (`text`) | Official GPC Ezhukone participating departments (`name`, `short_name`, `display_order`, `is_active`) | `CHECK (code IN ('CHE', 'EE', 'ME'))` — Civil Engineering rejected at schema level |
| 2 | `student_profiles` | `id` (`uuid`) | Official student directory (`auth_user_id`, `prn`, `full_name`, `department_code`, `semester`, `registered_email`, `account_status`, `activation_status`, `anonymized_at`) | `UNIQUE (prn)`, `UNIQUE (lower(registered_email))`, `semester IN ('S1'..'S6')`, `auth_user_id ON DELETE SET NULL`, **zero password column** |
| 3 | `administrator_profiles` | `id` (`uuid`) | Trusted faculty admin registry (`auth_user_id`, `full_name`, `email`, `admin_role`, `account_status`, `mfa_required`) | `UNIQUE (auth_user_id)`, `UNIQUE (lower(email))`, `CHECK (mfa_required = true)` |
| 4 | `account_activation` | `id` (`uuid`) | Bound first-login email OTP challenges (`student_id`, `auth_user_id`, `activation_tx_id`, `otp_code_hash`, `attempt_count`, `max_attempts`, `resend_available_at`, `expires_at`, `consumed_at`, `status`) | Hashed OTP only (`>=32` chars), `expires_at > created_at`, single-use `consumed_at` check |
| 5 | `audit_logs` | `id` (`uuid`) | Immutable administrative audit trail (`admin_id`, `action_type`, `affected_entity`, `record_id`, `operation_outcome`, `correction_reason`, `metadata`) | Trigger `trg_audit_logs_immutable` blocks `UPDATE`/`DELETE`; JSONB check forbids `password`/`otp`/`secret_key` keys |

### Group B — Festival Management (`20261210080300_festival_and_participation.sql`)
| # | Table | PK | Purpose & Key Columns | Critical Constraints & Retention |
| --- | --- | --- | --- | --- |
| 6 | `festival_settings` | `id` (`smallint`) | Singleton festival configuration (`festival_name`, `venue_name`, `timezone`, `start_date`, `end_date`, `dates_label`, `registration_state`, plus internal email/pause flags) | `CHECK (id = 1)`, `timezone = 'Asia/Kolkata'`, `end_date >= start_date`; internal columns revoked from `anon` |
| 7 | `programme_categories` | `id` (`uuid`) | Dynamic competition categories (`slug`, `name`, `artwork_path`, `icon_path`, `display_order`, `availability_status`) | Kebab-case `slug` unique check; `ON DELETE RESTRICT` when programmes exist |
| 8 | `programmes` | `id` (`uuid`) | Individual & group competitions (`slug`, `name`, `category_id`, `participation_type`, `min_group_size`, `max_group_size`, `participant_limit`, `registration_opens_at`, `registration_deadline`, `registration_status`, `publication_status`, `is_featured`, `thumbnail_storage_path`) | Individual = `1..1`, Group = `min >= 2 AND max >= min`; `registration_deadline > registration_opens_at` |
| 9 | `programme_schedules` | `id` (`uuid`) | Venue & timetable slots (`programme_id`, `starts_at`, `ends_at`, `venue`, `schedule_status`, `is_published`, `previous_starts_at`, `reschedule_reason`) | `CHECK (ends_at > starts_at)` |

### Group C — Participation (`20261210080300_festival_and_participation.sql`)
| # | Table | PK | Purpose & Key Columns | Critical Constraints & Retention |
| --- | --- | --- | --- | --- |
| 10 | `registrations` | `id` (`uuid`) | Student/team registrations (`programme_id`, `owner_student_id`, `department_code`, `registration_type`, `team_name`, `registration_status`, `submitted_at`, `approved_at`, `reviewed_by`) | Partial unique index prevents duplicate active registrations per `(programme_id, owner_student_id)`; `owner_student_id ON DELETE SET NULL` |
| 11 | `registration_members` | `id` (`uuid`) | Individual & group roster (`registration_id`, `programme_id`, `student_id`, `department_code`, `member_role`, `member_name_snapshot`, `is_active`) | Composite FK `(registration_id, programme_id)`; partial unique index prevents joining two active entries in one programme |
| 12 | `attendance` | `id` (`uuid`) | Faculty-recorded stage attendance (`programme_id`, `registration_id`, `student_id`, `attendance_status`, `recorded_by`, `recorded_at`) | Composite FK `(registration_id, programme_id)`; `recorded_by ON DELETE RESTRICT` |

### Group D — Results & Scoring (`20261210080400_results_and_scoring.sql`)
| # | Table | PK | Purpose & Key Columns | Critical Constraints & Retention |
| --- | --- | --- | --- | --- |
| 13 | `scoring_rules` | `id` (`uuid`) | Configurable placement points (`rule_name`, `participation_type`, `position_code`, `points_value`, `group_award_mode`) | `UNIQUE (participation_type, position_code)`, `points_value >= 0` |
| 14 | `results` | `id` (`uuid`) | Official competition placements (`programme_id`, `registration_id`, `department_code`, `position_code`, `public_winner_display`, `awarded_points`, `result_status`, `published_at`, `published_by`) | `UNIQUE (programme_id, registration_id)` prevents double point counting; `published` requires `published_at` & `published_by` |
| 15 | `result_recipients` | `id` (`uuid`) | Individual student & group member credit (`result_id`, `student_id`, `department_code`, `personal_points`, `recipient_name_snapshot`) | `UNIQUE (result_id, student_id)`; `student_id ON DELETE SET NULL` preserves historical winner snapshot |
| 16 | `score_adjustments` | `id` (`uuid`) | Audited manual department corrections (`department_code`, `related_result_id`, `points_delta`, `reason`, `approval_status`, `authorized_by`, `audit_log_id`) | `points_delta <> 0`, `char_length(btrim(reason)) >= 10` |

### Group E — Certificates (`20261210080500_certificates_and_content.sql`)
| # | Table | PK | Purpose & Key Columns | Critical Constraints & Retention |
| --- | --- | --- | --- | --- |
| 17 | `certificate_templates` | `id` (`uuid`) | Private PDF template metadata & layout coordinates (`template_name`, `certificate_type`, `storage_object_path`, `text_alignment`, `font_size_pt`, `student_name_y_pct`, `programme_name_y_pct`) | Coordinate bounds `5%..95%`, font size `10..64pt` |
| 18 | `certificates` | `id` (`uuid`) | Private student certificates (`certificate_number`, `student_id`, `programme_id`, `certificate_type`, `student_name_var`, `programme_name_var`, `storage_object_path`, `generation_status`, `approval_status`, `publication_status`, `is_revoked`) | Partial unique index prevents duplicate active `(student_id, programme_id, certificate_type)`; publishing requires `generated + approved + storage_object_path` |

### Group F — Content Management (`20261210080500_certificates_and_content.sql`)
| # | Table | PK | Purpose & Key Columns | Critical Constraints & Retention |
| --- | --- | --- | --- | --- |
| 19 | `announcements` | `id` (`uuid`) | Official circulars & alerts (`title`, `summary`, `body`, `category`, `priority`, `target_audience`, `publication_status`, `published_at`) | `target_audience IN ('public', 'students', 'CHE', 'EE', 'ME')` |
| 20 | `gallery_albums` | `id` (`uuid`) | Festival media albums (`slug`, `title`, `programme_id`, `cover_storage_path`, `display_order`, `publication_status`) | Unique kebab-case `slug` |
| 21 | `gallery_media` | `id` (`uuid`) | Authorized photos & approved HTTPS video links (`album_id`, `programme_id`, `media_type`, `title`, `storage_object_path`, `external_video_url`, `is_highlight`, `publication_status`) | Photos require `storage_object_path`; videos require `https://` URL |

### Group G — Communication (`20261210080600_communication_and_imports.sql`)
| # | Table | PK | Purpose & Key Columns | Critical Constraints & Retention |
| --- | --- | --- | --- | --- |
| 22 | `notifications` | `id` (`uuid`) | In-app student alerts (`recipient_student_id`, `notification_type`, `title`, `message`, `is_read`, `read_at`, `idempotency_key`) | Students mark read strictly via `mark_own_notification_read(uuid)` |
| 23 | `email_templates` | `id` (`uuid`) | All 8 transactional email templates (`email_category`, `is_mandatory`, `is_enabled`, `subject_template`, `body_text_template`) | `CHECK (NOT is_mandatory OR is_enabled = true)` keeps security emails active |
| 24 | `email_queue` | `id` (`uuid`) | Priority-tiered Brevo queue (`idempotency_key`, `recipient_email`, `email_category`, `priority_tier`, `template_variables`, `delivery_status`, `retry_count`, `next_attempt_at`) | JSONB check forbids `otp`, `otp_code`, `password`, `recovery_token`, `secret_key` |
| 25 | `email_delivery_logs` | `id` (`uuid`) | Provider attempt telemetry (`email_queue_id`, `attempt_number`, `provider_message_id`, `delivery_outcome`, `http_status`, `error_summary`) | Cascade on queue purge; zero secret storage |

### Group H — Import Operations (`20261210080600_communication_and_imports.sql`)
| # | Table | PK | Purpose & Key Columns | Critical Constraints & Retention |
| --- | --- | --- | --- | --- |
| 26 | `import_jobs` | `id` (`uuid`) | ~600-student CSV batch job header (`initiated_by`, `source_filename`, `file_checksum_sha256`, `total_rows`, `valid_rows`, `provisioned_rows`, `failed_rows`, `job_status`) | `total_rows BETWEEN 0 AND 1000`; SHA-256 checksum prevents duplicate uploads |
| 27 | `import_job_items` | `id` (`uuid`) | Per-row Auth + profile reconciliation (`import_job_id`, `row_number`, `idempotency_key`, `prn`, `target_email_masked`, `auth_user_id`, `student_profile_id`, `provisioning_stage`, `error_message`) | Tracks `auth_created` vs `profile_linked` vs `reconciled` for idempotent partial-failure retry without storing raw CSV |

---

## 4. Row Level Security (RLS) Access Matrix

All 27 tables have `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY`, with `REVOKE ALL` from `PUBLIC, anon, authenticated` followed by least-privilege grants. All 7 public views declare `WITH (security_invoker = true)`.

| Resource | Public (`anon`) | Unactivated / Inactive Student | Activated Student (`active` + `activated`) | Non-MFA Admin (`aal1`) | MFA-Verified Admin (`aal2`) | Trusted Edge Function (`service_role`) |
| --- | --- | --- | --- | --- | --- | --- |
| `departments` | `SELECT` (`is_active`) | `SELECT` (`is_active`) | `SELECT` (`is_active`) | `SELECT` (`is_active`) | `SELECT` all | Full |
| `student_profiles` | **DENY** | **DENY** (`0` rows) | `SELECT` **own row only** (no `UPDATE`/`DELETE`) | **DENY** (`0` rows) | `SELECT`, `INSERT`, `UPDATE` | Full (provisioning & deletion) |
| `administrator_profiles` | **DENY** | **DENY** | **DENY** | `SELECT` own row only (for MFA check) | `SELECT` all | Full |
| `account_activation` | **DENY** | **DENY** | **DENY** | **DENY** | **DENY** | Full (OTP challenge lifecycle) |
| `audit_logs` | **DENY** | **DENY** | **DENY** | **DENY** | `SELECT`, `INSERT` (`UPDATE`/`DELETE` blocked) | `INSERT`, `SELECT` (`UPDATE`/`DELETE` blocked) |
| `festival_settings` | `SELECT` **public columns only** | `SELECT` public columns | `SELECT` public columns | `SELECT` public columns | Full read (`admin_get_festival_settings()`) + `UPDATE` | Full |
| `programme_categories` | `SELECT` (`active`) | `SELECT` (`active`) | `SELECT` (`active`) | `SELECT` (`active`) | `SELECT`, `INSERT`, `UPDATE`, `DELETE` | Full |
| `programmes` | `SELECT` (`published`) | `SELECT` (`published`) | `SELECT` (`published`) | `SELECT` (`published`) | `SELECT`, `INSERT`, `UPDATE`, `DELETE` | Full |
| `programme_schedules` | `SELECT` (`is_published` + published prog) | `SELECT` (`is_published`) | `SELECT` (`is_published`) | `SELECT` (`is_published`) | `SELECT`, `INSERT`, `UPDATE`, `DELETE` | Full |
| `registrations` | **DENY** | **DENY** | `SELECT` own / active team entries | **DENY** | `SELECT`, `INSERT`, `UPDATE` | Full (transactional capacity check) |
| `registration_members` | **DENY** | **DENY** | `SELECT` own / same-team members | **DENY** | `SELECT`, `INSERT`, `UPDATE`, `DELETE` | Full |
| `attendance` | **DENY** | **DENY** | `SELECT` own rows | **DENY** | `SELECT`, `INSERT`, `UPDATE` | Full |
| `scoring_rules` | **DENY** | **DENY** | **DENY** | **DENY** | `SELECT`, `INSERT`, `UPDATE`, `DELETE` | Full |
| `results` | `SELECT` **public columns** (`published` only) | `SELECT` (`published`) | `SELECT` (`published`) | `SELECT` (`published`) | `SELECT`, `INSERT`, `UPDATE` | Full |
| `result_recipients` | **DENY** | **DENY** | `SELECT` own (`published` results only) | **DENY** | `SELECT`, `INSERT`, `UPDATE`, `DELETE` | Full |
| `score_adjustments` | `SELECT` **public columns** (`published` only) | `SELECT` (`published`) | `SELECT` (`published`) | `SELECT` (`published`) | `SELECT`, `INSERT`, `UPDATE` | Full |
| `certificate_templates` | **DENY** | **DENY** | **DENY** | **DENY** | `SELECT`, `INSERT`, `UPDATE` | Full |
| `certificates` | **DENY** | **DENY** | `SELECT` **own approved + published + non-revoked** | **DENY** | `SELECT`, `INSERT`, `UPDATE` | Full |
| `announcements` | `SELECT` (`published` & `public`) | `SELECT` (`published` & `public`) | `SELECT` (`published` & `public`/`students`/own dept) | `SELECT` (`published` & `public`) | `SELECT`, `INSERT`, `UPDATE`, `DELETE` | Full |
| `gallery_albums` / `gallery_media` | `SELECT` (`published`) | `SELECT` (`published`) | `SELECT` (`published`) | `SELECT` (`published`) | `SELECT`, `INSERT`, `UPDATE`, `DELETE` | Full |
| `notifications` | **DENY** | **DENY** | `SELECT` own + `mark_own_notification_read()` | **DENY** | `SELECT`, `INSERT`, `UPDATE`, `DELETE` | Full |
| `email_templates` | **DENY** | **DENY** | **DENY** | **DENY** | `SELECT`, `INSERT`, `UPDATE` | Full |
| `email_queue` / `email_delivery_logs` | **DENY** | **DENY** | **DENY** | **DENY** | `SELECT` only | Full (queue worker) |
| `import_jobs` / `import_job_items` | **DENY** | **DENY** | **DENY** | **DENY** | `SELECT` only | Full (batch importer) |
| `v_public_*` (`7` views) | `SELECT` | `SELECT` | `SELECT` | `SELECT` | `SELECT` | `SELECT` |

---

## 5. Supabase Storage Bucket Architecture (`20261210080900_storage_architecture.sql`)

| Bucket ID | Visibility | Max Size | Allowed MIME Types | Read Access Policy | Write / Delete Policy |
| --- | --- | ---: | --- | --- | --- |
| `programme-media` | **Public** (`true`) | `2 MB` | `image/jpeg`, `image/png`, `image/webp` | Public (`anon`, `authenticated`) — intentionally public thumbnails only | MFA-verified administrator (`aal2`) |
| `gallery-media` | **Private** (`false`) | `5 MB` | `image/jpeg`, `image/png`, `image/webp` | Permitted only when object path matches a `published` `gallery_media` or `gallery_albums` row (blocks draft path guessing), or MFA admin | MFA-verified administrator (`aal2`) |
| `certificate-templates` | **Private** (`false`) | `10 MB` | `application/pdf` | MFA-verified administrator (`aal2`) & `service_role` PDF generator only | MFA-verified administrator (`aal2`) |
| `certificates` | **Private** (`false`) | `5 MB` | `application/pdf` | Activated student owning a matching `generated + approved + published + non-revoked` `public.certificates` row (short-lived signed URLs in Phase 13), or MFA admin | `service_role` generator / MFA-verified administrator (`aal2`) |

*Note*: Temporary student CSV uploads are parsed in memory / processed transiently by the import Edge Function and are **never** stored in a public Storage bucket.

---

## 6. Supabase Free-Plan Limitations & Operational Considerations (Section 4)

If the project owner selects the **Supabase Free Plan** in Mumbai (`ap-south-1`), review these platform constraints before festival week:

1. **Inactivity Pausing**: Free-tier projects automatically pause after **7 days of inactivity**. The project must be kept active or upgraded/unpaused ahead of student onboarding and festival days; uninterrupted uptime SLA is not guaranteed on the Free tier.
2. **Database & Storage Quotas**: Free tier provides **500 MB** PostgreSQL database space (ample for ~600 students, registrations, results, and audit logs), **1 GB** Supabase Storage (sufficient for compressed WebP gallery photos and ~600 lightweight 150–300 KB PDF certificates, provided raw multi-megabyte DSLR originals are resized before upload), and **5 GB** monthly egress.
3. **Backups**: Free tier does **not** include automated daily backups or Point-in-Time Recovery (PITR). Before and during festival days, faculty administrators should run scheduled `pg_dump` / CSV exports from the Admin Import & Export module.
4. **Built-in Auth Email Rate Limits**: Default Supabase Auth email sending is capped at **~2–4 emails/hour** and is unsuitable for 600 student activations. Custom **Brevo SMTP / Transactional API** must be connected in Phase 09/14, respecting Brevo's free-tier cap (**300 emails/day**) by prioritizing `critical_security` emails (`account_verification`, `password_recovery`) and batching non-urgent notices.
5. **Concurrency (~50 Concurrent Users)**: Supabase transaction-mode connection pooling (`Supavisor`) + our 34 targeted indexes + selective Realtime (`results` and `score_adjustments` only) comfortably align with ~50 concurrent web users, though actual load capacity must be verified via staging tests before claiming throughput figures.

---

## 7. Migration Execution Order & Recovery Instructions (Section 25)

Apply the 10 migrations in strict numerical timestamp order:

1. `20261210080100_extensions_and_helpers.sql`
2. `20261210080200_identity_and_administration.sql`
3. `20261210080300_festival_and_participation.sql`
4. `20261210080400_results_and_scoring.sql`
5. `20261210080500_certificates_and_content.sql`
6. `20261210080600_communication_and_imports.sql`
7. `20261210080700_indexes_and_triggers.sql`
8. `20261210080800_security_functions_views_and_rls.sql`
9. `20261210080900_storage_architecture.sql`
10. `20261210081000_official_seed_data.sql`

- **Transactional Atomicity**: Every migration file is wrapped in `BEGIN; ... COMMIT;`. If any statement fails during manual or CLI execution, PostgreSQL automatically rolls back that entire migration file cleanly without leaving partial tables or unguarded policies.
- **Recovery / Rollback Guidance**:
  - Never run `DROP SCHEMA public CASCADE` on a shared or production database.
  - On an isolated empty development project where you need to re-test from scratch, inspect dependent objects first and roll back in reverse order (`10` down to `01`), or create a fresh Supabase branch/dev project.
  - Once production student or result data exists (Phase 09+), always write forward-only corrective migrations after taking a `pg_dump` snapshot.

---

## 8. Database & Foundation Test Report (Section 28)

### A. Tests Actually Executed Locally (`PASS`)
Executed via Node.js static SQL & runtime test harnesses (`validate_phase08.mjs` and `static_audit_phase7.mjs`):

| Test Area | Verification Method | Result |
| --- | --- | --- |
| Migration Count & Ordering | Verified 10 timestamped `.sql` files in `supabase/migrations/` | **PASS (`10 / 10`)** |
| Transaction & Syntax Integrity | Verified `BEGIN; ... COMMIT;`, balanced parentheses, balanced `$$` blocks, and zero destructive `DROP DATABASE/SCHEMA/TABLE` statements | **PASS (`0` errors)** |
| Table & Topological FK Order | Verified all **27** required tables exist and every `REFERENCES` target is created prior to referencing table | **PASS (`27 / 27` tables, `0` FK order errors)** |
| Constraint & Index Coverage | Audited `CHECK` constraints (`123`), indexes (`34`), and zero password columns across all 27 tables | **PASS (`0` password columns)** |
| RLS Enable & Force Coverage | Verified `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY` on every `public` table (`57` policies) | **PASS (`27 / 27` tables)** |
| Function & View Security | Verified `SET search_path = pg_catalog, public` on all `SECURITY DEFINER` functions and `WITH (security_invoker = true)` on all 7 public views | **PASS (`7 / 7` views, `0` unsafe functions)** |
| Supabase Client Foundation Unit Tests | Executed 9 unit assertions on [supabase-client.js](file:///c:/Users/ACER/OneDrive/Documents/Antigravity/SARVAM%20COLLEGE%20WEBPAGE/public/js/supabase-client.js): standby null return, `sb_secret_*` rejection, `service_role` JWT payload rejection, `sb_publishable_*` & `anon` acceptance, PostgreSQL `42501`/`23505` error masking | **PASS (`9 / 9`)** |
| Frontend & Config Hygiene | Verified `vercel.json`, `.vercelignore`, `.env.example` placeholder hygiene, and `0` broken module imports across all 41 frontend HTML pages | **PASS** |

### B. Tests Prepared & Pending Live Supabase PostgreSQL Execution
Because `psql`, `docker`, and the `supabase` CLI are not installed on this Windows workstation, live PostgreSQL engine execution of role-switched RLS queries could not be run locally and is marked **Pending Live Supabase Database Execution**:

- **Prepared Verification Script**: [verify_phase08_schema_and_rls.sql](file:///c:/Users/ACER/OneDrive/Documents/Antigravity/SARVAM%20COLLEGE%20WEBPAGE/supabase/tests/verify_phase08_schema_and_rls.sql) (transactional `BEGIN; ... ROLLBACK;` suite).
- **Pending Live Checks Covered by Script**:
  1. Live PostgreSQL DDL execution of migrations `01`–`10` & `storage.buckets` policies.
  2. Live rejection of `'CE'` (Civil Engineering), duplicate PRNs, and secret-key JSONB payloads.
  3. Live `SET LOCAL ROLE anon` denial on `student_profiles`, `account_activation`, and internal `festival_settings` columns.
  4. Live `SET LOCAL ROLE authenticated` verification for unactivated student (`0` rows), cross-student isolation (`Student A` vs `Student B`), non-MFA admin (`aal1` blocked), MFA-verified admin (`aal2` permitted), and `audit_logs` `DELETE` immutability.

---

## 9. Frontend-to-Backend Integration Inventory & Remaining Security Requirements

### Frontend Connection Readiness
| Frontend Adapter | Prepared Phase 08 Hook | Target Database Views / Tables / Edge Functions (Phases 09–14) |
| --- | --- | --- |
| [public/js/supabase-client.js](file:///c:/Users/ACER/OneDrive/Documents/Antigravity/SARVAM%20COLLEGE%20WEBPAGE/public/js/supabase-client.js) | `getSupabaseClient()`, `fromPublicSafeView()`, `checkPublicDatabaseConnection()`, `normalizeBackendError()` | Central singleton client for all public, student, and admin modules |
| [public/js/data-service.js](file:///c:/Users/ACER/OneDrive/Documents/Antigravity/SARVAM%20COLLEGE%20WEBPAGE/public/js/data-service.js) | Re-exports `fromPublicSafeView`, `isSupabaseConfigured` | `v_public_festival_settings`, `v_public_programmes`, `v_public_schedules`, `v_public_results`, `v_public_department_standings`, `v_public_announcements`, `v_public_gallery` + Realtime on `results`/`score_adjustments` |
| [public/js/student-data.js](file:///c:/Users/ACER/OneDrive/Documents/Antigravity/SARVAM%20COLLEGE%20WEBPAGE/public/js/student-data.js) | Re-exports `getSupabaseClient`, `normalizeBackendError` | RLS-scoped `student_profiles`, `registrations`, `registration_members`, `result_recipients`, `certificates` (+ signed download Edge Function), `notifications` (`mark_own_notification_read`) |
| [public/js/admin-data.js](file:///c:/Users/ACER/OneDrive/Documents/Antigravity/SARVAM%20COLLEGE%20WEBPAGE/public/js/admin-data.js) | Re-exports `getSupabaseClient`, `normalizeBackendError` | `aal2` MFA-protected admin tables + Edge Functions (`admin-import-students`, `admin-delete-student`, `generate-certificates`, `dispatch-email-queue`) |
| [public/js/ai-assistant.js](file:///c:/Users/ACER/OneDrive/Documents/Antigravity/SARVAM%20COLLEGE%20WEBPAGE/public/js/ai-assistant.js) | `submitAssistantMessage(rawMessage, context)` | Phase 14 Edge Function reading **only** `v_public_*` views with IP rate limiting and `GEMINI_API_KEY` stored server-side |

### Remaining Security Requirements for Subsequent Phases (Phases 09–14)
1. **Phase 09 (Authentication & Activation)**: Implement rate-limited server-side PRN login & recovery lookup Edge Functions (never exposing PRN-to-email directory), hashed 6-digit OTP issuance/verification against `public.account_activation`, mandatory 12+ character password update before setting `activation_status = 'activated'`, and faculty TOTP MFA (`aal2`) enrollment/verification.
2. **Phase 10 (Student Provisioning & Retention)**: Implement chunked idempotent CSV provisioning against `import_jobs` / `import_job_items` and server-side student deletion/anonymization preserving published results and department standings.
3. **Phase 11–13 (Registrations, Results & Private Certificates)**: Enforce transaction-safe participant capacity checks (`SELECT ... FOR UPDATE` on `programmes`), result publication workflow, and short-lived ownership-verified signed URLs for `certificates` with `Cache-Control: private, no-store`.
4. **Phase 14 (Brevo & Gemini Edge Proxies)**: Enforce quota-aware priority email queue processing via Brevo and public-only grounding + prompt/rate limits on the Gemini assistant endpoint.
