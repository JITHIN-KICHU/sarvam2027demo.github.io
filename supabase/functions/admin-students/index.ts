/**
 * SARVAM 2027 — Faculty Student Management & Bounded Bulk CSV Provisioning Edge Function (Phase 10)
 * Government Polytechnic College, Ezhukone
 *
 * Endpoint: POST /functions/v1/admin-students
 *
 * SECURITY & AUTHORIZATION BOUNDARY:
 * - Every request independently verifies:
 *     1. Valid Supabase Auth JWT (`adminClient.auth.getUser(jwt)`)
 *     2. Authentication Assurance Level 2 (`aal === 'aal2'` — verified TOTP MFA)
 *     3. Active trusted `public.administrator_profiles` record
 * - Students, anonymous visitors, deactivated administrators, and `aal1` non-MFA admins
 *   are rejected with HTTP 401/403 before any privileged operation executes.
 * - Initial student temporary credential is read strictly from server-only environment secret
 *   `STUDENT_INITIAL_TEMP_PASSWORD` (min 12 chars), NEVER exposed in browser JS, profile tables,
 *   audit logs, import reports, or CSV exports.
 * - Zero emails are sent during CSV import or account creation (provisioning and activation are separate).
 */

import { createClient } from 'npm:@supabase/supabase-js@2';
import { dispatchSecurityEmail, escapeHtml, isBrevoConfigured } from '../_shared/brevo.ts';
import { jsonResponse, resolveCorsHeaders } from '../_shared/cors.ts';
import { decodeJwtPayload, maskEmailAddress, sha256Hex } from '../_shared/crypto.ts';
import {
  normalizeDepartmentCode,
  normalizeSemesterCode,
  serializeSafeCsv,
  validateServerStudentCsv,
} from '../_shared/csv.ts';

const VALID_DEPARTMENTS = new Set(['CHE', 'EE', 'ME']);
const VALID_SEMESTERS = new Set(['S1', 'S2', 'S3', 'S4', 'S5', 'S6']);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const DEFAULT_BATCH_SIZE = 20;
const MAX_BATCH_SIZE = 25;
const BATCH_CONCURRENCY = 3;

interface VerifiedAdminContext {
  authUserId: string;
  adminId: string;
  fullName: string;
  email: string;
  adminRole: string;
}

function getServerEnv() {
  const supabaseUrl = (Deno.env.get('SUPABASE_URL') || '').trim().replace(/\/+$/, '');
  const secretKey = (
    Deno.env.get('SUPABASE_SECRET_KEY') ||
    Deno.env.get('SB_SECRET_KEY') ||
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ||
    ''
  ).trim();
  const publishableKey = (
    Deno.env.get('SUPABASE_PUBLISHABLE_KEY') ||
    Deno.env.get('SB_PUBLISHABLE_KEY') ||
    Deno.env.get('SUPABASE_ANON_KEY') ||
    ''
  ).trim();
  const initialTempPassword = (Deno.env.get('STUDENT_INITIAL_TEMP_PASSWORD') || '').trim();
  const appBaseUrl = (Deno.env.get('APP_BASE_URL') || 'http://localhost:8080').trim().replace(/\/+$/, '');

  return { supabaseUrl, secretKey, publishableKey, initialTempPassword, appBaseUrl };
}

function isValidProvisioningSecret(secret: string): boolean {
  if (!secret || secret.length < 12 || secret.length > 256) return false;
  if (/replace_with|placeholder|changeme|example/i.test(secret)) return false;
  return true;
}

function extractBearerJwt(req: Request): string {
  const raw = req.headers.get('authorization') || '';
  if (!/^Bearer\s+/i.test(raw)) return '';
  return raw.replace(/^Bearer\s+/i, '').trim();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// deno-lint-ignore no-explicit-any
async function requireMfaVerifiedAdmin(
  req: Request,
  // deno-lint-ignore no-explicit-any
  adminClient: any
): Promise<{ admin: VerifiedAdminContext | null; errorResponse: Response | null }> {
  const jwt = extractBearerJwt(req);
  if (!jwt) {
    return {
      admin: null,
      errorResponse: jsonResponse(req, 401, {
        code: 'SESSION_REQUIRED',
        message: 'Faculty administrator authentication session required.',
      }),
    };
  }

  const { data: userData, error: userErr } = await adminClient.auth.getUser(jwt);
  if (userErr || !userData?.user) {
    return {
      admin: null,
      errorResponse: jsonResponse(req, 401, {
        code: 'SESSION_REQUIRED',
        message: 'Your administrator session is invalid or expired. Please sign in again.',
      }),
    };
  }

  const claims = decodeJwtPayload(jwt);
  const aal = String(claims.aal || 'aal1');

  const { data: adminProfile, error: profErr } = await adminClient
    .from('administrator_profiles')
    .select('id, full_name, email, admin_role, account_status')
    .eq('auth_user_id', userData.user.id)
    .maybeSingle();

  if (profErr) {
    const isPermErr = String((profErr as { code?: string })?.code || '') === '42501';
    return {
      admin: null,
      errorResponse: jsonResponse(req, 503, {
        code: isPermErr ? 'DATABASE_PERMISSION_ERROR' : 'DATABASE_UNAVAILABLE',
        message: isPermErr
          ? 'Database service_role grants are missing for administrator verification. Apply Migration 17 explicit grants.'
          : 'Administrator role registry is not initialized on the database yet.',
      }),
    };
  }

  if (!adminProfile || adminProfile.account_status !== 'active') {
    return {
      admin: null,
      errorResponse: jsonResponse(req, 403, {
        code: 'ADMIN_AUTHORIZATION_REQUIRED',
        message: 'Unauthorized account: active faculty administrator privileges are required.',
      }),
    };
  }

  if (aal !== 'aal2') {
    return {
      admin: null,
      errorResponse: jsonResponse(req, 403, {
        code: 'MFA_REQUIRED',
        message: 'TOTP multi-factor authentication (AAL2) is required before performing student management operations.',
      }),
    };
  }

  return {
    admin: {
      authUserId: userData.user.id,
      adminId: adminProfile.id,
      fullName: adminProfile.full_name,
      email: adminProfile.email,
      adminRole: adminProfile.admin_role,
    },
    errorResponse: null,
  };
}

// deno-lint-ignore no-explicit-any
async function writeAuditLog(
  // deno-lint-ignore no-explicit-any
  adminClient: any,
  admin: VerifiedAdminContext,
  actionType: string,
  affectedEntity: string,
  recordId: string | null,
  outcome: 'success' | 'rejected' | 'failed',
  reason: string | null = null,
  metadata: Record<string, unknown> = {}
) {
  // Defensively strip any sensitive keys to guarantee `chk_audit_no_secret_keys` compliance
  const cleanMeta: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(metadata)) {
    if (!/password|otp|token|secret|key/i.test(k)) {
      cleanMeta[k] = v;
    }
  }

  await adminClient.from('audit_logs').insert({
    admin_id: admin.adminId,
    actor_auth_user_id: admin.authUserId,
    action_type: actionType,
    affected_entity: affectedEntity,
    record_id: recordId,
    operation_outcome: outcome,
    correction_reason: reason,
    metadata: cleanMeta,
  });
}

/**
 * Verifies Phase 09 security prerequisites before provisioning any Auth account:
 *   1. `STUDENT_INITIAL_TEMP_PASSWORD` server secret is configured (>= 12 chars).
 *   2. Public user self-signup (`disable_signup`) is turned OFF on Supabase Auth.
 *   3. Phase 09 `min_valid_token_iat` token-cutoff schema is active on `student_profiles`.
 */
async function verifyPhase09ProvisioningPrerequisites(
  req: Request,
  // deno-lint-ignore no-explicit-any
  adminClient: any,
  supabaseUrl: string,
  publishableKey: string,
  initialTempPassword: string
): Promise<Response | null> {
  if (!isValidProvisioningSecret(initialTempPassword)) {
    return jsonResponse(req, 503, {
      code: 'PROVISIONING_SECRET_NOT_CONFIGURED',
      message:
        'Server secret STUDENT_INITIAL_TEMP_PASSWORD (minimum 12 characters) is not configured in Supabase Edge Function Secrets. Provisioning is blocked to prevent insecure credentials.',
    });
  }

  // Check Phase 09 `min_valid_token_iat` column availability
  const { error: colErr } = await adminClient
    .from('student_profiles')
    .select('id, min_valid_token_iat')
    .limit(1);

  if (colErr) {
    return jsonResponse(req, 503, {
      code: 'PHASE09_PREREQUISITE_MISSING',
      message:
        'Phase 09 database security controls (min_valid_token_iat) are not yet applied on the target database. Apply Migrations 01–12 before provisioning student accounts.',
    });
  }

  // Verify public self-registration is disabled on Supabase Auth
  if (publishableKey) {
    try {
      const settingsRes = await fetch(`${supabaseUrl}/auth/v1/settings`, {
        headers: { apikey: publishableKey },
      });
      if (settingsRes.ok) {
        const settings = await settingsRes.json();
        if (settings && settings.disable_signup === false) {
          return jsonResponse(req, 412, {
            code: 'PUBLIC_SIGNUP_MUST_BE_DISABLED',
            message:
              'Phase 09 security prerequisite block: Public user signup is still enabled in Supabase Auth Dashboard. Turn OFF "Allow new users to sign up" before provisioning student accounts.',
          });
        }
      }
    } catch {
      // Proceed if internal settings endpoint is unreachable from edge isolate
    }
  }

  return null;
}

