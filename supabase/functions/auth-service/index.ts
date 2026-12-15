/**
 * SARVAM 2027 — Unified Authentication & First-Time Activation Edge Function (Phase 09)
 * Government Polytechnic College, Ezhukone
 *
 * Endpoint: POST /functions/v1/auth-service
 *
 * Supported Actions:
 *   1. `login`                     — Server-side PRN-to-Auth resolution, credential verification,
 *                                    inactive check, & first-time OTP initiation (never returns JWT while unactivated).
 *   2. `activation-status`         — Verifies bound activation/setup token ownership & remaining TTL.
 *   3. `resend-otp`                — Enforces 60-second cooldown & dispatches a fresh single-use 6-digit OTP.
 *   4. `verify-otp`                — Constant-time OTP hash check, 5-attempt cap, 5-min expiry, single-use step-up token.
 *   5. `complete-activation`       — Enforces 12+ char personal password, rejects temporary-password reuse,
 *                                    revokes all prior sessions, sets `min_valid_token_iat`, & activates account.
 *   6. `request-password-recovery` — Privacy-preserving PRN recovery email dispatch (blocks activation bypass).
 *   7. `validate-recovery-session` — Verifies server-authenticated recovery JWT (`amr` check) & activated status.
 *   8. `complete-password-reset`   — Resets password under verified recovery session, revokes all sessions, & sends confirmation email.
 *   9. `change-password`           — Authenticated activated student password update with current-password check & confirmation email.
 *  10. `admin-password-recovery`   — Privacy-preserving active administrator recovery email dispatch.
 */

import { createClient } from 'npm:@supabase/supabase-js@2';
import { dispatchSecurityEmail, escapeHtml, isBrevoConfigured } from '../_shared/brevo.ts';
import { jsonResponse, resolveCorsHeaders } from '../_shared/cors.ts';
import {
  decodeJwtPayload,
  generateOpaqueToken,
  generateSixDigitOtp,
  maskEmailAddress,
  sha256Hex,
  timingSafeEqualHex,
} from '../_shared/crypto.ts';

const OTP_EXPIRY_SECONDS = 300; // 5 minutes
const OTP_RESEND_COOLDOWN_SECONDS = 60; // 60 seconds
const OTP_MAX_ATTEMPTS = 5;
const PASSWORD_SETUP_WINDOW_SECONDS = 600; // 10 minutes after OTP verification
const MIN_PASSWORD_LENGTH = 12;
const MAX_PASSWORD_LENGTH = 256;

function getRequiredEnv() {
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
  const appBaseUrl = (Deno.env.get('APP_BASE_URL') || 'http://localhost:8080').trim().replace(/\/+$/, '');

  return { supabaseUrl, secretKey, publishableKey, appBaseUrl };
}

