# SARVAM 2027 — Phase 07 Final Frontend Audit, Debugging & Optimization Report

**Institution**: Government Polytechnic College, Ezhukone  
**Project**: SARVAM 2027 — Official Arts Festival Portal  
**Stack**: HTML5, Plain CSS3, Vanilla JavaScript (ES Modules) — Zero Frameworks / Zero Runtime Dependencies  
**Audit Scope**: Phases 01–06 Complete Frontend (`public/`, `.env.example`, `.gitignore`, `docs/`, `README.md`)

---

## 1. Completed Frontend Pages (41 Pages Total)

### A. Public Website (`8` Pages — Desktop + Mobile PWA Layouts)
| Page | Path | Controller & Styles |
| --- | --- | --- |
| Homepage | `public/index.html` | `public/js/home.js`, `public/js/scoreboard.js`, `public/css/pages/home.css` |
| Events & Programme Modal | `public/events.html` | `public/js/pages/events.js`, `public/css/public-pages.css` |
| Live Scoreboard | `public/live-score.html` | `public/js/pages/live-score.js`, `public/js/scoreboard.js` |
| Official Results | `public/results.html` | `public/js/pages/results.js` |
| Festival Gallery | `public/gallery.html` | `public/js/pages/gallery.js` |
| About SARVAM 2027 | `public/about.html` | `public/js/pages/about.js` |
| Event Schedule | `public/schedule.html` | `public/js/pages/schedule.js` |
| Official Announcements | `public/announcements.html` | `public/js/pages/announcements.js` |

### B. Student Authentication (`6` Pages — Desktop + Mobile Layouts)
| Page | Path | Access Mode |
| --- | --- | --- |
| Student Login | `public/student/login.html` | Public entry (PRN, Password, Show/Hide, Forgot Password, Homepage link, first-login note only) |
| Forgot Password | `public/student/forgot-password.html` | Public PRN recovery request (privacy-preserving, no email leak) |
| OTP Verification | `public/student/verify-otp.html` | Protected stage (`<fieldset disabled>` until backend OTP session exists) |
| First-Time Account Activation | `public/student/activate-account.html` | Protected stage (`<fieldset disabled>` until backend OTP verification completes) |
| Reset Password | `public/student/reset-password.html` | Protected stage (`<fieldset disabled>` until backend recovery session verified) |
| Standalone Change Password | `public/student/change-password.html` | Unlinked legacy auth template (`<fieldset disabled>`); operational route lives at `student/privacy-security.html` |

### C. Student Portal (`9` Pages — Desktop Sidebar + Mobile Bottom Nav + AI Assistant)
| Page | Path | AI Assistant Mounted |
| --- | --- | --- |
| Student Dashboard | `public/student/dashboard.html` | Yes |
| Available Programmes | `public/student/programmes.html` | Yes |
| My Participation | `public/student/participation.html` | Yes |
| My Schedule | `public/student/schedule.html` | Yes |
| My Scores | `public/student/scores.html` | Yes |
| My Certificates | `public/student/certificates.html` | Yes |
| Notifications | `public/student/notifications.html` | Yes |
| My Profile | `public/student/profile.html` | Yes |
| Privacy & Security (Change Password) | `public/student/privacy-security.html` | Excluded (sensitive password screen) |

### D. Faculty Administration Dashboard (`18` Pages — Desktop-Only `1024px+`, Narrow Guard `<1024px`, Zero AI Assistant)
- `public/admin/login.html` (Administrator Email + Password Login)
- `public/admin/mfa.html` (Supabase TOTP QR & 6-Digit Authenticator Challenge — locked behind `<fieldset disabled>`)
- `public/admin/dashboard.html` (Overview KPIs, Standings, Quick Actions)
- `public/admin/students.html` (Student Directory, All 12 Management Controls, Add/Edit/View/Delete Modals, Bulk RFC-4180 CSV Validator)
- `public/admin/programmes.html` (Programmes & Categories Management)
- `public/admin/registrations.html` (Individual & Group Registration Approval Workflow)
- `public/admin/schedule.html` (Venue & Timing Assignment + Client-Side Time-Order Conflict Check)
- `public/admin/attendance.html` (Programme Attendance Tracking)
- `public/admin/results.html` (Draft/Publish Results, Live Standings & Audit-Reason Score Corrections)
- `public/admin/certificates.html` (Eligibility Rules & Dynamic Placeholder Configuration)
- `public/admin/gallery.html` (Local Image Type/5 MB Validation & Album Publishing)
- `public/admin/announcements.html` (Circulars & Priority Announcements)
- `public/admin/notifications.html` (Targeted Student & Department Alerts)
- `public/admin/email.html` (Brevo Transactional Email Template Editor & Live Preview)
- `public/admin/import-export.html` (CSV Template Download & Data Export Centre)
- `public/admin/audit-logs.html` (Immutable Administrative Audit Trail Viewer)
- `public/admin/system-status.html` (Honest Service Integration Readiness View)
- `public/admin/settings.html` (Festival Configuration & Registration Deadlines)

