/**
 * SARVAM 2027 — Faculty Results Management & Department Scoring Edge Function (Phase 12)
 * Government Polytechnic College, Ezhukone
 *
 * Endpoint: POST /functions/v1/admin-results
 *
 * Covers MFA-gated administrative operations for:
 *   - Configurable Scoring Rules (global & programme-specific overrides, rule versioning,
 *     audited retrospective recalculation — never silently rewrites published results)
 *   - Draft Result Creation, Eligibility & Attendance Inspection, Publication Preview,
 *     and Idempotent Transactional Result Publication (`admin_publish_programme_results`)
 *   - Controlled Published-Result Correction with Score-Reversal Impact Preview
 *   - Authorized Result Unpublication & Revocation (flags certificates for Phase 13 review)
 *   - Authorized Manual Score Adjustments (gated by `manual_adjustments_enabled` + audit log)
 *   - 6 Formula-Injection-Safe Result & Standings CSV Exports
 *
 * SECURITY & AUTHORIZATION BOUNDARY:
 * - Every request independently verifies BEFORE any action branch:
 *     1. Valid Supabase Auth JWT (`adminClient.auth.getUser(jwt)`)
 *     2. Active trusted `public.administrator_profiles` record
 *     3. Authentication Assurance Level 2 (`aal === 'aal2'` — verified TOTP MFA)
 * - Zero mass emails are dispatched in Phase 12 (`email_queue` records only).
 */

import { createClient } from 'npm:@supabase/supabase-js@2';
import { jsonResponse, resolveCorsHeaders } from '../_shared/cors.ts';
import { decodeJwtPayload } from '../_shared/crypto.ts';
import { serializeSafeCsv } from '../_shared/csv.ts';

const VALID_DEPARTMENTS = new Set(['CHE', 'EE', 'ME']);
const VALID_POSITIONS = new Set(['1st', '2nd', '3rd', 'grade_a', 'grade_b', 'grade_c', 'special']);
const POSITION_LABELS: Record<string, string> = {
  '1st': 'First Position',
  '2nd': 'Second Position',
  '3rd': 'Third Position',
  grade_a: 'A Grade',
  grade_b: 'B Grade',
  grade_c: 'C Grade',
  special: 'Special Award',
};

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

