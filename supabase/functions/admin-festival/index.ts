/**
 * SARVAM 2027 — Faculty Festival Operations Edge Function (Phase 11)
 * Government Polytechnic College, Ezhukone
 *
 * Endpoint: POST /functions/v1/admin-festival
 *
 * Covers MFA-gated administrative operations for:
 *   - Programme Categories (create, list, edit, reorder, archive/enable, safe delete)
 *   - Programmes & Storage Thumbnails (CRUD, publish/unpublish/archive, open/close reg,
 *     2 MB JPEG/PNG/WEBP magic-byte verified thumbnail upload & obsolete file cleanup)
 *   - Registration Management (list, approve, reject, cancel, bulk approve, notifications)
 *   - Schedule Management (create, edit, reschedule, venue conflict check, publish, delete)
 *   - Attendance Management (load eligible participants, mark present/absent, audited corrections)
 *   - Authorized Formula-Injection-Safe CSV Exports (6 festival exports, PRN-preserving)
 *
 * SECURITY & AUTHORIZATION BOUNDARY:
 * - Every request independently verifies BEFORE any action branch:
 *     1. Valid Supabase Auth JWT (`adminClient.auth.getUser(jwt)`)
 *     2. Active trusted `public.administrator_profiles` record
 *     3. Authentication Assurance Level 2 (`aal === 'aal2'` — verified TOTP MFA)
 * - Students, anonymous callers, inactive admins, and `aal1` non-MFA sessions receive 401/403.
 */

import { createClient } from 'npm:@supabase/supabase-js@2';
import { jsonResponse, resolveCorsHeaders } from '../_shared/cors.ts';
import { decodeJwtPayload } from '../_shared/crypto.ts';
import { serializeSafeCsv } from '../_shared/csv.ts';

const VALID_DEPARTMENTS = new Set(['CHE', 'EE', 'ME']);
const ALLOWED_CATEGORY_ARTWORKS: Record<string, { artworkPath: string; iconPath: string }> = {
  'music.webp': { artworkPath: 'assets/category-art/music.webp', iconPath: 'assets/icons/music.svg' },
  'dance.webp': { artworkPath: 'assets/category-art/dance.webp', iconPath: 'assets/icons/dance.svg' },
  'drama.webp': { artworkPath: 'assets/category-art/drama.webp', iconPath: 'assets/icons/drama.svg' },
  'fine-arts.webp': { artworkPath: 'assets/category-art/fine-arts.webp', iconPath: 'assets/icons/palette.svg' },
  'literary.webp': { artworkPath: 'assets/category-art/literary.webp', iconPath: 'assets/icons/book.svg' },
  'other.webp': { artworkPath: 'assets/category-art/other.webp', iconPath: 'assets/icons/trophy.svg' },
  'default.svg': { artworkPath: 'assets/category-art/default.svg', iconPath: 'assets/icons/trophy.svg' },
};
const MAX_THUMBNAIL_BYTES = 2 * 1024 * 1024; // 2 MB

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
  return { supabaseUrl, secretKey };
}

function extractBearerJwt(req: Request): string {
  const raw = req.headers.get('authorization') || '';
  if (!/^Bearer\s+/i.test(raw)) return '';
  return raw.replace(/^Bearer\s+/i, '').trim();
}

function slugifyLabel(raw: string): string {
  return raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 56);
}

function formatIstLabel(iso: string | null | undefined): string {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(dt);
}

function parseTimestampInput(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Treat timezone-less datetime-local inputs as Asia/Kolkata (+05:30) per Section 8
  const normalized = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(trimmed)
    ? `${trimmed.length === 16 ? `${trimmed}:00` : trimmed}+05:30`
    : trimmed;
  const dt = new Date(normalized);
  if (Number.isNaN(dt.getTime())) return null;
  return dt.toISOString();
}