---

## 2. Bugs & Hygiene Issues Discovered

1. **Credential Hygiene Issue in `.env.example` (Line 14)**: `.env.example` contained a concrete account-specific `@smtp-brevo.com` login identifier instead of a generic placeholder.
2. **Mobile Horizontal Overflow on `public/student/scores.html` (`320px–430px`)**: In `public/css/student-portal.css`, `@media (max-width: 959px)` reset `.portal-layout` and `.portal-grid-scores` to `grid-template-columns: 1fr` (which resolves to `minmax(auto, 1fr)`), preventing `.portal-card` from shrinking below the intrinsic `469px` table width and causing horizontal page overflow on narrow mobile viewports.
3. **Stale `Admin Login` / `Admin Portal` Buttons on Student Auth Headers**: All 6 student authentication HTML headers and mobile drawers still used `data-upcoming="admin"` buttons from Phase 03 instead of linking to `../admin/login.html` (implemented in Phase 05).
4. **CSV Malformed-Record Edge Cases & 3-Stage Pipeline Visibility**: `parseCsvMatrix()` in `public/js/admin-csv.js` did not explicitly reject unclosed double quotes at EOF, stray unescaped characters after a closing quote, duplicate column headings, or per-row column-count mismatches (`cells.length !== rawHeaders.length`), and the CSV summary panel lacked separate badges distinguishing Parse vs Validation vs Database Provisioning status.
5. **Implicit Individual Student Row Controls in Zero-Record State**: While bulk deactivation, bulk deletion, individual deletion, add, edit, CSV import/template, and export buttons were visible on `public/admin/students.html`, individual `View Student`, `Deactivate Student`, and `Reactivate Student` controls were only described in text while the table held `0` rows.
6. **Missing Keyboard Skip-Navigation Links on Admin Pages & Minor Copy Drift**: All 18 `public/admin/*.html` pages lacked a `.skip-link` anchor, `.auth-wave-backdrop` decorative images lacked explicit `width`/`height` attributes, `.gitignore` did not exclude local `.zip`/reference packs, and several pending-backend banners still referenced older 6-phase numbering (`Phase 01`, `Phase 04`, `Phase 05`, `Phase 06`).

---

## 3. Bugs Corrected

1. **Sanitized `.env.example` & Strengthened `.gitignore`**: Replaced line 14 of `.env.example` with `BREVO_SMTP_USER=your-brevo-smtp-login@smtp-brevo.com` and updated `.gitignore` to exclude `design-references/`, `*.zip`, `SARVAM_2027_Requirements_Editorial.pdf`, and `*.tmp` alongside `.env*` and `*.csv`.
2. **Resolved Mobile Overflow on `public/student/scores.html`**: Updated `@media (max-width: 959px)` in `public/css/student-portal.css` to use `grid-template-columns: minmax(0, 1fr)` on `.portal-layout`, `.portal-grid-2`, `.portal-grid-scores`, `.quick-actions-grid`, and `.profile-fields-grid`, plus `min-width: 0` on `.portal-card`, keeping table overflow contained inside `.portal-table-wrap`.
3. **Wired Student Auth Header/Drawer Admin Links**: Replaced `data-upcoming="admin"` buttons on all 6 `public/student/*.html` auth screens with `<a href="../admin/login.html">`, while keeping `public/student/login.html` strictly free of any links to OTP, activation, reset, change-password, or student dashboard pages.
4. **Hardened RFC-4180 CSV Parser & Added 3-Stage Pipeline Badges**: Implemented `parseCsvWithDiagnostics()` in `public/js/admin-csv.js` to catch unclosed quotes at EOF, unescaped mid-field/post-quote characters, duplicate headers, and row column-count mismatches, and added explicit stage pills (`1. CSV Parse`, `2. CSV Validation`, `3. Database Provisioning: Not Provisioned (Backend Pending)`) in `public/admin/students.html` and `public/js/pages/admin-students.js`.
5. **Exposed All 12 Mandatory Student Management Controls**: Added interactive `View Student`, `Deactivate Student`, and `Reactivate Student` controls and modals in `public/admin/students.html` and `public/js/pages/admin-students.js`, clearly contrasting reversible deactivation against permanent deletion.
6. **Added Admin Skip Links, Wave Image Dimensions & Unified Pending Copy**: Prepended `<a class="skip-link" href="#admin-main">Skip to main content</a>` in `public/js/admin-shell.js` and on `public/admin/{login,mfa}.html`, added explicit `width="1440" height="320"` attributes to `.auth-wave-backdrop`, and standardized backend-pending notices across HTML/JS files.

