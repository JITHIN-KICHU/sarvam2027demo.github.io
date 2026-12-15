/**
 * SARVAM 2027 — MFA-Gated Admin Content, Notifications, Settings & Status Edge Function
 * Government Polytechnic College, Ezhukone
 *
 * Endpoint: POST /functions/v1/admin-content
 *
 * Completes backend integration for:
 *   - Announcements (CRUD, publish/unpublish, audience targeting)
 *   - Gallery (albums, JPEG/PNG/WEBP <= 5 MB upload to private `gallery-media` bucket,
 *     HTTPS video links, publish/unpublish, delete)
 *   - Student Notifications Dispatch (targeted to all / CHE / EE / ME / programme) + CSV export
 *   - Festival & Operational Settings (`public.festival_settings` singleton id=1)
 *   - Honest System Status Summary (real DB counts, storage buckets, server config flags)
 *
 * SECURITY BOUNDARY:
 * - Independently verifies BEFORE EVERY action branch:
 *     1. Valid Supabase Auth JWT (`adminClient.auth.getUser(jwt)`)
 *     2. Active `public.administrator_profiles` record
 *     3. Verified TOTP MFA assurance level (`aal === 'aal2'`)
 */

import { createClient } from 'npm:@supabase/supabase-js@2';
import { isBrevoConfigured } from '../_shared/brevo.ts';
import { jsonResponse, resolveCorsHeaders } from '../_shared/cors.ts';
import { decodeJwtPayload } from '../_shared/crypto.ts';
import { serializeSafeCsv } from '../_shared/csv.ts';

const MAX_GALLERY_BYTES = 5 * 1024 * 1024;
const ALLOWED_IMG_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);

function getServerEnv() {
  const supabaseUrl = (Deno.env.get('SUPABASE_URL') || '').trim().replace(/\/+$/, '');
  const secretKey = (
    Deno.env.get('SUPABASE_SECRET_KEY') ||
    Deno.env.get('SB_SECRET_KEY') ||
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ||
    ''
  ).trim();
  const geminiKey = (Deno.env.get('GEMINI_API_KEY') || '').trim();
  const geminiModel = (Deno.env.get('GEMINI_MODEL') || 'gemini-flash-lite-latest').trim();
  const tempPassSet = (Deno.env.get('STUDENT_INITIAL_TEMP_PASSWORD') || '').trim().length >= 12;
  return { supabaseUrl, secretKey, geminiConfigured: Boolean(geminiKey && !/^placeholder|^replace_/i.test(geminiKey)), geminiModel, tempPassSet };
}

function extractBearerJwt(req: Request): string {
  const raw = req.headers.get('authorization') || '';
  if (!/^Bearer\s+/i.test(raw)) return '';
  return raw.replace(/^Bearer\s+/i, '').trim();
}

