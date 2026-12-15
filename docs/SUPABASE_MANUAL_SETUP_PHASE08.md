# SARVAM 2027 — Manual Supabase & Vercel Setup Guide (Phase 08)

This beginner-friendly guide walks the project owner through setting up the **Supabase** backend and **Vercel** environment configuration for **SARVAM 2027** (Government Polytechnic College, Ezhukone).

> **Security Reminder**: Never paste your database password, `SUPABASE_SECRET_KEY` / `service_role` key, `BREVO_API_KEY`, or `GEMINI_API_KEY` into chat messages, frontend JavaScript files, or Git commits.

---

## Step 1: Create or Select the Supabase Project
1. Sign in to [https://supabase.com/dashboard](https://supabase.com/dashboard).
2. Check if a **`SARVAM 2027`** project already exists in your organization:
   - **If it already exists**: Select it and reuse it (do not create duplicate projects).
   - **If creating a new project**:
     - Click **New project**.
     - **Name**: `SARVAM 2027`
     - **Database Password**: Generate a strong 24+ character random password and save it privately in your password manager.
     - **Pricing Plan**: Keep the **Free** plan (unless your institution has explicitly selected a paid plan). Keep development and production projects separate if testing destructive changes.

## Step 2: Select a Suitable Database Region
- Under **Region**, choose **`South Asia (Mumbai) — ap-south-1`** (closest available region to Kerala for low latency across campus mobile networks).
- Click **Create new project** and wait ~1–2 minutes for provisioning to finish.

## Step 3: Obtain the Project URL (`SUPABASE_URL`)
1. In the Supabase Dashboard left sidebar, click **Project Settings** (gear icon) → **Data API** (or **API**).
2. Under **Project URL**, copy the URL shaped like:
   ```text
   https://abcdefghijklmnopqrst.supabase.co
   ```
3. This value is your browser-safe **`SUPABASE_URL`**.

## Step 4: Obtain the Browser-Safe Publishable Key (`SUPABASE_PUBLISHABLE_KEY`)
1. In **Project Settings** → **API Keys**:
   - Look for **Publishable key** (`sb_publishable_...`). Copy this value as **`SUPABASE_PUBLISHABLE_KEY`**.
   - *Legacy project compatibility*: If your dashboard displays the older **Project API keys** tab with `anon` (`public`), copy the `anon` key as **`SUPABASE_PUBLISHABLE_KEY`**.
2. This key is safe to use in the browser **only because** Row Level Security (RLS) is enabled and forced on all 27 database tables.

## Step 5: Obtain the Server-Only Secret Key (`SUPABASE_SECRET_KEY`)
1. On the same **API Keys** page, locate **Secret key** (`sb_secret_...`) — or `service_role` on legacy projects.
2. Treat this key like a root database password:
   - Store it **only** in server-side environment secrets (Supabase Edge Function Secrets / Vercel Server Environment Variables).
   - **Never** put it inside `public/js/config.js` or any HTML/JS file inside `public/`.

## Step 6: Configure Local Environment Variables
1. In the root of your project folder (next to `.env.example`), create a new file named **`.env.local`** by copying `.env.example`:
   ```powershell
   Copy-Item .env.example .env.local
   ```
2. Open `.env.local` in your code editor and fill in your placeholders (`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, and any existing `BREVO_API_KEY` / `GEMINI_API_KEY`).
3. Confirm `.env.local` does **not** appear in `git status` (it is protected by `.gitignore`).

## Step 7: Configure Vercel Environment Variables (Without Deploying Publicly Yet)
1. When linking the private GitHub repository in the Vercel Dashboard (**Settings → Environment Variables**):
   - Add `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, and `APP_BASE_URL` for **Production** and **Preview** environments (use a separate dev Supabase project for Preview if available).
   - Keep `SUPABASE_SECRET_KEY`, `BREVO_API_KEY`, and `GEMINI_API_KEY` strictly as encrypted **Server-Only** variables (primarily inside **Supabase Edge Function Secrets**; only add a secret to Vercel if a specific Vercel Serverless Function requires it).
   - Do **not** prefix secret keys with `NEXT_PUBLIC_` or `VITE_`.
2. Verify Vercel Build & Output settings match [vercel.json](file:///c:/Users/ACER/OneDrive/Documents/Antigravity/SARVAM%20COLLEGE%20WEBPAGE/vercel.json):
   - **Framework Preset**: `Other` (No framework / static HTML, CSS, JS)
   - **Build Command**: *(leave empty)*
   - **Output Directory**: `public`
3. Do not trigger a public production release during Phase 08.

## Step 8: Review and Apply the 10 SQL Migrations in Order
1. Open the **SQL Editor** in your Supabase Dashboard.
2. Open each file inside `supabase/migrations/` in **exact numerical order** (`01` through `10`), review the SQL, paste its contents into a new query tab, and click **Run**:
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
   *(Alternatively, if you install the Supabase CLI later, run `supabase link --project-ref <your-project-ref>` and `supabase db push` after reviewing the diff.)*

## Step 9: Verify the 27 Database Tables & Official Departments
1. Open **Table Editor** (or run the query below in **SQL Editor**):
   ```sql
   SELECT table_name
   FROM information_schema.tables
   WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
   ORDER BY table_name;
   ```
   Confirm **27 tables** are listed.
2. Verify the 3 official GPC Ezhukone departments:
   ```sql
   SELECT code, name, display_order FROM public.departments ORDER BY display_order;
   ```
   Confirm **only** `CHE`, `EE`, and `ME` exist, and `SELECT COUNT(*) FROM public.student_profiles;` returns `0`.

## Step 10: Inspect RLS Policies & Run the Verification Script
1. In **Authentication → Policies**, verify every table under `public` shows **RLS Enabled** (no red "UNRESTRICTED" badges).
2. **(Development / Staging Project Only)**: Open [verify_phase08_schema_and_rls.sql](file:///c:/Users/ACER/OneDrive/Documents/Antigravity/SARVAM%20COLLEGE%20WEBPAGE/supabase/tests/verify_phase08_schema_and_rls.sql), paste it into the **SQL Editor**, and click **Run**.
   - It executes inside `BEGIN; ... ROLLBACK;`, tests `anon`, unactivated student, cross-student isolation, `aal1` non-MFA admin, and `aal2` MFA-verified admin contexts, and rolls back automatically so **zero** synthetic test rows remain.

## Step 11: Verify Storage Bucket Privacy
1. Open **Storage** in the Supabase Dashboard.
2. Confirm all **4 buckets** exist with exact privacy badges:
   - `programme-media` — **Public** (`2 MB` image limit)
   - `gallery-media` — **Private** (`5 MB` image limit)
   - `certificate-templates` — **Private** (`10 MB` PDF limit)
   - `certificates` — **Private** (`5 MB` PDF limit)

## Step 12: Disable Public Account Registration & Enable TOTP MFA
1. Go to **Authentication → Providers → Email**:
   - Keep **Enable Email provider** turned **ON** (required for provisioned student/admin login).
2. Go to **Authentication → Sign In / Providers** (or **User Signups** under **Authentication → Settings**):
   - Turn **Allow new users to sign up** **OFF** (disables public student and public admin self-registration; accounts will only be created by authorized faculty provisioning).
   - Set **Minimum password length** to **`12`**.
3. Go to **Authentication → Multi-Factor Auth (MFA)**:
   - Ensure **TOTP (App Authenticator)** enrollment and verification are **Enabled** for administrator accounts.
4. Go to **Authentication → URL Configuration**:
   - Set **Site URL** to your canonical `APP_BASE_URL` (or `http://localhost:8080` during local testing).
   - Add approved **Redirect URLs**:
     - `http://localhost:8080/student/reset-password.html`
     - `https://<your-domain>.vercel.app/student/reset-password.html`

## Step 13: Verify Project Connectivity
1. Temporarily test read-only public connectivity locally by opening browser DevTools Console on `http://localhost:8080/index.html` after setting `window.__SARVAM_PUBLIC_CONFIG__ = { url: 'https://<ref>.supabase.co', publishableKey: '<your-publishable-key>' }` in the console (or in local config during Phase 09) and running:
   ```js
   const mod = await import('./js/supabase-client.js');
   console.log(await mod.checkPublicDatabaseConnection());
   ```
2. Confirm it returns `{ configured: true, connected: true, message: "Connected to SARVAM 2027 (Asia/Kolkata)." }`.
3. Also verify the secret-key safety guard works (without using your real secret key):
   ```js
   mod.isForbiddenPrivilegedKey('sb_secret_example'); // returns true (rejected!)
   ```

## Step 14: Prepare for Phase 09 (Authentication Implementation)
Before starting Phase 09, ensure:
- All 10 SQL migrations have succeeded with `0` errors.
- Public signups are **OFF** and minimum password length is **`12`**.
- TOTP MFA is **ON**.
- Your Brevo verified sender domain/email is ready for Phase 09 OTP & recovery email integration (do not connect Brevo or onboard accounts until Phase 09 begins).