---

## 4. Files Modified in Phase 07

- **Configuration & Documentation**: `.env.example`, `.gitignore`, `README.md`, `docs/ARCHITECTURE.md`, `docs/FRONTEND_AUDIT_PHASE07.md`
- **Public HTML**: `public/index.html`, `public/live-score.html`
- **Student Auth HTML (`6`)**: `public/student/login.html`, `public/student/forgot-password.html`, `public/student/verify-otp.html`, `public/student/activate-account.html`, `public/student/reset-password.html`, `public/student/change-password.html`
- **Student Portal HTML (`8`)**: `public/student/dashboard.html`, `public/student/programmes.html`, `public/student/participation.html`, `public/student/schedule.html`, `public/student/scores.html`, `public/student/certificates.html`, `public/student/notifications.html`, `public/student/profile.html`
- **Faculty Admin HTML (`3`)**: `public/admin/login.html`, `public/admin/mfa.html`, `public/admin/students.html`
- **Stylesheets (`1`)**: `public/css/student-portal.css`
- **JavaScript Modules (`15`)**: `public/js/config.js`, `public/js/ai-assistant.js`, `public/js/auth-utils.js`, `public/js/student-shell.js`, `public/js/admin-shell.js`, `public/js/admin-csv.js`, `public/js/pages/events.js`, `public/js/pages/live-score.js`, `public/js/pages/auth-login.js`, `public/js/pages/auth-forgot.js`, `public/js/pages/auth-otp.js`, `public/js/pages/auth-activate.js`, `public/js/pages/auth-reset.js`, `public/js/pages/auth-change-password.js`, `public/js/pages/student-programmes.js`, `public/js/pages/student-privacy-security.js`, `public/js/pages/admin-students.js`

---

## 5. Desktop Testing Results

**Environment**: Local Node HTTP static server (`127.0.0.1`) + Headless Google Chrome `158.0.8127.108` via Chrome DevTools Protocol (Windows 10/11 x64).

- **Widths Tested**: `1024px`, `1280px`, `1366px`, `1920px` across all **41** routes (`23` public/student routes + `18` faculty admin routes = `164` desktop route-viewport combinations), plus visual screenshot verification at `1366×768`, `1440×900`, and `1920×1080`.
- **Horizontal Overflow**: `0` failures (`scrollWidth <= innerWidth` across all `164` desktop combinations).
- **Console & Network**: `0` runtime JavaScript exceptions, `0` console errors, `0` HTTP 4xx/5xx local asset failures, `0` broken images (`naturalWidth > 0` verified on every visible `<img>`).
- **Homepage Visual Verification**: Confirmed exact approved composition — blended GPC Ezhukone photograph (`assets/hero/college-blended.png`), Kathakali + burgundy ribbons composite (`assets/hero/kathakali-ribbons-composite.png`), soft blush circular backdrop, Playfair Display + Poppins hierarchy, rounded `0`-score Live Scoreboard (`CHE: 0`, `EE: 0`, `ME: 0` with no false ranking medals), `0` unpublished statistics, and bottom corner waves (`corner-left.png`, `corner-right.png`). Exclusivity check confirmed Kathakali and college photo appear nowhere outside `public/index.html`.
- **Admin Dashboard**: Confirmed all 18 admin routes render cleanly on `1024px–1920px`, highlight active sidebar items, collapse/expand sidebar smoothly, exclude the AI assistant, and present all 12 mandatory Student Management controls and safeguard modals.

---

## 6. Mobile Testing Results

**Environment**: Headless Google Chrome `158.0.8127.108` mobile & tablet viewport emulation (`mobile: true` for `<768px`).  
*Coverage Disclosure*: Testing was conducted using Chrome DevTools device/viewport emulation on Windows; physical iPhone (iOS Safari) and Android handset testing has not yet been executed and is recommended prior to public launch.

