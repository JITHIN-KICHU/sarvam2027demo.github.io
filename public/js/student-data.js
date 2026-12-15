/**
 * SARVAM 2027 — Student Portal Data & Authenticated Participation Adapter (Phases 04–11)
 * Queries authenticated student profile, registrations, group invitations, personal schedule,
 * and notifications strictly through PostgreSQL Row Level Security (`current_activated_student_id()`).
 *
 * Security Invariants:
 * - Acting student identity is derived strictly from the authenticated Supabase session on PostgreSQL.
 * - Group PRN lookup uses `lookup_student_for_group_prn` (exact PRN, rate-limited, zero email leak).
 * - Registrations and cancellations run through transactional `FOR UPDATE` PostgreSQL RPCs.
 */

import { OFFICIAL_DEPARTMENTS, PROGRAMME_CATEGORIES } from './config.js';
import {
  evaluateProgrammeRegistrationWindow,
  formatIstDateHeading,
  formatIstDateId,
  formatIstDateTime,
  formatIstTimeRange,
  resolvePublishedThumbnailUrl,
  sanitizeCount,
} from './data-service.js';
import {
  getCurrentSession,
  getSupabaseClient,
  invokeEdgeFunction,
  isSupabaseConfigured,
  normalizeBackendError,
} from './supabase-client.js';

export { getSupabaseClient, isSupabaseConfigured, normalizeBackendError };

export const PARTICIPATION_STATUSES = Object.freeze([
  { key: 'pending', label: 'Pending Approval', pillClass: 'status-pill--pending' },
  { key: 'approved', label: 'Approved', pillClass: 'status-pill--approved' },
  { key: 'rejected', label: 'Rejected', pillClass: 'status-pill--rejected' },
  { key: 'registered', label: 'Registered', pillClass: 'status-pill--registered' },
  { key: 'participated', label: 'Participated', pillClass: 'status-pill--participated' },
  { key: 'completed', label: 'Completed', pillClass: 'status-pill--completed' },
  { key: 'cancelled', label: 'Cancelled', pillClass: 'status-pill--cancelled' },
]);

export const NOTIFICATION_TYPES = Object.freeze([
  { key: 'registration', label: 'Registration Updates' },
  { key: 'schedule', label: 'Schedule Changes' },
  { key: 'results', label: 'Results Published' },
  { key: 'certificate', label: 'Certificate Available' },
  { key: 'security', label: 'Security Alerts' },
  { key: 'announcement', label: 'Important Announcements' },
]);

function createUnauthenticatedProfile(reason = 'Sign-in Required') {
  return {
    authenticated: false,
    id: null,
    name: null,
    initials: 'SP',
    prn: null,
    department: null,
    departmentCode: null,
    semester: null,
    email: null,
    emailVerified: false,
    accountStatus: reason,
    reasonCode: 'UNAUTHENTICATED',
  };
}