/**
 * Controlled concurrency mapper (`concurrency = 3`) avoiding uncontrolled `Promise.all` spikes.
 */
async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  workerFn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;

  async function next() {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= items.length) return;
      results[idx] = await workerFn(items[idx], idx);
    }
  }

  const runners = Array.from({ length: Math.min(concurrency, items.length) }, () => next());
  await Promise.all(runners);
  return results;
}

/**
 * Calls `auth.admin.createUser` with exponential backoff on transient 429 / 5xx responses.
 * NEVER sends emails (`auth.admin.createUser` never dispatches confirmation emails).
 * Sets `email_confirm: true` so server-side `auth-service` can validate the student's
 * initial temporary password via `signInWithPassword` even when `mailer_autoconfirm = false`;
 * actual email ownership and private data isolation remain strictly enforced by
 * `student_profiles.account_status = 'pending_activation'`, `activation_status = 'unverified'`,
 * mandatory Brevo OTP + personal password activation, and RLS `current_activated_student_id()`.
 */
async function createAuthUserWithBackoff(
  // deno-lint-ignore no-explicit-any
  adminClient: any,
  email: string,
  initialTempPassword: string,
  ownershipMarker: Record<string, string>
): Promise<{
  userId: string | null;
  alreadyExists: boolean;
  transientFailure: boolean;
  errorMessage: string | null;
}> {
  const backoffs = [400, 1000, 2200];

  for (let attempt = 0; attempt <= backoffs.length; attempt += 1) {
    const { data, error } = await adminClient.auth.admin.createUser({
      email,
      password: initialTempPassword,
      email_confirm: true,
      app_metadata: {
        sarvam_role: 'student',
        ...ownershipMarker,
      },
    });

    if (!error && data?.user?.id) {
      return {
        userId: data.user.id,
        alreadyExists: false,
        transientFailure: false,
        errorMessage: null,
      };
    }

    const status = Number((error as { status?: number })?.status || 0);
    const msg = String(error?.message || 'Auth user creation failed');
    const isDuplicate =
      status === 422 || /already been registered|already exists|email_exists/i.test(msg);

    if (isDuplicate) {
      return {
        userId: null,
        alreadyExists: true,
        transientFailure: false,
        errorMessage: 'Email address already belongs to an existing authentication identity.',
      };
    }

    const isTransient = status === 429 || status >= 500 || status === 0;
    if (isTransient && attempt < backoffs.length) {
      await sleep(backoffs[attempt]);
      continue;
    }

    return {
      userId: null,
      alreadyExists: false,
      transientFailure: isTransient,
      errorMessage: isTransient
        ? 'Temporary authentication service rate limit or timeout (retryable).'
        : 'Authentication account creation was rejected by server validation.',
    };
  }

  return {
    userId: null,
    alreadyExists: false,
    transientFailure: true,
    errorMessage: 'Authentication provider rate limit reached (retryable).',
  };
}

/**
 * Safely deletes an orphaned Supabase Auth user ONLY when ownership by the failed
 * provisioning operation is cryptographically verified via `app_metadata` and zero
 * application profiles reference the user.
 */
async function safeRemoveOwnedOrphanAuthUser(
  // deno-lint-ignore no-explicit-any
  adminClient: any,
  authUserId: string,
  expectedMarkerKey: string,
  expectedMarkerVal: string
): Promise<boolean> {
  try {
    const { data: userRes } = await adminClient.auth.admin.getUserById(authUserId);
    const appMeta = userRes?.user?.app_metadata || {};
    if (appMeta[expectedMarkerKey] !== expectedMarkerVal) {
      return false;
    }

    const [{ data: stuLink }, { data: admLink }] = await Promise.all([
      adminClient.from('student_profiles').select('id').eq('auth_user_id', authUserId).maybeSingle(),
      adminClient.from('administrator_profiles').select('id').eq('auth_user_id', authUserId).maybeSingle(),
    ]);

    if (stuLink || admLink) {
      return false;
    }

    await adminClient.auth.admin.deleteUser(authUserId);
    return true;
  } catch {
    return false;
  }
}

function validateSingleStudentFields(body: Record<string, unknown>, requirePrn = true) {
  const prn = typeof body.prn === 'string' ? body.prn.trim() : '';
  const fullName = typeof body.fullName === 'string' ? body.fullName.trim() : '';
  const department = normalizeDepartmentCode(body.department);
  const semester = normalizeSemesterCode(body.semester);
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';

  if (requirePrn) {
    if (!prn || /\s/.test(prn) || prn.length > 64) {
      return { valid: false, message: 'A valid Permanent Register Number (PRN) without spaces is required.' };
    }
  }
  if (!fullName || fullName.length > 160) {
    return { valid: false, message: 'Official student full name (1–160 characters) is required.' };
  }
  if (!VALID_DEPARTMENTS.has(department)) {
    return { valid: false, message: 'Department must be one of CHE, EE, or ME.' };
  }
  if (!VALID_SEMESTERS.has(semester)) {
    return { valid: false, message: 'Semester must be one of S1 through S6.' };
  }
  if (!email || !EMAIL_RE.test(email) || email.length > 254) {
    return { valid: false, message: 'A valid registered email address is required.' };
  }

  return { valid: true, prn, fullName, department, semester, email };
}

/**
 * Inspects all festival historical dependencies for a student prior to deletion.
 */
// deno-lint-ignore no-explicit-any
async function inspectStudentDependencies(adminClient: any, studentId: string) {
  const [
    { count: ownedRegs },
    { count: memberRegs },
    { count: attendanceCount },
    { data: recipientRows },
    { count: certCount },
  ] = await Promise.all([
    adminClient
      .from('registrations')
      .select('id', { count: 'exact', head: true })
      .eq('owner_student_id', studentId),
    adminClient
      .from('registration_members')
      .select('id', { count: 'exact', head: true })
      .eq('student_id', studentId),
    adminClient
      .from('attendance')
      .select('id', { count: 'exact', head: true })
      .eq('student_id', studentId),
    adminClient
      .from('result_recipients')
      .select('id, results(result_status)')
      .eq('student_id', studentId),
    adminClient
      .from('certificates')
      .select('id', { count: 'exact', head: true })
      .eq('student_id', studentId),
  ]);

  const recipients = Array.isArray(recipientRows) ? recipientRows : [];
  const publishedResults = recipients.filter(
    // deno-lint-ignore no-explicit-any
    (r: any) => r?.results?.result_status === 'published'
  ).length;
  const totalResults = recipients.length;

  const totalRegistrations = Math.max(Number(ownedRegs || 0), Number(memberRegs || 0));
  const attendance = Number(attendanceCount || 0);
  const certificates = Number(certCount || 0);

  const requiresHistoricalRetention =
    publishedResults > 0 || totalResults > 0 || certificates > 0 || attendance > 0;

  return {
    registrations: totalRegistrations,
    attendance,
    publishedResults,
    totalResults,
    certificates,
    requiresHistoricalRetention,
    recommendedMode: requiresHistoricalRetention ? 'anonymize_retain_history' : 'hard_delete',
  };
}

/**
 * Executes safe permanent student deletion or historical-retention anonymization.
 * Never corrupts published competition results or department standings.
 */
async function executeSafeStudentDeletion(
  // deno-lint-ignore no-explicit-any
  adminClient: any,
  admin: VerifiedAdminContext,
  studentId: string,
  reason: string | null
): Promise<{ ok: boolean; mode: string; prn: string; message: string }> {
  const { data: student } = await adminClient
    .from('student_profiles')
    .select('id, auth_user_id, prn, full_name, department_code, anonymized_at')
    .eq('id', studentId)
    .maybeSingle();

  if (!student || student.anonymized_at) {
    return { ok: false, mode: 'none', prn: '', message: 'Student record not found or already deleted.' };
  }

  const deps = await inspectStudentDependencies(adminClient, student.id);

  // 1. Always revoke sessions and remove Supabase Auth login identity
  if (student.auth_user_id) {
    await adminClient.rpc('revoke_all_user_sessions', { p_auth_user_id: student.auth_user_id });
    await adminClient.auth.admin.deleteUser(student.auth_user_id);
  }

  // 2. Always purge private OTP challenges & unread personal notifications
  await Promise.all([
    adminClient.from('account_activation').delete().eq('student_id', student.id),
    adminClient.from('notifications').delete().eq('recipient_student_id', student.id),
  ]);

  if (!deps.requiresHistoricalRetention) {
    // Clean up any non-historical pending/cancelled registrations owned solely by this student
    await adminClient.from('registration_members').delete().eq('student_id', student.id);
    await adminClient
      .from('registrations')
      .delete()
      .eq('owner_student_id', student.id)
      .in('registration_status', ['pending', 'cancelled', 'rejected']);

    // Check if any approved registration still links this student
    const { count: remainingApprovedRegs } = await adminClient
      .from('registrations')
      .select('id', { count: 'exact', head: true })
      .eq('owner_student_id', student.id);

    if (Number(remainingApprovedRegs || 0) === 0) {
      const { error: delErr } = await adminClient.from('student_profiles').delete().eq('id', student.id);
      if (!delErr) {
        await writeAuditLog(
          adminClient,
          admin,
          'student_deleted',
          'student_profiles',
          student.prn,
          'success',
          reason || 'Permanent student deletion (no historical festival records)',
          { mode: 'hard_delete', department: student.department_code }
        );
        return {
          ok: true,
          mode: 'hard_delete',
          prn: student.prn,
          message: `Permanently deleted student ${student.prn} and removed their authentication identity.`,
        };
      }
    }
  }

  // Historical Retention & Anonymization Path:
  // Preserves published competition results, winner name snapshots, and department scores
  // while permanently removing authentication access and anonymizing personal contact PII.
  const nowIso = new Date().toISOString();
  await adminClient
    .from('registrations')
    .update({ registration_status: 'cancelled' })
    .eq('owner_student_id', student.id)
    .eq('registration_status', 'pending');

  const { error: anonErr } = await adminClient
    .from('student_profiles')
    .update({
      auth_user_id: null,
      registered_email: `deleted.${student.id}@anonymized.invalid`,
      account_status: 'inactive',
      deactivated_at: nowIso,
      anonymized_at: nowIso,
      min_valid_token_iat: 9_000_000_000,
    })
    .eq('id', student.id);

  if (anonErr) {
    return {
      ok: false,
      mode: 'failed',
      prn: student.prn,
      message: 'Failed to finalize student anonymization and retention update.',
    };
  }

  await writeAuditLog(
    adminClient,
    admin,
    'student_deleted_historical_retained',
    'student_profiles',
    student.prn,
    'success',
    reason || 'Student deleted with historical competition result retention',
    {
      mode: 'anonymize_retain_history',
      department: student.department_code,
      retainedPublishedResults: deps.publishedResults,
      retainedCertificates: deps.certificates,
    }
  );

  return {
    ok: true,
    mode: 'anonymize_retain_history',
    prn: student.prn,
    message:
      `Removed authentication identity and anonymized private profile for ${student.prn}. ` +
      `Preserved ${deps.publishedResults} published result(s) and ${deps.certificates} certificate record(s) so department standings remain intact.`,
  };
}