- **Widths Tested**: `320px`, `360px`, `375px`, `390px`, `414px`, `430px`, `768px` across all **23** Public Website, Student Auth, and Student Portal pages (`161` mobile/tablet route-viewport combinations), plus `<1024px` (`768px`) check across all **18** Admin pages.
- **Horizontal Overflow (Post-Fix Regression Run)**: `0` failures across all `161` mobile/tablet combinations (`0 / 325` total combinations across desktop + mobile).
- **Mobile Navigation & Touch Layout**: Dedicated mobile hero layout, slide-over mobile drawer (`Escape` + backdrop close + focus restoration), and fixed 5-item bottom navigation bar verified down to `320px`.
- **AI Assistant Mobile Positioning**: Verified across all 16 assistant-enabled pages at `320px–768px` — `0` bounding-box overlaps between `#sarvam-ai-fab` and `.mobile-bottom-nav`; opening `#sarvam-ai-panel` transitions cleanly into a mobile bottom sheet with safe-area padding (`env(safe-area-inset-bottom)`).
- **Admin Narrow-Screen Policy**: Confirmed all 18 `public/admin/*.html` pages hide `.admin-app` below `1024px` and display the polite *"Desktop or Laptop Recommended"* card with a working *Return to Public Website* action.

---

## 7. CSV Validation Test Results

Executed in Headless Chrome against the live DOM controller on `public/admin/students.html` and `public/js/admin-csv.js` using isolated in-memory `File` / `DataTransfer` payloads (**0 synthetic CSV files written to the project workspace**):

| Test Case | Input Characteristics | Expected Result | Actual Result |
| --- | --- | --- | --- |
| Blank CSV Template | `downloadBlankStudentCsvTemplate()` | Exact header `prn,full_name,department,semester,email` with 0 sample rows | **PASS** |
| `605`-Row Mixed Synthetic Suite | UTF-8 BOM (`\uFEFF`), reordered columns (`email,semester,prn,full_name,department`), quoted commas (`"StudentSurname 5, FullName"`), mixed `\r\n` & `\n`, trailing blank lines, leading-zero PRNs (`00000001`), `595` valid rows (`CHE`/`EE`/`ME`, `1–6` & `S1–S6`) + `10` intentional error rows | `605` parsed, `595` valid, `10` invalid (`1` empty PRN, `1` empty name, `1` dup PRN, `1` dup email, `1` bad email, `1` unapproved dept `CE`, `1` bad sem `S8`, `1` spaced PRN, `1` extra column, `1` stray chars after closing quote); leading zero `00000001` preserved | **PASS** (`605` total / `595` valid / `10` invalid / `0` storage keys) |
| Missing Required Heading | Header missing `email` | Fatal error naming missing `email` column | **PASS** |
| Malformed Unclosed Quote | Unclosed `"` on data row | Fatal malformed syntax error with line number | **PASS** |
| Oversized File (`> 5 MB`) | `5 MB + 1 KB` metadata | Fatal `5 MB` file-size limit error | **PASS** |
| Excessive Row Count (`> 1,000`) | `1,005` student rows | Fatal `1000` single-upload row-limit error | **PASS** |
| Clean `600`-Row Benchmark | `600` valid quoted UTF-8 rows | `parsed: true`, `validated: true`, `provisionedInDatabase: false` | **PASS** (**`2.4 ms`** parse + validation) |
| Storage & State Distinction | `localStorage` / `sessionStorage` + 3-stage UI badges | `0` keys stored; UI displays `1. CSV Parse: Parsed`, `2. CSV Validation`, and `3. Database Provisioning: Not Provisioned (Backend Pending)` | **PASS** |

---

## 8. Performance Findings

Measured via Navigation Timing API, `PerformanceObserver` (`layout-shift`), and Chrome DevTools `Performance.getMetrics` at `1366×900` over local HTTP:

| Route | DOMContentLoaded | Load Event | Requests | CLS | DOM Nodes | JS Heap Used |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `/index.html` | `240.6 ms` | `264.0 ms` | `45` | **`0.0000`** | `8,026` | `13.59 MB` |
| `/events.html` | `172.7 ms` | `217.1 ms` | `45` | **`0.0000`** | `8,924` | `14.32 MB` |
| `/live-score.html` | `177.7 ms` | `184.5 ms` | `35` | **`0.0000`** | `9,790` | `15.03 MB` |
| `/student/login.html` | `152.9 ms` | `154.1 ms` | `28` | **`0.0000`** | `10,269` | `13.05 MB` |
| `/student/dashboard.html` | `196.4 ms` | `198.8 ms` | `29` | **`0.0000`** | `7,331` | `10.86 MB` |
| `/admin/students.html` | `107.4 ms` | `122.4 ms` | `20` | **`0.0000`** | `8,179` | `11.57 MB` |

