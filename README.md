# SARVAM 2027 — Official Arts Festival Portal

**Government Polytechnic College, Ezhukone**

Official arts festival management system for **SARVAM 2027**, built with **HTML5**, **plain CSS3**, **vanilla JavaScript (ES modules)**, **Supabase** (PostgreSQL, Auth, Realtime, Storage, Edge Functions), and **Vercel** static hosting — zero frontend frameworks or CSS libraries.

## Completed Phases (Phases 01–08)

- **Phases 01–07.1 — Complete Vanilla Frontend (`41` pages)**:
  - **Public Website (`8` pages)**: Homepage (`public/index.html`), Events, Live Score, Results, Gallery, About, Schedule, and Announcements.
  - **Student Authentication (`6` pages)**: Public Student Login (`public/student/login.html`), Forgot Password, and protected stage screens (`verify-otp`, `activate-account`, `reset-password`, `change-password`) locked until backend session verification.
  - **Student Portal (`9` pages) & Shared AI Assistant**: Dashboard, Available Programmes, My Participation, My Schedule, My Scores, My Certificates, Notifications, Profile, Privacy & Security, and the centralized **"May I Help You?"** assistant widget.
  - **Faculty Administration Dashboard (`18` desktop-only pages)**: Admin Login, TOTP MFA, Overview, Student Management & RFC-4180 Bulk CSV Validator (~600+ rows in memory), Programmes & Categories, Registrations, Schedule, Attendance, Results & Live Scores, Certificates, Gallery, Announcements, Notifications, Email Management, Import/Export, Audit Logs, System Status, and Settings.
- **Phase 08 — Supabase Database Architecture & Backend Foundation**:
  - **10 Version-Controlled SQL Migrations (`supabase/migrations/`)**: 27 normalized PostgreSQL tables, 123 `CHECK` constraints, 34 targeted indexes, deny-by-default grants, `ENABLE` + `FORCE ROW LEVEL SECURITY` on all 27 tables (`57` RLS policies), 7 `security_invoker = true` public-safe views, selective Realtime publication, 4 Storage buckets with ownership-verified object policies, and official `CHE`/`EE`/`ME` seed records.
  - **Browser-Safe Client & Vercel Static Hosting**: Centralized singleton client (`public/js/supabase-client.js`) with privileged-key rejection guards, plus `vercel.json` and `.vercelignore` for Vercel static deployment (`outputDirectory: "public"`).

## Project Structure

```text
.
├── public/                     # Vercel static output directory (frontend only)
│   ├── *.html                  # 8 public festival pages
│   ├── student/*.html          # 6 student auth screens + 9 student portal pages
│   ├── admin/*.html            # 18 desktop-only faculty administration pages
│   ├── manifest.webmanifest    # Web App Manifest (PWA metadata & icons)
│   ├── assets/                 # Official branding, exclusive hero artwork, banners, category art, medals, icons
│   ├── css/                    # Design tokens, base, shared components, motion, page & portal stylesheets
│   └── js/                     # Vanilla ES modules, supabase-client.js foundation, auth utilities, CSV validator
├── supabase/                   # Backend SQL migrations, CLI config, & RLS test suite (excluded from Vercel static output)
│   ├── config.toml
│   ├── migrations/*.sql        # 10 timestamped PostgreSQL & Storage migrations
│   └── tests/*.sql             # Transactional (BEGIN...ROLLBACK) RLS & constraint verification script
├── docs/                       # Architecture, Phase 07 Audit & Phase 08 Database Guides (excluded from public deploy)
│   ├── ARCHITECTURE.md
│   ├── FRONTEND_AUDIT_PHASE07.md
│   ├── DATABASE_ARCHITECTURE_PHASE08.md
│   └── SUPABASE_MANUAL_SETUP_PHASE08.md
├── vercel.json                 # Vercel static deployment & security/no-store cache headers
├── .vercelignore               # Prevents migrations, docs, CSVs, and archives from entering public output
├── .env.example                # Safe placeholder template for browser-safe vs server-only variables
└── .gitignore                  # Excludes .env*, student CSV files, .vercel/, and local reference packs
```

## Running Locally

Serve `public/` over any local HTTP server so native ES modules load cleanly:

```powershell
python -m http.server 8080 --directory public
```
*(or `npx serve public -l 8080`)*, then open `http://localhost:8080/index.html`.

## Backend Setup
Follow [docs/SUPABASE_MANUAL_SETUP_PHASE08.md](./docs/SUPABASE_MANUAL_SETUP_PHASE08.md) and [docs/DATABASE_ARCHITECTURE_PHASE08.md](./docs/DATABASE_ARCHITECTURE_PHASE08.md) before proceeding to Phase 09.