function decodeBase64(b64: string): Uint8Array {
  const clean = b64.includes(',') ? b64.split(',').pop() || '' : b64;
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function slugify(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || `album-${Date.now()}`;
}

async function requireMfaVerifiedAdmin(
  req: Request,
  // deno-lint-ignore no-explicit-any
  adminClient: any
) {
  const jwt = extractBearerJwt(req);
  if (!jwt) {
    return { admin: null, errorResponse: jsonResponse(req, 401, { code: 'UNAUTHORIZED', message: 'Administrator authentication required.' }) };
  }
  const { data: userData, error: userErr } = await adminClient.auth.getUser(jwt);
  if (userErr || !userData?.user) {
    return { admin: null, errorResponse: jsonResponse(req, 401, { code: 'SESSION_INVALID', message: 'Administrator session is invalid or expired.' }) };
  }
  const payload = decodeJwtPayload(jwt);
  const aal = typeof payload?.aal === 'string' ? payload.aal : 'aal1';

  const { data: prof, error: profErr } = await adminClient
    .from('administrator_profiles')
    .select('id, full_name, email, account_status')
    .eq('auth_user_id', userData.user.id)
    .maybeSingle();

  if (profErr) {
    return { admin: null, errorResponse: jsonResponse(req, 503, { code: 'DATABASE_UNAVAILABLE', message: 'Database grant or schema error verifying administrator.' }) };
  }
  if (!prof || prof.account_status !== 'active') {
    return { admin: null, errorResponse: jsonResponse(req, 403, { code: 'ADMIN_AUTHORIZATION_REQUIRED', message: 'Active administrator privileges required.' }) };
  }
  if (aal !== 'aal2') {
    return { admin: null, errorResponse: jsonResponse(req, 403, { code: 'MFA_REQUIRED', message: 'TOTP MFA (AAL2) is required before performing administrative actions.' }) };
  }

  return { admin: { authUserId: userData.user.id, adminId: prof.id, fullName: prof.full_name }, errorResponse: null };
}

async function logAudit(
  // deno-lint-ignore no-explicit-any
  adminClient: any,
  admin: { adminId: string; authUserId: string },
  actionType: string,
  entity: string,
  recordId: string | null,
  metadata: Record<string, unknown> = {}
) {
  await adminClient.from('audit_logs').insert({
    admin_id: admin.adminId,
    actor_auth_user_id: admin.authUserId,
    action_type: actionType,
    affected_entity: entity,
    record_id: recordId,
    operation_outcome: 'success',
    metadata,
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: resolveCorsHeaders(req) });
  if (req.method !== 'POST') return jsonResponse(req, 405, { code: 'METHOD_NOT_ALLOWED', message: 'POST method required.' });

  const env = getServerEnv();
  if (!env.supabaseUrl || !env.secretKey) {
    return jsonResponse(req, 503, { code: 'BACKEND_ENV_INCOMPLETE', message: 'Server environment is not configured.' });
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Invalid');
  } catch {
    return jsonResponse(req, 400, { code: 'INVALID_REQUEST', message: 'Invalid JSON request body.' });
  }

  const adminClient = createClient(env.supabaseUrl, env.secretKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

  const { admin, errorResponse } = await requireMfaVerifiedAdmin(req, adminClient);
  if (errorResponse || !admin) return errorResponse!;

  const action = typeof body.action === 'string' ? body.action.trim() : '';

  // ===========================================================================
  // 1. ANNOUNCEMENTS MANAGEMENT
  // ===========================================================================
  if (action === 'list-announcements') {
    const { data, error } = await adminClient
      .from('announcements')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) return jsonResponse(req, 503, { code: 'DATABASE_UNAVAILABLE', message: 'Unable to load announcements.' });
    return jsonResponse(req, 200, { status: 'OK', announcements: data || [] });
  }

  if (action === 'save-announcement') {
    const id = typeof body.id === 'string' && body.id.trim() ? body.id.trim() : null;
    const title = typeof body.title === 'string' ? body.title.trim().slice(0, 180) : '';
    const message = typeof body.body === 'string' ? body.body.trim().slice(0, 3000) : '';
    const summary = (typeof body.summary === 'string' && body.summary.trim() ? body.summary.trim() : message).slice(0, 220);
    const category = ['general', 'registration', 'schedule', 'results'].includes(String(body.category)) ? String(body.category) : 'general';
    const priority = ['normal', 'important', 'urgent'].includes(String(body.priority)) ? String(body.priority) : 'normal';
    const rawAud = String(body.targetAudience || 'public');
    const targetAudience = ['public', 'students', 'CHE', 'EE', 'ME'].includes(rawAud)
      ? rawAud
      : ['che', 'ee', 'me'].includes(rawAud.toLowerCase())
        ? rawAud.toUpperCase()
        : 'public';
    const pubStatus = body.publicationStatus === 'publish' || body.publicationStatus === 'published' ? 'published' : 'draft';
    const scheduledAt = typeof body.scheduledPublishAt === 'string' && body.scheduledPublishAt.trim() ? body.scheduledPublishAt.trim() : null;

    if (!title || !message) {
      return jsonResponse(req, 400, { code: 'VALIDATION_ERROR', message: 'Announcement title and message are required.' });
    }

    const row = {
      title,
      summary,
      body: message,
      category,
      priority,
      target_audience: targetAudience,
      publication_status: pubStatus,
      scheduled_publish_at: scheduledAt,
      published_at: pubStatus === 'published' ? new Date().toISOString() : null,
      created_by: admin.adminId,
    };

    const query = id
      ? adminClient.from('announcements').update(row).eq('id', id).select('*').single()
      : adminClient.from('announcements').insert(row).select('*').single();

    const { data, error } = await query;
    if (error || !data) return jsonResponse(req, 400, { code: 'SAVE_FAILED', message: error?.message || 'Unable to save announcement.' });

    await logAudit(adminClient, admin, id ? 'announcement_updated' : 'announcement_created', 'announcements', data.id, {
      publicationStatus: pubStatus,
      targetAudience,
    });
    return jsonResponse(req, 200, { status: 'OK', announcement: data });
  }

  if (action === 'update-announcement-status') {
    const id = typeof body.id === 'string' ? body.id.trim() : '';
    const nextStatus = body.publicationStatus === 'published' ? 'published' : 'unpublished';
    const { data, error } = await adminClient
      .from('announcements')
      .update({
        publication_status: nextStatus,
        published_at: nextStatus === 'published' ? new Date().toISOString() : null,
      })
      .eq('id', id)
      .select('*')
      .single();
    if (error || !data) return jsonResponse(req, 404, { code: 'NOT_FOUND', message: 'Announcement not found.' });
    await logAudit(adminClient, admin, `announcement_${nextStatus}`, 'announcements', id);
    return jsonResponse(req, 200, { status: 'OK', announcement: data });
  }

  if (action === 'delete-announcement') {
    const id = typeof body.id === 'string' ? body.id.trim() : '';
    const { error } = await adminClient.from('announcements').delete().eq('id', id);
    if (error) return jsonResponse(req, 400, { code: 'DELETE_FAILED', message: 'Unable to delete announcement.' });
    await logAudit(adminClient, admin, 'announcement_deleted', 'announcements', id);
    return jsonResponse(req, 200, { status: 'OK' });
  }

  // ===========================================================================
  // 2. GALLERY MANAGEMENT (Private `gallery-media` Storage + Approved Video URLs)
  // ===========================================================================
  if (action === 'list-gallery') {
    const [{ data: albums, error: aErr }, { data: items, error: iErr }] = await Promise.all([
      adminClient.from('gallery_albums').select('*').order('display_order', { ascending: true }).order('created_at', { ascending: false }),
      adminClient.from('gallery_media').select('*, gallery_albums(title)').order('display_order', { ascending: true }).order('created_at', { ascending: false }).limit(150),
    ]);
    if (aErr || iErr) return jsonResponse(req, 503, { code: 'DATABASE_UNAVAILABLE', message: 'Unable to load gallery records.' });
    return jsonResponse(req, 200, { status: 'OK', albums: albums || [], items: items || [] });
  }

  if (action === 'create-album') {
    const title = typeof body.title === 'string' ? body.title.trim().slice(0, 120) : '';
    const description = typeof body.description === 'string' ? body.description.trim().slice(0, 300) : '';
    if (!title) return jsonResponse(req, 400, { code: 'VALIDATION_ERROR', message: 'Album title is required.' });
    const slug = `${slugify(title)}-${Date.now().toString(36).slice(-4)}`;
    const { data, error } = await adminClient
      .from('gallery_albums')
      .insert({
        slug,
        title,
        description,
        publication_status: 'published',
        published_at: new Date().toISOString(),
        created_by: admin.adminId,
      })
      .select('*')
      .single();
    if (error || !data) return jsonResponse(req, 400, { code: 'ALBUM_CREATE_FAILED', message: 'Unable to create album.' });
    await logAudit(adminClient, admin, 'gallery_album_created', 'gallery_albums', data.id, { slug });
    return jsonResponse(req, 200, { status: 'OK', album: data });
  }

  if (action === 'upload-gallery-media') {
    const title = typeof body.title === 'string' ? body.title.trim().slice(0, 140) : '';
    const caption = typeof body.caption === 'string' ? body.caption.trim().slice(0, 300) : '';
    const categorySlug = typeof body.categorySlug === 'string' ? body.categorySlug.trim().slice(0, 40) : 'other';
    const albumId = typeof body.albumId === 'string' && body.albumId.trim() ? body.albumId.trim() : null;
    const displayOrder = Math.max(1, Math.floor(Number(body.displayOrder) || 1));
    const videoUrl = typeof body.videoUrl === 'string' ? body.videoUrl.trim() : '';
    const base64Data = typeof body.base64Data === 'string' ? body.base64Data.trim() : '';
    const mimeType = typeof body.mimeType === 'string' ? body.mimeType.trim().toLowerCase() : '';
    const publishNow = body.publishNow === true;

    if (!title) return jsonResponse(req, 400, { code: 'VALIDATION_ERROR', message: 'Media title is required.' });

    let mediaType: 'photo' | 'video' = 'photo';
    let storageObjectPath: string | null = null;
    let externalVideoUrl: string | null = null;

    if (videoUrl) {
      if (!/^https:\/\//i.test(videoUrl)) {
        return jsonResponse(req, 400, { code: 'VALIDATION_ERROR', message: 'Approved video links must use HTTPS.' });
      }
      mediaType = 'video';
      externalVideoUrl = videoUrl.slice(0, 500);
    } else if (base64Data && ALLOWED_IMG_MIMES.has(mimeType)) {
      const bytes = decodeBase64(base64Data);
      if (bytes.byteLength < 64 || bytes.byteLength > MAX_GALLERY_BYTES) {
        return jsonResponse(req, 400, { code: 'INVALID_FILE_SIZE', message: 'Gallery images must be JPEG, PNG, or WEBP up to 5 MB.' });
      }
      const ext = mimeType === 'image/png' ? 'png' : mimeType === 'image/webp' ? 'webp' : 'jpg';
      storageObjectPath = `${categorySlug}/media-${Date.now()}-${crypto.randomUUID().slice(0, 6)}.${ext}`;
      const { error: upErr } = await adminClient.storage
        .from('gallery-media')
        .upload(storageObjectPath, bytes, { contentType: mimeType, upsert: false });
      if (upErr) return jsonResponse(req, 500, { code: 'UPLOAD_FAILED', message: `Storage upload failed: ${upErr.message}` });
    } else {
      return jsonResponse(req, 400, { code: 'VALIDATION_ERROR', message: 'Upload a JPEG/PNG/WEBP photo (max 5 MB) or provide an HTTPS video link.' });
    }

    const { data, error } = await adminClient
      .from('gallery_media')
      .insert({
        album_id: albumId,
        category_slug: categorySlug,
        media_type: mediaType,
        title,
        caption,
        storage_object_path: storageObjectPath,
        external_video_url: externalVideoUrl,
        display_order: displayOrder,
        publication_status: publishNow ? 'published' : 'draft',
        published_at: publishNow ? new Date().toISOString() : null,
        uploaded_by: admin.adminId,
      })
      .select('*')
      .single();

    if (error || !data) {
      if (storageObjectPath) await adminClient.storage.from('gallery-media').remove([storageObjectPath]);
      return jsonResponse(req, 400, { code: 'SAVE_FAILED', message: 'Unable to save gallery item.' });
    }

    await logAudit(adminClient, admin, 'gallery_media_uploaded', 'gallery_media', data.id, { mediaType, publishNow });
    return jsonResponse(req, 200, { status: 'OK', item: data });
  }

  if (action === 'update-gallery-status') {
    const id = typeof body.id === 'string' ? body.id.trim() : '';
    const nextStatus = body.publicationStatus === 'published' ? 'published' : 'unpublished';
    const { data, error } = await adminClient
      .from('gallery_media')
      .update({
        publication_status: nextStatus,
        published_at: nextStatus === 'published' ? new Date().toISOString() : null,
      })
      .eq('id', id)
      .select('*')
      .single();
    if (error || !data) return jsonResponse(req, 404, { code: 'NOT_FOUND', message: 'Gallery item not found.' });
    await logAudit(adminClient, admin, `gallery_media_${nextStatus}`, 'gallery_media', id);
    return jsonResponse(req, 200, { status: 'OK', item: data });
  }

  if (action === 'delete-gallery-media') {
    const id = typeof body.id === 'string' ? body.id.trim() : '';
    const { data: row } = await adminClient.from('gallery_media').select('id, storage_object_path').eq('id', id).maybeSingle();
    if (!row) return jsonResponse(req, 404, { code: 'NOT_FOUND', message: 'Gallery item not found.' });
    await adminClient.from('gallery_media').delete().eq('id', id);
    if (row.storage_object_path) {
      await adminClient.storage.from('gallery-media').remove([row.storage_object_path]);
    }
    await logAudit(adminClient, admin, 'gallery_media_deleted', 'gallery_media', id);
    return jsonResponse(req, 200, { status: 'OK' });
  }

  // ===========================================================================
  // 3. STUDENT IN-APP NOTIFICATIONS DISPATCH & EXPORT
  // ===========================================================================
  if (action === 'list-notifications') {
    const [{ data: rows, error }, { data: progs }] = await Promise.all([
      adminClient
        .from('notifications')
        .select('id, notification_type, title, message, is_read, created_at, student_profiles(prn, full_name, department_code)')
        .order('created_at', { ascending: false })
        .limit(100),
      adminClient.from('programmes').select('id, name').order('name', { ascending: true }),
    ]);
    if (error) return jsonResponse(req, 503, { code: 'DATABASE_UNAVAILABLE', message: 'Unable to load notifications.' });
    return jsonResponse(req, 200, { status: 'OK', notifications: rows || [], programmes: progs || [] });
  }

  if (action === 'dispatch-notifications') {
    const target = String(body.target || 'all').trim();
    const programmeId = typeof body.programmeId === 'string' && body.programmeId.trim() ? body.programmeId.trim() : null;
    const category = ['announcement', 'registration', 'schedule', 'results', 'certificate', 'security'].includes(String(body.category))
      ? String(body.category)
      : 'announcement';
    const title = typeof body.title === 'string' ? body.title.trim().slice(0, 140) : '';
    const message = typeof body.message === 'string' ? body.message.trim().slice(0, 600) : '';

    if (!title || !message) {
      return jsonResponse(req, 400, { code: 'VALIDATION_ERROR', message: 'Notification title and message are required.' });
    }

    let studentIds: string[] = [];
    if (target === 'programme' && programmeId) {
      const { data: mems } = await adminClient
        .from('registration_members')
        .select('student_id, registrations!inner(programme_id, registration_status)')
        .eq('is_active', true)
        .eq('registrations.programme_id', programmeId)
        .in('registrations.registration_status', ['approved', 'registered', 'participated', 'completed']);
      studentIds = [...new Set((mems || []).map((m: { student_id: string }) => m.student_id))];
    } else {
      let q = adminClient.from('student_profiles').select('id').eq('account_status', 'active');
      const upper = target.toUpperCase();
      if (['CHE', 'EE', 'ME'].includes(upper)) q = q.eq('department_code', upper);
      const { data: studs } = await q.limit(1000);
      studentIds = (studs || []).map((s: { id: string }) => s.id);
    }

    if (studentIds.length === 0) {
      return jsonResponse(req, 200, { status: 'OK', dispatchedCount: 0, message: 'No active matching students found.' });
    }

    const batchTag = `${Date.now()}-${crypto.randomUUID().slice(0, 6)}`;
    const inserts = studentIds.map((sid) => ({
      recipient_student_id: sid,
      notification_type: category,
      title,
      message,
      related_programme_id: programmeId,
      action_path: category === 'results' ? 'student/scores.html' : category === 'certificate' ? 'student/certificates.html' : 'student/notifications.html',
      idempotency_key: `admin_dispatch:${batchTag}:${sid}`,
    }));

    const { error } = await adminClient.from('notifications').insert(inserts);
    if (error) return jsonResponse(req, 500, { code: 'DISPATCH_FAILED', message: 'Unable to dispatch student notifications.' });

    await logAudit(adminClient, admin, 'notifications_dispatched', 'notifications', batchTag, { target, count: inserts.length, category });
    return jsonResponse(req, 200, { status: 'OK', dispatchedCount: inserts.length });
  }

  if (action === 'export-notifications-csv') {
    const { data, error } = await adminClient
      .from('notifications')
      .select('notification_type, title, message, is_read, created_at, student_profiles(prn, full_name, department_code)')
      .order('created_at', { ascending: false })
      .limit(3000);
    if (error) return jsonResponse(req, 503, { code: 'EXPORT_FAILED', message: 'Unable to export notification log.' });
    const headers = ['created_at', 'prn', 'student_name', 'department', 'category', 'title', 'is_read'];
    // deno-lint-ignore no-explicit-any
    const rows = (data || []).map((n: any) => [
      n.created_at,
      String(n.student_profiles?.prn || ''),
      n.student_profiles?.full_name || '',
      n.student_profiles?.department_code || '',
      n.notification_type,
      n.title,
      n.is_read ? 'Read' : 'Unread',
    ]);
    await logAudit(adminClient, admin, 'export_notifications_csv', 'notifications', null, { rowCount: rows.length });
    return jsonResponse(req, 200, {
      status: 'OK',
      filename: `sarvam_notifications_${new Date().toISOString().slice(0, 10)}.csv`,
      csvContent: serializeSafeCsv(headers, rows),
      rowCount: rows.length,
    });
  }

  // ===========================================================================
  // 4. FESTIVAL & OPERATIONAL SETTINGS (`public.festival_settings`)
  // ===========================================================================
  if (action === 'get-settings') {
    const { data, error } = await adminClient.from('festival_settings').select('*').eq('id', 1).maybeSingle();
    if (error) return jsonResponse(req, 503, { code: 'DATABASE_UNAVAILABLE', message: 'Unable to load festival settings.' });
    return jsonResponse(req, 200, { status: 'OK', settings: data });
  }

  if (action === 'save-festival-settings') {
    const patch = {
      festival_name: typeof body.festivalName === 'string' && body.festivalName.trim() ? body.festivalName.trim().slice(0, 100) : 'SARVAM 2027',
      venue_name: typeof body.venueName === 'string' && body.venueName.trim() ? body.venueName.trim().slice(0, 160) : 'Government Polytechnic College, Ezhukone',
      official_start_date: typeof body.startDate === 'string' && body.startDate.trim() ? body.startDate.trim() : null,
      official_end_date: typeof body.endDate === 'string' && body.endDate.trim() ? body.endDate.trim() : null,
      dates_label: typeof body.datesLabel === 'string' && body.datesLabel.trim() ? body.datesLabel.trim().slice(0, 80) : 'Dates TBA',
      registration_state: body.registrationState === 'open' ? 'open' : 'closed',
      result_publication_mode: body.resultPublicationMode === 'paused' ? 'paused' : 'review',
      updated_by: admin.adminId,
    };
    const { data, error } = await adminClient.from('festival_settings').update(patch).eq('id', 1).select('*').single();
    if (error) return jsonResponse(req, 400, { code: 'SAVE_FAILED', message: error.message });
    await logAudit(adminClient, admin, 'festival_settings_updated', 'festival_settings', 'singleton_1', patch);
    return jsonResponse(req, 200, { status: 'OK', settings: data });
  }

  if (action === 'save-operational-settings') {
    const patch = {
      certificate_eligibility_mode: body.certificateEligibilityMode === 'winners' ? 'winners' : 'attendance',
      email_opt_registration_enabled: Boolean(body.emailOptRegistration),
      email_opt_schedule_enabled: Boolean(body.emailOptSchedule),
      emergency_pause_non_essential: Boolean(body.emergencyPause),
      updated_by: admin.adminId,
    };
    const { data, error } = await adminClient.from('festival_settings').update(patch).eq('id', 1).select('*').single();
    if (error) return jsonResponse(req, 400, { code: 'SAVE_FAILED', message: error.message });
    await logAudit(adminClient, admin, 'operational_settings_updated', 'festival_settings', 'singleton_1', patch);
    return jsonResponse(req, 200, { status: 'OK', settings: data });
  }

  // ===========================================================================
  // 5. HONEST SYSTEM STATUS SUMMARY (Zero Secrets Exposed)
  // ===========================================================================
  if (action === 'system-status-summary') {
    const [studCnt, progCnt, resCnt, certCnt, queueCnt, failLogs] = await Promise.all([
      adminClient.from('student_profiles').select('id', { count: 'exact', head: true }),
      adminClient.from('programmes').select('id', { count: 'exact', head: true }),
      adminClient.from('results').select('id', { count: 'exact', head: true }).eq('result_status', 'published'),
      adminClient.from('certificates').select('id', { count: 'exact', head: true }).eq('publication_status', 'published').eq('is_revoked', false),
      adminClient.from('email_queue').select('id', { count: 'exact', head: true }).in('delivery_status', ['queued', 'retry_scheduled']),
      adminClient
        .from('audit_logs')
        .select('action_type, affected_entity, operation_outcome, correction_reason, created_at')
        .in('operation_outcome', ['failed', 'rejected'])
        .order('created_at', { ascending: false })
        .limit(10),
    ]);

    return jsonResponse(req, 200, {
      status: 'OK',
      telemetry: {
        databaseConnected: !studCnt.error,
        studentsCount: studCnt.count ?? 0,
        programmesCount: progCnt.count ?? 0,
        publishedResultsCount: resCnt.count ?? 0,
        publishedCertificatesCount: certCnt.count ?? 0,
        queuedEmailsCount: queueCnt.count ?? 0,
        brevoConfigured: isBrevoConfigured(),
        geminiConfigured: env.geminiConfigured,
        geminiModel: env.geminiModel,
        studentTempPasswordConfigured: env.tempPassSet,
        recentErrors: failLogs.data || [],
      },
    });
  }

  return jsonResponse(req, 400, { code: 'UNKNOWN_ACTION', message: `Unsupported content admin action: ${action || '(empty)'}` });
});