- **Zero Layout Shift (`CLS = 0.0000`)**: Every visible `<img>` across all 41 HTML files declares explicit `width` and `height` dimensions, tabular numerals (`font-variant-numeric: tabular-nums`) are applied to all counters/scores, and critical hero artwork uses `fetchpriority="high"` without lazy-loading while footer/below-the-fold category images use `loading="lazy"` and `decoding="async"`.
- **Lightweight Motion**: Animations use GPU-composited `transform` and `opacity` only (`cubic-bezier(0.22, 1, 0.36, 1)`), `IntersectionObserver` unobserves elements immediately after reveal, admin tables skip scroll-reveal observers completely, and `prefers-reduced-motion: reduce` disables non-essential motion globally.

---

## 9. Security & Credential Audit Findings

- **Credential Exposure Scan**: Scanned all HTML, CSS, JS, JSON, Markdown, and `.env.example` files for API keys, JWTs, service-role keys, Brevo keys, Gemini keys, and SMTP credentials.
  - **Finding Remediated**: `.env.example` (line 14) previously contained a concrete Brevo SMTP login username identifier (value intentionally omitted from this report). It has been replaced with a generic placeholder (`your-brevo-smtp-login@smtp-brevo.com`). **Action Recommended**: If that Brevo SMTP account is active, rotate its SMTP key/password before production backend setup.
  - **Deployable `public/` Directory**: `0` secrets, `0` hardcoded passwords, `0` OTP codes, `0` student PII records, and `0` `.csv` files exist anywhere inside `public/`.
- **DOM & Storage Safety**: Static and runtime checks confirmed `0` executable calls to `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval`, `console.log`, `localStorage`, or `sessionStorage`. All dynamic UI rendering uses `document.createElement` and `textContent`.
- **Authentication Surface Hardening**:
  - `public/student/login.html` exposes **only** PRN, Password, Show/Hide toggle, Login button, Forgot Password link, informational first-login instructions, and Return to Homepage (plus standard public site header links).
  - Direct URL navigation (including spoofed query parameters such as `?access_token=spoofed&type=recovery` or `?token=fake123`) to `verify-otp.html`, `activate-account.html`, `reset-password.html`, `change-password.html`, `privacy-security.html`, and `admin/mfa.html` keeps every form locked via `<fieldset disabled>`.
- **Important Security Caveat**: Frontend form locks and route separation are UX safeguards only. True application security is **not complete** until Supabase Auth, server-side OTP/recovery validation, TOTP MFA enforcement, PostgreSQL Row Level Security (RLS), and Edge Function rate limiting are implemented and tested in the backend phase.

---

## 10. Missing External Assets

No unauthorized AI replacements were generated. The following optional/future assets were not present in the supplied asset packs and are documented transparently:

1. **Self-Hosted WOFF2 Font Files (`Playfair Display` & `Poppins`)**: `public/assets/fonts/` was not supplied; all 41 pages currently load the exact approved weights (`Playfair Display` 600/700/800, `Poppins` 400/500/600/700) from Google Fonts with `preconnect` and `display=swap`.
2. **Official GPC Ezhukone Institutional Emblem Vector**: Official SARVAM monogram emblems (`public/assets/branding/app-icon.svg` and `logo.svg`) are used consistently; if an official government college crest SVG is supplied later, it can drop directly into `.brand-mark`.
3. **Official PDF Certificate Artwork Template**: Required during the certificate backend phase (`admin/certificates.html` and `student/certificates.html` already prepare dynamic `{{student_name}}` and `{{programme_name}}` placeholders without generating fake PDFs).
4. **Dedicated Banner Illustrations for `schedule.html` & `announcements.html`**: Intentionally rendered with clean typographic banners using `assets/hero/waves.svg` per Phase 02 Section 11/12 rules rather than inventing unapproved illustrations.

---

## 11. Remaining Frontend Issues (By Severity)

- **Critical**: **None (`0`)**
- **High**: **None (`0`)** *(Note: All backend authentication, database persistence, RLS, email delivery, and AI responses are pending by phase boundary rather than frontend defects.)*
- **Medium**:
  1. **Physical Mobile Device Verification Pending**: Responsive layouts passed across `320px–1920px` in Headless Chrome CDP emulation, but real iPhone (iOS Safari) and Android Chrome hardware checks should be performed once deployed to a staging preview URL.
  2. **PWA Service Worker Deferred to Designated Integration Phase**: `public/manifest.webmanifest`, app icons (`180`, `192`, `512`, maskable), `theme-color`, and safe-area CSS are complete, but `sw.js` registration and offline installability testing remain deferred to the PWA integration phase (must strictly exclude auth, private student data, and private certificates from caching).
  3. **External Google Fonts Dependency**: Until local `.woff2` files for `Playfair Display` and `Poppins` are placed in `public/assets/fonts/`, offline environments fall back to system serif/sans-serif stacks.