function computeTieAwareStandings(deptMap: Record<string, number>, hasPublished: boolean) {
  const rows = [
    { code: 'CHE', name: 'Computer Hardware Engineering', points: Math.max(0, deptMap.CHE || 0) },
    { code: 'EE', name: 'Electrical Engineering', points: Math.max(0, deptMap.EE || 0) },
    { code: 'ME', name: 'Mechanical Engineering', points: Math.max(0, deptMap.ME || 0) },
  ];
  const anyPositive = rows.some((r) => r.points > 0);
  if (!hasPublished || !anyPositive) {
    return rows.map((r) => ({ ...r, official_rank: null }));
  }
  const sorted = [...rows].sort((a, b) => (b.points !== a.points ? b.points - a.points : a.code.localeCompare(b.code)));
  let rank = 1;
  return sorted.map((r, i) => {
    if (i > 0 && r.points < sorted[i - 1].points) rank = i + 1;
    return { ...r, official_rank: rank };
  });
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
        message: 'TOTP multi-factor authentication (AAL2) is required before performing result or scoring operations.',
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
  // 1. RESULTS & SCORING OVERVIEW / DASHBOARD ANALYTICS (Section 28)
  // ===========================================================================
  if (action === 'results-overview') {
    const [
      { data: analytics, error: anaErr },
      { data: rules },
      { data: programmes },
      { data: adjustments },
      { data: settings },
    ] = await Promise.all([
      adminClient.rpc('admin_get_phase12_analytics'),
      adminClient
        .from('scoring_rules')
        .select('*, programmes(id, name)')
        .order('participation_type', { ascending: true })
        .order('position_code', { ascending: true }),
      adminClient
        .from('programmes')
        .select('id, slug, name, participation_type, publication_status, programme_categories(slug, name)')
        .order('name', { ascending: true }),
      adminClient
        .from('score_adjustments')
        .select('*, administrator_profiles(full_name), programmes(name)')
        .order('created_at', { ascending: false })
        .limit(25),
      adminClient
        .from('festival_settings')
        .select('result_publication_mode, manual_adjustments_enabled, mixed_group_scoring_mode')
        .eq('id', 1)
        .maybeSingle(),
    ]);

    if (anaErr) {
      return jsonResponse(req, 503, {
        code: 'DATABASE_UNAVAILABLE',
        message: 'Phase 12 results and scoring migration is not applied on the database yet.',
      });
    }

    return jsonResponse(req, 200, {
      status: 'OK',
      analytics,
      scoringRules: rules || [],
      programmes: programmes || [],
      scoreAdjustments: adjustments || [],
      settings: settings || {
        result_publication_mode: 'review',
        manual_adjustments_enabled: false,
        mixed_group_scoring_mode: 'leader_department',
      },
    });
  }

  // ===========================================================================
  // 2. CONFIGURABLE SCORING RULES (Section 7)
  // ===========================================================================
  if (action === 'list-scoring-rules') {
    const { data, error } = await adminClient
      .from('scoring_rules')
      .select('*, programmes(id, name)')
      .order('participation_type', { ascending: true })
      .order('position_code', { ascending: true });

    if (error) {
      return jsonResponse(req, 503, { code: 'DATABASE_UNAVAILABLE', message: 'Unable to load scoring rules.' });
    }
    return jsonResponse(req, 200, { status: 'OK', scoringRules: data || [] });
  }

  if (action === 'save-scoring-rule') {
    const ruleId = typeof body.ruleId === 'string' ? body.ruleId.trim() : '';
    const ruleName = typeof body.ruleName === 'string' ? body.ruleName.trim() : '';
    const participationType = body.participationType === 'group' ? 'group' : 'individual';
    const positionCode = typeof body.positionCode === 'string' ? body.positionCode.trim().toLowerCase() : '';
    const positionLabel =
      typeof body.positionLabel === 'string' && body.positionLabel.trim()
        ? body.positionLabel.trim().slice(0, 80)
        : POSITION_LABELS[positionCode] || 'Official Award';
    const pointsValue = Math.floor(Number(body.pointsValue));
    const programmeId =
      typeof body.programmeId === 'string' && body.programmeId.trim() && body.programmeId !== 'global'
        ? body.programmeId.trim()
        : null;
    const personalPointsMode = ['full', 'custom', 'none'].includes(String(body.personalPointsMode))
      ? String(body.personalPointsMode)
      : participationType === 'individual'
        ? 'full'
        : 'none';
    const personalPointsValue =
      personalPointsMode === 'custom' ? Math.max(0, Math.floor(Number(body.personalPointsValue) || 0)) : null;
    const requirePresentAttendance = Boolean(body.requirePresentAttendance);
    const isActive = body.isActive !== false;

    if (!ruleName || ruleName.length > 120) {
      return jsonResponse(req, 400, { code: 'VALIDATION_ERROR', message: 'Enter an official rule name (1–120 characters).' });
    }
    if (!VALID_POSITIONS.has(positionCode)) {
      return jsonResponse(req, 400, { code: 'VALIDATION_ERROR', message: 'Select a valid position / award category.' });
    }
    if (!Number.isFinite(pointsValue) || pointsValue < 0 || pointsValue > 500) {
      return jsonResponse(req, 400, {
        code: 'VALIDATION_ERROR',
        message: 'Points value must be an explicit faculty-approved integer between 0 and 500.',
      });
    }

    if (ruleId) {
      const { data: prev } = await adminClient
        .from('scoring_rules')
        .select('*')
        .eq('id', ruleId)
        .maybeSingle();

      if (!prev) {
        return jsonResponse(req, 404, { code: 'NOT_FOUND', message: 'Scoring rule not found.' });
      }

      const nextVersion = Number(prev.rule_version || 1) + 1;
      const { data: updated, error } = await adminClient
        .from('scoring_rules')
        .update({
          rule_name: ruleName,
          participation_type: participationType,
          position_code: positionCode,
          position_label: positionLabel,
          points_value: pointsValue,
          programme_id: programmeId,
          group_award_mode: 'per_entry',
          personal_points_mode: personalPointsMode,
          personal_points_value: personalPointsValue,
          require_present_attendance: requirePresentAttendance,
          is_active: isActive,
          rule_version: nextVersion,
        })
        .eq('id', ruleId)
        .select('*')
        .single();

      if (error || !updated) {
        return jsonResponse(req, 409, {
          code: 'RULE_CONFLICT',
          message: 'Another scoring rule already covers that participation type, position, and programme scope.',
        });
      }

      await writeAuditLog(adminClient, admin, 'scoring_rule_updated', 'scoring_rules', updated.rule_name, 'success', null, {
        ruleId: updated.id,
        previousPoints: prev.points_value,
        newPoints: pointsValue,
        ruleVersion: nextVersion,
        publishedResultsUnchanged: true,
      });

      return jsonResponse(req, 200, { status: 'OK', rule: updated });
    }

    const { data: created, error } = await adminClient
      .from('scoring_rules')
      .insert({
        rule_name: ruleName,
        participation_type: participationType,
        position_code: positionCode,
        position_label: positionLabel,
        points_value: pointsValue,
        programme_id: programmeId,
        group_award_mode: 'per_entry',
        personal_points_mode: personalPointsMode,
        personal_points_value: personalPointsValue,
        require_present_attendance: requirePresentAttendance,
        is_active: isActive,
        rule_version: 1,
        created_by: admin.adminId,
      })
      .select('*')
      .single();

    if (error || !created) {
      return jsonResponse(req, 409, {
        code: 'RULE_CONFLICT',
        message: 'A scoring rule with that name or (type + position + programme) scope already exists.',
      });
    }

    await writeAuditLog(adminClient, admin, 'scoring_rule_created', 'scoring_rules', created.rule_name, 'success', null, {
      ruleId: created.id,
      participationType,
      positionCode,
      pointsValue,
      programmeId,
    });

    return jsonResponse(req, 200, { status: 'OK', rule: created });
  }

  if (action === 'recalculate-rule-results') {
    const ruleId = typeof body.ruleId === 'string' ? body.ruleId.trim() : '';
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    const { data, error } = await adminClient.rpc('admin_recalculate_results_from_rule', {
      p_admin_id: admin.adminId,
      p_actor_auth_user_id: admin.authUserId,
      p_scoring_rule_id: ruleId,
      p_reason: reason,
    });
    if (error) {
      return jsonResponse(req, 400, { code: 'RECALCULATION_REJECTED', message: error.message });
    }
    return jsonResponse(req, 200, { status: 'OK', result: data });
  }

  if (action === 'set-scoring-policy') {
    const patch: Record<string, unknown> = { updated_by: admin.adminId };
    if (typeof body.manualAdjustmentsEnabled === 'boolean') {
      patch.manual_adjustments_enabled = body.manualAdjustmentsEnabled;
    }
    if (body.resultPublicationMode === 'review' || body.resultPublicationMode === 'paused') {
      patch.result_publication_mode = body.resultPublicationMode;
    }
    if (['leader_department', 'require_same_department', 'no_department_points'].includes(String(body.mixedGroupScoringMode))) {
      patch.mixed_group_scoring_mode = body.mixedGroupScoringMode;
    }

    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 300) : 'Updated scoring operational policy';
    const { data, error } = await adminClient
      .from('festival_settings')
      .update(patch)
      .eq('id', 1)
      .select('result_publication_mode, manual_adjustments_enabled, mixed_group_scoring_mode')
      .single();

    if (error) {
      return jsonResponse(req, 400, { code: 'POLICY_UPDATE_FAILED', message: 'Unable to update scoring policy.' });
    }

    await writeAuditLog(adminClient, admin, 'scoring_policy_updated', 'festival_settings', 'singleton_1', 'success', reason, patch);
    return jsonResponse(req, 200, { status: 'OK', settings: data });
  }

  // ===========================================================================
  // 3. PROGRAMME ELIGIBLE PARTICIPANTS & DRAFT RESULT WORKFLOW (Sections 8–12)
  // ===========================================================================
  if (action === 'load-programme-candidates') {
    const programmeId = typeof body.programmeId === 'string' ? body.programmeId.trim() : '';
    if (!programmeId) {
      return jsonResponse(req, 400, { code: 'VALIDATION_ERROR', message: 'Select a programme.' });
    }

    const [
      { data: prog },
      { data: regs, error: regErr },
      { data: attRows },
      { data: existingResults },
      { data: rules },
    ] = await Promise.all([
      adminClient
        .from('programmes')
        .select('id, slug, name, participation_type, publication_status, programme_categories(slug, name)')
        .eq('id', programmeId)
        .maybeSingle(),
      adminClient
        .from('registrations')
        .select(
          `id, programme_id, owner_student_id, department_code, registration_type, team_name, registration_status,
           owner:student_profiles!registrations_owner_student_id_fkey(id, prn, full_name, department_code, semester),
           registration_members(id, student_id, department_code, member_role, member_name_snapshot, is_active, student_profiles(prn, semester))`
        )
        .eq('programme_id', programmeId)
        .in('registration_status', ['approved', 'registered', 'participated', 'completed'])
        .order('department_code', { ascending: true }),
      adminClient
        .from('attendance')
        .select('registration_id, student_id, attendance_status')
        .eq('programme_id', programmeId),
      adminClient
        .from('results')
        .select(
          `id, programme_id, registration_id, department_code, scoring_rule_id, scoring_rule_version,
           position_code, position_label, public_winner_display, awarded_points, counts_toward_department_total,
           attendance_verified, result_status, notes, revision_number, published_at, correction_reason, unpublished_reason,
           result_recipients(id, student_id, department_code, personal_points, recipient_name_snapshot)`
        )
        .eq('programme_id', programmeId)
        .order('position_code', { ascending: true }),
      adminClient
        .from('scoring_rules')
        .select('*')
        .eq('is_active', true)
        .or(`programme_id.is.null,programme_id.eq.${programmeId}`),
    ]);

    if (!prog) {
      return jsonResponse(req, 404, { code: 'NOT_FOUND', message: 'Programme not found.' });
    }
    if (regErr) {
      return jsonResponse(req, 503, { code: 'DATABASE_UNAVAILABLE', message: 'Unable to load eligible registrations.' });
    }

    const presentByReg = new Map<string, number>();
    for (const a of attRows || []) {
      if (a.attendance_status === 'present') {
        presentByReg.set(a.registration_id, (presentByReg.get(a.registration_id) || 0) + 1);
      }
    }

    // deno-lint-ignore no-explicit-any
    const candidates = (regs || []).map((r: any) => {
      const activeMembers = (r.registration_members || []).filter((m: { is_active?: boolean }) => m.is_active !== false);
      const presentCount = presentByReg.get(r.id) || 0;
      const label =
        r.registration_type === 'group'
          ? `${r.team_name || 'Team'} (${r.department_code} • ${activeMembers.length} members • ${presentCount} present)`
          : `${r.owner?.full_name || activeMembers[0]?.member_name_snapshot || 'Participant'} (${r.owner?.prn || '—'} • ${r.department_code}${presentCount > 0 ? ' • Present' : ''})`;
      return {
        registrationId: r.id,
        registrationType: r.registration_type,
        departmentCode: r.department_code,
        teamName: r.team_name || null,
        leaderName: r.owner?.full_name || activeMembers[0]?.member_name_snapshot || 'Participant',
        leaderPrn: r.owner?.prn || null,
        activeMemberCount: activeMembers.length,
        presentCount,
        members: activeMembers.map(
          // deno-lint-ignore no-explicit-any
          (m: any) => ({
            studentId: m.student_id,
            name: m.member_name_snapshot,
            prn: m.student_profiles?.prn || null,
            departmentCode: m.department_code,
            role: m.member_role,
          })
        ),
        displayLabel: label,
      };
    });

    const applicableRules = (rules || []).filter((r: { participation_type?: string }) => r.participation_type === prog.participation_type);

    return jsonResponse(req, 200, {
      status: 'OK',
      programme: prog,
      candidates,
      results: existingResults || [],
      applicableRules,
    });
  }

  if (action === 'save-draft-result') {
    const programmeId = typeof body.programmeId === 'string' ? body.programmeId.trim() : '';
    const registrationId = typeof body.registrationId === 'string' ? body.registrationId.trim() : '';
    const positionCode = typeof body.positionCode === 'string' ? body.positionCode.trim().toLowerCase() : '';
    const positionLabel = typeof body.positionLabel === 'string' ? body.positionLabel.trim() : null;
    const scoringRuleId = typeof body.scoringRuleId === 'string' && body.scoringRuleId.trim() ? body.scoringRuleId.trim() : null;
    const overridePoints =
      body.overridePoints === '' || body.overridePoints === null || body.overridePoints === undefined
        ? null
        : Math.floor(Number(body.overridePoints));
    const workflowState = body.workflowState === 'review' ? 'review' : 'draft';
    const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 400) : null;
    const resultId = typeof body.resultId === 'string' && body.resultId.trim() ? body.resultId.trim() : null;

    const { data, error } = await adminClient.rpc('admin_save_draft_result', {
      p_admin_id: admin.adminId,
      p_actor_auth_user_id: admin.authUserId,
      p_programme_id: programmeId,
      p_registration_id: registrationId,
      p_position_code: positionCode,
      p_position_label: positionLabel,
      p_scoring_rule_id: scoringRuleId,
      p_override_points: overridePoints,
      p_workflow_state: workflowState,
      p_notes: notes,
      p_result_id: resultId,
    });

    if (error) {
      return jsonResponse(req, 400, { code: 'DRAFT_SAVE_REJECTED', message: error.message });
    }

    return jsonResponse(req, 200, { status: 'OK', draft: data });
  }

  if (action === 'delete-draft-result') {
    const resultId = typeof body.resultId === 'string' ? body.resultId.trim() : '';
    const { data: row } = await adminClient
      .from('results')
      .select('id, result_status, public_winner_display, position_code')
      .eq('id', resultId)
      .maybeSingle();

    if (!row) {
      return jsonResponse(req, 404, { code: 'NOT_FOUND', message: 'Draft result not found.' });
    }
    if (!['draft', 'review'].includes(row.result_status)) {
      return jsonResponse(req, 409, {
        code: 'HISTORICAL_RESULT_PROTECTED',
        message: 'Published, unpublished, or revoked results cannot be deleted. Use Unpublish, Revoke, or Correction instead.',
      });
    }

    await adminClient.from('results').delete().eq('id', resultId);
    await writeAuditLog(adminClient, admin, 'result_draft_deleted', 'results', resultId, 'success', null, {
      winnerDisplay: row.public_winner_display,
      positionCode: row.position_code,
    });

    return jsonResponse(req, 200, { status: 'OK' });
  }

  // ===========================================================================
  // 4. PUBLICATION PREVIEW & TRANSACTIONAL PUBLICATION (Sections 13 & 14)
  // ===========================================================================
  if (action === 'preview-programme-publication') {
    const programmeId = typeof body.programmeId === 'string' ? body.programmeId.trim() : '';
    const [{ data: prog }, { data: progResults }, { data: currentStandings }] = await Promise.all([
      adminClient.from('programmes').select('id, name, participation_type, publication_status').eq('id', programmeId).maybeSingle(),
      adminClient
        .from('results')
        .select('id, registration_id, department_code, position_code, position_label, public_winner_display, awarded_points, counts_toward_department_total, result_status')
        .eq('programme_id', programmeId),
      adminClient.from('v_public_department_standings').select('*'),
    ]);

    if (!prog) {
      return jsonResponse(req, 404, { code: 'NOT_FOUND', message: 'Programme not found.' });
    }

    const draftsToPublish = (progResults || []).filter((r: { result_status?: string }) =>
      ['draft', 'review'].includes(String(r.result_status))
    );
    const alreadyPublished = (progResults || []).filter((r: { result_status?: string }) => r.result_status === 'published');

    const publishedPositions = new Set(alreadyPublished.map((r: { position_code?: string }) => r.position_code));
    const positionConflicts = draftsToPublish
      .filter((d: { position_code?: string }) => publishedPositions.has(d.position_code))
      .map((d: { position_label?: string; public_winner_display?: string }) => `${d.position_label} already has a published result.`);

    const currentTotals: Record<string, number> = { CHE: 0, EE: 0, ME: 0 };
    for (const s of currentStandings || []) {
      currentTotals[s.code] = Number(s.points || 0);
    }

    const deltaByDept: Record<string, number> = { CHE: 0, EE: 0, ME: 0 };
    for (const d of draftsToPublish) {
      if (d.counts_toward_department_total) {
        deltaByDept[d.department_code] = (deltaByDept[d.department_code] || 0) + Number(d.awarded_points || 0);
      }
    }

    const estimatedTotals: Record<string, number> = {
      CHE: currentTotals.CHE + deltaByDept.CHE,
      EE: currentTotals.EE + deltaByDept.EE,
      ME: currentTotals.ME + deltaByDept.ME,
    };

    return jsonResponse(req, 200, {
      status: 'OK',
      preview: {
        programmeId: prog.id,
        programmeName: prog.name,
        participationType: prog.participation_type,
        programmePublished: prog.publication_status === 'published',
        draftsToPublish,
        alreadyPublished,
        positionConflicts,
        currentStandings: currentStandings || [],
        deltaByDepartment: deltaByDept,
        estimatedStandings: computeTieAwareStandings(
          estimatedTotals,
          draftsToPublish.length > 0 || alreadyPublished.length > 0
        ),
      },
    });
  }

  if (action === 'publish-results') {
    const programmeId = typeof body.programmeId === 'string' ? body.programmeId.trim() : '';
    const confirmPublish = body.confirmPublish === true;
    const resultIds = Array.isArray(body.resultIds)
      ? body.resultIds.map((v) => String(v || '').trim()).filter(Boolean)
      : null;
    const idempotencyKey = typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : null;

    if (!programmeId || !confirmPublish) {
      return jsonResponse(req, 400, {
        code: 'CONFIRMATION_REQUIRED',
        message: 'Review the publication preview and explicitly confirm before publishing official results.',
      });
    }

    const { data, error } = await adminClient.rpc('admin_publish_programme_results', {
      p_admin_id: admin.adminId,
      p_actor_auth_user_id: admin.authUserId,
      p_programme_id: programmeId,
      p_result_ids: resultIds && resultIds.length > 0 ? resultIds : null,
      p_idempotency_key: idempotencyKey,
    });

    if (error) {
      return jsonResponse(req, 400, { code: 'PUBLICATION_REJECTED', message: error.message });
    }

    return jsonResponse(req, 200, { status: 'OK', publication: data });
  }

  // ===========================================================================
  // 5. PUBLISHED RESULT CORRECTION, UNPUBLICATION & REVOCATION (Sections 25–26)
  // ===========================================================================
  if (action === 'preview-result-correction') {
    const resultId = typeof body.resultId === 'string' ? body.resultId.trim() : '';
    const newRegistrationId = typeof body.registrationId === 'string' ? body.registrationId.trim() : '';
    const newPoints = Math.max(0, Math.floor(Number(body.overridePoints) || 0));

    const [{ data: existing }, { data: currentStandings }] = await Promise.all([
      adminClient
        .from('results')
        .select('id, programme_id, registration_id, department_code, position_label, public_winner_display, awarded_points, result_status, programmes(name)')
        .eq('id', resultId)
        .maybeSingle(),
      adminClient.from('v_public_department_standings').select('*'),
    ]);

    if (!existing || existing.result_status !== 'published') {
      return jsonResponse(req, 404, { code: 'NOT_FOUND', message: 'Published result not found.' });
    }

    let targetDept = existing.department_code;
    if (newRegistrationId && newRegistrationId !== existing.registration_id) {
      const { data: reg } = await adminClient
        .from('registrations')
        .select('department_code')
        .eq('id', newRegistrationId)
        .maybeSingle();
      if (reg?.department_code) targetDept = reg.department_code;
    }

    const totals: Record<string, number> = { CHE: 0, EE: 0, ME: 0 };
    for (const s of currentStandings || []) totals[s.code] = Number(s.points || 0);

    // Reverse old points first, then apply corrected points
    totals[existing.department_code] = Math.max(0, (totals[existing.department_code] || 0) - Number(existing.awarded_points || 0));
    totals[targetDept] = (totals[targetDept] || 0) + newPoints;

    return jsonResponse(req, 200, {
      status: 'OK',
      preview: {
        resultId: existing.id,
        programmeName: existing.programmes?.name || 'Programme',
        previousDepartment: existing.department_code,
        previousPoints: existing.awarded_points,
        updatedDepartment: targetDept,
        updatedPoints: newPoints,
        currentStandings: currentStandings || [],
        estimatedStandings: computeTieAwareStandings(totals, true),
      },
    });
  }

  if (action === 'correct-published-result') {
    if (body.confirmCorrection !== true) {
      return jsonResponse(req, 400, {
        code: 'CONFIRMATION_REQUIRED',
        message: 'Confirm the score-impact preview before applying a published result correction.',
      });
    }

    const { data, error } = await adminClient.rpc('admin_correct_published_result', {
      p_admin_id: admin.adminId,
      p_actor_auth_user_id: admin.authUserId,
      p_result_id: typeof body.resultId === 'string' ? body.resultId.trim() : null,
      p_registration_id: typeof body.registrationId === 'string' && body.registrationId.trim() ? body.registrationId.trim() : null,
      p_position_code: typeof body.positionCode === 'string' ? body.positionCode.trim().toLowerCase() : '',
      p_position_label: typeof body.positionLabel === 'string' ? body.positionLabel.trim() : null,
      p_scoring_rule_id: typeof body.scoringRuleId === 'string' && body.scoringRuleId.trim() ? body.scoringRuleId.trim() : null,
      p_override_points:
        body.overridePoints === '' || body.overridePoints === null || body.overridePoints === undefined
          ? null
          : Math.floor(Number(body.overridePoints)),
      p_reason: typeof body.reason === 'string' ? body.reason.trim() : '',
      p_notes: typeof body.notes === 'string' ? body.notes.trim() : null,
    });

    if (error) {
      return jsonResponse(req, 400, { code: 'CORRECTION_REJECTED', message: error.message });
    }

    return jsonResponse(req, 200, { status: 'OK', correction: data });
  }

  if (action === 'unpublish-or-revoke-result') {
    if (body.confirmAction !== true) {
      return jsonResponse(req, 400, {
        code: 'CONFIRMATION_REQUIRED',
        message: 'Explicit confirmation and mandatory reason are required to unpublish or revoke a result.',
      });
    }

    const { data, error } = await adminClient.rpc('admin_unpublish_or_revoke_result', {
      p_admin_id: admin.adminId,
      p_actor_auth_user_id: admin.authUserId,
      p_result_id: typeof body.resultId === 'string' ? body.resultId.trim() : null,
      p_operation: typeof body.operation === 'string' ? body.operation.trim().toLowerCase() : '',
      p_reason: typeof body.reason === 'string' ? body.reason.trim() : '',
    });

    if (error) {
      return jsonResponse(req, 400, { code: 'OPERATION_REJECTED', message: error.message });
    }

    return jsonResponse(req, 200, { status: 'OK', outcome: data });
  }

  // ===========================================================================
  // 6. AUTHORIZED MANUAL SCORE ADJUSTMENTS & AUDIT HISTORY (Sections 27 & 34)
  // ===========================================================================
  if (action === 'create-score-adjustment') {
    if (body.confirmAdjustment !== true) {
      return jsonResponse(req, 400, {
        code: 'CONFIRMATION_REQUIRED',
        message: 'Explicit confirmation is required before recording a manual score adjustment.',
      });
    }

    const { data, error } = await adminClient.rpc('admin_create_score_adjustment', {
      p_admin_id: admin.adminId,
      p_actor_auth_user_id: admin.authUserId,
      p_department_code: typeof body.departmentCode === 'string' ? body.departmentCode.trim().toUpperCase() : '',
      p_points_delta: Math.floor(Number(body.pointsDelta) || 0),
      p_reason: typeof body.reason === 'string' ? body.reason.trim() : '',
      p_related_programme_id: typeof body.relatedProgrammeId === 'string' && body.relatedProgrammeId.trim() ? body.relatedProgrammeId.trim() : null,
      p_related_result_id: typeof body.relatedResultId === 'string' && body.relatedResultId.trim() ? body.relatedResultId.trim() : null,
      p_idempotency_key: typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : null,
    });

    if (error) {
      return jsonResponse(req, 400, { code: 'ADJUSTMENT_REJECTED', message: error.message });
    }

    return jsonResponse(req, 200, { status: 'OK', adjustment: data });
  }

  if (action === 'revoke-score-adjustment') {
    const adjustmentId = typeof body.adjustmentId === 'string' ? body.adjustmentId.trim() : '';
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (!adjustmentId || reason.length < 10) {
      return jsonResponse(req, 400, {
        code: 'VALIDATION_ERROR',
        message: 'Provide an adjustment identifier and a 10+ character revocation reason.',
      });
    }

    const { data: adj, error } = await adminClient
      .from('score_adjustments')
      .update({
        approval_status: 'revoked',
        revoked_at: new Date().toISOString(),
        revoked_by: admin.adminId,
        revoked_reason: reason,
      })
      .eq('id', adjustmentId)
      .select('id, department_code, points_delta')
      .maybeSingle();

    if (error || !adj) {
      return jsonResponse(req, 404, { code: 'NOT_FOUND', message: 'Score adjustment not found.' });
    }

    await writeAuditLog(adminClient, admin, 'manual_score_adjustment_revoked', 'score_adjustments', adjustmentId, 'success', reason, {
      departmentCode: adj.department_code,
      reversedDelta: adj.points_delta,
    });

    return jsonResponse(req, 200, { status: 'OK', revoked: adj });
  }

  if (action === 'list-result-history') {
    const { data, error } = await adminClient
      .from('audit_logs')
      .select('id, action_type, affected_entity, record_id, operation_outcome, correction_reason, metadata, created_at, administrator_profiles(full_name)')
      .in('affected_entity', ['results', 'scoring_rules', 'score_adjustments'])
      .order('created_at', { ascending: false })
      .limit(80);

    if (error) {
      return jsonResponse(req, 503, { code: 'DATABASE_UNAVAILABLE', message: 'Unable to query result history.' });
    }

    return jsonResponse(req, 200, { status: 'OK', history: data || [] });
  }

  // ===========================================================================
  // 7. AUTHORIZED FORMULA-SAFE RESULT & STANDINGS CSV EXPORTS (Section 31)
  // ===========================================================================
  if (action === 'export-programme-results') {
    const { data, error } = await adminClient
      .from('results')
      .select('position_code, position_label, public_winner_display, department_code, awarded_points, result_status, revision_number, published_at, programmes(name, participation_type, programme_categories(name))')
      .order('published_at', { ascending: false })
      .limit(2000);

    if (error) return jsonResponse(req, 503, { code: 'EXPORT_FAILED', message: 'Unable to export programme results.' });

    const headers = [
      'programme_name', 'category', 'participation_type', 'position_code', 'position_label',
      'winner_display', 'department', 'department_points', 'status', 'revision', 'published_ist',
    ];
    // deno-lint-ignore no-explicit-any
    const rows = (data || []).map((r: any) => [
      r.programmes?.name || '',
      r.programmes?.programme_categories?.name || '',
      r.programmes?.participation_type || '',
      r.position_code,
      r.position_label,
      r.public_winner_display,
      r.department_code,
      r.awarded_points,
      r.result_status,
      r.revision_number ?? 1,
      formatIstLabel(r.published_at),
    ]);

    await writeAuditLog(adminClient, admin, 'export_programme_results_csv', 'results', null, 'success', null, { rowCount: rows.length });
    return jsonResponse(req, 200, {
      status: 'OK',
      filename: `sarvam_programme_results_${new Date().toISOString().slice(0, 10)}.csv`,
      csvContent: serializeSafeCsv(headers, rows),
      rowCount: rows.length,
    });
  }

  if (action === 'export-official-standings' || action === 'export-department-breakdown') {
    const [{ data: standings }, { data: pubResults }] = await Promise.all([
      adminClient.from('v_public_department_standings').select('*'),
      adminClient.from('v_public_results').select('*'),
    ]);

    if (action === 'export-official-standings') {
      const headers = ['official_rank', 'department_code', 'department_name', 'total_points', 'has_published_results', 'updated_ist'];
      // deno-lint-ignore no-explicit-any
      const rows = (standings || []).map((s: any) => [
        s.official_rank ?? 'Tied / Unranked (0)',
        s.code,
        s.name,
        s.points,
        s.has_published_results ? 'Yes' : 'No',
        formatIstLabel(s.updated_at),
      ]);
      await writeAuditLog(adminClient, admin, 'export_official_standings_csv', 'results', null, 'success', null, { rowCount: rows.length });
      return jsonResponse(req, 200, {
        status: 'OK',
        filename: `sarvam_official_standings_${new Date().toISOString().slice(0, 10)}.csv`,
        csvContent: serializeSafeCsv(headers, rows),
        rowCount: rows.length,
      });
    }

    const headers = ['department_code', 'category', 'programme_name', 'participation_type', 'position_label', 'winner_display', 'awarded_points', 'published_ist'];
    // deno-lint-ignore no-explicit-any
    const rows = (pubResults || []).map((r: any) => [
      r.department_code,
      r.category_name,
      r.programme_name,
      r.participation_type,
      r.position_label,
      r.public_winner_display,
      r.awarded_points,
      formatIstLabel(r.published_at),
    ]);
    await writeAuditLog(adminClient, admin, 'export_department_breakdown_csv', 'results', null, 'success', null, { rowCount: rows.length });
    return jsonResponse(req, 200, {
      status: 'OK',
      filename: `sarvam_department_score_breakdown_${new Date().toISOString().slice(0, 10)}.csv`,
      csvContent: serializeSafeCsv(headers, rows),
      rowCount: rows.length,
    });
  }

  if (action === 'export-individual-achievements' || action === 'export-group-achievements') {
    const targetMode = action === 'export-group-achievements' ? 'group' : 'individual';
    const { data, error } = await adminClient
      .from('result_recipients')
      .select(
        `recipient_name_snapshot, department_code, personal_points,
         student_profiles(prn, semester),
         results!inner(position_label, public_winner_display, awarded_points, result_status, published_at, programmes!inner(name, participation_type, programme_categories(name)))`
      )
      .eq('results.result_status', 'published')
      .eq('results.programmes.participation_type', targetMode)
      .limit(3000);

    if (error) return jsonResponse(req, 503, { code: 'EXPORT_FAILED', message: 'Unable to export achievements.' });

    const headers = [
      'programme_name', 'category', 'team_or_winner_display', 'position_label',
      'student_prn', 'student_name', 'historical_department', 'semester',
      'department_entry_points', 'personal_points', 'published_ist',
    ];
    // deno-lint-ignore no-explicit-any
    const rows = (data || []).map((rec: any) => [
      rec.results?.programmes?.name || '',
      rec.results?.programmes?.programme_categories?.name || '',
      rec.results?.public_winner_display || '',
      rec.results?.position_label || '',
      String(rec.student_profiles?.prn || ''),
      rec.recipient_name_snapshot,
      rec.department_code,
      rec.student_profiles?.semester || '',
      rec.results?.awarded_points ?? 0,
      rec.personal_points ?? 0,
      formatIstLabel(rec.results?.published_at),
    ]);

    await writeAuditLog(adminClient, admin, `export_${targetMode}_achievements_csv`, 'result_recipients', null, 'success', null, {
      rowCount: rows.length,
    });

    return jsonResponse(req, 200, {
      status: 'OK',
      filename: `sarvam_${targetMode}_achievements_${new Date().toISOString().slice(0, 10)}.csv`,
      csvContent: serializeSafeCsv(headers, rows),
      rowCount: rows.length,
    });
  }

  if (action === 'export-score-adjustments') {
    const { data, error } = await adminClient
      .from('score_adjustments')
      .select('department_code, points_delta, reason, approval_status, published_at, revoked_reason, administrator_profiles(full_name), programmes(name)')
      .order('created_at', { ascending: false })
      .limit(1000);

    if (error) return jsonResponse(req, 503, { code: 'EXPORT_FAILED', message: 'Unable to export score adjustments.' });

    const headers = ['department_code', 'points_delta', 'status', 'related_programme', 'authorized_by', 'reason', 'revoked_reason', 'published_ist'];
    // deno-lint-ignore no-explicit-any
    const rows = (data || []).map((a: any) => [
      a.department_code,
      a.points_delta,
      a.approval_status,
      a.programmes?.name || '',
      a.administrator_profiles?.full_name || '',
      a.reason,
      a.revoked_reason || '',
      formatIstLabel(a.published_at),
    ]);

    await writeAuditLog(adminClient, admin, 'export_score_adjustments_csv', 'score_adjustments', null, 'success', null, {
      rowCount: rows.length,
    });

    return jsonResponse(req, 200, {
      status: 'OK',
      filename: `sarvam_score_adjustments_${new Date().toISOString().slice(0, 10)}.csv`,
      csvContent: serializeSafeCsv(headers, rows),
      rowCount: rows.length,
    });
  }

  return jsonResponse(req, 400, {
    code: 'UNKNOWN_ACTION',
    message: `Unsupported results administration action: ${action || '(empty)'}`,
  });
});