function createPrivilegedClient(supabaseUrl: string, secretKey: string) {
  return createClient(supabaseUrl, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

function createIsolatedAuthClient(supabaseUrl: string, publishableKey: string) {
  return createClient(supabaseUrl, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

function extractClientIp(req: Request): string {
  const xff = req.headers.get('x-forwarded-for') || '';
  const firstIp = xff.split(',')[0]?.trim();
  return firstIp || req.headers.get('cf-connecting-ip') || req.headers.get('x-real-ip') || 'unknown-ip';
}

function extractBearerToken(req: Request): string {
  const header = req.headers.get('authorization') || '';
  if (!/^Bearer\s+/i.test(header)) return '';
  return header.replace(/^Bearer\s+/i, '').trim();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function hashChallengeOtp(txId: string, otpCode: string): Promise<string> {
  return await sha256Hex(`sarvam2027:otp:${txId}:${otpCode}`);
}

async function hashChallengeToken(txId: string, stage: 'otp' | 'setup', rawToken: string): Promise<string> {
  return await sha256Hex(`sarvam2027:token:${stage}:${txId}:${rawToken}`);
}

// deno-lint-ignore no-explicit-any
async function enforceRateLimit(
  req: Request,
  // deno-lint-ignore no-explicit-any
  adminClient: any,
  scope: string,
  subjectRaw: string,
  maxHits: number,
  windowSeconds: number,
  cooldownSeconds = 60
): Promise<Response | null> {
  const subjectHash = await sha256Hex(`sarvam2027:rl:${scope}:${subjectRaw}`);
  const { data, error } = await adminClient.rpc('consume_auth_rate_limit', {
    p_scope: scope,
    p_subject_hash: subjectHash,
    p_max_hits: maxHits,
    p_window_seconds: windowSeconds,
    p_cooldown_seconds: cooldownSeconds,
  });

  if (error) {
    // Fail closed if rate-limit infrastructure is missing or tampered with
    return jsonResponse(req, 503, {
      code: 'SERVICE_UNAVAILABLE',
      message: 'Authentication security controls are not yet initialized on the database.',
    });
  }

  const row = Array.isArray(data) ? data[0] : data;
  if (row && row.allowed === false) {
    const retryAfter = Number(row.retry_after_seconds) || cooldownSeconds;
    return jsonResponse(
      req,
      429,
      {
        code: 'RATE_LIMITED',
        message: `Too many requests. Please wait ${retryAfter} seconds before trying again.`,
        retryAfterSeconds: retryAfter,
      },
      { 'Retry-After': String(retryAfter) }
    );
  }

  return null;
}

function validatePrnInput(raw: unknown): { valid: boolean; prn: string } {
  if (typeof raw !== 'string') return { valid: false, prn: '' };
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 64 || /\s/.test(trimmed)) {
    return { valid: false, prn: '' };
  }
  return { valid: true, prn: trimmed };
}

function validatePasswordPolicy(
  newPassword: unknown,
  confirmPassword: unknown
): { valid: boolean; code?: string; message?: string; password: string } {
  if (typeof newPassword !== 'string' || newPassword.length === 0) {
    return { valid: false, code: 'WEAK_PASSWORD', message: 'Please enter a new password.', password: '' };
  }
  if (newPassword.length < MIN_PASSWORD_LENGTH) {
    return {
      valid: false,
      code: 'WEAK_PASSWORD',
      message: `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`,
      password: '',
    };
  }
  if (newPassword.length > MAX_PASSWORD_LENGTH) {
    return {
      valid: false,
      code: 'WEAK_PASSWORD',
      message: `Password must not exceed ${MAX_PASSWORD_LENGTH} characters.`,
      password: '',
    };
  }
  if (typeof confirmPassword !== 'string' || newPassword !== confirmPassword) {
    return {
      valid: false,
      code: 'PASSWORD_MISMATCH',
      message: 'Confirmation password does not match your new password.',
      password: '',
    };
  }
  return { valid: true, password: newPassword };
}

function isRecoveryAuthenticatedJwt(jwt: string): boolean {
  const payload = decodeJwtPayload(jwt);
  const amr = payload.amr;
  if (!Array.isArray(amr)) return false;
  return amr.some((entry) => {
    if (typeof entry === 'string') {
      return entry === 'recovery' || entry === 'otp';
    }
    if (entry && typeof entry === 'object' && 'method' in entry) {
      const m = String((entry as { method: unknown }).method || '');
      return m === 'recovery' || m === 'otp';
    }
    return false;
  });
}

function buildOtpEmailContent(studentName: string, otpCode: string) {
  const safeName = escapeHtml(studentName);
  const safeOtp = escapeHtml(otpCode);
  return {
    subject: 'SARVAM 2027 — Your 6-Digit Account Verification Code',
    textContent:
      `Dear ${studentName},\n\n` +
      `Your single-use 6-digit verification code for SARVAM 2027 (Government Polytechnic College, Ezhukone) is:\n\n` +
      `${otpCode}\n\n` +
      `This code expires in 5 minutes. Do not share this verification code with anyone.\n\n` +
      `— SARVAM 2027 Arts Festival Portal`,
    htmlContent:
      `<div style="font-family:Poppins,Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#291F25;background:#FCF8F5;border-radius:16px;">` +
      `<p style="font-size:12px;letter-spacing:0.12em;text-transform:uppercase;color:#8D2948;font-weight:600;margin:0 0 8px;">SARVAM 2027 • GPC Ezhukone</p>` +
      `<h2 style="margin:0 0 12px;color:#651D34;">Verify Your College Email</h2>` +
      `<p style="margin:0 0 16px;line-height:1.6;">Dear ${safeName}, enter the single-use 6-digit code below to continue activating your SARVAM 2027 student account:</p>` +
      `<div style="background:#FFFFFF;border-radius:12px;padding:16px;text-align:center;font-size:28px;font-weight:700;letter-spacing:0.28em;color:#8D2948;margin:0 0 16px;">${safeOtp}</div>` +
      `<p style="margin:0;font-size:13px;color:#5A4A52;">This code expires in <strong>5 minutes</strong>. Never share this code with anyone.</p>` +
      `</div>`,
  };
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: resolveCorsHeaders(req) });
  }

  if (req.method !== 'POST') {
    return jsonResponse(req, 405, { code: 'METHOD_NOT_ALLOWED', message: 'POST method required.' });
  }

  const { supabaseUrl, secretKey, publishableKey, appBaseUrl } = getRequiredEnv();
  if (!supabaseUrl || !secretKey || !publishableKey) {
    return jsonResponse(req, 503, {
      code: 'BACKEND_ENV_INCOMPLETE',
      message: 'Server authentication environment variables are not fully configured.',
    });
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new Error('Invalid JSON object');
    }
  } catch {
    return jsonResponse(req, 400, { code: 'INVALID_REQUEST', message: 'Invalid JSON request payload.' });
  }

  const action = typeof body.action === 'string' ? body.action.trim() : '';
  const clientIp = extractClientIp(req);
  const adminClient = createPrivilegedClient(supabaseUrl, secretKey);

  // ===========================================================================
  // ACTION 1: STUDENT PRN LOGIN & FIRST-TIME ACTIVATION INITIATION
  // ===========================================================================
  if (action === 'login') {
    const prnCheck = validatePrnInput(body.prn);
    const password = typeof body.password === 'string' ? body.password : '';

    if (!prnCheck.valid || !password || password.length > MAX_PASSWORD_LENGTH) {
      return jsonResponse(req, 400, {
        code: 'VALIDATION_ERROR',
        message: 'Valid Permanent Register Number and password are required.',
      });
    }

    const ipLimit = await enforceRateLimit(req, adminClient, 'login_ip', clientIp, 20, 300, 90);
    if (ipLimit) return ipLimit;

    const prnLimit = await enforceRateLimit(
      req,
      adminClient,
      'login_ip_prn',
      `${clientIp}:${prnCheck.prn.toUpperCase()}`,
      8,
      300,
      120
    );
    if (prnLimit) return prnLimit;

    const { data: student, error: profileErr } = await adminClient
      .from('student_profiles')
      .select(
        'id, auth_user_id, prn, full_name, registered_email, account_status, activation_status, anonymized_at, min_valid_token_iat'
      )
      .eq('prn', prnCheck.prn)
      .maybeSingle();

    if (profileErr) {
      return jsonResponse(req, 503, {
        code: 'DATABASE_UNAVAILABLE',
        message: 'Authentication database tables are not yet initialized.',
      });
    }

    if (!student || student.anonymized_at || !student.auth_user_id) {
      await sleep(220);
      return jsonResponse(req, 401, {
        code: 'INVALID_CREDENTIALS',
        message: 'The Permanent Register Number or password did not match our records. Please check and try again.',
      });
    }

    // Verify password against Supabase Auth using an isolated client
    const isolatedAuth = createIsolatedAuthClient(supabaseUrl, publishableKey);
    const { data: signInData, error: signInErr } = await isolatedAuth.auth.signInWithPassword({
      email: student.registered_email,
      password,
    });

    if (signInErr || !signInData?.session) {
      return jsonResponse(req, 401, {
        code: 'INVALID_CREDENTIALS',
        message: 'The Permanent Register Number or password did not match our records. Please check and try again.',
      });
    }

    // Enforce deactivated account restriction AFTER credential check (prevents PRN status enumeration)
    if (student.account_status === 'inactive') {
      await adminClient.rpc('revoke_all_user_sessions', { p_auth_user_id: student.auth_user_id });
      return jsonResponse(req, 403, {
        code: 'ACCOUNT_INACTIVE',
        message:
          'This student account is currently deactivated. Please contact your department faculty coordinator.',
      });
    }

    // Enforce Mandatory First-Time Account Activation (NEVER return a Supabase JWT before activation!)
    if (student.activation_status !== 'activated' || student.account_status !== 'active') {
      // Immediately revoke the transient temporary-password session in GoTrue & auth.sessions
      await adminClient.rpc('revoke_all_user_sessions', { p_auth_user_id: student.auth_user_id });

      if (!isBrevoConfigured()) {
        return jsonResponse(req, 503, {
          code: 'EMAIL_DELIVERY_UNAVAILABLE',
          message:
            'First-time email OTP delivery is not configured yet (Brevo sender credentials pending). Account activation cannot proceed until email delivery is enabled.',
        });
      }

      // Enforce 60-second OTP send cooldown across repeated login attempts
      const { data: recentChallenge } = await adminClient
        .from('account_activation')
        .select('id, resend_available_at, status')
        .eq('student_id', student.id)
        .eq('status', 'pending')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (recentChallenge?.resend_available_at) {
        const waitMs = new Date(recentChallenge.resend_available_at).getTime() - Date.now();
        if (waitMs > 0) {
          const retrySec = Math.ceil(waitMs / 1000);
          return jsonResponse(req, 429, {
            code: 'COOLDOWN_ACTIVE',
            message: `A verification code was sent recently. Please wait ${retrySec} seconds before requesting another code.`,
            retryAfterSeconds: retrySec,
          });
        }
      }

      // Invalidate any older uncompleted challenges for this student
      await adminClient
        .from('account_activation')
        .update({ status: 'invalidated' })
        .eq('student_id', student.id)
        .in('status', ['pending', 'verified']);

      const txId = crypto.randomUUID();
      const otpCode = generateSixDigitOtp();
      const activationToken = generateOpaqueToken(32);
      const otpHash = await hashChallengeOtp(txId, otpCode);
      const tokenHash = await hashChallengeToken(txId, 'otp', activationToken);
      const maskedEmail = maskEmailAddress(student.registered_email);

      const nowMs = Date.now();
      const expiresAt = new Date(nowMs + OTP_EXPIRY_SECONDS * 1000).toISOString();
      const resendAvailableAt = new Date(nowMs + OTP_RESEND_COOLDOWN_SECONDS * 1000).toISOString();

      const { data: insertedChallenge, error: insertErr } = await adminClient
        .from('account_activation')
        .insert({
          student_id: student.id,
          auth_user_id: student.auth_user_id,
          activation_tx_id: txId,
          otp_code_hash: otpHash,
          challenge_token_hash: tokenHash,
          target_email_masked: maskedEmail,
          attempt_count: 0,
          max_attempts: OTP_MAX_ATTEMPTS,
          resend_available_at: resendAvailableAt,
          expires_at: expiresAt,
          status: 'pending',
        })
        .select('id')
        .single();

      if (insertErr || !insertedChallenge) {
        return jsonResponse(req, 500, {
          code: 'CHALLENGE_CREATION_FAILED',
          message: 'Unable to initialize your email verification challenge right now.',
        });
      }

      const otpMail = buildOtpEmailContent(student.full_name, otpCode);
      const mailResult = await dispatchSecurityEmail({
        adminClient,
        idempotencyKey: `activation-otp:${txId}:1`,
        recipientStudentId: student.id,
        recipientEmail: student.registered_email,
        recipientName: student.full_name,
        emailCategory: 'account_verification',
        subject: otpMail.subject,
        textContent: otpMail.textContent,
        htmlContent: otpMail.htmlContent,
        safeQueueVariables: { student_name: student.full_name, purpose: 'first_login_activation' },
      });

      if (!mailResult.sent) {
        await adminClient
          .from('account_activation')
          .update({ status: 'invalidated' })
          .eq('id', insertedChallenge.id);

        return jsonResponse(req, mailResult.rateLimited ? 429 : 503, {
          code: mailResult.errorCode || 'EMAIL_DELIVERY_FAILED',
          message: mailResult.rateLimited
            ? 'Verification email service is temporarily rate-limited. Please try again shortly.'
            : 'Unable to deliver the verification code to your registered email address right now.',
        });
      }

      await adminClient
        .from('student_profiles')
        .update({ activation_status: 'otp_pending' })
        .eq('id', student.id);

      return jsonResponse(req, 200, {
        status: 'ACTIVATION_REQUIRED',
        activationTxId: txId,
        activationToken,
        maskedEmail,
        expiresAt,
        resendAvailableAt,
        expiresInSeconds: OTP_EXPIRY_SECONDS,
        resendCooldownSeconds: OTP_RESEND_COOLDOWN_SECONDS,
      });
    }

    // Activated & active student -> ensure token iat satisfies min_valid_token_iat
    const tokenPayload = decodeJwtPayload(signInData.session.access_token);
    const issuedIat = Number(tokenPayload.iat || 0);
    if (student.min_valid_token_iat > 0 && issuedIat < student.min_valid_token_iat) {
      // Clock boundary adjustment when sign-in occurred within the exact cutoff second
      await adminClient
        .from('student_profiles')
        .update({ min_valid_token_iat: issuedIat })
        .eq('id', student.id);
    }

    return jsonResponse(req, 200, {
      status: 'AUTHENTICATED',
      session: {
        access_token: signInData.session.access_token,
        refresh_token: signInData.session.refresh_token,
      },
    });
  }

  // ===========================================================================
  // ACTION 2: ACTIVATION STAGE STATUS CHECK (BLOCKS DIRECT URL BYPASS)
  // ===========================================================================
  if (action === 'activation-status') {
    const rl = await enforceRateLimit(req, adminClient, 'activation_status_ip', clientIp, 40, 300, 60);
    if (rl) return rl;

    const txId = typeof body.activationTxId === 'string' ? body.activationTxId.trim() : '';
    const stage = body.stage === 'setup' ? 'setup' : 'otp';
    const rawToken = typeof body.token === 'string' ? body.token.trim() : '';

    if (!txId || !rawToken) {
      return jsonResponse(req, 401, {
        valid: false,
        code: 'SESSION_REQUIRED',
        message: 'A server-verified activation session is required.',
      });
    }

    const { data: challenge } = await adminClient
      .from('account_activation')
      .select(
        'id, student_id, activation_tx_id, challenge_token_hash, target_email_masked, resend_available_at, expires_at, setup_expires_at, status'
      )
      .eq('activation_tx_id', txId)
      .maybeSingle();

    if (!challenge || !challenge.challenge_token_hash) {
      return jsonResponse(req, 401, {
        valid: false,
        code: 'SESSION_REQUIRED',
        message: 'Verification session not found or already completed.',
      });
    }

    const expectedHash = await hashChallengeToken(txId, stage, rawToken);
    if (!timingSafeEqualHex(challenge.challenge_token_hash, expectedHash)) {
      return jsonResponse(req, 401, {
        valid: false,
        code: 'SESSION_REQUIRED',
        message: 'Invalid verification session credentials.',
      });
    }

    const { data: student } = await adminClient
      .from('student_profiles')
      .select('account_status, activation_status')
      .eq('id', challenge.student_id)
      .maybeSingle();

    if (!student || student.account_status === 'inactive' || student.activation_status === 'activated') {
      return jsonResponse(req, 403, {
        valid: false,
        code: 'CHALLENGE_INVALID',
        message: 'This account is no longer eligible for first-time activation.',
      });
    }

    const nowMs = Date.now();
    if (stage === 'otp') {
      if (challenge.status !== 'pending' && challenge.status !== 'expired') {
        return jsonResponse(req, 401, {
          valid: false,
          code: 'SESSION_REQUIRED',
          message: 'This OTP challenge has already been used or invalidated.',
        });
      }
      const expired = new Date(challenge.expires_at).getTime() <= nowMs;
      if (expired && challenge.status === 'pending') {
        await adminClient.from('account_activation').update({ status: 'expired' }).eq('id', challenge.id);
      }
      return jsonResponse(req, 200, {
        valid: true,
        stage: 'otp',
        expired,
        maskedEmail: challenge.target_email_masked,
        expiresAt: challenge.expires_at,
        resendAvailableAt: challenge.resend_available_at,
      });
    }

    // stage === 'setup'
    if (challenge.status !== 'verified') {
      return jsonResponse(req, 401, {
        valid: false,
        code: 'SESSION_REQUIRED',
        message: 'Email OTP verification must be completed before creating your personal password.',
      });
    }

    if (challenge.setup_expires_at && new Date(challenge.setup_expires_at).getTime() <= nowMs) {
      await adminClient.from('account_activation').update({ status: 'expired' }).eq('id', challenge.id);
      return jsonResponse(req, 410, {
        valid: false,
        code: 'SETUP_SESSION_EXPIRED',
        message: 'Your password setup session expired. Please sign in again to verify and activate your account.',
      });
    }

    return jsonResponse(req, 200, {
      valid: true,
      stage: 'setup',
      maskedEmail: challenge.target_email_masked,
      setupExpiresAt: challenge.setup_expires_at,
    });
  }

  // ===========================================================================
  // ACTION 3: RESEND ACTIVATION OTP (60-SECOND COOLDOWN ENFORCED SERVER-SIDE)
  // ===========================================================================
  if (action === 'resend-otp') {
    const txId = typeof body.activationTxId === 'string' ? body.activationTxId.trim() : '';
    const activationToken = typeof body.activationToken === 'string' ? body.activationToken.trim() : '';

    if (!txId || !activationToken) {
      return jsonResponse(req, 401, {
        code: 'SESSION_REQUIRED',
        message: 'Active verification challenge required to resend OTP.',
      });
    }

    const rl = await enforceRateLimit(req, adminClient, 'resend_otp_tx', `${clientIp}:${txId}`, 5, 600, 120);
    if (rl) return rl;

    const { data: challenge } = await adminClient
      .from('account_activation')
      .select('id, student_id, challenge_token_hash, resend_available_at, status, consumed_at, created_at')
      .eq('activation_tx_id', txId)
      .maybeSingle();

    if (!challenge || challenge.consumed_at || !['pending', 'expired'].includes(challenge.status)) {
      return jsonResponse(req, 401, {
        code: 'SESSION_REQUIRED',
        message: 'This verification session is no longer active. Please sign in again.',
      });
    }

    const expectedTokenHash = await hashChallengeToken(txId, 'otp', activationToken);
    if (!timingSafeEqualHex(challenge.challenge_token_hash, expectedTokenHash)) {
      return jsonResponse(req, 401, {
        code: 'SESSION_REQUIRED',
        message: 'Invalid verification session token.',
      });
    }

    // Cap total lifetime of an activation transaction to 30 minutes
    if (Date.now() - new Date(challenge.created_at).getTime() > 30 * 60 * 1000) {
      await adminClient.from('account_activation').update({ status: 'invalidated' }).eq('id', challenge.id);
      return jsonResponse(req, 410, {
        code: 'SESSION_EXPIRED',
        message: 'Verification session timed out. Please return to Student Login and sign in again.',
      });
    }

    const cooldownRemainingMs = new Date(challenge.resend_available_at).getTime() - Date.now();
    if (cooldownRemainingMs > 0) {
      const retryAfterSeconds = Math.ceil(cooldownRemainingMs / 1000);
      return jsonResponse(req, 429, {
        code: 'COOLDOWN_ACTIVE',
        message: `Please wait ${retryAfterSeconds} seconds before requesting a new verification code.`,
        retryAfterSeconds,
      });
    }

    const { data: student } = await adminClient
      .from('student_profiles')
      .select('id, full_name, registered_email, account_status, activation_status')
      .eq('id', challenge.student_id)
      .maybeSingle();

    if (!student || student.account_status === 'inactive' || student.activation_status === 'activated') {
      return jsonResponse(req, 403, {
        code: 'ACCOUNT_UNAVAILABLE',
        message: 'Account is not eligible for OTP verification.',
      });
    }

    if (!isBrevoConfigured()) {
      return jsonResponse(req, 503, {
        code: 'EMAIL_DELIVERY_UNAVAILABLE',
        message: 'Verification email delivery is not configured yet.',
      });
    }

    const freshOtp = generateSixDigitOtp();
    const freshOtpHash = await hashChallengeOtp(txId, freshOtp);
    const nowMs = Date.now();
    const expiresAt = new Date(nowMs + OTP_EXPIRY_SECONDS * 1000).toISOString();
    const resendAvailableAt = new Date(nowMs + OTP_RESEND_COOLDOWN_SECONDS * 1000).toISOString();

    const otpMail = buildOtpEmailContent(student.full_name, freshOtp);
    const mailResult = await dispatchSecurityEmail({
      adminClient,
      idempotencyKey: `activation-otp-resend:${txId}:${nowMs}`,
      recipientStudentId: student.id,
      recipientEmail: student.registered_email,
      recipientName: student.full_name,
      emailCategory: 'account_verification',
      subject: otpMail.subject,
      textContent: otpMail.textContent,
      htmlContent: otpMail.htmlContent,
      safeQueueVariables: { student_name: student.full_name, purpose: 'first_login_otp_resend' },
    });

    if (!mailResult.sent) {
      return jsonResponse(req, mailResult.rateLimited ? 429 : 503, {
        code: mailResult.errorCode || 'EMAIL_DELIVERY_FAILED',
        message: 'Unable to send a new verification code right now. Please try again shortly.',
      });
    }

    await adminClient
      .from('account_activation')
      .update({
        otp_code_hash: freshOtpHash,
        attempt_count: 0,
        expires_at: expiresAt,
        resend_available_at: resendAvailableAt,
        status: 'pending',
      })
      .eq('id', challenge.id);

    return jsonResponse(req, 200, {
      status: 'OTP_RESENT',
      expiresAt,
      resendAvailableAt,
      expiresInSeconds: OTP_EXPIRY_SECONDS,
      resendCooldownSeconds: OTP_RESEND_COOLDOWN_SECONDS,
    });
  }

  // ===========================================================================
  // ACTION 4: VERIFY 6-DIGIT SINGLE-USE ACTIVATION OTP
  // ===========================================================================
  if (action === 'verify-otp') {
    const txId = typeof body.activationTxId === 'string' ? body.activationTxId.trim() : '';
    const activationToken = typeof body.activationToken === 'string' ? body.activationToken.trim() : '';
    const otpCode = typeof body.otpCode === 'string' ? body.otpCode.trim() : '';

    if (!txId || !activationToken || !/^\d{6}$/.test(otpCode)) {
      return jsonResponse(req, 400, {
        code: 'INVALID_OTP_FORMAT',
        message: 'Please enter a valid 6-digit numeric verification code.',
      });
    }

    const rl = await enforceRateLimit(req, adminClient, 'verify_otp_ip', `${clientIp}:${txId}`, 10, 300, 90);
    if (rl) return rl;

    const { data: challenge } = await adminClient
      .from('account_activation')
      .select(
        'id, student_id, otp_code_hash, challenge_token_hash, attempt_count, max_attempts, expires_at, consumed_at, status'
      )
      .eq('activation_tx_id', txId)
      .maybeSingle();

    if (!challenge) {
      return jsonResponse(req, 401, {
        code: 'SESSION_REQUIRED',
        message: 'Verification challenge not found. Please sign in again.',
      });
    }

    const expectedTokenHash = await hashChallengeToken(txId, 'otp', activationToken);
    if (!timingSafeEqualHex(challenge.challenge_token_hash, expectedTokenHash)) {
      return jsonResponse(req, 401, {
        code: 'SESSION_REQUIRED',
        message: 'Invalid verification challenge ownership token.',
      });
    }

    if (challenge.consumed_at || challenge.status === 'verified' || challenge.status === 'completed') {
      return jsonResponse(req, 409, {
        code: 'CHALLENGE_ALREADY_USED',
        message: 'This verification code has already been used.',
      });
    }

    if (challenge.status === 'invalidated' || challenge.attempt_count >= challenge.max_attempts) {
      return jsonResponse(req, 429, {
        code: 'OTP_ATTEMPTS_EXCEEDED',
        message: 'Maximum verification attempts reached. Please request a new OTP code or sign in again.',
      });
    }

    if (challenge.status === 'expired' || new Date(challenge.expires_at).getTime() <= Date.now()) {
      await adminClient.from('account_activation').update({ status: 'expired' }).eq('id', challenge.id);
      return jsonResponse(req, 410, {
        code: 'EXPIRED_OTP',
        message: 'Your 6-digit verification code has expired. Please click Resend OTP to receive a new code.',
      });
    }

    const submittedOtpHash = await hashChallengeOtp(txId, otpCode);
    if (!timingSafeEqualHex(challenge.otp_code_hash, submittedOtpHash)) {
      const nextAttempts = Number(challenge.attempt_count) + 1;
      const exhausted = nextAttempts >= Number(challenge.max_attempts);
      await adminClient
        .from('account_activation')
        .update({
          attempt_count: nextAttempts,
          ...(exhausted ? { status: 'invalidated' } : {}),
        })
        .eq('id', challenge.id);

      if (exhausted) {
        return jsonResponse(req, 429, {
          code: 'OTP_ATTEMPTS_EXCEEDED',
          message: 'Maximum verification attempts exceeded. Please sign in again to request a new code.',
        });
      }

      const remaining = Math.max(0, Number(challenge.max_attempts) - nextAttempts);
      return jsonResponse(req, 400, {
        code: 'INCORRECT_OTP',
        message: `The 6-digit verification code entered is not valid. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`,
        remainingAttempts: remaining,
      });
    }

    // OTP matched! Atomically consume single-use challenge & rotate token to step-up `passwordSetupToken`
    const passwordSetupToken = generateOpaqueToken(32);
    const setupTokenHash = await hashChallengeToken(txId, 'setup', passwordSetupToken);
    const nowIso = new Date().toISOString();
    const setupExpiresAt = new Date(Date.now() + PASSWORD_SETUP_WINDOW_SECONDS * 1000).toISOString();

    const { data: consumedRow, error: consumeErr } = await adminClient
      .from('account_activation')
      .update({
        status: 'verified',
        consumed_at: nowIso,
        setup_expires_at: setupExpiresAt,
        challenge_token_hash: setupTokenHash,
      })
      .eq('id', challenge.id)
      .eq('status', 'pending')
      .is('consumed_at', null)
      .select('id')
      .maybeSingle();

    if (consumeErr || !consumedRow) {
      return jsonResponse(req, 409, {
        code: 'CHALLENGE_ALREADY_USED',
        message: 'This verification challenge was already consumed.',
      });
    }

    await adminClient
      .from('student_profiles')
      .update({
        activation_status: 'otp_verified',
        email_verified_at: nowIso,
      })
      .eq('id', challenge.student_id);

    return jsonResponse(req, 200, {
      status: 'OTP_VERIFIED',
      activationTxId: txId,
      passwordSetupToken,
      setupExpiresAt,
    });
  }

  // ===========================================================================
  // ACTION 5: COMPLETE FIRST-TIME ACCOUNT ACTIVATION & PERSONAL PASSWORD SETUP
  // ===========================================================================
  if (action === 'complete-activation') {
    const txId = typeof body.activationTxId === 'string' ? body.activationTxId.trim() : '';
    const setupToken = typeof body.passwordSetupToken === 'string' ? body.passwordSetupToken.trim() : '';

    if (!txId || !setupToken) {
      return jsonResponse(req, 401, {
        code: 'SESSION_REQUIRED',
        message: 'Verified email activation session required to create your personal password.',
      });
    }

    const rl = await enforceRateLimit(req, adminClient, 'complete_activation', `${clientIp}:${txId}`, 6, 600, 120);
    if (rl) return rl;

    const pwCheck = validatePasswordPolicy(body.newPassword, body.confirmPassword);
    if (!pwCheck.valid) {
      return jsonResponse(req, 400, {
        code: pwCheck.code || 'WEAK_PASSWORD',
        message: pwCheck.message || 'Password does not meet security requirements.',
      });
    }

    const { data: challenge } = await adminClient
      .from('account_activation')
      .select('id, student_id, auth_user_id, challenge_token_hash, setup_expires_at, completed_at, status')
      .eq('activation_tx_id', txId)
      .maybeSingle();

    if (!challenge || challenge.status !== 'verified' || challenge.completed_at) {
      return jsonResponse(req, 401, {
        code: 'SESSION_REQUIRED',
        message: 'Activation challenge is invalid or already completed.',
      });
    }

    const expectedSetupHash = await hashChallengeToken(txId, 'setup', setupToken);
    if (!timingSafeEqualHex(challenge.challenge_token_hash, expectedSetupHash)) {
      return jsonResponse(req, 401, {
        code: 'SESSION_REQUIRED',
        message: 'Invalid password setup authorization token.',
      });
    }

    if (challenge.setup_expires_at && new Date(challenge.setup_expires_at).getTime() <= Date.now()) {
      await adminClient.from('account_activation').update({ status: 'expired' }).eq('id', challenge.id);
      return jsonResponse(req, 410, {
        code: 'SETUP_SESSION_EXPIRED',
        message: 'Password setup window expired. Please sign in again to complete activation.',
      });
    }

    const { data: student } = await adminClient
      .from('student_profiles')
      .select('id, auth_user_id, full_name, registered_email, account_status, activation_status')
      .eq('id', challenge.student_id)
      .maybeSingle();

    if (
      !student ||
      !student.auth_user_id ||
      student.account_status === 'inactive' ||
      student.activation_status !== 'otp_verified'
    ) {
      return jsonResponse(req, 403, {
        code: 'ACTIVATION_NOT_ELIGIBLE',
        message: 'Account is not in a valid verified activation state.',
      });
    }

    // CRITICAL SECURITY CHECK: Reject reuse of the shared temporary password as the personal password
    const isolatedCheckClient = createIsolatedAuthClient(supabaseUrl, publishableKey);
    const { data: tempMatchData } = await isolatedCheckClient.auth.signInWithPassword({
      email: student.registered_email,
      password: pwCheck.password,
    });

    if (tempMatchData?.session) {
      await adminClient.rpc('revoke_all_user_sessions', { p_auth_user_id: student.auth_user_id });
      return jsonResponse(req, 400, {
        code: 'TEMP_PASSWORD_REUSE_FORBIDDEN',
        message:
          'Your personal password cannot be the same as your initial temporary password. Please create a unique personal password or passphrase.',
      });
    }

    // Update password in Supabase Auth & confirm email ownership
    const { error: updateAuthErr } = await adminClient.auth.admin.updateUserById(student.auth_user_id, {
      password: pwCheck.password,
      email_confirm: true,
    });

    if (updateAuthErr) {
      return jsonResponse(req, 500, {
        code: 'PASSWORD_UPDATE_FAILED',
        message: 'Unable to save your personal password right now. Please try again.',
      });
    }

    // Revoke ALL previous temporary sessions/refresh tokens and advance Unix epoch second
    await adminClient.rpc('revoke_all_user_sessions', { p_auth_user_id: student.auth_user_id });
    await sleep(1100);

    // Mint fresh post-activation session whose `iat` is strictly greater than all pre-activation tokens
    const freshAuthClient = createIsolatedAuthClient(supabaseUrl, publishableKey);
    const { data: activatedSessionData, error: freshSignInErr } = await freshAuthClient.auth.signInWithPassword({
      email: student.registered_email,
      password: pwCheck.password,
    });

    if (freshSignInErr || !activatedSessionData?.session) {
      return jsonResponse(req, 500, {
        code: 'SESSION_CREATION_FAILED',
        message: 'Password updated, but session initialization failed. Please sign in from Student Login.',
      });
    }

    const newJwtPayload = decodeJwtPayload(activatedSessionData.session.access_token);
    const newTokenIat = Math.max(1, Number(newJwtPayload.iat || Math.floor(Date.now() / 1000)));
    const nowIso = new Date().toISOString();

    await adminClient
      .from('account_activation')
      .update({
        status: 'completed',
        completed_at: nowIso,
        challenge_token_hash: null,
      })
      .eq('id', challenge.id);

    await adminClient
      .from('student_profiles')
      .update({
        account_status: 'active',
        activation_status: 'activated',
        activated_at: nowIso,
        email_verified_at: nowIso,
        password_updated_at: nowIso,
        min_valid_token_iat: newTokenIat,
      })
      .eq('id', student.id);

    await adminClient.from('notifications').insert({
      recipient_student_id: student.id,
      notification_type: 'security',
      title: 'Student Account Activated',
      message:
        'Your SARVAM 2027 email address was verified and your personal password has been set securely.',
      action_path: 'privacy-security.html',
      idempotency_key: `notif:activated:${student.id}`,
    });

    return jsonResponse(req, 200, {
      status: 'ACTIVATED',
      session: {
        access_token: activatedSessionData.session.access_token,
        refresh_token: activatedSessionData.session.refresh_token,
      },
    });
  }

  // ===========================================================================
  // ACTION 6: FORGOT PASSWORD REQUEST (PRIVACY-PRESERVING & BLOCKS ACTIVATION BYPASS)
  // ===========================================================================
  if (action === 'request-password-recovery') {
    const prnCheck = validatePrnInput(body.prn);
    if (!prnCheck.valid) {
      return jsonResponse(req, 400, {
        code: 'VALIDATION_ERROR',
        message: 'Please enter a valid Permanent Register Number (PRN).',
      });
    }

    const ipRl = await enforceRateLimit(req, adminClient, 'recovery_ip', clientIp, 6, 900, 180);
    if (ipRl) return ipRl;

    const prnRl = await enforceRateLimit(
      req,
      adminClient,
      'recovery_prn',
      prnCheck.prn.toUpperCase(),
      3,
      900,
      300
    );
    if (prnRl) return prnRl;

    if (!isBrevoConfigured()) {
      return jsonResponse(req, 503, {
        code: 'EMAIL_DELIVERY_UNAVAILABLE',
        message:
          'Password recovery email delivery is not configured yet (Brevo credentials pending). No recovery email was sent.',
      });
    }

    const genericSuccessMessage =
      'If an active, verified student account matches this Permanent Register Number, password recovery instructions will be sent to its registered college email address.';

    const { data: student } = await adminClient
      .from('student_profiles')
      .select('id, auth_user_id, full_name, registered_email, account_status, activation_status, anonymized_at')
      .eq('prn', prnCheck.prn)
      .maybeSingle();

    // CRITICAL: Only already-activated, active students can use Forgot Password.
    // Unactivated accounts NEVER receive a recovery link that could bypass mandatory first-time activation.
    if (
      !student ||
      student.anonymized_at ||
      !student.auth_user_id ||
      student.account_status !== 'active' ||
      student.activation_status !== 'activated'
    ) {
      await sleep(260);
      return jsonResponse(req, 200, {
        status: 'RECOVERY_ACCEPTED',
        message: genericSuccessMessage,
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
        code: 'RECOVERY_UNAVAILABLE',
        message: 'Unable to prepare password recovery right now. Please try again later.',
      });
    }

    const recoveryUrl = `${redirectTo}?token_hash=${encodeURIComponent(hashedToken)}&type=recovery`;
    const safeName = escapeHtml(student.full_name);
    const safeUrl = escapeHtml(recoveryUrl);

    const mailRes = await dispatchSecurityEmail({
      adminClient,
      idempotencyKey: `recovery:${student.id}:${Date.now()}`,
      recipientStudentId: student.id,
      recipientEmail: student.registered_email,
      recipientName: student.full_name,
      emailCategory: 'password_recovery',
      subject: 'SARVAM 2027 — Password Recovery Instructions',
      textContent:
        `Dear ${student.full_name},\n\n` +
        `A password reset was requested for your SARVAM 2027 student account.\n` +
        `Open the single-use recovery link below to create a new password:\n\n` +
        `${recoveryUrl}\n\n` +
        `If you did not request this reset, you may safely ignore this email.\n\n` +
        `— SARVAM 2027 Arts Festival Portal`,
      htmlContent:
        `<div style="font-family:Poppins,Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#291F25;background:#FCF8F5;border-radius:16px;">` +
        `<p style="font-size:12px;letter-spacing:0.12em;text-transform:uppercase;color:#8D2948;font-weight:600;margin:0 0 8px;">SARVAM 2027 • GPC Ezhukone</p>` +
        `<h2 style="margin:0 0 12px;color:#651D34;">Reset Your Password</h2>` +
        `<p style="margin:0 0 18px;line-height:1.6;">Dear ${safeName}, click the button below to reset your SARVAM 2027 personal password. This single-use recovery link expires automatically.</p>` +
        `<p style="margin:0 0 18px;"><a href="${safeUrl}" style="display:inline-block;background:#8D2948;color:#FFFFFF;text-decoration:none;padding:12px 22px;border-radius:999px;font-weight:600;">Reset Personal Password</a></p>` +
        `<p style="margin:0;font-size:13px;color:#5A4A52;">If you did not request a password reset, you can safely ignore this message.</p>` +
        `</div>`,
      safeQueueVariables: { student_name: student.full_name, purpose: 'student_password_recovery' },
    });

    if (!mailRes.sent) {
      return jsonResponse(req, mailRes.rateLimited ? 429 : 503, {
        code: mailRes.errorCode || 'EMAIL_DELIVERY_FAILED',
        message: 'Password recovery email service is temporarily unavailable. Please try again later.',
      });
    }

    return jsonResponse(req, 200, {
      status: 'RECOVERY_ACCEPTED',
      message: genericSuccessMessage,
    });
  }

  // ===========================================================================
  // ACTION 7: VALIDATE SERVER-VERIFIED RECOVERY SESSION ON RESET-PASSWORD PAGE
  // ===========================================================================
  if (action === 'validate-recovery-session') {
    const jwt = extractBearerToken(req);
    if (!jwt) {
      return jsonResponse(req, 401, {
        valid: false,
        code: 'RECOVERY_SESSION_REQUIRED',
        message: 'No verified password recovery session was found.',
      });
    }

    const { data: userRes, error: userErr } = await adminClient.auth.getUser(jwt);
    if (userErr || !userRes?.user || !isRecoveryAuthenticatedJwt(jwt)) {
      return jsonResponse(req, 401, {
        valid: false,
        code: 'RECOVERY_SESSION_INVALID',
        message: 'This password recovery link is invalid or has expired.',
      });
    }

    const { data: student } = await adminClient
      .from('student_profiles')
      .select('id, registered_email, account_status, activation_status')
      .eq('auth_user_id', userRes.user.id)
      .maybeSingle();

    if (!student || student.account_status !== 'active' || student.activation_status !== 'activated') {
      return jsonResponse(req, 403, {
        valid: false,
        code: 'ACTIVATION_BYPASS_BLOCKED',
        message:
          'First-time account activation must be completed before password recovery can be used. Please sign in with your initial credentials or contact your department coordinator.',
      });
    }

    return jsonResponse(req, 200, {
      valid: true,
      maskedEmail: maskEmailAddress(student.registered_email),
    });
  }

  // ===========================================================================
  // ACTION 8: COMPLETE PASSWORD RESET & DISPATCH RESET CONFIRMATION EMAIL
  // ===========================================================================
  if (action === 'complete-password-reset') {
    const jwt = extractBearerToken(req);
    if (!jwt) {
      return jsonResponse(req, 401, {
        code: 'RECOVERY_SESSION_REQUIRED',
        message: 'A server-verified recovery session is required to reset your password.',
      });
    }

    const rl = await enforceRateLimit(req, adminClient, 'complete_reset_ip', clientIp, 6, 600, 120);
    if (rl) return rl;

    const pwCheck = validatePasswordPolicy(body.newPassword, body.confirmPassword);
    if (!pwCheck.valid) {
      return jsonResponse(req, 400, {
        code: pwCheck.code || 'WEAK_PASSWORD',
        message: pwCheck.message || 'Password does not meet security requirements.',
      });
    }

    const { data: userRes, error: userErr } = await adminClient.auth.getUser(jwt);
    if (userErr || !userRes?.user || !isRecoveryAuthenticatedJwt(jwt)) {
      return jsonResponse(req, 401, {
        code: 'RECOVERY_SESSION_INVALID',
        message: 'Your recovery session is invalid or has expired. Please request a new reset link.',
      });
    }

    const { data: student } = await adminClient
      .from('student_profiles')
      .select('id, auth_user_id, full_name, registered_email, account_status, activation_status')
      .eq('auth_user_id', userRes.user.id)
      .maybeSingle();

    // Never permit recovery to activate an unactivated account or unlock a deactivated account
    if (!student || student.account_status !== 'active' || student.activation_status !== 'activated') {
      return jsonResponse(req, 403, {
        code: 'ACTIVATION_BYPASS_BLOCKED',
        message: 'Password recovery is available only for active, already-activated student accounts.',
      });
    }

    const { error: updateErr } = await adminClient.auth.admin.updateUserById(userRes.user.id, {
      password: pwCheck.password,
    });

    if (updateErr) {
      return jsonResponse(req, 500, {
        code: 'PASSWORD_UPDATE_FAILED',
        message: 'Unable to reset your password right now. Please try again.',
      });
    }

    const { data: cutoffIat } = await adminClient.rpc('revoke_all_user_sessions', {
      p_auth_user_id: userRes.user.id,
    });

    const nowIso = new Date().toISOString();
    await adminClient
      .from('student_profiles')
      .update({
        password_updated_at: nowIso,
        min_valid_token_iat: Number(cutoffIat) || Math.floor(Date.now() / 1000) + 1,
      })
      .eq('id', student.id);

    await adminClient.from('notifications').insert({
      recipient_student_id: student.id,
      notification_type: 'security',
      title: 'Password Reset Completed',
      message: 'Your SARVAM 2027 account password was reset via verified email recovery.',
      action_path: 'privacy-security.html',
      idempotency_key: `notif:pw-reset:${student.id}:${Date.now()}`,
    });

    const mailRes = await dispatchSecurityEmail({
      adminClient,
      idempotencyKey: `pw-reset-confirm:${student.id}:${Date.now()}`,
      recipientStudentId: student.id,
      recipientEmail: student.registered_email,
      recipientName: student.full_name,
      emailCategory: 'password_reset_confirmation',
      subject: 'SARVAM 2027 — Password Reset Confirmation',
      textContent:
        `Dear ${student.full_name},\n\n` +
        `Your SARVAM 2027 student account password was reset successfully.\n` +
        `If you did not perform this action, contact your department faculty coordinator immediately.\n\n` +
        `— SARVAM 2027 Arts Festival Portal`,
      htmlContent:
        `<div style="font-family:Poppins,Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#291F25;background:#FCF8F5;border-radius:16px;">` +
        `<p style="font-size:12px;letter-spacing:0.12em;text-transform:uppercase;color:#8D2948;font-weight:600;margin:0 0 8px;">SARVAM 2027 • Security Confirmation</p>` +
        `<h2 style="margin:0 0 12px;color:#651D34;">Password Reset Confirmed</h2>` +
        `<p style="margin:0 0 12px;line-height:1.6;">Dear ${escapeHtml(student.full_name)}, your SARVAM 2027 personal password was reset successfully and all previous active sessions have been signed out.</p>` +
        `<p style="margin:0;font-size:13px;color:#5A4A52;">If you did not authorize this change, contact your department faculty coordinator immediately.</p>` +
        `</div>`,
      safeQueueVariables: { student_name: student.full_name, purpose: 'password_reset_confirmation' },
    });

    return jsonResponse(req, 200, {
      status: 'PASSWORD_RESET_COMPLETED',
      confirmationEmailSent: mailRes.sent,
    });
  }

  // ===========================================================================
  // ACTION 9: AUTHENTICATED STUDENT CHANGE PASSWORD (PRIVACY & SECURITY ONLY)
  // ===========================================================================
  if (action === 'change-password') {
    const jwt = extractBearerToken(req);
    if (!jwt) {
      return jsonResponse(req, 401, {
        code: 'SESSION_REQUIRED',
        message: 'Authenticated student session required.',
      });
    }

    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    if (!currentPassword) {
      return jsonResponse(req, 400, {
        code: 'CURRENT_PASSWORD_REQUIRED',
        message: 'Please enter your current password.',
      });
    }

    const pwCheck = validatePasswordPolicy(body.newPassword, body.confirmPassword);
    if (!pwCheck.valid) {
      return jsonResponse(req, 400, {
        code: pwCheck.code || 'WEAK_PASSWORD',
        message: pwCheck.message || 'New password does not meet security requirements.',
      });
    }

    if (pwCheck.password === currentPassword) {
      return jsonResponse(req, 400, {
        code: 'PASSWORD_UNCHANGED',
        message: 'Your new password must be different from your current password.',
      });
    }

    const { data: userRes, error: userErr } = await adminClient.auth.getUser(jwt);
    if (userErr || !userRes?.user) {
      return jsonResponse(req, 401, {
        code: 'SESSION_REQUIRED',
        message: 'Your student session has expired. Please sign in again.',
      });
    }

    const rl = await enforceRateLimit(req, adminClient, 'change_pw_user', userRes.user.id, 6, 600, 120);
    if (rl) return rl;

    const { data: student } = await adminClient
      .from('student_profiles')
      .select('id, auth_user_id, full_name, registered_email, account_status, activation_status, min_valid_token_iat')
      .eq('auth_user_id', userRes.user.id)
      .maybeSingle();

    const callerIat = Number(decodeJwtPayload(jwt).iat || 0);
    if (
      !student ||
      student.account_status !== 'active' ||
      student.activation_status !== 'activated' ||
      (student.min_valid_token_iat > 0 && callerIat < student.min_valid_token_iat)
    ) {
      return jsonResponse(req, 403, {
        code: 'ACCESS_DENIED',
        message: 'Active verified student session required to modify your password.',
      });
    }

    // Verify current password server-side before modifying credentials
    const isolatedVerify = createIsolatedAuthClient(supabaseUrl, publishableKey);
    const { data: verifyData, error: verifyErr } = await isolatedVerify.auth.signInWithPassword({
      email: student.registered_email,
      password: currentPassword,
    });

    if (verifyErr || !verifyData?.session) {
      return jsonResponse(req, 401, {
        code: 'INVALID_CURRENT_PASSWORD',
        message: 'The current password you entered is incorrect.',
      });
    }

    const { error: updateErr } = await adminClient.auth.admin.updateUserById(userRes.user.id, {
      password: pwCheck.password,
    });

    if (updateErr) {
      return jsonResponse(req, 500, {
        code: 'PASSWORD_UPDATE_FAILED',
        message: 'Unable to update your password right now. Please try again.',
      });
    }

    // Revoke all old sessions, advance epoch second, and mint fresh post-change session
    await adminClient.rpc('revoke_all_user_sessions', { p_auth_user_id: userRes.user.id });
    await sleep(1100);

    const freshClient = createIsolatedAuthClient(supabaseUrl, publishableKey);
    const { data: freshData, error: freshErr } = await freshClient.auth.signInWithPassword({
      email: student.registered_email,
      password: pwCheck.password,
    });

    if (freshErr || !freshData?.session) {
      return jsonResponse(req, 200, {
        status: 'PASSWORD_CHANGED_RELOGIN_REQUIRED',
        confirmationEmailSent: false,
      });
    }

    const freshIat = Math.max(1, Number(decodeJwtPayload(freshData.session.access_token).iat || 0));
    const nowIso = new Date().toISOString();

    await adminClient
      .from('student_profiles')
      .update({
        password_updated_at: nowIso,
        min_valid_token_iat: freshIat,
      })
      .eq('id', student.id);

    await adminClient.from('notifications').insert({
      recipient_student_id: student.id,
      notification_type: 'security',
      title: 'Personal Password Updated',
      message: 'Your SARVAM 2027 account password was updated from Profile → Privacy & Security.',
      action_path: 'privacy-security.html',
      idempotency_key: `notif:pw-change:${student.id}:${Date.now()}`,
    });

    const mailRes = await dispatchSecurityEmail({
      adminClient,
      idempotencyKey: `pw-change-confirm:${student.id}:${Date.now()}`,
      recipientStudentId: student.id,
      recipientEmail: student.registered_email,
      recipientName: student.full_name,
      emailCategory: 'password_change_confirmation',
      subject: 'SARVAM 2027 — Security Notice: Password Updated',
      textContent:
        `Dear ${student.full_name},\n\n` +
        `Your SARVAM 2027 personal password was updated from your authenticated student profile.\n` +
        `If you did not authorize this change, contact your department faculty coordinator immediately.\n\n` +
        `— SARVAM 2027 Arts Festival Portal`,
      htmlContent:
        `<div style="font-family:Poppins,Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#291F25;background:#FCF8F5;border-radius:16px;">` +
        `<p style="font-size:12px;letter-spacing:0.12em;text-transform:uppercase;color:#8D2948;font-weight:600;margin:0 0 8px;">SARVAM 2027 • Security Notice</p>` +
        `<h2 style="margin:0 0 12px;color:#651D34;">Personal Password Updated</h2>` +
        `<p style="margin:0 0 12px;line-height:1.6;">Dear ${escapeHtml(student.full_name)}, your SARVAM 2027 personal password was updated from Profile → Privacy &amp; Security, and other active sessions were signed out.</p>` +
        `<p style="margin:0;font-size:13px;color:#5A4A52;">If you did not make this change, contact your department faculty coordinator immediately.</p>` +
        `</div>`,
      safeQueueVariables: { student_name: student.full_name, purpose: 'password_change_confirmation' },
    });

    return jsonResponse(req, 200, {
      status: 'PASSWORD_CHANGED',
      confirmationEmailSent: mailRes.sent,
      session: {
        access_token: freshData.session.access_token,
        refresh_token: freshData.session.refresh_token,
      },
    });
  }

  // ===========================================================================
  // ACTION 10: ADMINISTRATOR PASSWORD RECOVERY REQUEST
  // ===========================================================================
  if (action === 'admin-password-recovery') {
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      return jsonResponse(req, 400, {
        code: 'VALIDATION_ERROR',
        message: 'Please enter a valid administrator email address.',
      });
    }

    const rl = await enforceRateLimit(req, adminClient, 'admin_recovery', `${clientIp}:${email}`, 3, 900, 300);
    if (rl) return rl;

    if (!isBrevoConfigured()) {
      return jsonResponse(req, 503, {
        code: 'EMAIL_DELIVERY_UNAVAILABLE',
        message: 'Administrator recovery email delivery is not configured yet (Brevo credentials pending).',
      });
    }

    const genericAdminMsg =
      'If an active faculty administrator account matches this email address, password recovery instructions have been dispatched.';

    const { data: adminProfile } = await adminClient
      .from('administrator_profiles')
      .select('id, full_name, email, account_status')
      .ilike('email', email)
      .maybeSingle();

    if (!adminProfile || adminProfile.account_status !== 'active') {
      await sleep(260);
      return jsonResponse(req, 200, { status: 'RECOVERY_ACCEPTED', message: genericAdminMsg });
    }

    const redirectTo = `${appBaseUrl}/admin/login.html`;
    const { data: linkData, error: linkErr } = await adminClient.auth.admin.generateLink({
      type: 'recovery',
      email: adminProfile.email,
      options: { redirectTo },
    });

    if (linkErr || !linkData?.properties?.action_link) {
      return jsonResponse(req, 503, {
        code: 'RECOVERY_UNAVAILABLE',
        message: 'Unable to initiate administrator password recovery right now.',
      });
    }

    const actionLink = linkData.properties.action_link;
    const mailRes = await dispatchSecurityEmail({
      adminClient,
      idempotencyKey: `admin-recovery:${adminProfile.id}:${Date.now()}`,
      recipientEmail: adminProfile.email,
      recipientName: adminProfile.full_name,
      emailCategory: 'password_recovery',
      subject: 'SARVAM 2027 — Faculty Administrator Password Recovery',
      textContent:
        `Dear ${adminProfile.full_name},\n\n` +
        `A password recovery request was submitted for your SARVAM 2027 Faculty Administrator account.\n` +
        `Recovery link: ${actionLink}\n\n` +
        `Note: TOTP multi-factor verification remains mandatory after resetting your password.`,
      htmlContent:
        `<div style="font-family:Poppins,Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#291F25;background:#FCF8F5;border-radius:16px;">` +
        `<h2 style="margin:0 0 12px;color:#651D34;">Faculty Administrator Recovery</h2>` +
        `<p style="margin:0 0 16px;line-height:1.6;">Dear ${escapeHtml(adminProfile.full_name)}, use the single-use recovery link below to reset your administrator password. TOTP MFA remains required upon sign-in.</p>` +
        `<p><a href="${escapeHtml(actionLink)}" style="display:inline-block;background:#8D2948;color:#FFFFFF;text-decoration:none;padding:12px 22px;border-radius:999px;font-weight:600;">Continue Administrator Recovery</a></p>` +
        `</div>`,
      safeQueueVariables: { admin_name: adminProfile.full_name, purpose: 'admin_password_recovery' },
    });

    if (!mailRes.sent) {
      return jsonResponse(req, 503, {
        code: mailRes.errorCode || 'EMAIL_DELIVERY_FAILED',
        message: 'Unable to dispatch administrator recovery email right now.',
      });
    }

    return jsonResponse(req, 200, { status: 'RECOVERY_ACCEPTED', message: genericAdminMsg });
  }

  return jsonResponse(req, 400, {
    code: 'UNKNOWN_ACTION',
    message: 'Unsupported authentication action.',
  });
});
