/**
 * SARVAM 2027 — Static Frontend & Browser-Safe Supabase Configuration
 * Contains only safe public metadata, approved public view/bucket identifiers,
 * and pending-integration notices.
 * NEVER store secret keys (`sb_secret_*`), `service_role` keys, passwords,
 * Brevo keys, or Gemini API keys in `public/` files.
 */

/**
 * Browser-safe Supabase connection slots (Phase 08 Foundation).
 * Populate with your project's public URL and `sb_publishable_*` (or legacy `anon`) key
 * during Phase 09+ integration, or inject via `<meta name="sarvam-supabase-*">`.
 * Protected strictly by PostgreSQL Row Level Security (RLS).
 */
export const SUPABASE_PUBLIC_CONFIG = Object.freeze({
  url: 'https://dbdcctzjxbsbkjpxvkly.supabase.co',
  publishableKey: 'sb_publishable_OW1eN_kUP5qce25bVqnGHw_jGdrLro1',
  schema: 'public',
  timezone: 'Asia/Kolkata',
});

/**
 * Allowlist of `security_invoker = true` public-safe database views (Migration 08).
 */
export const PUBLIC_SAFE_VIEWS = Object.freeze({
  festivalSettings: 'v_public_festival_settings',
  programmes: 'v_public_programmes',
  schedules: 'v_public_schedules',
  results: 'v_public_results',
  departmentStandings: 'v_public_department_standings',
  announcements: 'v_public_announcements',
  gallery: 'v_public_gallery',
});

/**
 * Logical Supabase Storage bucket identifiers (Migration 09).
 */
export const STORAGE_BUCKETS = Object.freeze({
  programmeMedia: 'programme-media',
  galleryMedia: 'gallery-media',
  certificateTemplates: 'certificate-templates',
  certificates: 'certificates',
});

export const FESTIVAL_INFO = Object.freeze({
  name: 'SARVAM 2027',
  subtitle: 'Arts Festival',
  college: 'Government Polytechnic College, Ezhukone',
  shortVenue: 'GPC Ezhukone',
  tagline: 'A celebration of talent, creativity and campus culture.',
});

/**
 * Exactly three official participating departments.
 */
export const OFFICIAL_DEPARTMENTS = Object.freeze([
  {
    code: 'CHE',
    name: 'Computer Hardware Engineering',
    shortName: 'Computer Hardware',
  },
  {
    code: 'EE',
    name: 'Electrical Engineering',
    shortName: 'Electrical Engineering',
  },
  {
    code: 'ME',
    name: 'Mechanical Engineering',
    shortName: 'Mechanical Engineering',
  },
]);

/**
 * Default programme categories mapped to supplied artwork assets.
 * Admin-created categories added later in Phase 05 automatically merge with
 * these and fall back to assets/category-art/default.svg when no artwork is set.
 */
export const PROGRAMME_CATEGORIES = Object.freeze([
  { slug: 'music', name: 'Music', art: 'assets/category-art/music.webp', icon: 'assets/icons/music.svg' },
  { slug: 'dance', name: 'Dance', art: 'assets/category-art/dance.webp', icon: 'assets/icons/art.svg' },
  { slug: 'drama', name: 'Drama', art: 'assets/category-art/drama.webp', icon: 'assets/icons/film.svg' },
  { slug: 'fine-arts', name: 'Fine Arts', art: 'assets/category-art/fine-arts.webp', icon: 'assets/icons/art.svg' },
  { slug: 'literary', name: 'Literary', art: 'assets/category-art/literary.webp', icon: 'assets/icons/book.svg' },
  { slug: 'other', name: 'Other Events', art: 'assets/category-art/other.webp', icon: 'assets/icons/trophy.svg' },
]);

export const DEFAULT_CATEGORY_ART = 'assets/category-art/default.svg';

/**
 * Festival objectives displayed on the About page (matching approved reference).
 */
export const FESTIVAL_OBJECTIVES = Object.freeze([
  {
    title: 'Showcase Talent',
    description: 'Provide a platform for student creativity.',
    icon: 'assets/icons/users.svg',
  },
  {
    title: 'Promote Culture',
    description: 'Preserve and celebrate our rich art & heritage.',
    icon: 'assets/icons/art.svg',
  },
  {
    title: 'Build Unity',
    description: 'Strengthen friendship and collaboration.',
    icon: 'assets/icons/users.svg',
  },
  {
    title: 'Encourage Excellence',
    description: 'Recognize and reward outstanding performances.',
    icon: 'assets/icons/trophy.svg',
  },
]);

/**
 * Honest notices for destinations and actions pending backend integration.
 */
export const UPCOMING_DESTINATIONS = Object.freeze({
  'student-login': {
    phase: 'Backend Authentication Pending',
    title: 'Backend Authentication Pending',
    message:
      'The student authentication interface is live at student/login.html and will connect to Supabase Auth and Brevo during backend integration.',
  },
  certificates: {
    phase: 'Authenticated Student Session Required',
    title: 'Certificate Wallet Requires Sign-In',
    message:
      'Personalized festival certificate downloads require signing in through the Student Login portal once Supabase authentication and private ownership-verified certificate delivery are connected during backend integration.',
  },
  profile: {
    phase: 'Authenticated Student Session Required',
    title: 'Student Profile Requires Sign-In',
    message:
      'Personal student profiles, participation records, and scores require signing in through Student Login once Supabase authentication is connected during backend integration.',
  },
  admin: {
    phase: 'Faculty Admin Authentication Pending',
    title: 'Faculty Administration Requires Sign-In',
    message:
      'The desktop faculty administration portal is available at admin/login.html and will enforce Supabase Auth and TOTP multi-factor verification during backend integration.',
  },
  registration: {
    phase: 'Backend Registration Pending',
    title: 'Event Registration Unavailable',
    message:
      'Online programme registration requires an authenticated student session and server-side eligibility validation during backend integration.',
  },
  'results-pdf': {
    phase: 'Backend Document Export Pending',
    title: 'PDF Export Unavailable',
    message:
      'Official results PDF generation will be enabled once faculty-approved results are published from the backend.',
  },
});