function decodeBase64Bytes(base64: string): Uint8Array | null {
  try {
    const cleaned = base64.replace(/^data:[^;]+;base64,/, '').trim();
    const bin = atob(cleaned);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function verifyImageMagicBytes(bytes: Uint8Array, mimeType: string): string | null {
  if (bytes.length < 12) return null;
  if (
    mimeType === 'image/jpeg' &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return 'jpg';
  }
  if (
    mimeType === 'image/png' &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'png';
  }
  if (
    mimeType === 'image/webp' &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'webp';
  }
  return null;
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
    return {
      admin: null,
      errorResponse: jsonResponse(req, 503, {
        code: 'DATABASE_UNAVAILABLE',
        message: 'Administrator role registry is not initialized on the database yet.',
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
        message: 'TOTP multi-factor authentication (AAL2) is required before performing festival operations.',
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

async function notifyProgrammeParticipants(
  // deno-lint-ignore no-explicit-any
  adminClient: any,
  programmeId: string,
  programmeName: string,
  notifType: 'schedule' | 'registration',
  title: string,
  message: string,
  actionPath: string,
  idempotencyPrefix: string,
  queueScheduleEmail = false
) {
  const { data: members } = await adminClient
    .from('registration_members')
    .select('student_id, registrations!inner(registration_status), student_profiles(full_name, registered_email)')
    .eq('programme_id', programmeId)
    .eq('is_active', true)
    .not('registrations.registration_status', 'in', '("cancelled","rejected")');

  if (!Array.isArray(members) || members.length === 0) return 0;

  const seen = new Set<string>();
  const notifs = [];
  const emailRows = [];

  let allowScheduleEmail = false;
  if (queueScheduleEmail) {
    const { data: fs } = await adminClient
      .from('festival_settings')
      .select('optional_email_schedule, emergency_pause_non_essential')
      .eq('id', 1)
      .maybeSingle();
    allowScheduleEmail = Boolean(fs?.optional_email_schedule && !fs?.emergency_pause_non_essential);
  }

  for (const m of members) {
    const sid = m.student_id as string | null;
    if (!sid || seen.has(sid)) continue;
    seen.add(sid);
    notifs.push({
      recipient_student_id: sid,
      notification_type: notifType,
      title,
      message,
      related_programme_id: programmeId,
      action_path: actionPath,
      idempotency_key: `${idempotencyPrefix}:${sid}`,
    });

    const email = String(m.student_profiles?.registered_email || '').trim();
    if (allowScheduleEmail && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      emailRows.push({
        idempotency_key: `email:${idempotencyPrefix}:${sid}`,
        recipient_student_id: sid,
        recipient_email: email,
        email_category: 'schedule_update',
        priority_tier: 'standard',
        related_programme_id: programmeId,
        template_variables: {
          student_name: String(m.student_profiles?.full_name || 'Student'),
          programme_name: programmeName,
          update_summary: message,
        },
      });
    }
  }

  if (notifs.length > 0) {
    await adminClient.from('notifications').upsert(notifs, {
      onConflict: 'idempotency_key',
      ignoreDuplicates: true,
    });
  }

  if (emailRows.length > 0) {
    // Queue only (reserved for Phase 14 worker; zero mass emails dispatched in Phase 11)
    await adminClient.from('email_queue').upsert(emailRows, {
      onConflict: 'idempotency_key',
      ignoreDuplicates: true,
    });
  }

  return notifs.length;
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

  // MANDATORY MFA + ACTIVE ADMIN GATE BEFORE EVERY ACTION BRANCH
  const { admin, errorResponse } = await requireMfaVerifiedAdmin(req, adminClient);
  if (errorResponse || !admin) {
    return errorResponse!;
  }

  const action = typeof body.action === 'string' ? body.action.trim() : '';

  // ===========================================================================
  // 1. PHASE 11 ADMIN DASHBOARD OPERATIONAL COUNTERS & UPCOMING SCHEDULE
  // ===========================================================================
  if (action === 'phase11-stats') {
    const [{ data: stats, error: statsErr }, { data: upcoming }] = await Promise.all([
      adminClient.rpc('admin_get_phase11_dashboard_stats'),
      adminClient
        .from('programme_schedules')
        .select('id, starts_at, ends_at, venue, schedule_status, is_published, programmes(name, participation_type)')
        .neq('schedule_status', 'cancelled')
        .gte('ends_at', new Date().toISOString())
        .order('starts_at', { ascending: true })
        .limit(6),
    ]);

    if (statsErr) {
      return jsonResponse(req, 503, {
        code: 'DATABASE_UNAVAILABLE',
        message: 'Phase 11 operational statistics RPC is not applied on the database yet.',
      });
    }

    return jsonResponse(req, 200, {
      status: 'OK',
      stats,
      upcomingSchedules: upcoming || [],
    });
  }

  // ===========================================================================
  // 2. PROGRAMME CATEGORY MANAGEMENT (Section 6)
  // ===========================================================================
  if (action === 'list-categories') {
    const [{ data: categories, error: catErr }, { data: progCounts }] = await Promise.all([
      adminClient
        .from('programme_categories')
        .select('id, slug, name, description, artwork_path, icon_path, display_order, availability_status, updated_at')
        .order('display_order', { ascending: true })
        .order('name', { ascending: true }),
      adminClient.from('programmes').select('category_id, publication_status'),
    ]);

    if (catErr) {
      return jsonResponse(req, 503, { code: 'DATABASE_UNAVAILABLE', message: 'Unable to query categories.' });
    }

    const totalMap = new Map<string, number>();
    const pubMap = new Map<string, number>();
    for (const p of progCounts || []) {
      const cid = String(p.category_id || '');
      totalMap.set(cid, (totalMap.get(cid) || 0) + 1);
      if (p.publication_status === 'published') {
        pubMap.set(cid, (pubMap.get(cid) || 0) + 1);
      }
    }

    const enriched = (categories || []).map((c: Record<string, unknown>) => ({
      ...c,
      programmeCount: totalMap.get(String(c.id)) || 0,
      publishedProgrammeCount: pubMap.get(String(c.id)) || 0,
    }));

    return jsonResponse(req, 200, { status: 'OK', categories: enriched });
  }

  if (action === 'save-category') {
    const categoryId = typeof body.categoryId === 'string' ? body.categoryId.trim() : '';
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const description = typeof body.description === 'string' ? body.description.trim().slice(0, 400) : '';
    const artKey = typeof body.artworkFile === 'string' ? body.artworkFile.trim() : 'default.svg';
    const displayOrder = Math.max(1, Math.min(999, Math.floor(Number(body.displayOrder) || 1)));
    const availabilityStatus = body.availabilityStatus === 'archived' ? 'archived' : 'active';

    if (!name || name.length > 80) {
      return jsonResponse(req, 400, {
        code: 'VALIDATION_ERROR',
        message: 'Category name (1–80 characters) is required.',
      });
    }

    const artEntry = ALLOWED_CATEGORY_ARTWORKS[artKey] || ALLOWED_CATEGORY_ARTWORKS['default.svg'];

    if (categoryId) {
      const { data: updated, error } = await adminClient
        .from('programme_categories')
        .update({
          name,
          description,
          artwork_path: artEntry.artworkPath,
          icon_path: artEntry.iconPath,
          display_order: displayOrder,
          availability_status: availabilityStatus,
        })
        .eq('id', categoryId)
        .select('*')
        .maybeSingle();

      if (error || !updated) {
        const isDup = /duplicate|unique/i.test(String(error?.message || ''));
        return jsonResponse(req, isDup ? 409 : 400, {
          code: isDup ? 'DUPLICATE_CATEGORY' : 'UPDATE_FAILED',
          message: isDup ? 'A category with that name already exists.' : 'Unable to update category.',
        });
      }

      await writeAuditLog(adminClient, admin, 'category_updated', 'programme_categories', updated.slug, 'success', null, {
        name,
        displayOrder,
        availabilityStatus,
      });

      return jsonResponse(req, 200, { status: 'OK', category: updated });
    }

    const baseSlug = slugifyLabel(name) || `category-${Date.now()}`;
    let finalSlug = baseSlug;
    const { data: slugClash } = await adminClient
      .from('programme_categories')
      .select('id')
      .eq('slug', baseSlug)
      .maybeSingle();
    if (slugClash) {
      finalSlug = `${baseSlug.slice(0, 46)}-${Math.floor(100 + Math.random() * 900)}`;
    }

    const { data: created, error } = await adminClient
      .from('programme_categories')
      .insert({
        slug: finalSlug,
        name,
        description,
        artwork_path: artEntry.artworkPath,
        icon_path: artEntry.iconPath,
        display_order: displayOrder,
        availability_status: availabilityStatus,
        created_by: admin.adminId,
      })
      .select('*')
      .single();

    if (error || !created) {
      const isDup = /duplicate|unique/i.test(String(error?.message || ''));
      return jsonResponse(req, isDup ? 409 : 400, {
        code: isDup ? 'DUPLICATE_CATEGORY' : 'CREATE_FAILED',
        message: isDup ? 'A category with that name already exists.' : 'Unable to create category.',
      });
    }

    await writeAuditLog(adminClient, admin, 'category_created', 'programme_categories', created.slug, 'success', null, {
      name,
      displayOrder,
      availabilityStatus,
    });

    return jsonResponse(req, 200, { status: 'OK', category: created });
  }

  if (action === 'reorder-categories') {
    const items = Array.isArray(body.items) ? body.items : [];
    if (items.length === 0 || items.length > 100) {
      return jsonResponse(req, 400, { code: 'VALIDATION_ERROR', message: 'Provide category order items.' });
    }

    for (const item of items) {
      const id = typeof item?.id === 'string' ? item.id.trim() : '';
      const order = Math.max(1, Math.min(999, Math.floor(Number(item?.displayOrder) || 1)));
      if (id) {
        await adminClient.from('programme_categories').update({ display_order: order }).eq('id', id);
      }
    }

    await writeAuditLog(adminClient, admin, 'categories_reordered', 'programme_categories', null, 'success', null, {
      count: items.length,
    });

    return jsonResponse(req, 200, { status: 'OK', updatedCount: items.length });
  }

  if (action === 'delete-category') {
    const categoryId = typeof body.categoryId === 'string' ? body.categoryId.trim() : '';
    if (!categoryId) {
      return jsonResponse(req, 400, { code: 'VALIDATION_ERROR', message: 'categoryId is required.' });
    }

    const [{ data: cat }, { count: progCount }] = await Promise.all([
      adminClient.from('programme_categories').select('id, slug, name').eq('id', categoryId).maybeSingle(),
      adminClient.from('programmes').select('id', { count: 'exact', head: true }).eq('category_id', categoryId),
    ]);

    if (!cat) {
      return jsonResponse(req, 404, { code: 'NOT_FOUND', message: 'Category not found.' });
    }

    if (Number(progCount || 0) > 0) {
      await writeAuditLog(
        adminClient,
        admin,
        'category_delete_blocked',
        'programme_categories',
        cat.slug,
        'rejected',
        'Associated programmes exist',
        { associatedProgrammes: progCount }
      );
      return jsonResponse(req, 409, {
        code: 'CATEGORY_HAS_PROGRAMMES',
        message: `Cannot permanently delete "${cat.name}" because ${progCount} programme(s) reference it. Set availability to Archived instead to preserve historical integrity.`,
      });
    }

    const { error } = await adminClient.from('programme_categories').delete().eq('id', categoryId);
    if (error) {
      return jsonResponse(req, 409, {
        code: 'DELETE_RESTRICTED',
        message: 'Category cannot be deleted while referenced by festival records.',
      });
    }

    await writeAuditLog(adminClient, admin, 'category_deleted', 'programme_categories', cat.slug, 'success', null, {
      name: cat.name,
    });

    return jsonResponse(req, 200, { status: 'OK', deletedSlug: cat.slug });
  }

  // ===========================================================================
  // 3. PROGRAMME MANAGEMENT & THUMBNAIL STORAGE (Sections 7, 8, 9, 27)
  // ===========================================================================
  if (action === 'list-programmes') {
    const { data: rows, error } = await adminClient
      .from('programmes')
      .select(
        `id, slug, name, description, category_id, participation_type, min_group_size, max_group_size,
         eligibility_notes, rules_text, participant_limit, capacity_count_mode, same_department_group_only,
         require_admin_approval, require_member_confirmation, registration_opens_at, registration_deadline,
         registration_status, publication_status, is_featured, thumbnail_storage_path, default_venue, updated_at,
         programme_categories(id, slug, name, artwork_path, availability_status),
         programme_schedules(id, starts_at, ends_at, venue, schedule_status, is_published)`
      )
      .order('created_at', { ascending: false });

    if (error) {
      return jsonResponse(req, 503, { code: 'DATABASE_UNAVAILABLE', message: 'Unable to query programmes.' });
    }

    const { data: activeRegs } = await adminClient
      .from('registrations')
      .select('id, programme_id, registration_status, registration_members(id, is_active)')
      .not('registration_status', 'in', '("cancelled","rejected")');

    const entryCounts = new Map<string, number>();
    const participantCounts = new Map<string, number>();
    for (const r of activeRegs || []) {
      const pid = String(r.programme_id);
      entryCounts.set(pid, (entryCounts.get(pid) || 0) + 1);
      const activeMems = Array.isArray(r.registration_members)
        ? r.registration_members.filter((m: { is_active?: boolean }) => m.is_active !== false).length
        : 1;
      participantCounts.set(pid, (participantCounts.get(pid) || 0) + activeMems);
    }

    const programmes = await Promise.all(
      // deno-lint-ignore no-explicit-any
      (rows || []).map(async (p: any) => {
        let thumbnailSignedUrl: string | null = null;
        if (p.thumbnail_storage_path) {
          const { data: signed } = await adminClient.storage
            .from('programme-media')
            .createSignedUrl(p.thumbnail_storage_path, 3600);
          thumbnailSignedUrl = signed?.signedUrl || null;
        }
        const entries = entryCounts.get(p.id) || 0;
        const participants = participantCounts.get(p.id) || 0;
        const occupiedCapacity = p.capacity_count_mode === 'participants' ? participants : entries;
        return {
          ...p,
          activeEntries: entries,
          activeParticipants: participants,
          occupiedCapacity,
          thumbnailSignedUrl,
        };
      })
    );

    return jsonResponse(req, 200, { status: 'OK', programmes });
  }

  if (action === 'save-programme') {
    const programmeId = typeof body.programmeId === 'string' ? body.programmeId.trim() : '';
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const description = typeof body.description === 'string' ? body.description.trim().slice(0, 2000) : '';
    const categoryKey = typeof body.categoryKey === 'string' ? body.categoryKey.trim() : '';
    const participationType = body.participationType === 'group' ? 'group' : 'individual';
    const minGroupSize = participationType === 'group' ? Math.max(2, Math.floor(Number(body.minGroupSize) || 2)) : 1;
    const maxGroupSize =
      participationType === 'group' ? Math.max(minGroupSize, Math.floor(Number(body.maxGroupSize) || minGroupSize)) : 1;
    const rawLimit = body.participantLimit === '' || body.participantLimit === null || body.participantLimit === undefined
      ? null
      : Math.floor(Number(body.participantLimit));
    const capacityCountMode = body.capacityCountMode === 'participants' ? 'participants' : 'entries';
    const sameDepartmentGroupOnly = Boolean(body.sameDepartmentGroupOnly);
    const requireAdminApproval = body.requireAdminApproval !== false;
    const requireMemberConfirmation = Boolean(body.requireMemberConfirmation);
    const eligibilityNotes = typeof body.eligibilityNotes === 'string' ? body.eligibilityNotes.trim().slice(0, 500) : '';
    const rulesText = typeof body.rulesText === 'string' ? body.rulesText.trim().slice(0, 4000) : '';
    const defaultVenue = typeof body.defaultVenue === 'string' && body.defaultVenue.trim()
      ? body.defaultVenue.trim().slice(0, 140)
      : null;

    if (!name || name.length > 160) {
      return jsonResponse(req, 400, { code: 'VALIDATION_ERROR', message: 'Programme name (1–160 characters) is required.' });
    }
    if (rawLimit !== null && (!Number.isFinite(rawLimit) || rawLimit < 1 || rawLimit > 5000)) {
      return jsonResponse(req, 400, { code: 'VALIDATION_ERROR', message: 'Participant capacity must be at least 1 or left blank for unlimited.' });
    }
    if (participationType === 'group' && (minGroupSize < 2 || maxGroupSize < minGroupSize || maxGroupSize > 50)) {
      return jsonResponse(req, 400, { code: 'VALIDATION_ERROR', message: 'Group size bounds must be between 2 and 50 with Max >= Min.' });
    }

    const regOpensIso = parseTimestampInput(body.registrationOpensAt);
    const regDeadlineIso = parseTimestampInput(body.registrationDeadline);
    if (body.registrationOpensAt && !regOpensIso) {
      return jsonResponse(req, 400, { code: 'VALIDATION_ERROR', message: 'Invalid registration opening date/time.' });
    }
    if (body.registrationDeadline && !regDeadlineIso) {
      return jsonResponse(req, 400, { code: 'VALIDATION_ERROR', message: 'Invalid registration deadline date/time.' });
    }
    if (regOpensIso && regDeadlineIso && new Date(regDeadlineIso) <= new Date(regOpensIso)) {
      return jsonResponse(req, 400, {
        code: 'VALIDATION_ERROR',
        message: 'Registration deadline must be later than registration opening time.',
      });
    }

    // Resolve category by UUID or slug
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(categoryKey);
    const { data: catRow } = await adminClient
      .from('programme_categories')
      .select('id, slug, name')
      .eq(isUuid ? 'id' : 'slug', categoryKey)
      .maybeSingle();

    if (!catRow) {
      return jsonResponse(req, 400, {
        code: 'CATEGORY_NOT_FOUND',
        message: 'Selected programme category does not exist. Create or activate the category first.',
      });
    }

    const pubInput = String(body.publicationMode || body.publicationStatus || 'draft');
    const publicationStatus =
      pubInput === 'featured' || pubInput === 'published'
        ? 'published'
        : pubInput === 'archived'
          ? 'archived'
          : 'draft';
    const isFeatured = pubInput === 'featured' ? true : Boolean(body.isFeatured && publicationStatus === 'published');

    let registrationStatus = ['closed', 'open', 'paused', 'closed_deadline'].includes(String(body.registrationStatus))
      ? String(body.registrationStatus)
      : 'closed';
    if (publicationStatus !== 'published' && registrationStatus === 'open') {
      registrationStatus = 'closed';
    }

    const payload = {
      name,
      description,
      category_id: catRow.id,
      participation_type: participationType,
      min_group_size: minGroupSize,
      max_group_size: maxGroupSize,
      eligibility_notes: eligibilityNotes,
      rules_text: rulesText,
      participant_limit: rawLimit,
      capacity_count_mode: capacityCountMode,
      same_department_group_only: sameDepartmentGroupOnly,
      require_admin_approval: requireAdminApproval,
      require_member_confirmation: requireMemberConfirmation,
      registration_opens_at: regOpensIso,
      registration_deadline: regDeadlineIso,
      registration_status: registrationStatus,
      publication_status: publicationStatus,
      is_featured: isFeatured,
      default_venue: defaultVenue,
    };

    // deno-lint-ignore no-explicit-any
    let savedProgramme: any = null;
    if (programmeId) {
      const { data, error } = await adminClient
        .from('programmes')
        .update(payload)
        .eq('id', programmeId)
        .select('*')
        .maybeSingle();
      if (error || !data) {
        return jsonResponse(req, 400, { code: 'UPDATE_FAILED', message: error?.message || 'Unable to update programme.' });
      }
      savedProgramme = data;
      await writeAuditLog(adminClient, admin, 'programme_updated', 'programmes', data.slug, 'success', null, {
        name,
        publicationStatus,
        registrationStatus,
      });
    } else {
      const baseSlug = slugifyLabel(name) || `programme-${Date.now()}`;
      let finalSlug = baseSlug;
      const { data: clash } = await adminClient.from('programmes').select('id').eq('slug', baseSlug).maybeSingle();
      if (clash) {
        finalSlug = `${baseSlug.slice(0, 46)}-${Math.floor(100 + Math.random() * 900)}`;
      }
      const { data, error } = await adminClient
        .from('programmes')
        .insert({ ...payload, slug: finalSlug, created_by: admin.adminId })
        .select('*')
        .single();
      if (error || !data) {
        return jsonResponse(req, 400, { code: 'CREATE_FAILED', message: error?.message || 'Unable to create programme.' });
      }
      savedProgramme = data;
      await writeAuditLog(adminClient, admin, 'programme_created', 'programmes', data.slug, 'success', null, {
        name,
        category: catRow.slug,
        participationType,
        publicationStatus,
      });
    }

    // Optional initial schedule slot synchronization via `programme_schedules` (no duplicate columns!)
    const progDateTimeIso = parseTimestampInput(body.programmeDateTime);
    if (progDateTimeIso && savedProgramme?.id) {
      const durationMins = Math.max(15, Math.min(720, Math.floor(Number(body.durationMinutes) || 90)));
      const endsIso = new Date(new Date(progDateTimeIso).getTime() + durationMins * 60_000).toISOString();
      const slotVenue = defaultVenue || 'GPC Ezhukone Stage';

      const { data: existingSlot } = await adminClient
        .from('programme_schedules')
        .select('id')
        .eq('programme_id', savedProgramme.id)
        .order('starts_at', { ascending: true })
        .limit(1)
        .maybeSingle();

      if (existingSlot?.id) {
        await adminClient
          .from('programme_schedules')
          .update({ starts_at: progDateTimeIso, ends_at: endsIso, venue: slotVenue, updated_by: admin.adminId })
          .eq('id', existingSlot.id);
      } else {
        await adminClient.from('programme_schedules').insert({
          programme_id: savedProgramme.id,
          starts_at: progDateTimeIso,
          ends_at: endsIso,
          venue: slotVenue,
          schedule_status: 'scheduled',
          is_published: publicationStatus === 'published',
          updated_by: admin.adminId,
        });
      }
    }

    return jsonResponse(req, 200, { status: 'OK', programme: savedProgramme });
  }

  if (action === 'set-programme-state') {
    const programmeIds = Array.isArray(body.programmeIds)
      ? body.programmeIds.map((v) => String(v || '').trim()).filter(Boolean)
      : typeof body.programmeId === 'string' && body.programmeId.trim()
        ? [body.programmeId.trim()]
        : [];
    const operation = typeof body.operation === 'string' ? body.operation.trim() : '';

    if (programmeIds.length === 0 || programmeIds.length > 100) {
      return jsonResponse(req, 400, { code: 'VALIDATION_ERROR', message: 'Select at least one programme.' });
    }

    let patch: Record<string, unknown> | null = null;
    if (operation === 'publish') patch = { publication_status: 'published' };
    else if (operation === 'unpublish') patch = { publication_status: 'draft', registration_status: 'closed', is_featured: false };
    else if (operation === 'archive') patch = { publication_status: 'archived', registration_status: 'closed', is_featured: false };
    else if (operation === 'open-registration') patch = { registration_status: 'open' };
    else if (operation === 'close-registration') patch = { registration_status: 'closed' };
    else if (operation === 'feature') patch = { is_featured: true };
    else if (operation === 'unfeature') patch = { is_featured: false };

    if (!patch) {
      return jsonResponse(req, 400, { code: 'VALIDATION_ERROR', message: 'Unsupported programme state operation.' });
    }

    if (operation === 'open-registration') {
      const { count: unpubCount } = await adminClient
        .from('programmes')
        .select('id', { count: 'exact', head: true })
        .in('id', programmeIds)
        .neq('publication_status', 'published');
      if (Number(unpubCount || 0) > 0) {
        return jsonResponse(req, 409, {
          code: 'PUBLISH_REQUIRED_BEFORE_OPEN_REG',
          message: 'Publish draft or archived programmes before opening student registration.',
        });
      }
    }

    const { data: updated, error } = await adminClient
      .from('programmes')
      .update(patch)
      .in('id', programmeIds)
      .select('id, slug, name, publication_status, registration_status');

    if (error) {
      return jsonResponse(req, 400, { code: 'STATE_UPDATE_FAILED', message: 'Unable to update programme state.' });
    }

    // If a published programme was archived/cancelled when requested with notifyParticipants
    if (operation === 'archive' && body.notifyCancelled === true) {
      for (const p of updated || []) {
        await notifyProgrammeParticipants(
          adminClient,
          p.id,
          p.name,
          'schedule',
          `Programme Cancelled: ${p.name}`,
          `${p.name} has been cancelled or archived by faculty administration.`,
          'student/participation.html',
          `prog_archived:${p.id}:${Date.now()}`,
          true
        );
      }
    }

    await writeAuditLog(
      adminClient,
      admin,
      `programme_${operation.replace(/-/g, '_')}`,
      'programmes',
      programmeIds.length === 1 ? updated?.[0]?.slug || programmeIds[0] : null,
      'success',
      null,
      { operation, count: (updated || []).length }
    );

    return jsonResponse(req, 200, { status: 'OK', updatedCount: (updated || []).length, programmes: updated || [] });
  }

  if (action === 'upload-programme-thumbnail') {
    const programmeId = typeof body.programmeId === 'string' ? body.programmeId.trim() : '';
    const mimeType = typeof body.mimeType === 'string' ? body.mimeType.trim().toLowerCase() : '';
    const base64Data = typeof body.base64Data === 'string' ? body.base64Data : '';

    if (!programmeId) {
      return jsonResponse(req, 400, { code: 'VALIDATION_ERROR', message: 'programmeId is required.' });
    }
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(mimeType)) {
      return jsonResponse(req, 400, {
        code: 'INVALID_MIME_TYPE',
        message: 'Only JPEG, PNG, and WEBP programme thumbnails are permitted.',
      });
    }

    const bytes = decodeBase64Bytes(base64Data);
    if (!bytes || bytes.length === 0) {
      return jsonResponse(req, 400, { code: 'INVALID_IMAGE_DATA', message: 'Unable to decode uploaded image payload.' });
    }
    if (bytes.length > MAX_THUMBNAIL_BYTES) {
      return jsonResponse(req, 400, {
        code: 'FILE_TOO_LARGE',
        message: 'Thumbnail image exceeds the 2 MB maximum file size.',
      });
    }

    const ext = verifyImageMagicBytes(bytes, mimeType);
    if (!ext) {
      return jsonResponse(req, 400, {
        code: 'IMAGE_SIGNATURE_MISMATCH',
        message: 'Image binary header does not match its declared JPEG/PNG/WEBP format.',
      });
    }

    const { data: prog } = await adminClient
      .from('programmes')
      .select('id, slug, thumbnail_storage_path')
      .eq('id', programmeId)
      .maybeSingle();

    if (!prog) {
      return jsonResponse(req, 404, { code: 'NOT_FOUND', message: 'Programme not found.' });
    }

    const newPath = `programmes/${programmeId}/${Date.now()}-${crypto.randomUUID().slice(0, 8)}.${ext}`;
    const { error: upErr } = await adminClient.storage.from('programme-media').upload(newPath, bytes, {
      contentType: mimeType,
      upsert: false,
    });

    if (upErr) {
      return jsonResponse(req, 500, {
        code: 'STORAGE_UPLOAD_FAILED',
        message: 'Unable to upload thumbnail to Supabase Storage.',
      });
    }

    const oldPath = prog.thumbnail_storage_path as string | null;
    const { error: dbErr } = await adminClient
      .from('programmes')
      .update({ thumbnail_storage_path: newPath })
      .eq('id', programmeId);

    if (dbErr) {
      await adminClient.storage.from('programme-media').remove([newPath]);
      return jsonResponse(req, 500, { code: 'DB_LINK_FAILED', message: 'Failed to link uploaded thumbnail.' });
    }

    // Safely remove obsolete previous file after confirmed replacement
    if (oldPath && oldPath !== newPath) {
      await adminClient.storage.from('programme-media').remove([oldPath]);
    }

    const { data: signed } = await adminClient.storage.from('programme-media').createSignedUrl(newPath, 3600);

    await writeAuditLog(adminClient, admin, 'programme_thumbnail_uploaded', 'programmes', prog.slug, 'success', null, {
      mimeType,
      bytes: bytes.length,
      replacedPrevious: Boolean(oldPath),
    });

    return jsonResponse(req, 200, {
      status: 'OK',
      storagePath: newPath,
      thumbnailSignedUrl: signed?.signedUrl || null,
    });
  }

  if (action === 'remove-programme-thumbnail') {
    const programmeId = typeof body.programmeId === 'string' ? body.programmeId.trim() : '';
    const { data: prog } = await adminClient
      .from('programmes')
      .select('id, slug, thumbnail_storage_path')
      .eq('id', programmeId)
      .maybeSingle();

    if (!prog) {
      return jsonResponse(req, 404, { code: 'NOT_FOUND', message: 'Programme not found.' });
    }

    if (prog.thumbnail_storage_path) {
      await adminClient.from('programmes').update({ thumbnail_storage_path: null }).eq('id', programmeId);
      await adminClient.storage.from('programme-media').remove([prog.thumbnail_storage_path]);
      await writeAuditLog(adminClient, admin, 'programme_thumbnail_removed', 'programmes', prog.slug, 'success');
    }

    return jsonResponse(req, 200, { status: 'OK' });
  }

  if (action === 'delete-programme') {
    const programmeId = typeof body.programmeId === 'string' ? body.programmeId.trim() : '';
    const confirmDelete = body.confirmDelete === true;
    if (!programmeId || !confirmDelete) {
      return jsonResponse(req, 400, {
        code: 'CONFIRMATION_REQUIRED',
        message: 'Explicit deletion confirmation is required before permanently deleting a programme.',
      });
    }

    const [
      { data: prog },
      { count: regCount },
      { count: attCount },
      { count: resCount },
      { count: certCount },
    ] = await Promise.all([
      adminClient.from('programmes').select('id, slug, name, thumbnail_storage_path').eq('id', programmeId).maybeSingle(),
      adminClient.from('registrations').select('id', { count: 'exact', head: true }).eq('programme_id', programmeId),
      adminClient.from('attendance').select('id', { count: 'exact', head: true }).eq('programme_id', programmeId),
      adminClient.from('results').select('id', { count: 'exact', head: true }).eq('programme_id', programmeId),
      adminClient.from('certificates').select('id', { count: 'exact', head: true }).eq('programme_id', programmeId),
    ]);

    if (!prog) {
      return jsonResponse(req, 404, { code: 'NOT_FOUND', message: 'Programme not found.' });
    }

    const deps = {
      registrations: Number(regCount || 0),
      attendance: Number(attCount || 0),
      results: Number(resCount || 0),
      certificates: Number(certCount || 0),
    };

    if (deps.registrations > 0 || deps.attendance > 0 || deps.results > 0 || deps.certificates > 0) {
      await writeAuditLog(
        adminClient,
        admin,
        'programme_delete_blocked',
        'programmes',
        prog.slug,
        'rejected',
        'Historical or participation records exist',
        deps
      );
      return jsonResponse(req, 409, {
        code: 'PROGRAMME_HAS_DEPENDENCIES',
        dependencies: deps,
        message:
          `Permanent deletion is blocked because "${prog.name}" has existing records ` +
          `(${deps.registrations} registration(s), ${deps.attendance} attendance row(s), ${deps.results} result(s), ${deps.certificates} certificate(s)). ` +
          `Use Unpublish or Archive instead so participation history and scores remain intact.`,
      });
    }

    const oldThumb = prog.thumbnail_storage_path as string | null;
    const { error } = await adminClient.from('programmes').delete().eq('id', programmeId);
    if (error) {
      return jsonResponse(req, 409, {
        code: 'DELETE_RESTRICTED',
        message: 'Programme is referenced by dependent records and cannot be deleted.',
      });
    }

    if (oldThumb) {
      await adminClient.storage.from('programme-media').remove([oldThumb]);
    }

    await writeAuditLog(adminClient, admin, 'programme_deleted', 'programmes', prog.slug, 'success', null, {
      name: prog.name,
    });

    return jsonResponse(req, 200, { status: 'OK', deletedSlug: prog.slug });
  }

  // ===========================================================================
  // 4. REGISTRATION APPROVAL & MANAGEMENT (Section 15)
  // ===========================================================================
  if (action === 'list-registrations') {
    const page = Math.max(1, Math.floor(Number(body.page) || 1));
    const pageSize = Math.min(100, Math.max(10, Math.floor(Number(body.pageSize) || 50)));
    const statusFilter = typeof body.status === 'string' ? body.status.trim() : 'all';
    const programmeFilter = typeof body.programmeId === 'string' ? body.programmeId.trim() : 'all';
    const deptFilter = typeof body.department === 'string' ? body.department.trim().toUpperCase() : 'all';
    const modeFilter = typeof body.registrationType === 'string' ? body.registrationType.trim() : 'all';
    const search = typeof body.search === 'string' ? body.search.trim().toLowerCase() : '';

    let query = adminClient
      .from('registrations')
      .select(
        `id, programme_id, owner_student_id, department_code, registration_type, team_name,
         registration_status, submitted_at, reviewed_at, approved_at, cancelled_at, review_notes,
         programmes(id, slug, name, participation_type, participant_limit, capacity_count_mode, require_member_confirmation),
         owner:student_profiles!registrations_owner_student_id_fkey(id, prn, full_name, department_code, semester),
         registration_members(id, student_id, department_code, member_role, member_name_snapshot, is_active, member_consent_status, student_profiles(prn, semester))`
      )
      .order('submitted_at', { ascending: false });

    if (programmeFilter && programmeFilter !== 'all') query = query.eq('programme_id', programmeFilter);
    if (VALID_DEPARTMENTS.has(deptFilter)) query = query.eq('department_code', deptFilter);
    if (modeFilter === 'individual' || modeFilter === 'group') query = query.eq('registration_type', modeFilter);

    const { data: allRows, error } = await query.limit(1000);
    if (error) {
      return jsonResponse(req, 503, { code: 'DATABASE_UNAVAILABLE', message: 'Unable to query registrations.' });
    }

    // Compute tab counts across the programme/dept/mode/search-filtered dataset
    // deno-lint-ignore no-explicit-any
    const searchMatched = (allRows || []).filter((r: any) => {
      if (!search) return true;
      const ownerText = `${r.owner?.prn || ''} ${r.owner?.full_name || ''} ${r.team_name || ''} ${r.programmes?.name || ''}`.toLowerCase();
      if (ownerText.includes(search)) return true;
      return Array.isArray(r.registration_members) && r.registration_members.some(
        // deno-lint-ignore no-explicit-any
        (m: any) => `${m.member_name_snapshot || ''} ${m.student_profiles?.prn || ''}`.toLowerCase().includes(search)
      );
    });

    const counts = {
      all: searchMatched.length,
      pending: 0,
      approved: 0,
      rejected: 0,
      cancelled: 0,
    };
    for (const r of searchMatched) {
      if (r.registration_status === 'pending') counts.pending += 1;
      else if (['approved', 'registered', 'participated', 'completed'].includes(r.registration_status)) counts.approved += 1;
      else if (r.registration_status === 'rejected') counts.rejected += 1;
      else if (r.registration_status === 'cancelled') counts.cancelled += 1;
    }

    // deno-lint-ignore no-explicit-any
    const statusFiltered = searchMatched.filter((r: any) => {
      if (!statusFilter || statusFilter === 'all') return true;
      if (statusFilter === 'approved') {
        return ['approved', 'registered', 'participated', 'completed'].includes(r.registration_status);
      }
      return r.registration_status === statusFilter;
    });

    const slice = statusFiltered.slice((page - 1) * pageSize, page * pageSize);

    return jsonResponse(req, 200, {
      status: 'OK',
      registrations: slice,
      counts,
      page,
      pageSize,
      totalCount: statusFiltered.length,
    });
  }

  if (action === 'review-registration' || action === 'bulk-approve-registrations') {
    const decision =
      action === 'bulk-approve-registrations'
        ? 'approve'
        : typeof body.decision === 'string'
          ? body.decision.trim().toLowerCase()
          : '';
    const reviewNotes = typeof body.reviewNotes === 'string' ? body.reviewNotes.trim().slice(0, 400) : null;
    const overridePendingConsent = body.overridePendingConsent === true;
    const ids = Array.isArray(body.registrationIds)
      ? body.registrationIds.map((v) => String(v || '').trim()).filter(Boolean)
      : typeof body.registrationId === 'string' && body.registrationId.trim()
        ? [body.registrationId.trim()]
        : [];

    if (!['approve', 'reject', 'cancel'].includes(decision) || ids.length === 0 || ids.length > 200) {
      return jsonResponse(req, 400, {
        code: 'VALIDATION_ERROR',
        message: 'Provide a valid decision (approve, reject, or cancel) and registration selection.',
      });
    }

    const { data: targetRegs, error: regErr } = await adminClient
      .from('registrations')
      .select(
        `id, programme_id, owner_student_id, registration_type, team_name, registration_status,
         programmes(id, name, min_group_size, participant_limit, capacity_count_mode, require_member_confirmation),
         registration_members(id, student_id, is_active, member_consent_status)`
      )
      .in('id', ids);

    if (regErr || !targetRegs || targetRegs.length === 0) {
      return jsonResponse(req, 404, { code: 'NOT_FOUND', message: 'Selected registration records not found.' });
    }

    const nowIso = new Date().toISOString();
    let updatedCount = 0;
    const skippedReasons: string[] = [];

    for (const reg of targetRegs) {
      const prog = reg.programmes;
      if (!prog) continue;

      if (decision === 'approve') {
        if (['approved', 'registered', 'participated', 'completed'].includes(reg.registration_status)) {
          continue;
        }
        const activeMembers = (reg.registration_members || []).filter((m: { is_active?: boolean }) => m.is_active);
        if (reg.registration_type === 'group' && activeMembers.length < Number(prog.min_group_size || 2)) {
          skippedReasons.push(`${prog.name}: active team size is below minimum (${prog.min_group_size}).`);
          continue;
        }
        if (
          reg.registration_type === 'group' &&
          prog.require_member_confirmation &&
          !overridePendingConsent &&
          activeMembers.some((m: { member_consent_status?: string }) => m.member_consent_status !== 'confirmed')
        ) {
          skippedReasons.push(`${prog.name}: one or more group teammates have not confirmed participation yet.`);
          continue;
        }

        // Re-verify capacity if re-approving a previously rejected/cancelled entry
        if (['rejected', 'cancelled'].includes(reg.registration_status) && prog.participant_limit) {
          const { data: occ } = await adminClient.rpc('get_programme_occupied_capacity', {
            p_programme_id: prog.id,
            p_capacity_mode: prog.capacity_count_mode,
          });
          const needed = prog.capacity_count_mode === 'participants' ? Math.max(1, (reg.registration_members || []).length) : 1;
          if (Number(occ || 0) + needed > Number(prog.participant_limit)) {
            skippedReasons.push(`${prog.name}: capacity limit (${prog.participant_limit}) already reached.`);
            continue;
          }
          await adminClient
            .from('registration_members')
            .update({ is_active: true })
            .eq('registration_id', reg.id)
            .neq('member_consent_status', 'declined');
        }

        const { error: upErr } = await adminClient
          .from('registrations')
          .update({
            registration_status: 'approved',
            reviewed_at: nowIso,
            approved_at: nowIso,
            reviewed_by: admin.adminId,
            review_notes: reviewNotes,
          })
          .eq('id', reg.id);

        if (!upErr) {
          updatedCount += 1;
          const memberIds = Array.from(
            new Set(
              (reg.registration_members || [])
                .map((m: { student_id?: string | null }) => m.student_id)
                .filter(Boolean)
            )
          ) as string[];
          if (memberIds.length > 0) {
            await adminClient.from('notifications').upsert(
              memberIds.map((sid) => ({
                recipient_student_id: sid,
                notification_type: 'registration',
                title: `Registration Approved: ${prog.name}`,
                message: `Your ${reg.registration_type} registration for ${prog.name} has been approved by faculty.${reviewNotes ? ` Note: ${reviewNotes}` : ''}`,
                related_programme_id: prog.id,
                action_path: 'student/participation.html',
                idempotency_key: `reg_approved:${reg.id}:${sid}:${nowIso}`,
              })),
              { onConflict: 'idempotency_key', ignoreDuplicates: true }
            );
          }
        }
      } else {
        // Reject or Cancel: guard against invalidating recorded attendance unless reason provided
        const { count: attCount } = await adminClient
          .from('attendance')
          .select('id', { count: 'exact', head: true })
          .eq('registration_id', reg.id);

        if (Number(attCount || 0) > 0 && (!reviewNotes || reviewNotes.length < 10)) {
          skippedReasons.push(
            `${prog.name}: attendance is already recorded; provide a 10+ character review reason before cancelling/rejecting.`
          );
          continue;
        }

        const newStatus = decision === 'reject' ? 'rejected' : 'cancelled';
        const { error: upErr } = await adminClient
          .from('registrations')
          .update({
            registration_status: newStatus,
            reviewed_at: nowIso,
            cancelled_at: newStatus === 'cancelled' ? nowIso : null,
            reviewed_by: admin.adminId,
            review_notes: reviewNotes,
          })
          .eq('id', reg.id);

        if (!upErr) {
          updatedCount += 1;
          // Release active membership slots so capacity is restored cleanly
          await adminClient.from('registration_members').update({ is_active: false }).eq('registration_id', reg.id);

          const memberIds = Array.from(
            new Set(
              (reg.registration_members || [])
                .map((m: { student_id?: string | null }) => m.student_id)
                .filter(Boolean)
            )
          ) as string[];
          if (memberIds.length > 0) {
            const titleLabel = newStatus === 'rejected' ? 'Registration Not Approved' : 'Registration Cancelled';
            await adminClient.from('notifications').upsert(
              memberIds.map((sid) => ({
                recipient_student_id: sid,
                notification_type: 'registration',
                title: `${titleLabel}: ${prog.name}`,
                message: `Your registration for ${prog.name} was marked ${newStatus} by faculty.${reviewNotes ? ` Reason: ${reviewNotes}` : ''}`,
                related_programme_id: prog.id,
                action_path: 'student/participation.html',
                idempotency_key: `reg_${newStatus}:${reg.id}:${sid}:${nowIso}`,
              })),
              { onConflict: 'idempotency_key', ignoreDuplicates: true }
            );
          }
        }
      }
    }

    await writeAuditLog(
      adminClient,
      admin,
      ids.length > 1 ? `registrations_bulk_${decision}d` : `registration_${decision}d`,
      'registrations',
      ids.length === 1 ? ids[0] : null,
      updatedCount > 0 ? 'success' : 'rejected',
      reviewNotes,
      { requestedCount: ids.length, updatedCount, skippedCount: skippedReasons.length }
    );

    return jsonResponse(req, 200, {
      status: 'OK',
      updatedCount,
      skippedReasons,
    });
  }

  // ===========================================================================
  // 5. SCHEDULE MANAGEMENT & VENUE CONFLICT DETECTION (Sections 18, 19, 24)
  // ===========================================================================
  if (action === 'list-schedules') {
    const [{ data: schedules, error }, { data: settings }] = await Promise.all([
      adminClient
        .from('programme_schedules')
        .select(
          `id, programme_id, starts_at, ends_at, venue, schedule_status, is_published,
           previous_starts_at, previous_venue, reschedule_reason, updated_at,
           programmes(id, slug, name, participation_type, publication_status, programme_categories(slug, name))`
        )
        .order('starts_at', { ascending: true }),
      adminClient.from('festival_settings').select('schedule_published, dates_label, venue_name').eq('id', 1).maybeSingle(),
    ]);

    if (error) {
      return jsonResponse(req, 503, { code: 'DATABASE_UNAVAILABLE', message: 'Unable to query festival schedule.' });
    }

    return jsonResponse(req, 200, {
      status: 'OK',
      schedules: schedules || [],
      schedulePublished: Boolean(settings?.schedule_published),
    });
  }

  if (action === 'save-schedule') {
    const scheduleId = typeof body.scheduleId === 'string' ? body.scheduleId.trim() : '';
    const programmeId = typeof body.programmeId === 'string' ? body.programmeId.trim() : '';
    const startsIso = parseTimestampInput(body.startsAt);
    const endsIso = parseTimestampInput(body.endsAt);
    const venue = typeof body.venue === 'string' ? body.venue.trim().slice(0, 140) : '';
    const rawStatus = typeof body.scheduleStatus === 'string' ? body.scheduleStatus.trim() : 'scheduled';
    const scheduleStatus = ['scheduled', 'ongoing', 'rescheduled', 'completed', 'cancelled'].includes(rawStatus)
      ? rawStatus
      : 'scheduled';
    const isPublished = body.isPublished !== false;
    const rescheduleReason = typeof body.rescheduleReason === 'string' ? body.rescheduleReason.trim().slice(0, 300) : null;
    const acknowledgeConflict = body.acknowledgeConflict === true;

    if (!programmeId || !startsIso || !endsIso || !venue) {
      return jsonResponse(req, 400, {
        code: 'VALIDATION_ERROR',
        message: 'Programme, official date, start time, end time, and venue are required.',
      });
    }
    if (new Date(endsIso) <= new Date(startsIso)) {
      return jsonResponse(req, 400, {
        code: 'INVALID_TIME_ORDER',
        message: 'End time must be later than start time.',
      });
    }

    const { data: prog } = await adminClient
      .from('programmes')
      .select('id, slug, name')
      .eq('id', programmeId)
      .maybeSingle();

    if (!prog) {
      return jsonResponse(req, 404, { code: 'PROGRAMME_NOT_FOUND', message: 'Selected programme was not found.' });
    }

    if (scheduleStatus !== 'cancelled') {
      const { data: conflicts } = await adminClient.rpc('detect_venue_schedule_conflicts', {
        p_venue: venue,
        p_starts_at: startsIso,
        p_ends_at: endsIso,
        p_exclude_schedule_id: scheduleId || null,
      });

      if (Array.isArray(conflicts) && conflicts.length > 0 && !acknowledgeConflict) {
        return jsonResponse(req, 409, {
          code: 'VENUE_CONFLICT_WARNING',
          conflicts,
          message:
            `Venue conflict detected at "${venue}" with ${conflicts.length} overlapping slot(s) ` +
            `(${conflicts.map((c: { programme_name?: string }) => c.programme_name).join(', ')}). ` +
            `Review timings or confirm explicit faculty override to save.`,
        });
      }
    }

    if (scheduleId) {
      const { data: prev } = await adminClient
        .from('programme_schedules')
        .select('id, starts_at, ends_at, venue, schedule_status, is_published')
        .eq('id', scheduleId)
        .maybeSingle();

      if (!prev) {
        return jsonResponse(req, 404, { code: 'NOT_FOUND', message: 'Schedule slot not found.' });
      }

      const timingOrVenueChanged =
        new Date(prev.starts_at).getTime() !== new Date(startsIso).getTime() ||
        prev.venue.trim().toLowerCase() !== venue.toLowerCase();

      const finalStatus =
        scheduleStatus === 'cancelled'
          ? 'cancelled'
          : timingOrVenueChanged && scheduleStatus === 'scheduled'
            ? 'rescheduled'
            : scheduleStatus;

      const { data: updated, error } = await adminClient
        .from('programme_schedules')
        .update({
          programme_id: programmeId,
          starts_at: startsIso,
          ends_at: endsIso,
          venue,
          schedule_status: finalStatus,
          is_published: isPublished,
          previous_starts_at: timingOrVenueChanged ? prev.starts_at : undefined,
          previous_venue: timingOrVenueChanged ? prev.venue : undefined,
          reschedule_reason: rescheduleReason || undefined,
          updated_by: admin.adminId,
        })
        .eq('id', scheduleId)
        .select('*')
        .single();

      if (error || !updated) {
        return jsonResponse(req, 400, { code: 'UPDATE_FAILED', message: 'Unable to update schedule slot.' });
      }

      if (isPublished && (timingOrVenueChanged || finalStatus === 'rescheduled' || finalStatus === 'cancelled')) {
        const title =
          finalStatus === 'cancelled'
            ? `Schedule Cancelled: ${prog.name}`
            : `Schedule Updated: ${prog.name}`;
        const msg =
          finalStatus === 'cancelled'
            ? `The scheduled slot for ${prog.name} has been cancelled.${rescheduleReason ? ` Reason: ${rescheduleReason}` : ''}`
            : `${prog.name} is now scheduled for ${formatIstLabel(startsIso)} at ${venue}.${rescheduleReason ? ` Note: ${rescheduleReason}` : ''}`;

        await notifyProgrammeParticipants(
          adminClient,
          programmeId,
          prog.name,
          'schedule',
          title,
          msg,
          'student/schedule.html',
          `sched_${finalStatus}:${scheduleId}:${updated.updated_at}`,
          true
        );
      }

      await writeAuditLog(
        adminClient,
        admin,
        finalStatus === 'cancelled'
          ? 'schedule_cancelled'
          : finalStatus === 'rescheduled'
            ? 'schedule_rescheduled'
            : 'schedule_updated',
        'programme_schedules',
        scheduleId,
        'success',
        rescheduleReason,
        { programme: prog.slug, venue, startsAt: startsIso, conflictAcknowledged: acknowledgeConflict }
      );

      return jsonResponse(req, 200, { status: 'OK', schedule: updated });
    }

    const { data: created, error } = await adminClient
      .from('programme_schedules')
      .insert({
        programme_id: programmeId,
        starts_at: startsIso,
        ends_at: endsIso,
        venue,
        schedule_status: scheduleStatus,
        is_published: isPublished,
        reschedule_reason: rescheduleReason,
        updated_by: admin.adminId,
      })
      .select('*')
      .single();

    if (error || !created) {
      return jsonResponse(req, 400, { code: 'CREATE_FAILED', message: 'Unable to create schedule slot.' });
    }

    await writeAuditLog(adminClient, admin, 'schedule_created', 'programme_schedules', created.id, 'success', null, {
      programme: prog.slug,
      venue,
      startsAt: startsIso,
      isPublished,
      conflictAcknowledged: acknowledgeConflict,
    });

    return jsonResponse(req, 200, { status: 'OK', schedule: created });
  }

  if (action === 'set-schedule-publication') {
    const isPublished = body.isPublished !== false;
    const scheduleIds = Array.isArray(body.scheduleIds)
      ? body.scheduleIds.map((v) => String(v || '').trim()).filter(Boolean)
      : [];

    if (scheduleIds.length > 0) {
      const { error } = await adminClient
        .from('programme_schedules')
        .update({ is_published: isPublished, updated_by: admin.adminId })
        .in('id', scheduleIds);
      if (error) {
        return jsonResponse(req, 400, { code: 'UPDATE_FAILED', message: 'Unable to update schedule publication.' });
      }
    } else {
      await adminClient
        .from('programme_schedules')
        .update({ is_published: isPublished, updated_by: admin.adminId })
        .neq('schedule_status', 'cancelled');
    }

    await adminClient
      .from('festival_settings')
      .update({ schedule_published: isPublished, updated_by: admin.adminId })
      .eq('id', 1);

    await writeAuditLog(
      adminClient,
      admin,
      isPublished ? 'schedule_published' : 'schedule_unpublished',
      'programme_schedules',
      scheduleIds.length === 1 ? scheduleIds[0] : null,
      'success',
      null,
      { isPublished, targetedCount: scheduleIds.length || 'all' }
    );

    return jsonResponse(req, 200, { status: 'OK', isPublished });
  }

  if (action === 'delete-schedule') {
    const scheduleId = typeof body.scheduleId === 'string' ? body.scheduleId.trim() : '';
    if (!scheduleId || body.confirmDelete !== true) {
      return jsonResponse(req, 400, {
        code: 'CONFIRMATION_REQUIRED',
        message: 'Confirm schedule deletion before removing a timetable slot.',
      });
    }

    const { data: slot } = await adminClient
      .from('programme_schedules')
      .select('id, programme_id, venue, starts_at, schedule_status')
      .eq('id', scheduleId)
      .maybeSingle();

    if (!slot) {
      return jsonResponse(req, 404, { code: 'NOT_FOUND', message: 'Schedule slot not found.' });
    }

    if (slot.schedule_status === 'completed') {
      const { count: resCount } = await adminClient
        .from('results')
        .select('id', { count: 'exact', head: true })
        .eq('programme_id', slot.programme_id);
      if (Number(resCount || 0) > 0) {
        return jsonResponse(req, 409, {
          code: 'COMPLETED_SCHEDULE_LOCKED',
          message: 'Completed schedule slots for competitions with recorded results cannot be deleted.',
        });
      }
    }

    const { error } = await adminClient.from('programme_schedules').delete().eq('id', scheduleId);
    if (error) {
      return jsonResponse(req, 400, { code: 'DELETE_FAILED', message: 'Unable to delete schedule slot.' });
    }

    await writeAuditLog(adminClient, admin, 'schedule_deleted', 'programme_schedules', scheduleId, 'success', null, {
      venue: slot.venue,
    });

    return jsonResponse(req, 200, { status: 'OK' });
  }

  // ===========================================================================
  // 6. ATTENDANCE MANAGEMENT & VALIDATION (Sections 21, 22)
  // ===========================================================================
  if (action === 'list-programme-attendance') {
    const programmeId = typeof body.programmeId === 'string' ? body.programmeId.trim() : '';
    if (!programmeId) {
      return jsonResponse(req, 400, { code: 'VALIDATION_ERROR', message: 'Select a programme to load participants.' });
    }

    const [
      { data: prog },
      { data: members, error: memErr },
      { data: attRows },
      { count: certCount },
      { count: pubResCount },
    ] = await Promise.all([
      adminClient.from('programmes').select('id, slug, name, participation_type').eq('id', programmeId).maybeSingle(),
      adminClient
        .from('registration_members')
        .select(
          `id, registration_id, programme_id, student_id, department_code, member_role, member_name_snapshot, is_active,
           registrations!inner(id, registration_type, team_name, registration_status),
           student_profiles(id, prn, full_name, department_code, semester)`
        )
        .eq('programme_id', programmeId)
        .eq('is_active', true)
        .in('registrations.registration_status', ['approved', 'registered', 'participated', 'completed']),
      adminClient
        .from('attendance')
        .select('id, registration_id, student_id, attendance_status, notes, recorded_at')
        .eq('programme_id', programmeId),
      adminClient.from('certificates').select('id', { count: 'exact', head: true }).eq('programme_id', programmeId),
      adminClient
        .from('results')
        .select('id', { count: 'exact', head: true })
        .eq('programme_id', programmeId)
        .eq('result_status', 'published'),
    ]);

    if (!prog) {
      return jsonResponse(req, 404, { code: 'NOT_FOUND', message: 'Programme not found.' });
    }
    if (memErr) {
      return jsonResponse(req, 503, { code: 'DATABASE_UNAVAILABLE', message: 'Unable to query registered participants.' });
    }

    const attMap = new Map<string, { attendance_status: string; notes: string | null; recorded_at: string }>();
    for (const a of attRows || []) {
      attMap.set(`${a.registration_id}:${a.student_id}`, a);
    }

    // Registration alone NEVER marks a student present (`unmarked` until explicitly saved)
    // deno-lint-ignore no-explicit-any
    const participants = (members || [])
      // deno-lint-ignore no-explicit-any
      .filter((m: any) => Boolean(m.student_id))
      // deno-lint-ignore no-explicit-any
      .map((m: any) => {
        const key = `${m.registration_id}:${m.student_id}`;
        const existing = attMap.get(key);
        return {
          registrationId: m.registration_id,
          studentId: m.student_id,
          prn: m.student_profiles?.prn || '—',
          fullName: m.student_profiles?.full_name || m.member_name_snapshot,
          departmentCode: m.department_code,
          semester: m.student_profiles?.semester || '—',
          registrationType: m.registrations?.registration_type || prog.participation_type,
          teamName: m.registrations?.team_name || null,
          memberRole: m.member_role,
          attendanceStatus: existing ? existing.attendance_status : 'unmarked',
          notes: existing?.notes || '',
          recordedAt: existing?.recorded_at || null,
        };
      })
      .sort((a, b) => a.departmentCode.localeCompare(b.departmentCode) || a.prn.localeCompare(b.prn));

    const summary = {
      registeredParticipants: participants.length,
      markedPresent: participants.filter((p) => p.attendanceStatus === 'present').length,
      markedAbsent: participants.filter((p) => p.attendanceStatus === 'absent').length,
      markedExcused: participants.filter((p) => p.attendanceStatus === 'excused').length,
      requiresCorrectionReason: Number(certCount || 0) > 0 || Number(pubResCount || 0) > 0,
    };

    return jsonResponse(req, 200, {
      status: 'OK',
      programme: prog,
      participants,
      summary,
    });
  }

  if (action === 'save-attendance') {
    const programmeId = typeof body.programmeId === 'string' ? body.programmeId.trim() : '';
    const entries = Array.isArray(body.entries) ? body.entries : [];
    const correctionReason = typeof body.correctionReason === 'string' ? body.correctionReason.trim().slice(0, 400) : null;

    if (!programmeId || entries.length === 0 || entries.length > 700) {
      return jsonResponse(req, 400, {
        code: 'VALIDATION_ERROR',
        message: 'Select a programme and mark attendance for at least one registered participant.',
      });
    }

    const [
      { data: prog },
      { data: eligibleRows },
      { data: existingRows },
      { count: finalizedLockCount },
    ] = await Promise.all([
      adminClient.from('programmes').select('id, slug, name').eq('id', programmeId).maybeSingle(),
      adminClient
        .from('registration_members')
        .select('registration_id, student_id, registrations!inner(registration_status)')
        .eq('programme_id', programmeId)
        .eq('is_active', true)
        .in('registrations.registration_status', ['approved', 'registered', 'participated', 'completed']),
      adminClient.from('attendance').select('registration_id, student_id, attendance_status').eq('programme_id', programmeId),
      adminClient.from('certificates').select('id', { count: 'exact', head: true }).eq('programme_id', programmeId),
    ]);

    if (!prog) {
      return jsonResponse(req, 404, { code: 'NOT_FOUND', message: 'Programme not found.' });
    }

    const eligibleSet = new Set<string>();
    for (const r of eligibleRows || []) {
      if (r.student_id) eligibleSet.add(`${r.registration_id}:${r.student_id}`);
    }

    const existingMap = new Map<string, string>();
    for (const ex of existingRows || []) {
      existingMap.set(`${ex.registration_id}:${ex.student_id}`, ex.attendance_status);
    }

    const nowIso = new Date().toISOString();
    const upsertRows = [];
    let correctionCount = 0;

    for (const item of entries) {
      const regId = typeof item?.registrationId === 'string' ? item.registrationId.trim() : '';
      const stuId = typeof item?.studentId === 'string' ? item.studentId.trim() : '';
      const status = typeof item?.status === 'string' ? item.status.trim().toLowerCase() : '';
      const notes = typeof item?.notes === 'string' ? item.notes.trim().slice(0, 240) : null;

      if (!['present', 'absent', 'excused'].includes(status)) continue;
      const key = `${regId}:${stuId}`;
      if (!eligibleSet.has(key)) {
        return jsonResponse(req, 400, {
          code: 'INELIGIBLE_ATTENDANCE_TARGET',
          message: 'Attendance may only be recorded for active approved/registered participants of this programme.',
        });
      }

      const prev = existingMap.get(key);
      if (prev && prev !== status) {
        correctionCount += 1;
      }

      upsertRows.push({
        programme_id: programmeId,
        registration_id: regId,
        student_id: stuId,
        attendance_status: status,
        recorded_by: admin.adminId,
        recorded_at: nowIso,
        notes,
      });
    }

    if (upsertRows.length === 0) {
      return jsonResponse(req, 400, {
        code: 'NO_MARKED_ENTRIES',
        message: 'Mark Present or Absent on at least one participant before saving.',
      });
    }

    if (correctionCount > 0 && Number(finalizedLockCount || 0) > 0 && (!correctionReason || correctionReason.length < 10)) {
      return jsonResponse(req, 409, {
        code: 'CORRECTION_REASON_REQUIRED',
        message: 'Modifying previously recorded attendance on finalized programmes requires an audit reason (minimum 10 characters).',
      });
    }

    const { error: upErr } = await adminClient.from('attendance').upsert(upsertRows, {
      onConflict: 'programme_id,registration_id,student_id',
    });

    if (upErr) {
      return jsonResponse(req, 500, { code: 'SAVE_FAILED', message: 'Unable to save attendance sheet.' });
    }

    await writeAuditLog(
      adminClient,
      admin,
      correctionCount > 0 ? 'attendance_corrected' : 'attendance_recorded',
      'attendance',
      prog.slug,
      'success',
      correctionReason,
      {
        programme: prog.name,
        savedEntries: upsertRows.length,
        correctedEntries: correctionCount,
      }
    );

    return jsonResponse(req, 200, {
      status: 'OK',
      savedCount: upsertRows.length,
      correctedCount: correctionCount,
    });
  }

  // ===========================================================================
  // 7. AUTHORIZED FORMULA-SAFE CSV EXPORTS (Section 28)
  // ===========================================================================
  if (action === 'export-programmes') {
    const { data, error } = await adminClient
      .from('programmes')
      .select(
        `slug, name, participation_type, min_group_size, max_group_size, participant_limit,
         capacity_count_mode, registration_opens_at, registration_deadline, registration_status,
         publication_status, is_featured, default_venue, programme_categories(name)`
      )
      .order('name', { ascending: true })
      .limit(1000);

    if (error) return jsonResponse(req, 503, { code: 'EXPORT_FAILED', message: 'Unable to export programmes.' });

    const headers = [
      'slug', 'programme_name', 'category', 'participation_type', 'min_group_size', 'max_group_size',
      'capacity_limit', 'capacity_mode', 'registration_opens_ist', 'registration_deadline_ist',
      'registration_status', 'publication_status', 'featured', 'default_venue',
    ];
    // deno-lint-ignore no-explicit-any
    const rows = (data || []).map((p: any) => [
      p.slug, p.name, p.programme_categories?.name || '', p.participation_type, p.min_group_size, p.max_group_size,
      p.participant_limit ?? 'Unlimited', p.capacity_count_mode, formatIstLabel(p.registration_opens_at),
      formatIstLabel(p.registration_deadline), p.registration_status, p.publication_status,
      p.is_featured ? 'Yes' : 'No', p.default_venue || '',
    ]);

    await writeAuditLog(adminClient, admin, 'export_programmes_csv', 'programmes', null, 'success', null, { rowCount: rows.length });
    return jsonResponse(req, 200, {
      status: 'OK',
      filename: `sarvam_programmes_${new Date().toISOString().slice(0, 10)}.csv`,
      csvContent: serializeSafeCsv(headers, rows),
      rowCount: rows.length,
    });
  }

  if (action === 'export-registrations' || action === 'export-approved-participants') {
    const approvedOnly = action === 'export-approved-participants';
    const programmeFilter = typeof body.programmeId === 'string' ? body.programmeId.trim() : 'all';

    let q = adminClient
      .from('registrations')
      .select(
        `id, department_code, registration_type, team_name, registration_status, submitted_at, approved_at,
         programmes(name),
         owner:student_profiles!registrations_owner_student_id_fkey(prn, full_name, semester),
         registration_members(member_role, member_name_snapshot, department_code, is_active, student_profiles(prn, semester))`
      )
      .order('submitted_at', { ascending: false })
      .limit(2000);

    if (programmeFilter && programmeFilter !== 'all') q = q.eq('programme_id', programmeFilter);
    if (approvedOnly) q = q.in('registration_status', ['approved', 'registered', 'participated', 'completed']);

    const { data, error } = await q;
    if (error) return jsonResponse(req, 503, { code: 'EXPORT_FAILED', message: 'Unable to export registrations.' });

    const headers = [
      'programme_name', 'registration_type', 'team_name', 'leader_prn', 'leader_name',
      'department', 'semester', 'active_member_count', 'registration_status', 'submitted_ist',
    ];
    // deno-lint-ignore no-explicit-any
    const rows = (data || []).map((r: any) => [
      r.programmes?.name || '',
      r.registration_type,
      r.team_name || '',
      String(r.owner?.prn || ''),
      r.owner?.full_name || '',
      r.department_code,
      r.owner?.semester || '',
      Array.isArray(r.registration_members)
        ? r.registration_members.filter((m: { is_active?: boolean }) => m.is_active).length
        : 1,
      r.registration_status,
      formatIstLabel(r.submitted_at),
    ]);

    await writeAuditLog(
      adminClient,
      admin,
      approvedOnly ? 'export_approved_participants_csv' : 'export_registrations_csv',
      'registrations',
      null,
      'success',
      null,
      { rowCount: rows.length, approvedOnly }
    );

    return jsonResponse(req, 200, {
      status: 'OK',
      filename: `sarvam_${approvedOnly ? 'approved_participants' : 'registrations'}_${new Date().toISOString().slice(0, 10)}.csv`,
      csvContent: serializeSafeCsv(headers, rows),
      rowCount: rows.length,
    });
  }

  if (action === 'export-group-members') {
    const programmeFilter = typeof body.programmeId === 'string' ? body.programmeId.trim() : 'all';
    let q = adminClient
      .from('registration_members')
      .select(
        `member_role, member_name_snapshot, department_code, is_active, member_consent_status,
         programmes(name),
         registrations!inner(registration_type, team_name, registration_status),
         student_profiles(prn, semester)`
      )
      .eq('registrations.registration_type', 'group')
      .limit(3000);

    if (programmeFilter && programmeFilter !== 'all') q = q.eq('programme_id', programmeFilter);

    const { data, error } = await q;
    if (error) return jsonResponse(req, 503, { code: 'EXPORT_FAILED', message: 'Unable to export group members.' });

    const headers = [
      'programme_name', 'team_name', 'registration_status', 'member_role',
      'student_prn', 'student_name', 'department', 'semester', 'consent_status', 'active_in_team',
    ];
    // deno-lint-ignore no-explicit-any
    const rows = (data || []).map((m: any) => [
      m.programmes?.name || '',
      m.registrations?.team_name || '',
      m.registrations?.registration_status || '',
      m.member_role,
      String(m.student_profiles?.prn || ''),
      m.member_name_snapshot,
      m.department_code,
      m.student_profiles?.semester || '',
      m.member_consent_status || 'confirmed',
      m.is_active ? 'Yes' : 'No',
    ]);

    await writeAuditLog(adminClient, admin, 'export_group_members_csv', 'registration_members', null, 'success', null, {
      rowCount: rows.length,
    });

    return jsonResponse(req, 200, {
      status: 'OK',
      filename: `sarvam_group_members_${new Date().toISOString().slice(0, 10)}.csv`,
      csvContent: serializeSafeCsv(headers, rows),
      rowCount: rows.length,
    });
  }

  if (action === 'export-schedule') {
    const { data, error } = await adminClient
      .from('programme_schedules')
      .select('starts_at, ends_at, venue, schedule_status, is_published, reschedule_reason, programmes(name, participation_type, programme_categories(name))')
      .order('starts_at', { ascending: true })
      .limit(1000);

    if (error) return jsonResponse(req, 503, { code: 'EXPORT_FAILED', message: 'Unable to export schedule.' });

    const headers = [
      'programme_name', 'category', 'participation_type', 'starts_ist', 'ends_ist',
      'venue', 'schedule_status', 'published', 'reschedule_notes',
    ];
    // deno-lint-ignore no-explicit-any
    const rows = (data || []).map((s: any) => [
      s.programmes?.name || '',
      s.programmes?.programme_categories?.name || '',
      s.programmes?.participation_type || '',
      formatIstLabel(s.starts_at),
      formatIstLabel(s.ends_at),
      s.venue,
      s.schedule_status,
      s.is_published ? 'Yes' : 'No',
      s.reschedule_reason || '',
    ]);

    await writeAuditLog(adminClient, admin, 'export_schedule_csv', 'programme_schedules', null, 'success', null, {
      rowCount: rows.length,
    });

    return jsonResponse(req, 200, {
      status: 'OK',
      filename: `sarvam_schedule_${new Date().toISOString().slice(0, 10)}.csv`,
      csvContent: serializeSafeCsv(headers, rows),
      rowCount: rows.length,
    });
  }

  if (action === 'export-attendance') {
    const programmeFilter = typeof body.programmeId === 'string' ? body.programmeId.trim() : 'all';
    let q = adminClient
      .from('attendance')
      .select(
        `attendance_status, notes, recorded_at,
         programmes(name),
         registrations(registration_type, team_name),
         student_profiles(prn, full_name, department_code, semester)`
      )
      .order('recorded_at', { ascending: false })
      .limit(3000);

    if (programmeFilter && programmeFilter !== 'all') q = q.eq('programme_id', programmeFilter);

    const { data, error } = await q;
    if (error) return jsonResponse(req, 503, { code: 'EXPORT_FAILED', message: 'Unable to export attendance.' });

    const headers = [
      'programme_name', 'student_prn', 'student_name', 'department', 'semester',
      'participation_type', 'team_name', 'attendance_status', 'recorded_ist', 'notes',
    ];
    // deno-lint-ignore no-explicit-any
    const rows = (data || []).map((a: any) => [
      a.programmes?.name || '',
      String(a.student_profiles?.prn || ''),
      a.student_profiles?.full_name || '',
      a.student_profiles?.department_code || '',
      a.student_profiles?.semester || '',
      a.registrations?.registration_type || '',
      a.registrations?.team_name || '',
      a.attendance_status,
      formatIstLabel(a.recorded_at),
      a.notes || '',
    ]);

    await writeAuditLog(adminClient, admin, 'export_attendance_csv', 'attendance', null, 'success', null, {
      rowCount: rows.length,
      programmeFilter,
    });

    return jsonResponse(req, 200, {
      status: 'OK',
      filename: `sarvam_attendance_${new Date().toISOString().slice(0, 10)}.csv`,
      csvContent: serializeSafeCsv(headers, rows),
      rowCount: rows.length,
    });
  }

  return jsonResponse(req, 400, {
    code: 'UNKNOWN_ACTION',
    message: `Unsupported festival administration action: ${action || '(empty)'}`,
  });
});
