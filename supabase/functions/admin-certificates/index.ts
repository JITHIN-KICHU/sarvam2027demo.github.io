/**
 * SARVAM 2027 — Automatic Certificate Generation & Private Download Edge Function (Phase 13)
 * Government Polytechnic College, Ezhukone
 *
 * Endpoint: POST /functions/v1/admin-certificates
 *
 * SECURITY BOUNDARY:
 * - Student action (`student-get-signed-download`): independently verifies authenticated
 *   JWT + active & activated `student_profiles` + exact ownership + generated & approved &
 *   published & non-revoked status, issuing a short-lived 120-second signed Storage URL.
 * - ALL administrative actions: independently verify BEFORE any action branch:
 *     1. Valid Supabase Auth JWT (`adminClient.auth.getUser(jwt)`)
 *     2. Active `public.administrator_profiles` record
 *     3. Verified TOTP MFA assurance level (`aal === 'aal2'`)
 * - Generation and Publication remain strictly separate operations.
 * - Never generates fake certificate artwork when no approved template is uploaded.
 */

import { createClient } from 'npm:@supabase/supabase-js@2';
import { generateCertificatePdfBytes } from '../_shared/certificate-pdf.ts';
import { jsonResponse, resolveCorsHeaders } from '../_shared/cors.ts';
import { decodeJwtPayload } from '../_shared/crypto.ts';
import { serializeSafeCsv } from '../_shared/csv.ts';

const MAX_TEMPLATE_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_BATCH_SIZE = 10; // Bounded batch per serverless invocation
const SIGNED_URL_TTL_SECONDS = 120; // Short-lived private download URL (2 minutes)

function getServerEnv() {
  const supabaseUrl = (Deno.env.get('SUPABASE_URL') || '').trim().replace(/\/+$/, '');
  const secretKey = (
    Deno.env.get('SUPABASE_SECRET_KEY') ||
    Deno.env.get('SB_SECRET_KEY') ||
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ||
    ''
  ).trim();
  return { supabaseUrl, secretKey };
}

function extractBearerJwt(req: Request): string {
  const raw = req.headers.get('authorization') || '';
  if (!/^Bearer\s+/i.test(raw)) return '';
  return raw.replace(/^Bearer\s+/i, '').trim();
}

