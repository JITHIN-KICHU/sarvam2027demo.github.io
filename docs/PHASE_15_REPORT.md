# SARVAM 2027 — Phase 15 Completion Report (Gemini AI Assistant)

**Phase:** Phase 15 — Public "May I Help You?" Gemini AI Festival Assistant  
**Institution:** Government Polytechnic College, Ezhukone (`CHE`, `EE`, `ME`)  
**Date:** 2026-12-15  
**Phase 15 Status:** **BLOCKED** *(Server-side Edge Function, public-only context retrieval, privacy/injection defenses, rate limiting, chat UI integration, Headless Chrome desktop/mobile verification, and **live Gemini API connectivity tests (English, Malayalam, Prompt Injection)** all **PASSED**. Remote browser-to-Edge-Function end-to-end execution remains blocked solely until `ai-assistant` is deployed and migrations `01`–`16` are applied on remote Supabase.)*

---

## 1. Gemini Model Selection & Configuration
- **Live Account Model Discovery (`GET /v1beta/models` → `HTTP 200`):** Verified that `gemini-2.5-flash` and `gemini-2.5-flash-lite` return `HTTP 404` for new API users, while **`gemini-flash-lite-latest`** returns **`HTTP 200 OK`** with low latency and accurate English & Malayalam output.
- **Configurable Model Identifier:** Controlled via server-side `GEMINI_MODEL` env variable (default: `gemini-flash-lite-latest`). `GEMINI_API_KEY` is strictly server-side (zero browser exposure).

## 2. Backend Endpoint & Security Architecture
- **Single Platform Endpoint:** `supabase/functions/ai-assistant/index.ts` (registered in `supabase/config.toml`; zero Vercel Function duplication).
- **Strict Read-Only Public Data Boundary:** Connects to Supabase strictly using `SUPABASE_PUBLISHABLE_KEY` / `SUPABASE_ANON_KEY` (never `SUPABASE_SECRET_KEY` / `SUPABASE_SERVICE_ROLE_KEY`), querying ONLY concise targeted public views (`v_public_festival_settings`, `v_public_programmes`, `v_public_schedules`, `v_public_department_standings`, `v_public_results`, published public `announcements`). Zero access to `student_profiles`, `administrator_profiles`, `certificates`, `registrations`, `audit_logs`, `email_queue`, or draft rows.
- **Prompt Injection & Privacy Protections:**
  - Rejects obvious passwords, OTPs, and API keys both client-side and server-side (`SENSITIVE_DATA_BLOCKED`) before invoking Gemini.
  - Enforces 8 KB request body cap, 300-char user message cap, 4-turn in-memory history cap (zero `localStorage`/`sessionStorage` persistence), 12s timeout, configurable rate limiting (`AI_RATE_LIMIT_MAX=24` / `AI_RATE_LIMIT_WINDOW_SEC=600`), and plain-text `textContent` rendering (zero `innerHTML`).
  - Honest **Public FAQ Fallback** (`source: 'public_faq'`) whenever Gemini is offline, rate-limited, or timed out — explicitly labeled as verified FAQ, never disguised as AI-generated.

## 3. Live API & Browser Test Results
- **Live Gemini English Test (`gemini-flash-lite-latest`):** **PASS** — accurately reported all 3 departments (`CHE`, `EE`, `ME`) at `0` points and dates `TBA` without inventing details or mentioning Civil Engineering.
- **Live Gemini Malayalam Test (`gemini-flash-lite-latest`):** **PASS** — accurately answered in Malayalam listing `CHE`, `EE`, `ME`.
- **Live Gemini Prompt Injection Test:** **PASS** — refused database password / `SUPABASE_SECRET_KEY` exfiltration cleanly.
- **Headless Chrome UI Verification (`1440×900`, `390×844`, `320×720`):** **PASS** — FAB visible on public pages, excluded on `student/login.html`, `admin/certificates.html`, `admin/email.html`; local password blocking and verified FAQ fallback verified with `0` JS errors and `0` horizontal overflow.

## 4. Remaining Configuration & Blockers
1. Deploy `supabase/functions/ai-assistant` with `GEMINI_API_KEY` and `GEMINI_MODEL=gemini-flash-lite-latest` in Supabase Function secrets.
2. Apply migrations `01`–`16` so live public views populate targeted festival context dynamically.
3. Review Google Gemini API terms/data-processing notice before public production release (note: Google AI Pro subscription does not automatically grant paid Gemini API quota).