function applyStudentDirectoryFilters(
  // deno-lint-ignore no-explicit-any
  query: any,
  filters: Record<string, unknown>
) {
  let q = query.is('anonymized_at', null);

  const search = typeof filters.search === 'string' ? filters.search.trim() : '';
  if (search) {
    const escaped = search.replace(/[%_,()]/g, '');
    if (escaped) {
      q = q.or(`prn.ilike.%${escaped}%,full_name.ilike.%${escaped}%`);
    }
  }

  const department = typeof filters.department === 'string' ? filters.department.trim().toUpperCase() : '';
  if (VALID_DEPARTMENTS.has(department)) {
    q = q.eq('department_code', department);
  }

  const semester = typeof filters.semester === 'string' ? filters.semester.trim().toUpperCase() : '';
  if (VALID_SEMESTERS.has(semester)) {
    q = q.eq('semester', semester);
  }

  const accountStatus = typeof filters.accountStatus === 'string' ? filters.accountStatus.trim() : '';
  if (accountStatus === 'active') q = q.eq('account_status', 'active');
  else if (accountStatus === 'inactive' || accountStatus === 'deactivated') q = q.eq('account_status', 'inactive');
  else if (accountStatus === 'pending' || accountStatus === 'pending_activation') {
    q = q.eq('account_status', 'pending_activation');
  }

  const activationStatus = typeof filters.activationStatus === 'string' ? filters.activationStatus.trim() : '';
  if (['unverified', 'otp_pending', 'otp_verified', 'activated'].includes(activationStatus)) {
    q = q.eq('activation_status', activationStatus);
  }

  return q;
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: resolveCorsHeaders(req) });
  }

  if (req.method !== 'POST') {
    return jsonResponse(req, 405, { code: 'METHOD_NOT_ALLOWED', message: 'POST method required.' });
  }

  const { supabaseUrl, secretKey, publishableKey, initialTempPassword, appBaseUrl } = getServerEnv();
  if (!supabaseUrl || !secretKey) {
    return jsonResponse(req, 503, {
      code: 'BACKEND_ENV_INCOMPLETE',
      message: 'Server environment variables are not configured.',
    });
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new Error('Invalid JSON');
    }
  } catch {
    return jsonResponse(req, 400, { code: 'INVALID_REQUEST', message: 'Invalid JSON request body.' });
  }

  const adminClient = createClient(supabaseUrl, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

  // EVERY endpoint strictly requires authenticated active administrator + AAL2 MFA
  const { admin, errorResponse } = await requireMfaVerifiedAdmin(req, adminClient);
  if (errorResponse || !admin) {
    return errorResponse!;
  }

  const action = typeof body.action === 'string' ? body.action.trim() : '';

  // ===========================================================================
  // 1. DASHBOARD & STUDENT MANAGEMENT STATISTICS
  // ===========================================================================
  if (action === 'dashboard-stats') {
    const [{ data: statsData, error: statsErr }, { data: recentJobs }, { data: recentLogs }] =
      await Promise.all([
        adminClient.rpc('admin_get_student_management_stats'),
        adminClient
          .from('import_jobs')
          .select(
            'id, source_filename, total_rows, valid_rows, processed_rows, provisioned_rows, failed_rows, duplicate_rows, skipped_rows, job_status, started_at, completed_at'
          )
          .order('created_at', { ascending: false })
          .limit(5),
        adminClient
          .from('audit_logs')
          .select('id, action_type, affected_entity, record_id, operation_outcome, correction_reason, created_at, administrator_profiles(full_name)')
          .order('created_at', { ascending: false })
          .limit(8),
      ]);

    if (statsErr) {
      return jsonResponse(req, 503, {
        code: 'DATABASE_UNAVAILABLE',
        message: 'Phase 10 student statistics function is not applied on the database yet.',
      });
    }

    return jsonResponse(req, 200, {
      status: 'OK',
      stats: statsData,
      recentImportJobs: recentJobs || [],
      recentAuditLogs: recentLogs || [],
    });
  }

  // ===========================================================================
  // 2. SERVER-SIDE PAGINATED STUDENT DIRECTORY LISTING
  // ===========================================================================
  if (action === 'list-students') {
    const page = Math.max(1, Math.floor(Number(body.page) || 1));
    const pageSize = Math.min(100, Math.max(5, Math.floor(Number(body.pageSize) || 25)));
    const from = (page - 1) * pageSize;
    const to = from + pageSize - 1;

    let query = adminClient
      .from('student_profiles')
      .select(
        'id, prn, full_name, department_code, semester, registered_email, account_status, activation_status, email_verified_at, activated_at, created_at',
        { count: 'exact' }
      );

    query = applyStudentDirectoryFilters(query, body);
    const { data: rows, count, error } = await query
      .order('department_code', { ascending: true })
      .order('prn', { ascending: true })
      .range(from, to);

    if (error) {
      const isPermErr = String((error as { code?: string })?.code || '') === '42501';
      return jsonResponse(req, 503, {
        code: isPermErr ? 'DATABASE_PERMISSION_ERROR' : 'DATABASE_UNAVAILABLE',
        message: isPermErr
          ? 'Database service_role grants are missing for the student directory. Apply Migration 17 explicit grants.'
          : 'Unable to query student directory.',
      });
    }

    return jsonResponse(req, 200, {
      status: 'OK',
      students: rows || [],
      page,
      pageSize,
      totalCount: Number(count || 0),
    });
  }

  // ===========================================================================
  // 3. VIEW SINGLE STUDENT DETAILS & PARTICIPATION SUMMARY
  // ===========================================================================
  if (action === 'get-student') {
    const studentId = typeof body.studentId === 'string' ? body.studentId.trim() : '';
    if (!studentId) {
      return jsonResponse(req, 400, { code: 'VALIDATION_ERROR', message: 'studentId is required.' });
    }

    const { data: student, error } = await adminClient
      .from('student_profiles')
      .select(
        'id, prn, full_name, department_code, semester, registered_email, account_status, activation_status, email_verified_at, activated_at, deactivated_at, created_at, updated_at, departments(name)'
      )
      .eq('id', studentId)
      .is('anonymized_at', null)
      .maybeSingle();

    if (error || !student) {
      return jsonResponse(req, 404, { code: 'NOT_FOUND', message: 'Student record not found.' });
    }

    const deps = await inspectStudentDependencies(adminClient, student.id);
    return jsonResponse(req, 200, { status: 'OK', student, dependencies: deps });
  }

  // ===========================================================================
  // 4. SERVER-SIDE CSV PREVIEW & DATABASE CONFLICT CHECK (ZERO ACCOUNTS CREATED)
  // ===========================================================================
  if (action === 'preview-csv-conflicts') {
    const csvText = typeof body.csvText === 'string' ? body.csvText : '';
    const validation = validateServerStudentCsv(csvText);

    if (validation.fatalError) {
      return jsonResponse(req, 400, {
        code: 'CSV_FATAL_ERROR',
        message: validation.fatalError,
      });
    }

    const candidatePrns = validation.validRows.map((r) => r.prn);
    const candidateEmails = validation.validRows.map((r) => r.email.toLowerCase());

    const existingPrnSet = new Set<string>();
    const existingEmailSet = new Set<string>();

    if (candidatePrns.length > 0) {
      const [{ data: existingStudents }, { data: existingAdmins }] = await Promise.all([
        adminClient
          .from('student_profiles')
          .select('prn, registered_email')
          .is('anonymized_at', null),
        adminClient.from('administrator_profiles').select('email'),
      ]);

      for (const s of existingStudents || []) {
        if (s.prn) existingPrnSet.add(String(s.prn).toLowerCase());
        if (s.registered_email) existingEmailSet.add(String(s.registered_email).toLowerCase());
      }
      for (const a of existingAdmins || []) {
        if (a.email) existingEmailSet.add(String(a.email).toLowerCase());
      }
    }

    const conflicts: Array<{ rowNumber: number; prn: string; reason: string }> = [];
    let readyToImportCount = 0;

    for (const row of validation.validRows) {
      const prnConflict = existingPrnSet.has(row.prn.toLowerCase());
      const emailConflict = existingEmailSet.has(row.email.toLowerCase());
      if (prnConflict || emailConflict) {
        const reasons: string[] = [];
        if (prnConflict) reasons.push('PRN already exists in database');
        if (emailConflict) reasons.push('Email already registered in database');
        conflicts.push({
          rowNumber: row.rowNumber,
          prn: row.prn,
          reason: reasons.join('; '),
        });
      } else {
        readyToImportCount += 1;
      }
    }

    return jsonResponse(req, 200, {
      status: 'PREVIEW_READY',
      totalRows: validation.totalRows,
      validFormatCount: validation.validRows.length,
      readyToImportCount,
      invalidFormatCount: validation.invalidRows.length,
      duplicatePrnCount: validation.duplicatePrnCount,
      duplicateEmailCount: validation.duplicateEmailCount,
      dbConflictCount: conflicts.length,
      departmentCounts: validation.departmentCounts,
      conflicts,
    });
  }

  // ===========================================================================
  // 5. CREATE DURABLE BULK IMPORT JOB (REQUIRES REJECTED-ROW ACKNOWLEDGEMENT)
  // ===========================================================================
  if (action === 'create-import-job') {
    const prereqBlock = await verifyPhase09ProvisioningPrerequisites(
      req,
      adminClient,
      supabaseUrl,
      publishableKey,
      initialTempPassword
    );
    if (prereqBlock) return prereqBlock;

    const csvText = typeof body.csvText === 'string' ? body.csvText : '';
    const sourceFilename =
      typeof body.filename === 'string' && body.filename.trim()
        ? body.filename.trim().slice(0, 180)
        : 'students-upload.csv';
    const acknowledgeRejected = body.acknowledgeRejected === true;

    const validation = validateServerStudentCsv(csvText);
    if (validation.fatalError) {
      return jsonResponse(req, 400, { code: 'CSV_FATAL_ERROR', message: validation.fatalError });
    }

    const checksum = await sha256Hex(csvText.replace(/^\uFEFF/, '').trim());

    // Prevent duplicate concurrent submission of the identical CSV file
    const { data: activeSameJob } = await adminClient
      .from('import_jobs')
      .select('id, job_status')
      .eq('file_checksum_sha256', checksum)
      .in('job_status', ['pending', 'validating', 'processing'])
      .maybeSingle();

    if (activeSameJob) {
      return jsonResponse(req, 409, {
        code: 'DUPLICATE_ACTIVE_JOB',
        message: 'An import job for this exact CSV file is already running.',
        jobId: activeSameJob.id,
      });
    }

    // Check existing DB records
    const [{ data: existingStudents }, { data: existingAdmins }] = await Promise.all([
      adminClient.from('student_profiles').select('prn, registered_email').is('anonymized_at', null),
      adminClient.from('administrator_profiles').select('email'),
    ]);

    const existingPrnSet = new Set<string>();
    const existingEmailSet = new Set<string>();
    for (const s of existingStudents || []) {
      if (s.prn) existingPrnSet.add(String(s.prn).toLowerCase());
      if (s.registered_email) existingEmailSet.add(String(s.registered_email).toLowerCase());
    }
    for (const a of existingAdmins || []) {
      if (a.email) existingEmailSet.add(String(a.email).toLowerCase());
    }

    let dbConflicts = 0;
    let runnableCount = 0;

    for (const row of validation.validRows) {
      if (existingPrnSet.has(row.prn.toLowerCase()) || existingEmailSet.has(row.email.toLowerCase())) {
        dbConflicts += 1;
      } else {
        runnableCount += 1;
      }
    }

    const totalRejectedOrSkipped = validation.invalidRows.length + dbConflicts;
    if (totalRejectedOrSkipped > 0 && !acknowledgeRejected) {
      return jsonResponse(req, 400, {
        code: 'REJECTED_ACKNOWLEDGEMENT_REQUIRED',
        message:
          `This CSV contains ${validation.invalidRows.length} invalid row(s) and ${dbConflicts} database conflict(s). ` +
          `Please acknowledge rejected records before importing the ${runnableCount} valid student account(s).`,
        invalidCount: validation.invalidRows.length,
        dbConflictCount: dbConflicts,
        runnableCount,
      });
    }

    if (runnableCount === 0) {
      return jsonResponse(req, 400, {
        code: 'NO_IMPORTABLE_ROWS',
        message: 'Zero eligible new student rows remain after validation and existing database conflict checks.',
      });
    }

    const { data: job, error: jobErr } = await adminClient
      .from('import_jobs')
      .insert({
        initiated_by: admin.adminId,
        source_filename: sourceFilename,
        file_checksum_sha256: checksum,
        total_rows: validation.totalRows,
        valid_rows: runnableCount,
        processed_rows: totalRejectedOrSkipped,
        provisioned_rows: 0,
        failed_rows: validation.invalidRows.length,
        duplicate_rows: dbConflicts,
        skipped_rows: totalRejectedOrSkipped,
        job_status: 'pending',
        summary_report: {
          departmentCounts: validation.departmentCounts,
          inFileDuplicatePrns: validation.duplicatePrnCount,
          inFileDuplicateEmails: validation.duplicateEmailCount,
        },
      })
      .select('*')
      .single();

    if (jobErr || !job) {
      return jsonResponse(req, 500, {
        code: 'JOB_CREATE_FAILED',
        message: 'Unable to create bulk import job.',
      });
    }

    // Build durable `import_job_items` in chunks of 200 rows
    const itemsPayload = validation.allRows.map((r) => {
      if (!r.valid) {
        return {
          import_job_id: job.id,
          row_number: Math.max(2, r.rowNumber),
          idempotency_key: `${job.id}:row:${r.rowNumber}`,
          prn: r.prn || `INVALID_ROW_${r.rowNumber}`,
          department_code: VALID_DEPARTMENTS.has(r.department) ? r.department : null,
          semester: VALID_SEMESTERS.has(r.semester) ? r.semester : null,
          target_email_masked: r.email ? maskEmailAddress(r.email) : null,
          provisioning_stage: 'validation_failed',
          is_retryable: false,
          error_message: r.errors.join('; ').slice(0, 400),
          processed_at: new Date().toISOString(),
        };
      }

      const prnExists = existingPrnSet.has(r.prn.toLowerCase());
      const emailExists = existingEmailSet.has(r.email.toLowerCase());
      if (prnExists || emailExists) {
        return {
          import_job_id: job.id,
          row_number: Math.max(2, r.rowNumber),
          idempotency_key: `${job.id}:row:${r.rowNumber}`,
          prn: r.prn,
          department_code: r.department,
          semester: r.semester,
          target_email_masked: maskEmailAddress(r.email),
          provisioning_stage: 'duplicate_skipped',
          is_retryable: false,
          error_message: prnExists && emailExists
            ? 'PRN and email already exist in database'
            : prnExists
            ? 'PRN already exists in database'
            : 'Email already exists in database',
          processed_at: new Date().toISOString(),
        };
      }

      return {
        import_job_id: job.id,
        row_number: Math.max(2, r.rowNumber),
        idempotency_key: `${job.id}:row:${r.rowNumber}`,
        prn: r.prn,
        department_code: r.department,
        semester: r.semester,
        target_email_masked: maskEmailAddress(r.email),
        staged_full_name: r.full_name,
        staged_email: r.email,
        provisioning_stage: 'pending',
        is_retryable: true,
      };
    });

    for (let offset = 0; offset < itemsPayload.length; offset += 200) {
      const slice = itemsPayload.slice(offset, offset + 200);
      const { error: itemErr } = await adminClient.from('import_job_items').insert(slice);
      if (itemErr) {
        await adminClient.from('import_jobs').update({ job_status: 'failed' }).eq('id', job.id);
        return jsonResponse(req, 500, {
          code: 'JOB_ITEMS_FAILED',
          message: 'Failed to stage import job items.',
        });
      }
    }

    await writeAuditLog(
      adminClient,
      admin,
      'student_import_started',
      'import_jobs',
      job.id,
      'success',
      null,
      {
        filename: sourceFilename,
        totalRows: validation.totalRows,
        queuedValidRows: runnableCount,
        rejectedInvalidRows: validation.invalidRows.length,
        skippedDatabaseDuplicates: dbConflicts,
      }
    );

    return jsonResponse(req, 200, {
      status: 'JOB_CREATED',
      job,
    });
  }

  // ===========================================================================
  // 6. PROCESS BOUNDED IMPORT BATCH (20-25 RECORDS, CONTROLLED CONCURRENCY = 3)
  // ===========================================================================
  if (action === 'process-import-batch') {
    const jobId = typeof body.jobId === 'string' ? body.jobId.trim() : '';
    if (!jobId) {
      return jsonResponse(req, 400, { code: 'VALIDATION_ERROR', message: 'jobId is required.' });
    }

    const prereqBlock = await verifyPhase09ProvisioningPrerequisites(
      req,
      adminClient,
      supabaseUrl,
      publishableKey,
      initialTempPassword
    );
    if (prereqBlock) return prereqBlock;

    const batchSize = Math.min(
      MAX_BATCH_SIZE,
      Math.max(1, Math.floor(Number(body.batchSize) || DEFAULT_BATCH_SIZE))
    );
    const workerToken = crypto.randomUUID();

    const { data: claimedRows, error: claimErr } = await adminClient.rpc('claim_import_job_batch', {
      p_job_id: jobId,
      p_batch_size: batchSize,
      p_worker_token: workerToken,
    });

    if (claimErr) {
      return jsonResponse(req, 500, {
        code: 'BATCH_CLAIM_FAILED',
        message: 'Unable to claim import job batch.',
      });
    }

    const items = Array.isArray(claimedRows) ? claimedRows : [];

    // Process claimed batch with bounded concurrency of 3
    // deno-lint-ignore no-explicit-any
    await runWithConcurrency(items, BATCH_CONCURRENCY, async (item: any) => {
      const nowIso = new Date().toISOString();

      // Reconcile if profile already exists for this PRN (idempotent recovery)
      const { data: existingByPrn } = await adminClient
        .from('student_profiles')
        .select('id, auth_user_id')
        .eq('prn', item.prn)
        .is('anonymized_at', null)
        .maybeSingle();

      if (existingByPrn) {
        if (item.auth_user_id && existingByPrn.auth_user_id === item.auth_user_id) {
          // Interrupted right after profile creation -> reconcile cleanly & scrub staged PII
          await adminClient
            .from('import_job_items')
            .update({
              student_profile_id: existingByPrn.id,
              provisioning_stage: 'reconciled',
              is_retryable: false,
              error_message: null,
              processed_at: nowIso,
              staged_full_name: null,
              staged_email: null,
              processing_lock_token: null,
            })
            .eq('id', item.id);
          return;
        }

        // PRN belongs to a different student! Clean up orphaned Auth user ONLY if created by this item
        if (item.auth_user_id && item.auth_created_by_job) {
          await safeRemoveOwnedOrphanAuthUser(
            adminClient,
            item.auth_user_id,
            'provisioned_by_job_item',
            item.id
          );
        }

        await adminClient
          .from('import_job_items')
          .update({
            auth_user_id: null,
            auth_created_by_job: false,
            provisioning_stage: 'duplicate_skipped',
            is_retryable: false,
            error_message: 'PRN already exists in student directory',
            processed_at: nowIso,
            staged_full_name: null,
            staged_email: null,
            processing_lock_token: null,
          })
          .eq('id', item.id);
        return;
      }

      if (!item.staged_email || !item.staged_full_name || !item.department_code || !item.semester) {
        await adminClient
          .from('import_job_items')
          .update({
            provisioning_stage: 'failed',
            is_retryable: false,
            error_message: 'Missing staged student attributes for provisioning.',
            processed_at: nowIso,
            processing_lock_token: null,
          })
          .eq('id', item.id);
        return;
      }

      let authUserId: string | null = item.auth_user_id || null;
      let createdByJob = Boolean(item.auth_created_by_job);

      // Step A: Create Supabase Auth user if not already created in an earlier interrupted attempt
      if (!authUserId) {
        const authRes = await createAuthUserWithBackoff(
          adminClient,
          item.staged_email,
          initialTempPassword,
          { provisioned_by_job_item: String(item.id), prn: String(item.prn) }
        );

        if (!authRes.userId) {
          await adminClient
            .from('import_job_items')
            .update({
              provisioning_stage: authRes.alreadyExists ? 'duplicate_skipped' : 'failed',
              is_retryable: authRes.transientFailure,
              error_message: authRes.errorMessage,
              processed_at: nowIso,
              ...(authRes.alreadyExists ? { staged_full_name: null, staged_email: null } : {}),
              processing_lock_token: null,
            })
            .eq('id', item.id);
          return;
        }

        authUserId = authRes.userId;
        createdByJob = true;

        // Persist `auth_created` checkpoint BEFORE profile insert for crash-safe reconciliation
        await adminClient
          .from('import_job_items')
          .update({
            auth_user_id: authUserId,
            auth_created_by_job: true,
            provisioning_stage: 'auth_created',
          })
          .eq('id', item.id);
      }

      // Step B: Create linked `student_profiles` row in `pending_activation` / `unverified` state
      const { data: createdProfile, error: profInsertErr } = await adminClient
        .from('student_profiles')
        .insert({
          auth_user_id: authUserId,
          prn: item.prn,
          full_name: item.staged_full_name,
          department_code: item.department_code,
          semester: item.semester,
          registered_email: item.staged_email,
          account_status: 'pending_activation',
          activation_status: 'unverified',
          min_valid_token_iat: 0,
        })
        .select('id')
        .maybeSingle();

      if (profInsertErr || !createdProfile) {
        const pgCode = String((profInsertErr as { code?: string })?.code || '');
        const isConstraintConflict = pgCode === '23505' || pgCode === '23514';

        if (isConstraintConflict) {
          // Permanent DB conflict -> safely remove owned orphan Auth user
          if (authUserId && createdByJob) {
            await safeRemoveOwnedOrphanAuthUser(
              adminClient,
              authUserId,
              'provisioned_by_job_item',
              String(item.id)
            );
          }

          await adminClient
            .from('import_job_items')
            .update({
              auth_user_id: null,
              auth_created_by_job: false,
              provisioning_stage: pgCode === '23505' ? 'duplicate_skipped' : 'failed',
              is_retryable: false,
              error_message:
                pgCode === '23505'
                  ? 'Duplicate PRN or registered email conflict during profile insert.'
                  : 'Profile record violated database validation constraints.',
              processed_at: nowIso,
              staged_full_name: null,
              staged_email: null,
              processing_lock_token: null,
            })
            .eq('id', item.id);
          return;
        }

        // Transient DB failure -> keep `auth_created` checkpoint so Retry reconciles without duplicate Auth creation
        await adminClient
          .from('import_job_items')
          .update({
            provisioning_stage: 'auth_created',
            is_retryable: true,
            error_message: 'Temporary database error linking student profile (retryable).',
            processing_lock_token: null,
          })
          .eq('id', item.id);
        return;
      }

      // Step C: Success -> mark `profile_linked` and immediately scrub temporary staged PII
      await adminClient
        .from('import_job_items')
        .update({
          student_profile_id: createdProfile.id,
          provisioning_stage: item.attempt_count > 1 ? 'reconciled' : 'profile_linked',
          is_retryable: false,
          error_message: null,
          processed_at: nowIso,
          staged_full_name: null,
          staged_email: null,
          processing_lock_token: null,
        })
        .eq('id', item.id);
    });

    const { data: refreshedJob, error: refreshErr } = await adminClient.rpc(
      'refresh_import_job_counters',
      {
        p_job_id: jobId,
        p_release_worker_token: workerToken,
      }
    );

    if (refreshErr || !refreshedJob) {
      return jsonResponse(req, 500, {
        code: 'JOB_REFRESH_FAILED',
        message: 'Batch processed, but job summary refresh failed.',
      });
    }

    const isTerminal = ['completed', 'completed_with_errors', 'failed', 'cancelled'].includes(
      refreshedJob.job_status
    );

    if (isTerminal && items.length > 0) {
      await writeAuditLog(
        adminClient,
        admin,
        'student_import_completed',
        'import_jobs',
        jobId,
        refreshedJob.job_status === 'failed' ? 'failed' : 'success',
        null,
        {
          jobStatus: refreshedJob.job_status,
          totalRows: refreshedJob.total_rows,
          provisionedRows: refreshedJob.provisioned_rows,
          failedRows: refreshedJob.failed_rows,
          duplicateRows: refreshedJob.duplicate_rows,
        }
      );
    }

    return jsonResponse(req, 200, {
      status: 'BATCH_PROCESSED',
      claimedCount: items.length,
      done: isTerminal,
      job: refreshedJob,
    });
  }

  // ===========================================================================
  // 7. IMPORT JOB INSPECTION, HISTORY, RETRY FAILED & CANCEL
  // ===========================================================================
  if (action === 'get-import-job') {
    const jobId = typeof body.jobId === 'string' ? body.jobId.trim() : '';
    if (!jobId) {
      return jsonResponse(req, 400, { code: 'VALIDATION_ERROR', message: 'jobId is required.' });
    }

    const [{ data: job }, { data: failedItems }] = await Promise.all([
      adminClient.from('import_jobs').select('*').eq('id', jobId).maybeSingle(),
      adminClient
        .from('import_job_items')
        .select(
          'row_number, prn, department_code, semester, target_email_masked, provisioning_stage, is_retryable, attempt_count, error_message, processed_at'
        )
        .eq('import_job_id', jobId)
        .in('provisioning_stage', ['failed', 'validation_failed', 'duplicate_skipped', 'auth_created'])
        .order('row_number', { ascending: true }),
    ]);

    if (!job) {
      return jsonResponse(req, 404, { code: 'NOT_FOUND', message: 'Import job not found.' });
    }

    return jsonResponse(req, 200, {
      status: 'OK',
      job,
      failedItems: failedItems || [],
    });
  }

  if (action === 'list-import-jobs') {
    const { data: jobs, error } = await adminClient
      .from('import_jobs')
      .select(
        'id, source_filename, total_rows, valid_rows, processed_rows, provisioned_rows, failed_rows, duplicate_rows, skipped_rows, job_status, started_at, completed_at, created_at'
      )
      .order('created_at', { ascending: false })
      .limit(15);

    if (error) {
      return jsonResponse(req, 503, {
        code: 'DATABASE_UNAVAILABLE',
        message: 'Unable to load import job history.',
      });
    }

    return jsonResponse(req, 200, { status: 'OK', jobs: jobs || [] });
  }

  if (action === 'retry-import-job') {
    const jobId = typeof body.jobId === 'string' ? body.jobId.trim() : '';
    if (!jobId) {
      return jsonResponse(req, 400, { code: 'VALIDATION_ERROR', message: 'jobId is required.' });
    }

    // Re-queue ONLY retryable failed items (never touches `profile_linked` or `reconciled` accounts!)
    const { data: retryableItems } = await adminClient
      .from('import_job_items')
      .select('id, auth_user_id')
      .eq('import_job_id', jobId)
      .eq('provisioning_stage', 'failed')
      .eq('is_retryable', true);

    const toReset = retryableItems || [];
    for (const rItem of toReset) {
      await adminClient
        .from('import_job_items')
        .update({
          provisioning_stage: rItem.auth_user_id ? 'auth_created' : 'pending',
          error_message: null,
        })
        .eq('id', rItem.id);
    }

    const { count: runnableRemaining } = await adminClient
      .from('import_job_items')
      .select('id', { count: 'exact', head: true })
      .eq('import_job_id', jobId)
      .in('provisioning_stage', ['pending', 'auth_created']);

    if (Number(runnableRemaining || 0) === 0) {
      return jsonResponse(req, 400, {
        code: 'NO_RETRYABLE_ITEMS',
        message: 'No retryable transient failures remain in this import job.',
      });
    }

    await adminClient
      .from('import_jobs')
      .update({
        job_status: 'pending',
        completed_at: null,
        worker_lock_token: null,
        worker_locked_until: null,
      })
      .eq('id', jobId);

    const { data: refreshed } = await adminClient.rpc('refresh_import_job_counters', {
      p_job_id: jobId,
    });

    await writeAuditLog(
      adminClient,
      admin,
      'student_import_retry_initiated',
      'import_jobs',
      jobId,
      'success',
      null,
      { runnableRemaining }
    );

    return jsonResponse(req, 200, {
      status: 'RETRY_QUEUED',
      runnableRemaining: Number(runnableRemaining || 0),
      job: refreshed,
    });
  }

  if (action === 'cancel-import-job') {
    const jobId = typeof body.jobId === 'string' ? body.jobId.trim() : '';
    if (!jobId) {
      return jsonResponse(req, 400, { code: 'VALIDATION_ERROR', message: 'jobId is required.' });
    }

    await adminClient
      .from('import_job_items')
      .update({
        provisioning_stage: 'cancelled',
        is_retryable: false,
        staged_full_name: null,
        staged_email: null,
        processed_at: new Date().toISOString(),
      })
      .eq('import_job_id', jobId)
      .eq('provisioning_stage', 'pending');

    await adminClient
      .from('import_jobs')
      .update({
        job_status: 'cancelled',
        completed_at: new Date().toISOString(),
        worker_lock_token: null,
        worker_locked_until: null,
      })
      .eq('id', jobId);

    const { data: job } = await adminClient.rpc('refresh_import_job_counters', { p_job_id: jobId });
    await writeAuditLog(adminClient, admin, 'student_import_cancelled', 'import_jobs', jobId, 'success');

    return jsonResponse(req, 200, { status: 'JOB_CANCELLED', job });
  }

  // ===========================================================================
  // 8. ADD INDIVIDUAL STUDENT (SAME PROVISIONING & FIRST-TIME ACTIVATION POLICY)
  // ===========================================================================
  if (action === 'add-student') {
    const prereqBlock = await verifyPhase09ProvisioningPrerequisites(
      req,
      adminClient,
      supabaseUrl,
      publishableKey,
      initialTempPassword
    );
    if (prereqBlock) return prereqBlock;

    const check = validateSingleStudentFields(body, true);
    if (!check.valid) {
      return jsonResponse(req, 400, { code: 'VALIDATION_ERROR', message: check.message });
    }

    const [{ data: dupPrn }, { data: dupEmail }, { data: dupAdminEmail }] = await Promise.all([
      adminClient.from('student_profiles').select('id').ilike('prn', check.prn!).is('anonymized_at', null).maybeSingle(),
      adminClient
        .from('student_profiles')
        .select('id')
        .ilike('registered_email', check.email!)
        .is('anonymized_at', null)
        .maybeSingle(),
      adminClient.from('administrator_profiles').select('id').ilike('email', check.email!).maybeSingle(),
    ]);

    if (dupPrn) {
      return jsonResponse(req, 409, {
        code: 'DUPLICATE_PRN',
        message: `A student record with PRN "${check.prn}" already exists.`,
      });
    }
    if (dupEmail || dupAdminEmail) {
      return jsonResponse(req, 409, {
        code: 'DUPLICATE_EMAIL',
        message: 'This email address is already registered to another account.',
      });
    }

    const markerVal = `single:${check.prn}:${Date.now()}`;
    const authRes = await createAuthUserWithBackoff(adminClient, check.email!, initialTempPassword, {
      provisioned_single_marker: markerVal,
      prn: check.prn!,
    });

    if (!authRes.userId) {
      return jsonResponse(req, authRes.alreadyExists ? 409 : 503, {
        code: authRes.alreadyExists ? 'DUPLICATE_EMAIL' : 'AUTH_PROVISION_FAILED',
        message: authRes.errorMessage || 'Unable to provision authentication identity.',
      });
    }

    const { data: student, error: insertErr } = await adminClient
      .from('student_profiles')
      .insert({
        auth_user_id: authRes.userId,
        prn: check.prn,
        full_name: check.fullName,
        department_code: check.department,
        semester: check.semester,
        registered_email: check.email,
        account_status: 'pending_activation',
        activation_status: 'unverified',
        min_valid_token_iat: 0,
      })
      .select('id, prn, full_name, department_code, semester, registered_email, account_status, activation_status')
      .maybeSingle();

    if (insertErr || !student) {
      await safeRemoveOwnedOrphanAuthUser(
        adminClient,
        authRes.userId,
        'provisioned_single_marker',
        markerVal
      );
      const pgCode = String((insertErr as { code?: string })?.code || '');
      if (pgCode === '23505') {
        return jsonResponse(req, 409, {
          code: 'DUPLICATE_RECORD',
          message: 'A student with this PRN or email already exists. Temporary Auth identity was rolled back safely.',
        });
      }
      if (pgCode === '42501') {
        return jsonResponse(req, 503, {
          code: 'DATABASE_PERMISSION_ERROR',
          message: 'Database permissions for student provisioning are missing. Temporary Auth identity was rolled back safely.',
        });
      }
      return jsonResponse(req, 500, {
        code: 'PROFILE_CREATE_FAILED',
        message: 'Could not save student profile due to a database validation or connectivity error. Temporary Auth identity was rolled back safely.',
      });
    }

    await writeAuditLog(
      adminClient,
      admin,
      'student_created',
      'student_profiles',
      student.prn,
      'success',
      null,
      { department: student.department_code, semester: student.semester }
    );

    return jsonResponse(req, 200, {
      status: 'STUDENT_CREATED',
      student,
    });
  }

  // ===========================================================================
  // 9. EDIT STUDENT (PRN PERMANENT; EMAIL CHANGE INVALIDATES SESSIONS & RE-VERIFIES)
  // ===========================================================================
  if (action === 'edit-student') {
    const studentId = typeof body.studentId === 'string' ? body.studentId.trim() : '';
    if (!studentId) {
      return jsonResponse(req, 400, { code: 'VALIDATION_ERROR', message: 'studentId is required.' });
    }

    const check = validateSingleStudentFields(body, false);
    if (!check.valid) {
      return jsonResponse(req, 400, { code: 'VALIDATION_ERROR', message: check.message });
    }

    const { data: current } = await adminClient
      .from('student_profiles')
      .select('id, auth_user_id, prn, full_name, department_code, semester, registered_email, account_status, activation_status')
      .eq('id', studentId)
      .is('anonymized_at', null)
      .maybeSingle();

    if (!current) {
      return jsonResponse(req, 404, { code: 'NOT_FOUND', message: 'Student record not found.' });
    }

    // Reject any attempt to casually mutate PRN
    if (typeof body.prn === 'string' && body.prn.trim() !== '' && body.prn.trim() !== current.prn) {
      return jsonResponse(req, 400, {
        code: 'PRN_IMMUTABLE',
        message: 'Permanent Register Number (PRN) cannot be modified through standard record editing.',
      });
    }

    const emailChanged = check.email !== current.registered_email.toLowerCase();
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';

    if (emailChanged) {
      if (reason.length < 10) {
        return jsonResponse(req, 400, {
          code: 'EMAIL_REASON_REQUIRED',
          message:
            'Changing a registered email address requires an administrative correction reason of at least 10 characters for the audit log.',
        });
      }

      const [{ data: dupStudent }, { data: dupAdmin }] = await Promise.all([
        adminClient
          .from('student_profiles')
          .select('id')
          .ilike('registered_email', check.email!)
          .neq('id', current.id)
          .is('anonymized_at', null)
          .maybeSingle(),
        adminClient.from('administrator_profiles').select('id').ilike('email', check.email!).maybeSingle(),
      ]);

      if (dupStudent || dupAdmin) {
        return jsonResponse(req, 409, {
          code: 'DUPLICATE_EMAIL',
          message: 'The new email address is already assigned to another account.',
        });
      }

      if (current.auth_user_id) {
        const { error: authUpdErr } = await adminClient.auth.admin.updateUserById(current.auth_user_id, {
          email: check.email,
          email_confirm: true,
        });
        if (authUpdErr) {
          return jsonResponse(req, 409, {
            code: 'AUTH_EMAIL_UPDATE_FAILED',
            message: 'Supabase Auth rejected the new email address (it may already belong to an existing identity).',
          });
        }

        // Invalidate open OTP challenges & revoke existing sessions so the unverified email must verify via OTP
        await adminClient
          .from('account_activation')
          .update({ status: 'invalidated' })
          .eq('student_id', current.id)
          .in('status', ['pending', 'verified']);

        await adminClient.rpc('revoke_all_user_sessions', { p_auth_user_id: current.auth_user_id });
      }
    }

    const nextAccountStatus = emailChanged
      ? current.account_status === 'inactive'
        ? 'inactive'
        : 'pending_activation'
      : current.account_status;

    const nextActivationStatus = emailChanged ? 'unverified' : current.activation_status;

    const { data: updated, error: updErr } = await adminClient
      .from('student_profiles')
      .update({
        full_name: check.fullName,
        department_code: check.department,
        semester: check.semester,
        registered_email: check.email,
        account_status: nextAccountStatus,
        activation_status: nextActivationStatus,
        ...(emailChanged ? { email_verified_at: null, activated_at: null } : {}),
      })
      .eq('id', current.id)
      .select('id, prn, full_name, department_code, semester, registered_email, account_status, activation_status')
      .single();

    if (updErr || !updated) {
      return jsonResponse(req, 500, { code: 'UPDATE_FAILED', message: 'Failed to update student profile.' });
    }

    await writeAuditLog(
      adminClient,
      admin,
      emailChanged ? 'student_email_corrected' : 'student_updated',
      'student_profiles',
      current.prn,
      'success',
      reason || null,
      {
        department: check.department,
        semester: check.semester,
        emailChanged,
        reverificationRequired: emailChanged,
      }
    );

    return jsonResponse(req, 200, {
      status: 'STUDENT_UPDATED',
      emailReverificationRequired: emailChanged,
      student: updated,
    });
  }

  // ===========================================================================
  // 10. DEACTIVATE & REACTIVATE STUDENT ACCOUNT
  // ===========================================================================
  if (action === 'deactivate-student') {
    const studentId = typeof body.studentId === 'string' ? body.studentId.trim() : '';
    const reason = typeof body.reason === 'string' ? body.reason.trim() : null;

    const { data: student } = await adminClient
      .from('student_profiles')
      .select('id, auth_user_id, prn, account_status')
      .eq('id', studentId)
      .is('anonymized_at', null)
      .maybeSingle();

    if (!student) {
      return jsonResponse(req, 404, { code: 'NOT_FOUND', message: 'Student account not found.' });
    }

    if (student.auth_user_id) {
      await adminClient.rpc('revoke_all_user_sessions', { p_auth_user_id: student.auth_user_id });
      await adminClient.auth.admin.updateUserById(student.auth_user_id, {
        ban_duration: '876000h', // ~100 years reversible Auth suspension
      });
    }

    await adminClient
      .from('account_activation')
      .update({ status: 'invalidated' })
      .eq('student_id', student.id)
      .in('status', ['pending', 'verified']);

    const { data: updated, error: updErr } = await adminClient
      .from('student_profiles')
      .update({
        account_status: 'inactive',
        deactivated_at: new Date().toISOString(),
      })
      .eq('id', student.id)
      .select('id, prn, account_status, activation_status')
      .single();

    if (updErr) {
      return jsonResponse(req, 500, { code: 'DEACTIVATE_FAILED', message: 'Failed to deactivate student.' });
    }

    await writeAuditLog(adminClient, admin, 'student_deactivated', 'student_profiles', student.prn, 'success', reason);
    return jsonResponse(req, 200, { status: 'STUDENT_DEACTIVATED', student: updated });
  }

  if (action === 'reactivate-student') {
    const studentId = typeof body.studentId === 'string' ? body.studentId.trim() : '';
    const reason = typeof body.reason === 'string' ? body.reason.trim() : null;

    const { data: student } = await adminClient
      .from('student_profiles')
      .select('id, auth_user_id, prn, activation_status, email_verified_at')
      .eq('id', studentId)
      .is('anonymized_at', null)
      .maybeSingle();

    if (!student) {
      return jsonResponse(req, 404, { code: 'NOT_FOUND', message: 'Student account not found.' });
    }

    if (student.auth_user_id) {
      await adminClient.auth.admin.updateUserById(student.auth_user_id, {
        ban_duration: 'none',
      });
    }

    const restoredStatus =
      student.activation_status === 'activated' && student.email_verified_at
        ? 'active'
        : 'pending_activation';

    const { data: updated, error: updErr } = await adminClient
      .from('student_profiles')
      .update({
        account_status: restoredStatus,
        deactivated_at: null,
      })
      .eq('id', student.id)
      .select('id, prn, account_status, activation_status')
      .single();

    if (updErr) {
      return jsonResponse(req, 500, { code: 'REACTIVATE_FAILED', message: 'Failed to reactivate student.' });
    }

    await writeAuditLog(
      adminClient,
      admin,
      'student_reactivated',
      'student_profiles',
      student.prn,
      'success',
      reason,
      { restoredAccountStatus: restoredStatus }
    );
    return jsonResponse(req, 200, { status: 'STUDENT_REACTIVATED', student: updated });
  }

  // ===========================================================================
  // 11. FACULTY-ASSISTED ACCOUNT RECOVERY (NEVER BYPASSES FIRST-TIME ACTIVATION)
  // ===========================================================================
  if (action === 'initiate-student-recovery') {
    const studentId = typeof body.studentId === 'string' ? body.studentId.trim() : '';
    const { data: student } = await adminClient
      .from('student_profiles')
      .select('id, auth_user_id, prn, full_name, registered_email, account_status, activation_status')
      .eq('id', studentId)
      .is('anonymized_at', null)
      .maybeSingle();

    if (!student) {
      return jsonResponse(req, 404, { code: 'NOT_FOUND', message: 'Student account not found.' });
    }

    if (student.account_status === 'inactive') {
      return jsonResponse(req, 409, {
        code: 'ACCOUNT_INACTIVE',
        message: 'Reactivate this student account before initiating password recovery.',
      });
    }

    if (student.activation_status !== 'activated') {
      return jsonResponse(req, 409, {
        code: 'ACTIVATION_REQUIRED_FIRST',
        message:
          'This student has not completed first-time account activation yet. Password recovery cannot bypass mandatory first-time PRN + email OTP activation.',
      });
    }

    if (!isBrevoConfigured()) {
      return jsonResponse(req, 503, {
        code: 'EMAIL_DELIVERY_UNAVAILABLE',
        message: 'Brevo email delivery is not configured yet. No recovery email was sent.',
      });
    }

    // Rate-limit faculty recovery triggers per student (max 3 per 15 minutes)
    const rlHash = await sha256Hex(`admin_stu_recovery:${student.id}`);
    const { data: rlData } = await adminClient.rpc('consume_auth_rate_limit', {
      p_scope: 'admin_student_recovery',
      p_subject_hash: rlHash,
      p_max_hits: 3,
      p_window_seconds: 900,
      p_cooldown_seconds: 300,
    });
    const rlRow = Array.isArray(rlData) ? rlData[0] : rlData;
    if (rlRow && rlRow.allowed === false) {
      return jsonResponse(req, 429, {
        code: 'RATE_LIMITED',
        message: 'Recovery email rate limit reached for this student. Please wait before sending another link.',
      });
    }

    const redirectTo = `${appBaseUrl}/student/reset-password.html`;
    const { data: linkData, error: linkErr } = await adminClient.auth.admin.generateLink({
      type: 'recovery',
      email: student.registered_email,
      options: { redirectTo },
    });

    const hashedToken = linkData?.properties?.hashed_token || '';
    if (linkErr || !hashedToken) {
      return jsonResponse(req, 503, {
        code: 'RECOVERY_LINK_FAILED',
        message: 'Unable to generate password recovery link right now.',
      });
    }

    const recoveryUrl = `${redirectTo}?token_hash=${encodeURIComponent(hashedToken)}&type=recovery`;
    const mailRes = await dispatchSecurityEmail({
      adminClient,
      idempotencyKey: `admin-assisted-recovery:${student.id}:${Date.now()}`,
      recipientStudentId: student.id,
      recipientEmail: student.registered_email,
      recipientName: student.full_name,
      emailCategory: 'password_recovery',
      subject: 'SARVAM 2027 — Faculty-Initiated Password Recovery Link',
      textContent:
        `Dear ${student.full_name},\n\n` +
        `Your department faculty coordinator initiated a password recovery link for your SARVAM 2027 student account.\n` +
        `Open this single-use link to set a new personal password:\n\n${recoveryUrl}\n\n` +
        `— SARVAM 2027 Arts Festival Portal`,
      htmlContent:
        `<div style="font-family:Poppins,Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#291F25;background:#FCF8F5;border-radius:16px;">` +
        `<h2 style="margin:0 0 12px;color:#651D34;">Password Recovery Assistance</h2>` +
        `<p style="margin:0 0 16px;line-height:1.6;">Dear ${escapeHtml(student.full_name)}, your faculty coordinator initiated password recovery for your SARVAM 2027 account.</p>` +
        `<p><a href="${escapeHtml(recoveryUrl)}" style="display:inline-block;background:#8D2948;color:#FFFFFF;text-decoration:none;padding:12px 22px;border-radius:999px;font-weight:600;">Reset Personal Password</a></p>` +
        `</div>`,
      safeQueueVariables: { student_name: student.full_name, purpose: 'faculty_assisted_recovery' },
    });

    await writeAuditLog(
      adminClient,
      admin,
      'student_recovery_initiated',
      'student_profiles',
      student.prn,
      mailRes.sent ? 'success' : 'failed'
    );

    if (!mailRes.sent) {
      return jsonResponse(req, 503, {
        code: mailRes.errorCode || 'EMAIL_DELIVERY_FAILED',
        message: 'Unable to deliver recovery email through Brevo.',
      });
    }

    return jsonResponse(req, 200, {
      status: 'RECOVERY_SENT',
      maskedEmail: maskEmailAddress(student.registered_email),
    });
  }

  // ===========================================================================
  // 12. INSPECT & EXECUTE PERMANENT STUDENT DELETION
  // ===========================================================================
  if (action === 'inspect-delete') {
    const studentId = typeof body.studentId === 'string' ? body.studentId.trim() : '';
    const { data: student } = await adminClient
      .from('student_profiles')
      .select('id, prn, full_name, department_code, semester, registered_email, account_status, activation_status')
      .eq('id', studentId)
      .is('anonymized_at', null)
      .maybeSingle();

    if (!student) {
      return jsonResponse(req, 404, { code: 'NOT_FOUND', message: 'Student record not found.' });
    }

    const dependencies = await inspectStudentDependencies(adminClient, student.id);
    return jsonResponse(req, 200, { status: 'OK', student, dependencies });
  }

  if (action === 'delete-student') {
    const studentId = typeof body.studentId === 'string' ? body.studentId.trim() : '';
    const confirmPrn = typeof body.confirmPrn === 'string' ? body.confirmPrn.trim() : '';
    const reason = typeof body.reason === 'string' ? body.reason.trim() : null;

    const { data: student } = await adminClient
      .from('student_profiles')
      .select('id, prn')
      .eq('id', studentId)
      .is('anonymized_at', null)
      .maybeSingle();

    if (!student) {
      return jsonResponse(req, 404, { code: 'NOT_FOUND', message: 'Student record not found.' });
    }

    if (!confirmPrn || confirmPrn !== student.prn) {
      return jsonResponse(req, 400, {
        code: 'CONFIRMATION_MISMATCH',
        message: `Explicit confirmation matching PRN "${student.prn}" is required before permanent deletion.`,
      });
    }

    const delRes = await executeSafeStudentDeletion(adminClient, admin, student.id, reason);
    if (!delRes.ok) {
      return jsonResponse(req, 500, { code: 'DELETE_FAILED', message: delRes.message });
    }

    return jsonResponse(req, 200, {
      status: 'STUDENT_DELETED',
      mode: delRes.mode,
      message: delRes.message,
    });
  }

  // ===========================================================================
  // 13. CONTROLLED BULK STUDENT OPERATIONS (DEACTIVATE, REACTIVATE, DELETE)
  // ===========================================================================
  if (action === 'bulk-action') {
    const operation = typeof body.operation === 'string' ? body.operation.trim() : '';
    const rawIds = Array.isArray(body.studentIds) ? body.studentIds : [];
    const studentIds = Array.from(
      new Set(rawIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0))
    );
    const reason = typeof body.reason === 'string' ? body.reason.trim() : null;

    if (!['deactivate', 'reactivate', 'delete'].includes(operation)) {
      return jsonResponse(req, 400, { code: 'VALIDATION_ERROR', message: 'Invalid bulk operation.' });
    }
    if (studentIds.length === 0 || studentIds.length > 200) {
      return jsonResponse(req, 400, {
        code: 'VALIDATION_ERROR',
        message: 'Select between 1 and 200 students for a bulk operation.',
      });
    }

    let succeeded = 0;
    let failed = 0;
    let retainedHistorical = 0;
    const failures: Array<{ studentId: string; error: string }> = [];

    await runWithConcurrency(studentIds, BATCH_CONCURRENCY, async (id) => {
      try {
        if (operation === 'delete') {
          const res = await executeSafeStudentDeletion(adminClient, admin, id, reason);
          if (res.ok) {
            succeeded += 1;
            if (res.mode === 'anonymize_retain_history') retainedHistorical += 1;
          } else {
            failed += 1;
            failures.push({ studentId: id, error: res.message });
          }
          return;
        }

        const { data: stu } = await adminClient
          .from('student_profiles')
          .select('id, auth_user_id, prn, activation_status, email_verified_at')
          .eq('id', id)
          .is('anonymized_at', null)
          .maybeSingle();

        if (!stu) {
          failed += 1;
          failures.push({ studentId: id, error: 'Student not found' });
          return;
        }

        if (operation === 'deactivate') {
          if (stu.auth_user_id) {
            await adminClient.rpc('revoke_all_user_sessions', { p_auth_user_id: stu.auth_user_id });
            await adminClient.auth.admin.updateUserById(stu.auth_user_id, { ban_duration: '876000h' });
          }
          const { error: uErr } = await adminClient
            .from('student_profiles')
            .update({ account_status: 'inactive', deactivated_at: new Date().toISOString() })
            .eq('id', stu.id);

          if (uErr) throw new Error('Database update failed');
          succeeded += 1;
        } else {
          if (stu.auth_user_id) {
            await adminClient.auth.admin.updateUserById(stu.auth_user_id, { ban_duration: 'none' });
          }
          const restored =
            stu.activation_status === 'activated' && stu.email_verified_at
              ? 'active'
              : 'pending_activation';
          const { error: uErr } = await adminClient
            .from('student_profiles')
            .update({ account_status: restored, deactivated_at: null })
            .eq('id', stu.id);

          if (uErr) throw new Error('Database update failed');
          succeeded += 1;
        }
      } catch (err) {
        failed += 1;
        failures.push({
          studentId: id,
          error: err instanceof Error ? err.message : 'Operation failed',
        });
      }
    });

    await writeAuditLog(
      adminClient,
      admin,
      `student_bulk_${operation}`,
      'student_profiles',
      `count:${studentIds.length}`,
      failed === studentIds.length ? 'failed' : 'success',
      reason,
      {
        requestedCount: studentIds.length,
        succeededCount: succeeded,
        failedCount: failed,
        retainedHistoricalCount: retainedHistorical,
      }
    );

    return jsonResponse(req, 200, {
      status: failed === 0 ? 'BULK_COMPLETED' : succeeded > 0 ? 'BULK_PARTIAL' : 'BULK_FAILED',
      requestedCount: studentIds.length,
      succeededCount: succeeded,
      failedCount: failed,
      retainedHistoricalCount: retainedHistorical,
      failures,
    });
  }

  // ===========================================================================
  // 14. AUTHORIZED STUDENT CSV EXPORT (FORMULA-INJECTION SAFE, ZERO SECRETS)
  // ===========================================================================
  if (action === 'export-students') {
    const scope =
      body.scope === 'selected' ? 'selected' : body.scope === 'filtered' ? 'filtered' : 'all';

    let query = adminClient
      .from('student_profiles')
      .select(
        'prn, full_name, department_code, semester, registered_email, account_status, activation_status, created_at'
      )
      .is('anonymized_at', null);

    if (scope === 'selected') {
      const ids = Array.isArray(body.studentIds)
        ? body.studentIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        : [];
      if (ids.length === 0) {
        return jsonResponse(req, 400, {
          code: 'VALIDATION_ERROR',
          message: 'Select at least one student record to export.',
        });
      }
      query = query.in('id', ids.slice(0, 1000));
    } else if (scope === 'filtered') {
      query = applyStudentDirectoryFilters(query, body);
    }

    const { data: rows, error } = await query
      .order('department_code', { ascending: true })
      .order('prn', { ascending: true })
      .limit(1000);

    if (error) {
      return jsonResponse(req, 500, {
        code: 'EXPORT_FAILED',
        message: 'Unable to export student records.',
      });
    }

    const records = rows || [];
    const headers = [
      'prn',
      'full_name',
      'department',
      'semester',
      'registered_email',
      'account_status',
      'activation_status',
      'provisioned_at',
    ];
    const csvContent = serializeSafeCsv(
      headers,
      // deno-lint-ignore no-explicit-any
      records.map((r: any) => [
        r.prn,
        r.full_name,
        r.department_code,
        r.semester,
        r.registered_email,
        r.account_status,
        r.activation_status,
        r.created_at,
      ])
    );

    await writeAuditLog(
      adminClient,
      admin,
      'student_data_exported',
      'student_profiles',
      `scope:${scope}`,
      'success',
      null,
      { scope, exportedCount: records.length }
    );

    return jsonResponse(req, 200, {
      status: 'EXPORT_READY',
      exportedCount: records.length,
      filename: `SARVAM_2027_Students_${scope}_${new Date().toISOString().slice(0, 10)}.csv`,
      csvContent,
    });
  }

  // ===========================================================================
  // 15. IMMUTABLE AUDIT LOG VIEWER QUERY
  // ===========================================================================
  if (action === 'list-audit-logs') {
    let query = adminClient
      .from('audit_logs')
      .select(
        'id, action_type, affected_entity, record_id, operation_outcome, correction_reason, created_at, administrator_profiles(full_name, email)'
      )
      .order('created_at', { ascending: false })
      .limit(100);

    const moduleFilter = typeof body.module === 'string' ? body.module.trim() : 'all';
    if (moduleFilter === 'students') {
      query = query.in('affected_entity', ['student_profiles', 'import_jobs']);
    }

    const { data: logs, error } = await query;
    if (error) {
      return jsonResponse(req, 503, {
        code: 'DATABASE_UNAVAILABLE',
        message: 'Unable to fetch audit logs.',
      });
    }

    return jsonResponse(req, 200, { status: 'OK', logs: logs || [] });
  }

  return jsonResponse(req, 400, {
    code: 'UNKNOWN_ACTION',
    message: 'Unsupported student management action.',
  });
});
