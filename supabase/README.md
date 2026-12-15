# SARVAM 2027 — Supabase Backend Foundation & Phase 09 Authentication

This directory lives outside `public/` (excluded from Vercel static output via `.vercelignore`) and contains the version-controlled PostgreSQL schema, Row Level Security (RLS) policies, Storage architecture, and Deno Edge Functions for **SARVAM 2027** (Government Polytechnic College, Ezhukone).

## Directory Layout

```text
supabase/
├── config.toml                                                   # Local CLI config (public signup disabled, TOTP MFA enabled, auth-service function)
├── functions/
│   ├── _shared/
│   │   ├── brevo.ts                                              # Secret-free Brevo transactional security email dispatcher & queue logger
│   │   ├── cors.ts                                               # Strict APP_BASE_URL & localhost CORS headers + no-store JSON responses
│   │   └── crypto.ts                                             # Unbiased CSPRNG 6-digit OTP, 256-bit tokens, SHA-256, timingSafeEqualHex
│   └── auth-service/
│       └── index.ts                                              # Unified student PRN login, first-time OTP/activation, recovery & change-password Edge Function
├── migrations/
│   ├── 20261210080100_extensions_and_helpers.sql                 # pgcrypto, set_updated_at(), append-only audit guard
│   ├── 20261210080200_identity_and_administration.sql            # departments, student_profiles, administrator_profiles, account_activation, audit_logs
│   ├── 20261210080300_festival_and_participation.sql             # festival_settings, programme_categories, programmes, programme_schedules, registrations, registration_members, attendance
│   ├── 20261210080400_results_and_scoring.sql                    # scoring_rules, results, result_recipients, score_adjustments
│   ├── 20261210080500_certificates_and_content.sql               # certificate_templates, certificates, announcements, gallery_albums, gallery_media
│   ├── 20261210080600_communication_and_imports.sql              # notifications, email_templates, email_queue, email_delivery_logs, import_jobs, import_job_items
│   ├── 20261210080700_indexes_and_triggers.sql                   # Unique/partial indexes, RLS lookup indexes, updated_at & immutable audit triggers
│   ├── 20261210080800_security_functions_views_and_rls.sql       # Auth/MFA helpers, deny-by-default grants, RLS on all 27 domain tables, security_invoker views, Realtime
│   ├── 20261210080900_storage_architecture.sql                   # 4 storage buckets + MIME/size caps + ownership-verified storage RLS
│   ├── 20261210081000_official_seed_data.sql                     # Official CHE/EE/ME departments, singleton settings, default categories & email templates
│   └── 20261213090100_phase09_auth_security_controls.sql         # Phase 09 min_valid_token_iat cutoff, auth_rate_limits, session revocation & AAL2 MFA audit RPCs
└── tests/
    ├── verify_phase08_schema_and_rls.sql                         # Phase 08 isolated transactional (BEGIN...ROLLBACK) RLS & constraint verification suite
    └── verify_phase09_auth_and_rls.sql                           # Phase 09 6-actor RLS, pre-activation token cutoff, rate-limit & AAL2 MFA verification suite
```

## Detailed Documentation
- Phase 09 Recovery & Verification Report: `../docs/PHASE_09_RECOVERY_REPORT.md`
- Complete Database Architecture, ERD, Table Docs, RLS Matrix & Storage Architecture: `../docs/DATABASE_ARCHITECTURE_PHASE08.md`
- Beginner-Friendly Manual Supabase & Vercel Setup Guide: `../docs/SUPABASE_MANUAL_SETUP_PHASE08.md`