- **Low**:
  1. **Unreferenced Legacy Hero Variants in `public/assets/hero/`**: `college-original.jpg`, `college-original.webp`, `kathakali-desktop.webp`, and `kathakali-mobile.webp` were superseded by `college-blended.png` and `kathakali-ribbons-composite.png` in Phase 01 Final Correction and retained non-destructively.
  2. **Unlinked `public/student/change-password.html` File**: Retained non-destructively with `<fieldset disabled>`; authenticated password changes operate exclusively through `public/student/privacy-security.html` (`Profile → Privacy & Security`).

---

## 12. Backend Integration Inventory (All 19 Modules)

| # | Module | Existing Frontend Files | Existing Rendering / Validation Functions | Required Backend Operations | Required Authorization Checks | Missing Functionality (To Implement in Backend Phase) | Relevant Dependencies |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | **Authentication** | `public/student/login.html`, `public/admin/login.html`, `public/js/auth-utils.js`, `public/js/pages/auth-login.js`, `public/js/pages/admin-login.js` | `validatePRN()`, `validateRequiredPassword()`, `renderAuthAlert()`, `setFormSubmitting()` | PRN-to-account lookup RPC/Edge Function, `supabase.auth.signInWithPassword()`, session cookie/token management, sign-out | Verify account `status = 'active'`; separate `student` vs `faculty_admin` roles; rate-limit failed attempts | Live Supabase client module, session guard middleware, post-login stage routing | Supabase Auth, PostgreSQL RLS |
| 2 | **First-Time Account Activation** | `public/student/activate-account.html`, `public/js/pages/auth-activate.js`, `public/js/auth-utils.js` | `initActivateAccountPage()`, `evaluatePasswordStrength()`, `validateNewPasswordPair()` | Replace temporary password via `supabase.auth.updateUser()`, set `is_activated = true` & `activated_at` | Require authenticated pre-activation session **and** `email_otp_verified = true` server-side | Unlock `#activate-form-fieldset` only after verified OTP stage; redirect to `student/dashboard.html` on commit | Supabase Auth, `students` table RLS |
| 3 | **Email OTP Verification** | `public/student/verify-otp.html`, `public/js/pages/auth-otp.js` | `initOtpVerificationPage()`, 6-digit paste/keyboard/autofill handlers, `formatTimer()` | Generate/hash 6-digit single-use OTP (5-min expiry, 60s resend cooldown, max attempt cap), send via Brevo, verify server-side | Require valid first-login PRN+temp-password session; enforce attempt & cooldown limits server-side | Server-masked email population (`#otp-masked-email`), live countdown sync with server `expires_at` | Supabase Edge Functions, Brevo Transactional Email |
| 4 | **Password Management** | `public/student/forgot-password.html`, `public/student/reset-password.html`, `public/student/privacy-security.html`, `public/js/pages/{auth-forgot,auth-reset,student-privacy-security}.js` | `initForgotPasswordPage()`, `initResetPasswordPage()`, `initStudentPrivacySecurityPage()`, `initPasswordStrengthUI()` | Generic PRN recovery email trigger, recovery token session exchange, re-authenticate current password before update, send security alert email | Recovery requires Supabase `PASSWORD_RECOVERY` session; Change Password requires active student session + current password verification | Wire recovery callback URL verification & current-password re-auth check | Supabase Auth, Brevo SMTP/API |
| 5 | **Administrator MFA** | `public/admin/mfa.html`, `public/js/pages/admin-mfa.js` | `initAdminMfaPage()`, 6-digit TOTP input group & `#admin-mfa-qr` container | `supabase.auth.mfa.enroll()`, `challenge()`, and `verify()` for TOTP (`aal2`) | Require `faculty_admin` role + `aal2` assurance level in RLS policies for all admin writes/deletes | Render SVG QR code from `mfa.enroll()` and unlock `#admin-mfa-fieldset` during `aal1 -> aal2` transition | Supabase Auth MFA (TOTP) |
| 6 | **Student Account Provisioning** | `public/admin/students.html`, `public/js/admin-csv.js`, `public/js/pages/admin-students.js` | `buildStudentFormModalContent()`, `parseCsvWithDiagnostics()`, `validateStudentCsv()`, `downloadBlankStudentCsvTemplate()` | Single & batched (~600-row) student Auth user + `students` profile creation, temporary password generation, duplicate PRN/email checks | Require `faculty_admin` (`aal2`); restrict `service_role` user creation strictly to Edge Function | Chunked batch import API call updating `#csv-progress-fill` and `#csv-stage-provisioned`, failed-row retry runner | Supabase Admin Auth API (Edge Function), PostgreSQL |
| 7 | **Student Deletion** | `public/admin/students.html`, `public/js/pages/admin-students.js` | Individual & Bulk Delete safeguard modals, Deactivate/Reactivate modals | Soft-deactivation (`status = 'deactivated'` + session revoke) and permanent deletion handling linked registrations/certificates while preserving published department scores | Require `faculty_admin` (`aal2`) + explicit confirmation + immutable `audit_logs` write | Server-side transactional delete/anonymize RPC + live table refresh | Supabase Edge Function, PostgreSQL Foreign Key / Trigger rules |
| 8 | **Programme Management** | `public/events.html`, `public/student/programmes.html`, `public/admin/programmes.html`, `public/js/data-service.js`, `public/js/pages/{events,student-programmes,admin-modules}.js` | `fetchEventsDirectory()`, `renderCategories()`, `renderProgrammes()`, `initProgrammesModule()` | CRUD on `categories` and `programmes` (individual/group size limits, rules, deadlines, optional thumbnail upload) | Public `SELECT` on published programmes; `INSERT/UPDATE/DELETE` restricted to `faculty_admin` (`aal2`) | Connect `data-service.js` & admin form submissions to `programmes` / `categories` tables and thumbnail bucket | Supabase PostgreSQL, Supabase Storage (`programme-thumbnails`) |
| 9 | **Registrations** | `public/student/programmes.html`, `public/student/participation.html`, `public/admin/registrations.html`, `public/js/student-data.js`, `public/js/pages/{student-programmes,student-participation}.js` | `fetchStudentParticipation()`, status filter chips (`7` statuses), policy/confirmation dialogs | Create/cancel student or team registration, enforce deadlines, max-events-per-student, group size, duplicate prevention, faculty approve/reject | Student RLS: `student_id = auth.uid()` (activated accounts only); Admin RLS: `faculty_admin` (`aal2`) | Live registration submission, team-member PRN lookup, cancellation window check, admin approval actions | Supabase PostgreSQL RLS & Database Constraints/RPC |
| 10 | **Attendance** | `public/admin/attendance.html`, `public/js/pages/admin-modules.js` | Programme/department filter toolbar & attendance table shell | Fetch approved roster per programme, mark `present` / `absent` / `participated`, lock attendance post-result | Restricted strictly to `faculty_admin` (`aal2`) | Populate programme roster rows and persist bulk/row attendance updates with audit entries | Supabase PostgreSQL (`registrations` / `attendance`) |
| 11 | **Scheduling** | `public/schedule.html`, `public/student/schedule.html`, `public/admin/schedule.html`, `public/js/pages/{schedule,student-schedule,admin-modules}.js` | `fetchPublicSchedule()`, `fetchStudentSchedule()`, `initScheduleModule()` (`checkTimeOrder()`) | Assign/update programme date, start/end time, stage/venue, and `scheduled`/`ongoing`/`rescheduled`/`completed` status; detect venue time overlaps | Public read on published schedule; personalized join for authenticated student; write restricted to `faculty_admin` (`aal2`) | Server-side venue overlap query and automatic student notification trigger on reschedule | Supabase PostgreSQL |
| 12 | **Published Results** | `public/results.html`, `public/student/scores.html`, `public/admin/results.html`, `public/js/pages/{results,student-scores,admin-modules}.js` | `fetchPublishedResults()`, `fetchStudentScores()`, `initResultsModule()` | Save draft placements (`1st`, `2nd`, `3rd`, grade/points), publish official results, generate official Results PDF | Public & students can read **only** `status = 'published'` results (drafts hidden via RLS); publish/edit restricted to `faculty_admin` (`aal2`) | Connect result entry form, winner lookup from participated roster, and server/client official PDF export | Supabase PostgreSQL RLS, PDF generator |
| 13 | **Department Scoring** | `public/index.html`, `public/live-score.html`, `public/admin/results.html`, `public/js/scoreboard.js`, `public/js/motion.js`, `public/js/pages/live-score.js` | `computeDepartmentStandings()` (tie-aware medal logic), `renderCompactScoreboard()`, `animateNumber()`, `animateProgressBar()` | Aggregate points strictly for `CHE`, `EE`, `ME` from published results; stream updates via Supabase Realtime; record audit reason (`>=10` chars) on manual corrections | Score aggregation derived server-side (view/trigger); manual correction RPC requires `faculty_admin` (`aal2`) + mandatory audit log | Subscribe `live-score.js` & `home.js` to Supabase Realtime channel on published standings view | Supabase PostgreSQL Views/Triggers, Supabase Realtime |
| 14 | **Certificates** | `public/student/certificates.html`, `public/admin/certificates.html`, `public/js/pages/{student-certificates,admin-modules}.js` | `fetchStudentCertificates()`, `initStudentCertificatesPage()`, dynamic placeholder preview | Generate participation & achievement PDFs onto supplied official template, store in **private** bucket, issue short-lived signed URLs | Ownership verified server-side (`certificate.student_id = auth.uid()` or `faculty_admin`); zero public bucket access | Official PDF template stamping Edge Function + signed download/preview URL endpoint | Supabase Storage (Private Bucket), PDF library in Edge Function |
| 15 | **Gallery** | `public/gallery.html`, `public/admin/gallery.html`, `public/js/pages/{gallery,admin-modules}.js` | `fetchGalleryMedia()`, responsive media grid, lightbox modal, `initGalleryModule()` (JPEG/PNG/WEBP <= 5 MB check) | Upload optimized photos/thumbnails & video metadata into albums, toggle public visibility, delete media | Public `SELECT` on published gallery records; upload/delete restricted to `faculty_admin` (`aal2`) | Connect file upload to Supabase Storage (`gallery`) and bind album/media queries in `data-service.js` | Supabase Storage, PostgreSQL (`gallery_albums`, `gallery_items`) |
| 16 | **Announcements** | `public/index.html`, `public/announcements.html`, `public/admin/announcements.html`, `public/js/pages/{announcements,admin-modules}.js` | `fetchAnnouncements()`, `renderHomeAnnouncements()`, category & important-badge filters | Create, edit, pin/highlight, publish, and archive official festival announcements | Public `SELECT` on published announcements; write restricted to `faculty_admin` (`aal2`) | Replace empty adapter return in `fetchAnnouncements()` with Supabase query & wire admin publish form | Supabase PostgreSQL (`announcements`) |
| 17 | **Notifications** | `public/student/notifications.html`, `public/admin/notifications.html`, `public/js/student-shell.js`, `public/js/pages/student-notifications.js` | `fetchStudentNotifications()`, unread badge counters (`[data-unread-badge]`), Read/Unread & category filters | Insert automated & faculty-broadcast notifications; update `read_at` per student (`Mark as Read`, `Mark All as Read`) | Student RLS: read/update `read_at` only where `recipient_id = auth.uid()`; broadcast insert restricted to `faculty_admin` (`aal2`) | Connect notification feed, unread count badge, and Realtime/polling updates | Supabase PostgreSQL (`notifications`), Supabase Realtime |
| 18 | **Brevo Email Delivery** | `public/admin/email.html`, `public/js/pages/admin-modules.js`, `.env.example` | `initEmailModule()` (live subject/body template preview), OTP/recovery/security notices | Send 6-digit OTPs, password recovery links, password-change security alerts, registration updates, and result notices; log delivery status | Invoked **exclusively** from server-side Supabase Auth SMTP / Edge Functions (`BREVO_API_KEY` never exposed to browser) | Configure Supabase custom SMTP + Edge Function transactional sender & delivery log table | Brevo SMTP / Transactional REST API, Supabase Edge Functions |
| 19 | **Gemini Assistant ("May I Help You")** | `public/css/ai-assistant.css`, `public/js/ai-assistant.js` | `initAiAssistant()`, suggested question chips, loading spinner, retry error card, 300-char sanitized input | Proxy user question through server-side Edge Function grounded strictly on public SARVAM 2027 festival data (events, schedule, rules, venues, live standings) | Public/student read-only context ONLY; strip/refuse credentials or private student PII; enforce IP/session rate limiting; keep `GEMINI_API_KEY` server-side | Create Edge Function endpoint and connect `handleSubmitQuestion()` in `public/js/ai-assistant.js` | Google Gemini API (via Supabase Edge Function / Cloudflare Pages Function) |

---

## 13. Local Execution Instructions

No build step or package installation is required to run the SARVAM 2027 frontend. Serve `public/` over any local HTTP server so ES modules resolve properly:

### Option A — Python 3 Built-in HTTP Server
```powershell
python -m http.server 8080 --directory public
```

### Option B — Node.js Static Server
```powershell
npx serve public -l 8080
```

Then open:
- **Public Homepage**: `http://localhost:8080/index.html`
- **Student Login**: `http://localhost:8080/student/login.html`
- **Student Portal (Unauthenticated Preview)**: `http://localhost:8080/student/dashboard.html`
- **Faculty Admin Login (Desktop `1024px+`)**: `http://localhost:8080/admin/login.html`
- **Faculty Student Management & CSV Validator**: `http://localhost:8080/admin/students.html`