function computeInitials(fullName) {
  const parts = String(fullName || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'SP';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function resolveDepartmentName(code, joinedDept) {
  if (joinedDept && typeof joinedDept === 'object' && joinedDept.name) {
    return String(joinedDept.name);
  }
  const match = OFFICIAL_DEPARTMENTS.find((d) => d.code === code);
  return match ? match.name : code || null;
}

let cachedProfilePromise = null;
let cachedSessionToken = null;

export function clearCachedStudentProfile() {
  cachedProfilePromise = null;
  cachedSessionToken = null;
}

export async function getAuthenticatedStudentProfile() {
  if (!isSupabaseConfigured()) {
    return createUnauthenticatedProfile('Supabase Not Configured');
  }

  const session = await getCurrentSession();
  if (!session?.access_token) {
    clearCachedStudentProfile();
    return createUnauthenticatedProfile('Sign-in Required');
  }

  if (cachedProfilePromise && cachedSessionToken === session.access_token) {
    return cachedProfilePromise;
  }

  cachedSessionToken = session.access_token;
  cachedProfilePromise = (async () => {
    try {
      const client = await getSupabaseClient();
      if (!client) return createUnauthenticatedProfile();

      const { data: userRes, error: userErr } = await client.auth.getUser();
      if (userErr || !userRes?.user) {
        return createUnauthenticatedProfile('Session Expired');
      }

      const { data: row, error } = await client
        .from('student_profiles')
        .select(
          'id, prn, full_name, department_code, semester, registered_email, account_status, activation_status, email_verified_at, departments(name, short_name)'
        )
        .eq('auth_user_id', userRes.user.id)
        .maybeSingle();

      if (error) {
        const norm = normalizeBackendError(error);
        const profile = createUnauthenticatedProfile(
          norm.code === 'SCHEMA_NOT_APPLIED' ? 'Database Schema Pending' : 'Service Unavailable'
        );
        profile.reasonCode = norm.code;
        return profile;
      }

      if (!row || row.account_status !== 'active' || row.activation_status !== 'activated') {
        const { data: adminCheck } = await client
          .from('administrator_profiles')
          .select('id')
          .eq('auth_user_id', userRes.user.id)
          .maybeSingle();

        const profile = createUnauthenticatedProfile(
          adminCheck ? 'Administrator Session' : 'Activation or Active Status Required'
        );
        profile.reasonCode = adminCheck ? 'ADMIN_ACCOUNT' : 'STUDENT_NOT_ACTIVE';
        return profile;
      }

      return {
        authenticated: true,
        id: row.id,
        name: row.full_name,
        initials: computeInitials(row.full_name),
        prn: row.prn,
        department: resolveDepartmentName(row.department_code, row.departments),
        departmentCode: row.department_code,
        semester: row.semester,
        email: row.registered_email,
        emailVerified: Boolean(row.email_verified_at),
        accountStatus: 'Active & Verified',
        reasonCode: 'OK',
      };
    } catch {
      return createUnauthenticatedProfile();
    }
  })();

  return cachedProfilePromise;
}

async function fetchUnreadNotificationCount(client) {
  try {
    const { count, error } = await client
      .from('notifications')
      .select('id', { count: 'exact', head: true })
      .eq('is_read', false);
    if (error || typeof count !== 'number') return 0;
    return count;
  } catch {
    return 0;
  }
}

/**
 * Fetches the authenticated student's own registration rows (via RLS).
 */
async function queryOwnRegistrations(client, studentId) {
  if (!client || !studentId) return [];
  try {
    const { data, error } = await client
      .from('registrations')
      .select(
        `id, programme_id, owner_student_id, department_code, registration_type, team_name,
         registration_status, submitted_at, approved_at, cancelled_at, review_notes,
         programmes(id, slug, name, participation_type, registration_deadline, default_venue, programme_categories(slug, name)),
         registration_members(id, student_id, member_role, member_name_snapshot, department_code, is_active, member_consent_status),
         attendance(id, student_id, attendance_status, recorded_at)`
      )
      .order('submitted_at', { ascending: false });

    if (error || !Array.isArray(data)) return [];
    return data;
  } catch {
    return [];
  }
}

const STUDENT_POSITION_RANK = Object.freeze({
  '1st': 1,
  '2nd': 2,
  '3rd': 3,
  grade_a: 4,
  grade_b: 5,
  grade_c: 6,
  special: 7,
});

/**
 * Fetches the authenticated student's own published achievements via RLS (`result_recipients`).
 * Draft, unpublished, and revoked results are excluded by RLS and explicit status filter.
 */
async function queryOwnPublishedResults(client, studentId) {
  if (!client || !studentId) return [];
  try {
    const { data, error } = await client
      .from('result_recipients')
      .select(
        `id, personal_points, department_code,
         results!inner(
           id, programme_id, position_code, position_label, awarded_points,
           counts_toward_department_total, public_winner_display, result_status, published_at,
           programmes!inner(id, name, participation_type, programme_categories(name))
         )`
      )
      .eq('student_id', studentId)
      .eq('results.result_status', 'published');

    if (error || !Array.isArray(data)) return [];
    return data
      .map((rec) => {
        const res = rec.results || {};
        const prog = res.programmes || {};
        return {
          id: rec.id,
          resultId: res.id,
          programmeId: res.programme_id,
          programmeName: prog.name || 'Programme',
          categoryName: prog.programme_categories?.name || 'General',
          participationType: prog.participation_type === 'group' ? 'Group' : 'Individual',
          positionCode: res.position_code || 'special',
          positionRank: STUDENT_POSITION_RANK[res.position_code] || 99,
          positionLabel: res.position_label || 'Official Award',
          winnerDisplay: res.public_winner_display || '',
          personalPoints: sanitizeCount(rec.personal_points),
          departmentCode: rec.department_code || '',
          departmentPoints:
            res.counts_toward_department_total === false ? 0 : sanitizeCount(res.awarded_points),
          countsTowardDepartmentTotal: res.counts_toward_department_total !== false,
          publishedAt: res.published_at || null,
          publishedAtLabel: formatIstDateTime(res.published_at),
        };
      })
      .sort((a, b) => new Date(b.publishedAt || 0).getTime() - new Date(a.publishedAt || 0).getTime());
  } catch {
    return [];
  }
}

async function fetchOwnCertificateCount(client, studentId) {
  if (!client || !studentId) return 0;
  try {
    const { count, error } = await client
      .from('certificates')
      .select('id', { count: 'exact', head: true })
      .eq('student_id', studentId)
      .eq('generation_status', 'generated')
      .eq('approval_status', 'approved')
      .eq('publication_status', 'published')
      .eq('is_revoked', false);
    if (error || typeof count !== 'number') return 0;
    return count;
  } catch {
    return 0;
  }
}

export async function fetchStudentDashboardData() {
  const student = await getAuthenticatedStudentProfile();
  if (!student.authenticated) {
    return {
      student,
      counters: {
        registeredProgrammes: 0,
        completedProgrammes: 0,
        personalPoints: 0,
        availableCertificates: 0,
        unreadNotifications: 0,
      },
      upcomingSchedule: [],
      recentNotifications: [],
      participationOverview: [],
      recentResults: [],
    };
  }

  const client = await getSupabaseClient();
  if (!client) {
    return {
      student,
      counters: {
        registeredProgrammes: 0,
        completedProgrammes: 0,
        personalPoints: 0,
        availableCertificates: 0,
        unreadNotifications: 0,
      },
      upcomingSchedule: [],
      recentNotifications: [],
      participationOverview: [],
      recentResults: [],
    };
  }

  const [unreadNotifications, regs, { data: notifs }, { data: pubScheds }, ownResults, availableCertificates] = await Promise.all([
    fetchUnreadNotificationCount(client),
    queryOwnRegistrations(client, student.id),
    client
      .from('notifications')
      .select('id, notification_type, title, message, is_read, created_at')
      .order('created_at', { ascending: false })
      .limit(4),
    client.from('v_public_schedules').select('*').order('starts_at', { ascending: true }),
    queryOwnPublishedResults(client, student.id),
    fetchOwnCertificateCount(client, student.id),
  ]);

  const activeRegs = regs.filter((r) => !['cancelled', 'rejected'].includes(r.registration_status));
  const completedRegs = activeRegs.filter(
    (r) =>
      ['participated', 'completed'].includes(r.registration_status) ||
      (Array.isArray(r.attendance) && r.attendance.some((a) => a.student_id === student.id && a.attendance_status === 'present'))
  );

  const personalPoints = ownResults.reduce((acc, item) => acc + sanitizeCount(item.personalPoints), 0);

  const activeProgIds = new Set(activeRegs.map((r) => r.programme_id));
  const nowMs = Date.now();
  const upcomingSchedule = (pubScheds || [])
    .filter((s) => activeProgIds.has(s.programme_id) && s.schedule_status !== 'cancelled' && new Date(s.ends_at).getTime() >= nowMs)
    .slice(0, 4)
    .map((s) => ({
      id: s.id,
      programmeName: s.programme_name,
      dateLabel: formatIstDateHeading(s.starts_at),
      timeLabel: formatIstTimeRange(s.starts_at, s.ends_at),
      venue: s.venue,
      status: s.schedule_status,
    }));

  const participationOverview = regs.slice(0, 4).map((r) => ({
    id: r.id,
    programmeName: r.programmes?.name || 'Programme',
    type: r.registration_type === 'group' ? `Group (${r.team_name || 'Team'})` : 'Individual',
    status: r.registration_status,
    submittedLabel: formatIstDateTime(r.submitted_at),
  }));

  const recentNotifications = (notifs || []).map((n) => ({
    id: n.id,
    type: n.notification_type,
    title: n.title,
    message: n.message,
    createdLabel: formatIstDateTime(n.created_at),
  }));

  return {
    student,
    counters: {
      registeredProgrammes: activeRegs.length,
      completedProgrammes: Math.max(completedRegs.length, ownResults.length),
      personalPoints,
      availableCertificates,
      unreadNotifications,
    },
    upcomingSchedule,
    recentNotifications,
    participationOverview,
    recentResults: ownResults.slice(0, 4),
  };
}

export async function fetchStudentProgrammesData() {
  const student = await getAuthenticatedStudentProfile();
  const defaultCats = PROGRAMME_CATEGORIES.map((cat) => ({
    ...cat,
    art: `../${cat.art}`,
    icon: `../${cat.icon}`,
  }));

  if (!isSupabaseConfigured()) {
    return { student, categories: defaultCats, programmes: [], registrationOpen: false };
  }

  const client = await getSupabaseClient();
  if (!client) {
    return { student, categories: defaultCats, programmes: [], registrationOpen: false };
  }

  try {
    const [{ data: settings }, { data: catRows }, { data: progRows }, { data: schedRows }, ownRegs] = await Promise.all([
      client.from('v_public_festival_settings').select('*').limit(1).maybeSingle(),
      client
        .from('programme_categories')
        .select('id, slug, name, artwork_path, icon_path, display_order')
        .eq('availability_status', 'active')
        .order('display_order', { ascending: true }),
      client.from('v_public_programmes').select('*').order('is_featured', { ascending: false }).order('name', { ascending: true }),
      client.from('v_public_schedules').select('*').order('starts_at', { ascending: true }),
      student.authenticated ? queryOwnRegistrations(client, student.id) : Promise.resolve([]),
    ]);

    const categories =
      Array.isArray(catRows) && catRows.length > 0
        ? catRows.map((c) => ({
            slug: c.slug,
            name: c.name,
            art: `../${String(c.artwork_path || 'assets/category-art/default.svg').replace(/^\/+/, '')}`,
            icon: `../${String(c.icon_path || 'assets/icons/trophy.svg').replace(/^\/+/, '')}`,
          }))
        : defaultCats;

    const schedMap = new Map();
    (schedRows || []).forEach((s) => {
      if (!schedMap.has(s.programme_id)) schedMap.set(s.programme_id, s);
    });

    const activeRegByProg = new Map();
    ownRegs.forEach((r) => {
      if (!['cancelled', 'rejected'].includes(r.registration_status)) {
        activeRegByProg.set(r.programme_id, r);
      }
    });

    const globalRegState = settings?.registration_state || 'open';
    const programmes = await Promise.all(
      (progRows || []).map(async (p) => {
        const slot = schedMap.get(p.id);
        const existingReg = activeRegByProg.get(p.id) || null;
        const availability = evaluateProgrammeRegistrationWindow(p, globalRegState);
        const thumbUrl = p.thumbnail_storage_path
          ? await resolvePublishedThumbnailUrl(client, p.thumbnail_storage_path)
          : null;

        return {
          id: p.id,
          slug: p.slug,
          title: p.name,
          description: p.description || '',
          category: p.category_slug,
          categoryName: p.category_name,
          participationType: p.participation_type,
          minGroupSize: p.min_group_size,
          maxGroupSize: p.max_group_size,
          sameDepartmentGroupOnly: Boolean(p.same_department_group_only),
          requireMemberConfirmation: Boolean(p.require_member_confirmation),
          eligibility: p.eligibility_notes || 'Enrolled GPC Ezhukone students (CHE, EE, ME)',
          rules: p.rules_text || p.description || 'Official competition rules apply.',
          participantLimit: p.participant_limit,
          capacityCountMode: p.capacity_count_mode || 'entries',
          occupiedCapacity: sanitizeCount(p.occupied_capacity),
          deadlineLabel: formatIstDateTime(p.registration_deadline) || 'Until closed by faculty',
          scheduleLabel: slot
            ? `${formatIstDateHeading(slot.starts_at)} · ${formatIstTimeRange(slot.starts_at, slot.ends_at)}`
            : 'Schedule TBA',
          venue: slot?.venue || p.default_venue || 'Venue TBA',
          availabilityLabel: availability.label,
          registrationAvailable: availability.available && !existingReg,
          existingRegistrationId: existingReg?.id || null,
          existingRegistrationStatus: existingReg?.registration_status || null,
          thumbnailUrl: thumbUrl,
        };
      })
    );

    return {
      student,
      categories,
      programmes,
      registrationOpen: programmes.some((p) => p.registrationAvailable),
    };
  } catch {
    return { student, categories: defaultCats, programmes: [], registrationOpen: false };
  }
}

export async function lookupTeamMemberByPrn(programmeId, prn) {
  const client = await getSupabaseClient();
  if (!client) {
    return { ok: false, message: 'Database connection is unavailable.' };
  }
  const { data, error } = await client.rpc('lookup_student_for_group_prn', {
    p_programme_id: programmeId,
    p_prn: String(prn || '').trim(),
  });
  if (error) {
    return { ok: false, message: error.message || 'Unable to verify PRN.' };
  }
  return { ok: true, data };
}

export async function submitProgrammeRegistration({ programmeId, teamName = null, memberPrns = [] }) {
  const client = await getSupabaseClient();
  if (!client) {
    return { ok: false, message: 'Database connection is unavailable.' };
  }
  const { data, error } = await client.rpc('submit_student_registration', {
    p_programme_id: programmeId,
    p_team_name: teamName,
    p_member_prns: memberPrns,
  });
  if (error) {
    return { ok: false, message: error.message || 'Registration could not be completed.' };
  }
  return { ok: true, data };
}

export async function respondToGroupInvitation(registrationId, decision) {
  const client = await getSupabaseClient();
  if (!client) {
    return { ok: false, message: 'Database connection is unavailable.' };
  }
  const { data, error } = await client.rpc('respond_group_registration_invitation', {
    p_registration_id: registrationId,
    p_decision: decision,
  });
  if (error) {
    return { ok: false, message: error.message || 'Unable to update team invitation response.' };
  }
  return { ok: true, data };
}

export async function cancelOwnRegistration(registrationId, reason = '') {
  const client = await getSupabaseClient();
  if (!client) {
    return { ok: false, message: 'Database connection is unavailable.' };
  }
  const { data, error } = await client.rpc('cancel_student_registration', {
    p_registration_id: registrationId,
    p_reason: reason || null,
  });
  if (error) {
    return { ok: false, message: error.message || 'Unable to cancel registration.' };
  }
  return { ok: true, data };
}

export async function fetchStudentParticipationData() {
  const student = await getAuthenticatedStudentProfile();
  if (!student.authenticated) {
    return { student, statuses: PARTICIPATION_STATUSES, records: [] };
  }

  const client = await getSupabaseClient();
  if (!client) {
    return { student, statuses: PARTICIPATION_STATUSES, records: [] };
  }

  const [regs, { data: schedRows }] = await Promise.all([
    queryOwnRegistrations(client, student.id),
    client.from('v_public_schedules').select('*').order('starts_at', { ascending: true }),
  ]);

  const schedMap = new Map();
  (schedRows || []).forEach((s) => {
    if (!schedMap.has(s.programme_id)) schedMap.set(s.programme_id, s);
  });

  const nowMs = Date.now();
  const records = regs.map((r) => {
    const prog = r.programmes || {};
    const slot = schedMap.get(r.programme_id);
    const isOwner = r.owner_student_id === student.id;
    const ownMemberRow = (r.registration_members || []).find((m) => m.student_id === student.id);
    const hasAttendance = Array.isArray(r.attendance) && r.attendance.length > 0;
    const deadlineMs = prog.registration_deadline ? new Date(prog.registration_deadline).getTime() : null;
    const beforeDeadline = !deadlineMs || Number.isNaN(deadlineMs) || nowMs <= deadlineMs;

    const canCancel =
      isOwner &&
      ['pending', 'approved', 'registered'].includes(r.registration_status) &&
      !hasAttendance &&
      beforeDeadline;

    const canRespondInvite =
      !isOwner &&
      r.registration_type === 'group' &&
      ['pending', 'approved'].includes(r.registration_status) &&
      Boolean(ownMemberRow?.is_active) &&
      !hasAttendance &&
      beforeDeadline;

    return {
      id: r.id,
      programmeId: r.programme_id,
      programmeName: prog.name || 'Programme',
      categoryName: prog.programme_categories?.name || 'General',
      participationType: r.registration_type,
      teamName: r.team_name || null,
      members: (r.registration_members || [])
        .filter((m) => m.is_active || r.registration_status === 'cancelled' || r.registration_status === 'rejected')
        .map((m) => ({
          name: m.member_name_snapshot,
          role: m.member_role,
          departmentCode: m.department_code,
          consentStatus: m.member_consent_status || 'confirmed',
        })),
      status: r.registration_status,
      submittedLabel: formatIstDateTime(r.submitted_at),
      approvedLabel: r.approved_at ? formatIstDateTime(r.approved_at) : null,
      reviewNotes: r.review_notes || null,
      scheduleLabel: slot
        ? `${formatIstDateHeading(slot.starts_at)} · ${formatIstTimeRange(slot.starts_at, slot.ends_at)}`
        : 'Schedule TBA',
      venue: slot?.venue || prog.default_venue || 'Venue TBA',
      deadlineLabel: formatIstDateTime(prog.registration_deadline) || 'Open until closed by faculty',
      isOwner,
      ownConsentStatus: ownMemberRow?.member_consent_status || 'confirmed',
      canCancel,
      canRespondInvite,
    };
  });

  return {
    student,
    statuses: PARTICIPATION_STATUSES,
    records,
  };
}

export async function fetchStudentScheduleData() {
  const student = await getAuthenticatedStudentProfile();
  if (!student.authenticated) {
    return { student, scheduleGroups: [] };
  }

  const client = await getSupabaseClient();
  if (!client) {
    return { student, scheduleGroups: [] };
  }

  const [regs, { data: schedRows }] = await Promise.all([
    queryOwnRegistrations(client, student.id),
    client.from('v_public_schedules').select('*').order('starts_at', { ascending: true }),
  ]);

  const activeRegByProg = new Map();
  regs.forEach((r) => {
    if (!['cancelled', 'rejected'].includes(r.registration_status)) {
      activeRegByProg.set(r.programme_id, r);
    }
  });

  const personalSlots = (schedRows || [])
    .filter((s) => activeRegByProg.has(s.programme_id))
    .map((s) => {
      const reg = activeRegByProg.get(s.programme_id);
      return {
        id: s.id,
        programmeId: s.programme_id,
        programmeName: s.programme_name,
        categoryName: s.category_name,
        participationType: reg.registration_type === 'group' ? `Group (${reg.team_name || 'Team'})` : 'Individual',
        registrationStatus: reg.registration_status,
        startsAt: s.starts_at,
        endsAt: s.ends_at,
        startsMs: new Date(s.starts_at).getTime(),
        endsMs: new Date(s.ends_at).getTime(),
        dateId: s.schedule_date_ist || formatIstDateId(s.starts_at),
        dateLabel: formatIstDateHeading(s.starts_at),
        timeLabel: formatIstTimeRange(s.starts_at, s.ends_at),
        venue: s.venue,
        scheduleStatus: s.schedule_status,
        rescheduleReason: s.reschedule_reason || null,
        previousVenue: s.previous_venue || null,
        previousStartsLabel: s.previous_starts_at ? formatIstDateTime(s.previous_starts_at) : null,
        conflictsWith: [],
      };
    });

  // Detect personal time-overlap conflicts across the student's scheduled competitions
  for (let i = 0; i < personalSlots.length; i += 1) {
    const a = personalSlots[i];
    if (a.scheduleStatus === 'cancelled') continue;
    for (let j = i + 1; j < personalSlots.length; j += 1) {
      const b = personalSlots[j];
      if (b.scheduleStatus === 'cancelled') continue;
      if (a.startsMs < b.endsMs && a.endsMs > b.startsMs) {
        a.conflictsWith.push(b.programmeName);
        b.conflictsWith.push(a.programmeName);
      }
    }
  }

  const groupMap = new Map();
  personalSlots.forEach((slot) => {
    if (!groupMap.has(slot.dateId)) {
      groupMap.set(slot.dateId, { dateId: slot.dateId, dateLabel: slot.dateLabel, items: [] });
    }
    groupMap.get(slot.dateId).items.push(slot);
  });

  return {
    student,
    scheduleGroups: Array.from(groupMap.values()),
  };
}

export async function fetchStudentScoresData() {
  const student = await getAuthenticatedStudentProfile();
  const empty = {
    student,
    summary: {
      totalPoints: 0,
      completedCompetitions: 0,
      publishedAchievements: 0,
      bestPosition: null,
    },
    eventResults: [],
  };

  if (!student.authenticated) return empty;
  const client = await getSupabaseClient();
  if (!client) return empty;

  const [regs, ownResults] = await Promise.all([
    queryOwnRegistrations(client, student.id),
    queryOwnPublishedResults(client, student.id),
  ]);

  const completedRegs = regs.filter(
    (r) =>
      ['participated', 'completed'].includes(r.registration_status) ||
      (Array.isArray(r.attendance) && r.attendance.some((a) => a.student_id === student.id && a.attendance_status === 'present'))
  );

  const totalPoints = ownResults.reduce((acc, item) => acc + sanitizeCount(item.personalPoints), 0);
  const bestItem =
    ownResults.length > 0
      ? [...ownResults].sort((a, b) => a.positionRank - b.positionRank)[0]
      : null;

  return {
    student,
    summary: {
      totalPoints,
      completedCompetitions: Math.max(completedRegs.length, ownResults.length),
      publishedAchievements: ownResults.length,
      bestPosition: bestItem ? bestItem.positionLabel : null,
    },
    eventResults: ownResults,
  };
}

export async function fetchStudentCertificatesData() {
  const student = await getAuthenticatedStudentProfile();
  const base = {
    student,
    totalCertificates: 0,
    categories: ['All', 'Achievement', 'Participation'],
    certificates: [],
  };

  if (!student.authenticated) return base;
  const client = await getSupabaseClient();
  if (!client) return base;

  try {
    const { data, error } = await client
      .from('certificates')
      .select('id, certificate_number, programme_name_var, certificate_type, version_number, published_at, file_size_bytes')
      .eq('student_id', student.id)
      .eq('generation_status', 'generated')
      .eq('approval_status', 'approved')
      .eq('publication_status', 'published')
      .eq('is_revoked', false)
      .order('published_at', { ascending: false });

    if (error || !Array.isArray(data)) return base;

    const certificates = data.map((c) => ({
      id: c.id,
      certificateNumber: c.certificate_number,
      programmeName: c.programme_name_var,
      type: c.certificate_type === 'achievement' ? 'Achievement' : 'Participation',
      version: c.version_number || 1,
      publishedAtLabel: formatIstDateTime(c.published_at),
      fileSizeKb: c.file_size_bytes ? Math.max(1, Math.round(c.file_size_bytes / 1024)) : null,
    }));

    return {
      ...base,
      totalCertificates: certificates.length,
      certificates,
    };
  } catch {
    return base;
  }
}

export async function requestStudentCertificateUrl(certificateId, mode = 'preview') {
  const session = await getCurrentSession();
  if (!session?.access_token) {
    return { ok: false, message: 'Sign in with your active student account to access your certificate.' };
  }
  return invokeEdgeFunction(
    'admin-certificates',
    { action: 'student-get-signed-download', certificateId, mode },
    { accessToken: session.access_token, timeoutMs: 25000 }
  );
}

export async function markStudentNotificationRead(notificationId) {
  const client = await getSupabaseClient();
  if (!client || !notificationId) return false;
  const { error } = await client
    .from('notifications')
    .update({ is_read: true, read_at: new Date().toISOString() })
    .eq('id', notificationId);
  return !error;
}

export async function markAllStudentNotificationsRead() {
  const client = await getSupabaseClient();
  if (!client) return false;
  const { error } = await client
    .from('notifications')
    .update({ is_read: true, read_at: new Date().toISOString() })
    .eq('is_read', false);
  return !error;
}

export async function fetchStudentNotificationsData() {
  const student = await getAuthenticatedStudentProfile();
  if (!student.authenticated) {
    return {
      student,
      unreadCount: 0,
      types: NOTIFICATION_TYPES,
      notifications: [],
    };
  }

  const client = await getSupabaseClient();
  let notifications = [];
  let unreadCount = 0;

  if (client) {
    try {
      const { data } = await client
        .from('notifications')
        .select('id, notification_type, title, message, action_path, is_read, created_at')
        .order('created_at', { ascending: false })
        .limit(50);

      if (Array.isArray(data)) {
        notifications = data.map((n) => ({
          id: n.id,
          type: n.notification_type,
          title: n.title,
          message: n.message,
          actionPath: n.action_path,
          read: Boolean(n.is_read),
          createdAt: n.created_at,
        }));
        unreadCount = notifications.filter((n) => !n.read).length;
      }
    } catch {
      notifications = [];
    }
  }

  return {
    student,
    unreadCount,
    types: NOTIFICATION_TYPES,
    notifications,
  };
}

export async function fetchStudentProfileData() {
  const student = await getAuthenticatedStudentProfile();
  return {
    student,
  };
}