function decodeBase64Bytes(b64: string): Uint8Array {
  const clean = b64.includes(',') ? b64.split(',').pop() || '' : b64;
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function encodeBase64(bytes: Uint8Array): string {
  let bin = '';
  const chunk = 8192;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function buildCertificateNumber(programmeSlug: string, prn: string, type: string, version: number): string {
  const slugTag = String(programmeSlug || 'EVT').replace(/[^a-z0-9]/gi, '').toUpperCase().slice(0, 6) || 'EVT';
  const typeTag = type === 'achievement' ? 'ACH' : 'PAR';
  const prnTag = String(prn || '0000').replace(/[^a-z0-9]/gi, '').toUpperCase().slice(-6);
  const rand = crypto.randomUUID().slice(0, 4).toUpperCase();
  return `SARVAM27-${typeTag}-${slugTag}-${prnTag}-V${version}-${rand}`;
}

async function requireMfaVerifiedAdmin(
  req: Request,
  // deno-lint-ignore no-explicit-any
  adminClient: any
) {
  const jwt = extractBearerJwt(req);
  if (!jwt) {
    return {
      admin: null,
      errorResponse: jsonResponse(req, 401, { code: 'UNAUTHORIZED', message: 'Administrator authentication required.' }),
    };
  }

  const { data: userData, error: userErr } = await adminClient.auth.getUser(jwt);
  if (userErr || !userData?.user) {
    return {
      admin: null,
      errorResponse: jsonResponse(req, 401, { code: 'SESSION_INVALID', message: 'Administrator session is invalid or expired.' }),
    };
  }

  const payload = decodeJwtPayload(jwt);
  const aal = typeof payload?.aal === 'string' ? payload.aal : 'aal1';

  const { data: adminProfile, error: profErr } = await adminClient
    .from('administrator_profiles')
    .select('id, full_name, email, admin_role, account_status')
    .eq('auth_user_id', userData.user.id)
    .maybeSingle();

  if (profErr) {
    return {
      admin: null,
      errorResponse: jsonResponse(req, 503, { code: 'DATABASE_UNAVAILABLE', message: 'Unable to verify administrator privileges.' }),
    };
  }
  if (!adminProfile || adminProfile.account_status !== 'active') {
    return {
      admin: null,
      errorResponse: jsonResponse(req, 403, { code: 'ADMIN_AUTHORIZATION_REQUIRED', message: 'Active faculty administrator privileges required.' }),
    };
  }
  if (aal !== 'aal2') {
    return {
      admin: null,
      errorResponse: jsonResponse(req, 403, { code: 'MFA_REQUIRED', message: 'TOTP MFA (AAL2) is required before certificate operations.' }),
    };
  }

  return {
    admin: {
      authUserId: userData.user.id,
      adminId: adminProfile.id,
      fullName: adminProfile.full_name,
    },
    errorResponse: null,
  };
}

async function writeAuditLog(
  // deno-lint-ignore no-explicit-any
  adminClient: any,
  admin: { adminId: string; authUserId: string },
  actionType: string,
  affectedEntity: string,
  recordId: string | null,
  outcome: 'success' | 'rejected' | 'failed',
  reason: string | null = null,
  metadata: Record<string, unknown> = {}
) {
  await adminClient.from('audit_logs').insert({
    admin_id: admin.adminId,
    actor_auth_user_id: admin.authUserId,
    action_type: actionType,
    affected_entity: affectedEntity,
    record_id: recordId,
    operation_outcome: outcome,
    correction_reason: reason,
    metadata,
  });
}

async function loadActiveTemplateWithBytes(
  // deno-lint-ignore no-explicit-any
  adminClient: any,
  templateId?: string | null
) {
  let query = adminClient.from('certificate_templates').select('*');
  if (templateId) query = query.eq('id', templateId);
  else query = query.eq('is_active', true).order('updated_at', { ascending: false }).limit(1);

  const { data: tpl, error } = await query.maybeSingle();
  if (error || !tpl) {
    return {
      template: null,
      bytes: null,
      error: 'No approved certificate template has been uploaded yet. Upload the official template PDF/PNG/JPEG first.',
    };
  }

  const { data: fileBlob, error: dlErr } = await adminClient.storage
    .from('certificate-templates')
    .download(tpl.storage_object_path);

  if (dlErr || !fileBlob) {
    return {
      template: tpl,
      bytes: null,
      error: 'Unable to load the uploaded certificate template file from private storage.',
    };
  }

  const bytes = new Uint8Array(await fileBlob.arrayBuffer());
  return { template: tpl, bytes, error: null };
}

async function generateAndStoreSingleCertificate(
  // deno-lint-ignore no-explicit-any
  adminClient: any,
  admin: { adminId: string; authUserId: string },
  // deno-lint-ignore no-explicit-any
  template: any,
  templateBytes: Uint8Array,
  params: {
    studentId: string;
    studentPrn: string;
    studentName: string;
    programmeId: string;
    programmeSlug: string;
    programmeName: string;
    registrationId: string | null;
    resultId: string | null;
    certificateType: 'participation' | 'achievement';
    eligibilitySource: 'attendance' | 'published_result' | 'faculty_approved';
    regenerate?: boolean;
  }
) {
  // Check existing non-revoked certificate for duplicate prevention / versioning
  const { data: existing } = await adminClient
    .from('certificates')
    .select('id, version_number, storage_object_path, generation_status, publication_status')
    .eq('student_id', params.studentId)
    .eq('programme_id', params.programmeId)
    .eq('certificate_type', params.certificateType)
    .eq('is_revoked', false)
    .maybeSingle();

  if (existing && !params.regenerate) {
    return { status: 'skipped' as const, certificateId: existing.id, reason: 'Active certificate already exists.' };
  }

  const nextVersion = existing ? Number(existing.version_number || 1) + 1 : 1;
  const certNumber = buildCertificateNumber(params.programmeSlug, params.studentPrn, params.certificateType, nextVersion);
  const storagePath = `${params.programmeId}/${params.studentId}/${certNumber}.pdf`;

  const generated = await generateCertificatePdfBytes({
    templateBytes,
    templateMimeType: template.template_mime_type || 'application/pdf',
    studentName: params.studentName,
    programmeName: params.programmeName,
    textAlignment: template.text_alignment || 'center',
    fontFamily: template.font_family || 'times_roman',
    studentFontSizePt: Number(template.font_size_pt || 24),
    programmeFontSizePt: Number(template.programme_font_size_pt || 18),
    studentNameXPct: Number(template.student_name_x_pct || 50),
    studentNameYPct: Number(template.student_name_y_pct || 48),
    programmeNameXPct: Number(template.programme_name_x_pct || 50),
    programmeNameYPct: Number(template.programme_name_y_pct || 60),
    studentMaxWidthPct: Number(template.student_name_max_width_pct || 72),
    programmeMaxWidthPct: Number(template.programme_name_max_width_pct || 72),
    textColorHex: template.text_color_hex || '#291F25',
  });

  // Upload PDF to private `certificates` bucket first
  const { error: uploadErr } = await adminClient.storage
    .from('certificates')
    .upload(storagePath, generated.pdfBytes, {
      contentType: 'application/pdf',
      upsert: false,
      cacheControl: '0',
    });

  if (uploadErr) {
    throw new Error(`Private storage upload failed: ${uploadErr.message}`);
  }

  // Upsert / update DB record; roll back uploaded PDF if DB write fails so zero orphans remain
  let certRow;
  if (existing && params.regenerate) {
    const { data, error } = await adminClient
      .from('certificates')
      .update({
        certificate_number: certNumber,
        template_id: template.id,
        student_name_var: params.studentName,
        programme_name_var: params.programmeName,
        storage_object_path: storagePath,
        version_number: nextVersion,
        generation_status: 'generated',
        approval_status: 'pending',
        publication_status: 'draft',
        published_at: null,
        requires_result_review: false,
        result_review_note: null,
        file_size_bytes: generated.pdfBytes.byteLength,
        generated_at: new Date().toISOString(),
        generated_by: admin.adminId,
      })
      .eq('id', existing.id)
      .select('*')
      .single();

    if (error || !data) {
      await adminClient.storage.from('certificates').remove([storagePath]);
      throw new Error(`Database update failed during regeneration: ${error?.message || 'unknown'}`);
    }
    if (existing.storage_object_path && existing.storage_object_path !== storagePath) {
      await adminClient.storage.from('certificates').remove([existing.storage_object_path]);
    }
    certRow = data;
  } else {
    const { data, error } = await adminClient
      .from('certificates')
      .insert({
        certificate_number: certNumber,
        student_id: params.studentId,
        programme_id: params.programmeId,
        registration_id: params.registrationId,
        result_id: params.resultId,
        template_id: template.id,
        certificate_type: params.certificateType,
        student_name_var: params.studentName,
        programme_name_var: params.programmeName,
        storage_object_path: storagePath,
        version_number: 1,
        generation_status: 'generated',
        approval_status: 'pending',
        publication_status: 'draft',
        eligibility_source: params.eligibilitySource,
        file_size_bytes: generated.pdfBytes.byteLength,
        generated_at: new Date().toISOString(),
        generated_by: admin.adminId,
        idempotency_key: `cert:${params.studentId}:${params.programmeId}:${params.certificateType}:v1`,
      })
      .select('*')
      .single();

    if (error || !data) {
      await adminClient.storage.from('certificates').remove([storagePath]);
      throw new Error(`Certificate database insert failed: ${error?.message || 'duplicate or constraint error'}`);
    }
    certRow = data;
  }

  return {
    status: 'generated' as const,
    certificate: certRow,
    fileSizeBytes: generated.pdfBytes.byteLength,
  };
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: resolveCorsHeaders(req) });
  }
  if (req.method !== 'POST') {
    return jsonResponse(req, 405, { code: 'METHOD_NOT_ALLOWED', message: 'POST method required.' });
  }

  const { supabaseUrl, secretKey } = getServerEnv();
  if (!supabaseUrl || !secretKey) {
    return jsonResponse(req, 503, { code: 'BACKEND_ENV_INCOMPLETE', message: 'Server environment is incomplete.' });
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Invalid');
  } catch {
    return jsonResponse(req, 400, { code: 'INVALID_REQUEST', message: 'Invalid JSON request body.' });
  }

  const adminClient = createClient(supabaseUrl, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

  const action = typeof body.action === 'string' ? body.action.trim() : '';

  // ===========================================================================
  // STUDENT-SCOPED PROTECTED DOWNLOAD (Ownership + Active Account + Published)
  // ===========================================================================
  if (action === 'student-get-signed-download') {
    const jwt = extractBearerJwt(req);
    const certificateId = typeof body.certificateId === 'string' ? body.certificateId.trim() : '';
    if (!jwt || !certificateId) {
      return jsonResponse(req, 401, { code: 'UNAUTHORIZED', message: 'Authenticated student session and certificate ID are required.' });
    }

    const { data: userData, error: userErr } = await adminClient.auth.getUser(jwt);
    if (userErr || !userData?.user) {
      return jsonResponse(req, 401, { code: 'SESSION_INVALID', message: 'Your student session is invalid or expired.' });
    }

    const { data: student } = await adminClient
      .from('student_profiles')
      .select('id, account_status, activation_status')
      .eq('auth_user_id', userData.user.id)
      .maybeSingle();

    if (!student || student.account_status !== 'active' || student.activation_status !== 'activated') {
      return jsonResponse(req, 403, { code: 'ACCOUNT_INACTIVE', message: 'Only active, verified student accounts may download certificates.' });
    }

    const { data: cert } = await adminClient
      .from('certificates')
      .select('id, certificate_number, student_id, storage_object_path, generation_status, approval_status, publication_status, is_revoked, programme_name_var')
      .eq('id', certificateId)
      .maybeSingle();

    if (
      !cert ||
      cert.student_id !== student.id ||
      cert.is_revoked ||
      cert.generation_status !== 'generated' ||
      cert.approval_status !== 'approved' ||
      cert.publication_status !== 'published' ||
      !cert.storage_object_path
    ) {
      return jsonResponse(req, 403, {
        code: 'CERTIFICATE_ACCESS_DENIED',
        message: 'This certificate is unavailable, unpublished, revoked, or does not belong to your account.',
      });
    }

    const { data: signed, error: signErr } = await adminClient.storage
      .from('certificates')
      .createSignedUrl(cert.storage_object_path, SIGNED_URL_TTL_SECONDS, {
        download: body.mode === 'download' ? `${cert.certificate_number}.pdf` : undefined,
      });

    if (signErr || !signed?.signedUrl) {
      return jsonResponse(req, 503, { code: 'SIGNED_URL_FAILED', message: 'Unable to prepare private certificate download.' });
    }

    return jsonResponse(req, 200, {
      status: 'OK',
      signedUrl: signed.signedUrl,
      expiresInSeconds: SIGNED_URL_TTL_SECONDS,
      filename: `${cert.certificate_number}.pdf`,
    });
  }

  // ===========================================================================
  // MANDATORY MFA-VERIFIED ADMIN GATE BEFORE ALL ADMINISTRATIVE ACTIONS
  // ===========================================================================
  const { admin, errorResponse } = await requireMfaVerifiedAdmin(req, adminClient);
  if (errorResponse || !admin) return errorResponse!;

  if (action === 'certificates-overview') {
    const [{ data: templates, error: tplErr }, { data: programmes }, { data: certs }, { data: jobs }] = await Promise.all([
      adminClient.from('certificate_templates').select('*').order('updated_at', { ascending: false }).limit(5),
      adminClient.from('programmes').select('id, slug, name, participation_type, publication_status').order('name', { ascending: true }),
      adminClient
        .from('certificates')
        .select('*, student_profiles(prn, full_name, department_code), programmes(name)')
        .order('updated_at', { ascending: false })
        .limit(150),
      adminClient.from('certificate_jobs').select('*').order('created_at', { ascending: false }).limit(10),
    ]);

    if (tplErr) {
      return jsonResponse(req, 503, {
        code: 'DATABASE_UNAVAILABLE',
        message: 'Phase 13 certificate automation migration has not been applied on Supabase yet.',
      });
    }

    const activeTemplate = (templates || []).find((t: { is_active?: boolean }) => t.is_active) || (templates || [])[0] || null;
    return jsonResponse(req, 200, {
      status: 'OK',
      activeTemplate,
      programmes: programmes || [],
      certificates: certs || [],
      jobs: jobs || [],
    });
  }

  if (action === 'upload-template') {
    const filename = typeof body.filename === 'string' ? body.filename.trim() : 'sarvam-certificate-template.pdf';
    const mimeType = typeof body.mimeType === 'string' ? body.mimeType.trim().toLowerCase() : '';
    const base64Data = typeof body.base64Data === 'string' ? body.base64Data.trim() : '';

    if (!['application/pdf', 'image/png', 'image/jpeg'].includes(mimeType)) {
      return jsonResponse(req, 400, { code: 'INVALID_MIME', message: 'Upload the original certificate template as PDF, PNG, or JPEG.' });
    }
    const bytes = decodeBase64Bytes(base64Data);
    if (bytes.byteLength < 64 || bytes.byteLength > MAX_TEMPLATE_BYTES) {
      return jsonResponse(req, 400, { code: 'INVALID_FILE_SIZE', message: 'Template file must be between 64 bytes and 10 MB.' });
    }

    const ext = mimeType === 'application/pdf' ? 'pdf' : mimeType === 'image/png' ? 'png' : 'jpg';
    const storagePath = `official/template-${Date.now()}.${ext}`;
    const { error: upErr } = await adminClient.storage
      .from('certificate-templates')
      .upload(storagePath, bytes, { contentType: mimeType, upsert: true });

    if (upErr) {
      return jsonResponse(req, 500, { code: 'UPLOAD_FAILED', message: `Template upload failed: ${upErr.message}` });
    }

    // Deactivate prior active templates so the single approved template remains authoritative
    await adminClient.from('certificate_templates').update({ is_active: false }).eq('is_active', true);

    const { data: tpl, error: insErr } = await adminClient
      .from('certificate_templates')
      .insert({
        template_name: `${filename.slice(0, 80)} (${new Date().toISOString().slice(0, 10)})`,
        certificate_type: 'both',
        storage_object_path: storagePath,
        template_mime_type: mimeType,
        is_active: true,
        uploaded_by: admin.adminId,
      })
      .select('*')
      .single();

    if (insErr || !tpl) {
      await adminClient.storage.from('certificate-templates').remove([storagePath]);
      return jsonResponse(req, 500, { code: 'TEMPLATE_SAVE_FAILED', message: 'Unable to save template metadata.' });
    }

    await writeAuditLog(adminClient, admin, 'certificate_template_uploaded', 'certificate_templates', tpl.id, 'success', null, {
      mimeType,
      bytes: bytes.byteLength,
    });
    return jsonResponse(req, 200, { status: 'OK', template: tpl });
  }

  if (action === 'save-template-config') {
    const templateId = typeof body.templateId === 'string' ? body.templateId.trim() : '';
    if (!templateId) {
      return jsonResponse(req, 400, { code: 'NO_TEMPLATE', message: 'Upload the official certificate template before saving field placement.' });
    }
    const patch = {
      text_alignment: ['left', 'center', 'right'].includes(String(body.textAlignment)) ? String(body.textAlignment) : 'center',
      font_family: ['times_roman', 'helvetica', 'courier'].includes(String(body.fontFamily)) ? String(body.fontFamily) : 'times_roman',
      font_size_pt: Math.max(10, Math.min(64, Math.floor(Number(body.studentFontSizePt) || 24))),
      programme_font_size_pt: Math.max(10, Math.min(54, Math.floor(Number(body.programmeFontSizePt) || 18))),
      student_name_x_pct: Math.max(5, Math.min(95, Number(body.studentNameXPct) || 50)),
      student_name_y_pct: Math.max(5, Math.min(95, Number(body.studentNameYPct) || 48)),
      programme_name_x_pct: Math.max(5, Math.min(95, Number(body.programmeNameXPct) || 50)),
      programme_name_y_pct: Math.max(5, Math.min(95, Number(body.programmeNameYPct) || 60)),
      student_name_max_width_pct: Math.max(20, Math.min(95, Number(body.studentMaxWidthPct) || 72)),
      programme_name_max_width_pct: Math.max(20, Math.min(95, Number(body.programmeMaxWidthPct) || 72)),
      text_color_hex: /^#[0-9A-Fa-f]{6}$/.test(String(body.textColorHex || '')) ? String(body.textColorHex) : '#291F25',
      require_attendance_for_participation: body.requireAttendanceForParticipation !== false,
      require_published_result_for_achievement: body.requirePublishedResultForAchievement !== false,
    };

    const { data: tpl, error } = await adminClient
      .from('certificate_templates')
      .update(patch)
      .eq('id', templateId)
      .select('*')
      .single();

    if (error || !tpl) {
      return jsonResponse(req, 400, { code: 'CONFIG_SAVE_FAILED', message: 'Unable to update certificate field configuration.' });
    }
    await writeAuditLog(adminClient, admin, 'certificate_template_configured', 'certificate_templates', tpl.id, 'success', null, patch);
    return jsonResponse(req, 200, { status: 'OK', template: tpl });
  }

  if (action === 'preview-template-sample') {
    const { template, bytes, error } = await loadActiveTemplateWithBytes(adminClient, typeof body.templateId === 'string' ? body.templateId : null);
    if (error || !template || !bytes) {
      return jsonResponse(req, 400, { code: 'TEMPLATE_MISSING', message: error || 'Certificate template missing.' });
    }
    const sampleStudent = typeof body.sampleStudentName === 'string' && body.sampleStudentName.trim()
      ? body.sampleStudentName.trim().slice(0, 100)
      : 'Preview Student Name';
    const sampleProgramme = typeof body.sampleProgrammeName === 'string' && body.sampleProgrammeName.trim()
      ? body.sampleProgrammeName.trim().slice(0, 100)
      : 'Preview Programme Name';

    const generated = await generateCertificatePdfBytes({
      templateBytes: bytes,
      templateMimeType: template.template_mime_type || 'application/pdf',
      studentName: sampleStudent,
      programmeName: sampleProgramme,
      textAlignment: template.text_alignment || 'center',
      fontFamily: template.font_family || 'times_roman',
      studentFontSizePt: Number(template.font_size_pt || 24),
      programmeFontSizePt: Number(template.programme_font_size_pt || 18),
      studentNameXPct: Number(template.student_name_x_pct || 50),
      studentNameYPct: Number(template.student_name_y_pct || 48),
      programmeNameXPct: Number(template.programme_name_x_pct || 50),
      programmeNameYPct: Number(template.programme_name_y_pct || 60),
      studentMaxWidthPct: Number(template.student_name_max_width_pct || 72),
      programmeMaxWidthPct: Number(template.programme_name_max_width_pct || 72),
      textColorHex: template.text_color_hex || '#291F25',
    });

    return jsonResponse(req, 200, {
      status: 'OK',
      pdfBase64: encodeBase64(generated.pdfBytes),
      pageWidthPt: generated.pageWidthPt,
      pageHeightPt: generated.pageHeightPt,
      appliedStudentFontPt: generated.appliedStudentFontPt,
      appliedProgrammeFontPt: generated.appliedProgrammeFontPt,
    });
  }

  if (action === 'list-eligible-students') {
    const programmeId = typeof body.programmeId === 'string' ? body.programmeId.trim() : '';
    const certType = body.certificateType === 'achievement' ? 'achievement' : 'participation';
    if (!programmeId) return jsonResponse(req, 400, { code: 'VALIDATION_ERROR', message: 'Select a programme.' });

    const { data: tpl } = await adminClient
      .from('certificate_templates')
      .select('require_attendance_for_participation, require_published_result_for_achievement')
      .eq('is_active', true)
      .limit(1)
      .maybeSingle();

    const requireAttendance = tpl ? tpl.require_attendance_for_participation !== false : true;

    if (certType === 'achievement') {
      const { data: recs, error } = await adminClient
        .from('result_recipients')
        .select(
          `student_id, recipient_name_snapshot, department_code,
           student_profiles!inner(id, prn, full_name, department_code, account_status),
           results!inner(id, registration_id, programme_id, position_label, result_status)`
        )
        .eq('results.programme_id', programmeId)
        .eq('results.result_status', 'published');

      if (error) return jsonResponse(req, 503, { code: 'DATABASE_UNAVAILABLE', message: 'Unable to query published winners.' });

      // deno-lint-ignore no-explicit-any
      const eligible = (recs || []).map((r: any) => ({
        studentId: r.student_id,
        prn: r.student_profiles?.prn || '',
        fullName: r.student_profiles?.full_name || r.recipient_name_snapshot,
        departmentCode: r.department_code,
        registrationId: r.results?.registration_id || null,
        resultId: r.results?.id || null,
        eligibilitySource: 'published_result',
        eligibilityLabel: `Published Winner (${r.results?.position_label || 'Award'})`,
      }));
      return jsonResponse(req, 200, { status: 'OK', eligible });
    }

    // Participation eligibility: approved registrations (+ present attendance if required by policy)
    const [{ data: regs, error: regErr }, { data: attRows }] = await Promise.all([
      adminClient
        .from('registrations')
        .select(
          `id, programme_id, registration_status,
           registration_members!inner(student_id, member_name_snapshot, department_code, is_active, student_profiles!inner(id, prn, full_name, account_status))`
        )
        .eq('programme_id', programmeId)
        .in('registration_status', ['approved', 'registered', 'participated', 'completed']),
      adminClient
        .from('attendance')
        .select('student_id, attendance_status')
        .eq('programme_id', programmeId)
        .eq('attendance_status', 'present'),
    ]);

    if (regErr) return jsonResponse(req, 503, { code: 'DATABASE_UNAVAILABLE', message: 'Unable to query eligible participants.' });

    const presentStudents = new Set((attRows || []).map((a: { student_id: string }) => a.student_id));
    // deno-lint-ignore no-explicit-any
    const eligible: any[] = [];
    const seen = new Set<string>();
    for (const reg of regs || []) {
      for (const m of reg.registration_members || []) {
        if (m.is_active === false || seen.has(m.student_id)) continue;
        if (requireAttendance && !presentStudents.has(m.student_id)) continue;
        seen.add(m.student_id);
        eligible.push({
          studentId: m.student_id,
          prn: m.student_profiles?.prn || '',
          fullName: m.student_profiles?.full_name || m.member_name_snapshot,
          departmentCode: m.department_code,
          registrationId: reg.id,
          resultId: null,
          eligibilitySource: presentStudents.has(m.student_id) ? 'attendance' : 'faculty_approved',
          eligibilityLabel: presentStudents.has(m.student_id) ? 'Verified Present' : 'Approved Registration',
        });
      }
    }

    return jsonResponse(req, 200, { status: 'OK', eligible, requireAttendance });
  }

  if (action === 'generate-individual') {
    const programmeId = typeof body.programmeId === 'string' ? body.programmeId.trim() : '';
    const studentId = typeof body.studentId === 'string' ? body.studentId.trim() : '';
    const certType = body.certificateType === 'achievement' ? 'achievement' : 'participation';
    const regenerate = body.regenerate === true;

    const { template, bytes, error: tplErr } = await loadActiveTemplateWithBytes(adminClient, null);
    if (tplErr || !template || !bytes) {
      return jsonResponse(req, 400, { code: 'TEMPLATE_MISSING', message: tplErr || 'Upload the official certificate template first.' });
    }

    const [{ data: prog }, { data: stu }] = await Promise.all([
      adminClient.from('programmes').select('id, slug, name').eq('id', programmeId).maybeSingle(),
      adminClient.from('student_profiles').select('id, prn, full_name').eq('id', studentId).maybeSingle(),
    ]);

    if (!prog || !stu) {
      return jsonResponse(req, 404, { code: 'NOT_FOUND', message: 'Selected programme or student record not found.' });
    }

    // Server-side eligibility verification (never trust client alone)
    let registrationId: string | null = null;
    let resultId: string | null = null;
    let eligibilitySource: 'attendance' | 'published_result' | 'faculty_approved' = 'faculty_approved';

    if (certType === 'achievement') {
      const { data: rec } = await adminClient
        .from('result_recipients')
        .select('results!inner(id, registration_id, programme_id, result_status)')
        .eq('student_id', studentId)
        .eq('results.programme_id', programmeId)
        .eq('results.result_status', 'published')
        .limit(1)
        .maybeSingle();
      if (!rec) {
        return jsonResponse(req, 403, { code: 'NOT_ELIGIBLE', message: 'Student has no published achievement result for this programme.' });
      }
      resultId = rec.results.id;
      registrationId = rec.results.registration_id;
      eligibilitySource = 'published_result';
    } else {
      const { data: mem } = await adminClient
        .from('registration_members')
        .select('registration_id, registrations!inner(id, programme_id, registration_status)')
        .eq('student_id', studentId)
        .eq('is_active', true)
        .eq('registrations.programme_id', programmeId)
        .in('registrations.registration_status', ['approved', 'registered', 'participated', 'completed'])
        .limit(1)
        .maybeSingle();
      if (!mem) {
        return jsonResponse(req, 403, { code: 'NOT_ELIGIBLE', message: 'Student does not hold an approved registration for this programme.' });
      }
      registrationId = mem.registration_id;
      if (template.require_attendance_for_participation !== false) {
        const { data: att } = await adminClient
          .from('attendance')
          .select('id')
          .eq('programme_id', programmeId)
          .eq('student_id', studentId)
          .eq('attendance_status', 'present')
          .maybeSingle();
        if (!att) {
          return jsonResponse(req, 403, {
            code: 'ATTENDANCE_REQUIRED',
            message: 'Current eligibility policy requires verified Present attendance before generating a participation certificate.',
          });
        }
        eligibilitySource = 'attendance';
      }
    }

    try {
      const outcome = await generateAndStoreSingleCertificate(adminClient, admin, template, bytes, {
        studentId: stu.id,
        studentPrn: stu.prn,
        studentName: stu.full_name,
        programmeId: prog.id,
        programmeSlug: prog.slug,
        programmeName: prog.name,
        registrationId,
        resultId,
        certificateType: certType,
        eligibilitySource,
        regenerate,
      });

      await writeAuditLog(adminClient, admin, 'certificate_generated_individual', 'certificates', outcome.certificate?.certificate_number || studentId, 'success', null, {
        status: outcome.status,
        programmeId: prog.id,
        certificateType: certType,
      });

      return jsonResponse(req, 200, { status: 'OK', outcome });
    } catch (err) {
      return jsonResponse(req, 500, { code: 'GENERATION_FAILED', message: err instanceof Error ? err.message : 'PDF generation failed.' });
    }
  }

  if (action === 'start-bulk-job') {
    const programmeId = typeof body.programmeId === 'string' ? body.programmeId.trim() : '';
    const certType = body.certificateType === 'achievement' ? 'achievement' : 'participation';
    const items = Array.isArray(body.students) ? body.students : [];
    if (!programmeId || items.length === 0) {
      return jsonResponse(req, 400, { code: 'VALIDATION_ERROR', message: 'Select a programme and at least one eligible student.' });
    }

    const { data: tpl } = await adminClient.from('certificate_templates').select('id').eq('is_active', true).limit(1).maybeSingle();
    if (!tpl) {
      return jsonResponse(req, 400, { code: 'TEMPLATE_MISSING', message: 'Upload the official certificate template first.' });
    }
    const { data: prog } = await adminClient.from('programmes').select('id, name').eq('id', programmeId).maybeSingle();
    if (!prog) return jsonResponse(req, 404, { code: 'NOT_FOUND', message: 'Programme not found.' });

    const { data: job, error: jobErr } = await adminClient
      .from('certificate_jobs')
      .insert({
        initiated_by: admin.adminId,
        programme_id: prog.id,
        template_id: tpl.id,
        certificate_type: certType,
        total_eligible: items.length,
        pending_count: items.length,
        job_status: 'pending',
      })
      .select('*')
      .single();

    if (jobErr || !job) return jsonResponse(req, 500, { code: 'JOB_CREATE_FAILED', message: 'Unable to create bulk generation job.' });

    // deno-lint-ignore no-explicit-any
    const rows = items.map((s: any) => ({
      job_id: job.id,
      student_id: String(s.studentId),
      programme_id: prog.id,
      registration_id: s.registrationId || null,
      result_id: s.resultId || null,
      certificate_type: certType,
      student_name_snapshot: String(s.fullName || 'Student').slice(0, 140),
      programme_name_snapshot: prog.name,
      eligibility_source: s.eligibilitySource || 'faculty_approved',
      item_status: 'pending',
    }));

    await adminClient.from('certificate_job_items').upsert(rows, { onConflict: 'job_id,student_id,programme_id,certificate_type' });
    return jsonResponse(req, 200, { status: 'OK', job });
  }

  if (action === 'process-bulk-batch') {
    const jobId = typeof body.jobId === 'string' ? body.jobId.trim() : '';
    const batchSize = Math.max(1, Math.min(MAX_BATCH_SIZE, Math.floor(Number(body.batchSize) || 5)));
    if (!jobId) return jsonResponse(req, 400, { code: 'VALIDATION_ERROR', message: 'Job ID is required.' });

    const { data: job } = await adminClient.from('certificate_jobs').select('*').eq('id', jobId).maybeSingle();
    if (!job) return jsonResponse(req, 404, { code: 'NOT_FOUND', message: 'Certificate job not found.' });

    const { template, bytes, error: tplErr } = await loadActiveTemplateWithBytes(adminClient, job.template_id);
    if (tplErr || !template || !bytes) {
      return jsonResponse(req, 400, { code: 'TEMPLATE_MISSING', message: tplErr || 'Certificate template missing.' });
    }

    // Pick next bounded slice of pending/retryable items (supports interrupted-job recovery)
    const { data: batchItems } = await adminClient
      .from('certificate_job_items')
      .select('*, student_profiles(prn, full_name), programmes(slug, name)')
      .eq('job_id', jobId)
      .in('item_status', body.retryFailed ? ['pending', 'failed'] : ['pending'])
      .order('created_at', { ascending: true })
      .limit(batchSize);

    await adminClient.from('certificate_jobs').update({ job_status: 'processing' }).eq('id', jobId);

    for (const item of batchItems || []) {
      try {
        const res = await generateAndStoreSingleCertificate(adminClient, admin, template, bytes, {
          studentId: item.student_id,
          studentPrn: item.student_profiles?.prn || '',
          studentName: item.student_profiles?.full_name || item.student_name_snapshot,
          programmeId: item.programme_id,
          programmeSlug: item.programmes?.slug || 'evt',
          programmeName: item.programmes?.name || item.programme_name_snapshot,
          registrationId: item.registration_id,
          resultId: item.result_id,
          certificateType: item.certificate_type,
          eligibilitySource: item.eligibility_source,
          regenerate: false,
        });

        await adminClient
          .from('certificate_job_items')
          .update({
            item_status: res.status === 'skipped' ? 'skipped' : 'generated',
            certificate_id: res.status === 'skipped' ? res.certificateId : res.certificate?.id,
            attempt_count: Number(item.attempt_count || 0) + 1,
            error_message: res.status === 'skipped' ? res.reason : null,
            processed_at: new Date().toISOString(),
          })
          .eq('id', item.id);
      } catch (err) {
        await adminClient
          .from('certificate_job_items')
          .update({
            item_status: 'failed',
            attempt_count: Number(item.attempt_count || 0) + 1,
            error_message: err instanceof Error ? err.message.slice(0, 240) : 'PDF generation error',
            processed_at: new Date().toISOString(),
          })
          .eq('id', item.id);
      }
    }

    // Recalculate true job counters from persisted items
    const { data: allItems } = await adminClient
      .from('certificate_job_items')
      .select('item_status')
      .eq('job_id', jobId);

    const counts = { generated: 0, failed: 0, skipped: 0, pending: 0 };
    for (const row of allItems || []) {
      if (row.item_status === 'generated') counts.generated += 1;
      else if (row.item_status === 'failed') counts.failed += 1;
      else if (row.item_status === 'skipped') counts.skipped += 1;
      else counts.pending += 1;
    }

    const done = counts.pending === 0;
    const nextStatus = done ? (counts.failed > 0 ? 'completed_with_errors' : 'completed') : 'processing';
    const { data: updatedJob } = await adminClient
      .from('certificate_jobs')
      .update({
        generated_count: counts.generated,
        failed_count: counts.failed,
        skipped_count: counts.skipped,
        pending_count: counts.pending,
        job_status: nextStatus,
        completed_at: done ? new Date().toISOString() : null,
      })
      .eq('id', jobId)
      .select('*')
      .single();

    return jsonResponse(req, 200, { status: 'OK', job: updatedJob, processedInBatch: (batchItems || []).length });
  }

  if (action === 'preview-certificate') {
    const certificateId = typeof body.certificateId === 'string' ? body.certificateId.trim() : '';
    const { data: cert } = await adminClient
      .from('certificates')
      .select('id, certificate_number, storage_object_path')
      .eq('id', certificateId)
      .maybeSingle();

    if (!cert?.storage_object_path) {
      return jsonResponse(req, 404, { code: 'NOT_FOUND', message: 'Generated certificate PDF not found.' });
    }
    const { data: signed, error } = await adminClient.storage
      .from('certificates')
      .createSignedUrl(cert.storage_object_path, SIGNED_URL_TTL_SECONDS);

    if (error || !signed?.signedUrl) {
      return jsonResponse(req, 503, { code: 'SIGNED_URL_FAILED', message: 'Unable to create preview URL.' });
    }
    return jsonResponse(req, 200, { status: 'OK', signedUrl: signed.signedUrl, expiresInSeconds: SIGNED_URL_TTL_SECONDS });
  }

  if (action === 'review-certificate') {
    const certificateId = typeof body.certificateId === 'string' ? body.certificateId.trim() : '';
    const decision = body.decision === 'approved' ? 'approved' : body.decision === 'rejected' ? 'rejected' : '';
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 300) : null;
    if (!certificateId || !decision) {
      return jsonResponse(req, 400, { code: 'VALIDATION_ERROR', message: 'Certificate ID and approve/reject decision required.' });
    }

    const { data: updated, error } = await adminClient
      .from('certificates')
      .update({
        approval_status: decision,
        approved_by: decision === 'approved' ? admin.adminId : null,
        rejected_reason: decision === 'rejected' ? reason : null,
      })
      .eq('id', certificateId)
      .select('id, certificate_number, approval_status')
      .single();

    if (error || !updated) return jsonResponse(req, 404, { code: 'NOT_FOUND', message: 'Certificate not found.' });
    await writeAuditLog(adminClient, admin, `certificate_${decision}`, 'certificates', updated.certificate_number, 'success', reason);
    return jsonResponse(req, 200, { status: 'OK', certificate: updated });
  }

  if (action === 'publish-certificates') {
    if (body.confirmPublish !== true) {
      return jsonResponse(req, 400, { code: 'CONFIRMATION_REQUIRED', message: 'Explicit confirmation is required before publishing certificates.' });
    }
    const certificateIds = Array.isArray(body.certificateIds) ? body.certificateIds.map(String).filter(Boolean) : [];
    const { data, error } = await adminClient.rpc('admin_publish_certificates', {
      p_admin_id: admin.adminId,
      p_actor_auth_user_id: admin.authUserId,
      p_certificate_ids: certificateIds,
    });
    if (error) return jsonResponse(req, 400, { code: 'PUBLISH_REJECTED', message: error.message });
    return jsonResponse(req, 200, { status: 'OK', publication: data });
  }

  if (action === 'unpublish-or-revoke-certificate') {
    if (body.confirmAction !== true) {
      return jsonResponse(req, 400, { code: 'CONFIRMATION_REQUIRED', message: 'Explicit confirmation is required.' });
    }
    const { data, error } = await adminClient.rpc('admin_revoke_or_unpublish_certificate', {
      p_admin_id: admin.adminId,
      p_actor_auth_user_id: admin.authUserId,
      p_certificate_id: typeof body.certificateId === 'string' ? body.certificateId.trim() : null,
      p_operation: typeof body.operation === 'string' ? body.operation.trim().toLowerCase() : '',
      p_reason: typeof body.reason === 'string' ? body.reason.trim() : '',
    });
    if (error) return jsonResponse(req, 400, { code: 'REVOKE_REJECTED', message: error.message });
    return jsonResponse(req, 200, { status: 'OK', outcome: data });
  }

  if (action === 'export-certificate-register') {
    const { data, error } = await adminClient
      .from('certificates')
      .select('certificate_number, student_name_var, programme_name_var, certificate_type, version_number, generation_status, approval_status, publication_status, is_revoked, requires_result_review, published_at, student_profiles(prn, department_code)')
      .order('created_at', { ascending: false })
      .limit(3000);

    if (error) return jsonResponse(req, 503, { code: 'EXPORT_FAILED', message: 'Unable to export certificate register.' });

    const headers = [
      'certificate_number', 'prn', 'student_name', 'department', 'programme_name',
      'certificate_type', 'version', 'generation_status', 'approval_status',
      'publication_status', 'revoked', 'needs_result_review', 'published_at',
    ];
    // deno-lint-ignore no-explicit-any
    const rows = (data || []).map((c: any) => [
      c.certificate_number,
      String(c.student_profiles?.prn || ''),
      c.student_name_var,
      c.student_profiles?.department_code || '',
      c.programme_name_var,
      c.certificate_type,
      c.version_number,
      c.generation_status,
      c.approval_status,
      c.publication_status,
      c.is_revoked ? 'Yes' : 'No',
      c.requires_result_review ? 'Yes' : 'No',
      c.published_at || '',
    ]);

    await writeAuditLog(adminClient, admin, 'export_certificate_register_csv', 'certificates', null, 'success', null, { rowCount: rows.length });
    return jsonResponse(req, 200, {
      status: 'OK',
      filename: `sarvam_certificate_register_${new Date().toISOString().slice(0, 10)}.csv`,
      csvContent: serializeSafeCsv(headers, rows),
      rowCount: rows.length,
    });
  }

  return jsonResponse(req, 400, { code: 'UNKNOWN_ACTION', message: `Unsupported certificate action: ${action || '(empty)'}` });
});
