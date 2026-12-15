/**
 * SARVAM 2027 — Public Data Service Adapter (Phases 02–11)
 * Queries read-only public-safe PostgreSQL views (`v_public_festival_settings`,
 * `v_public_programmes`, `v_public_schedules`), active `programme_categories`,
 * and `public_get_homepage_festival_stats()`.
 *
 * Security & Honesty Guarantees:
 * - Unpublished/draft/archived programmes and draft schedules are excluded by RLS + views.
 * - Unpublished programme thumbnails are isolated in private-by-default `programme-media`
 *   and downloaded strictly via RLS-checked `storage.download()` for published items only.
 * - When remote migrations are not yet applied, gracefully returns clean zero/empty states
 *   with zero fabricated programmes, dates, participants, or scores.
 */

import {
  DEFAULT_CATEGORY_ART,
  FESTIVAL_INFO,
  OFFICIAL_DEPARTMENTS,
  PROGRAMME_CATEGORIES,
} from './config.js';
import {
  checkPublicDatabaseConnection,
  fromPublicSafeView,
  getSupabaseClient,
  isSupabaseConfigured,
} from './supabase-client.js';

export { checkPublicDatabaseConnection, fromPublicSafeView, isSupabaseConfigured };

const thumbnailBlobUrlCache = new Map();

export function sanitizeCount(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return 0;
  }
  return Math.floor(parsed);
}

export function sanitizeSearchQuery(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 80).toLowerCase();
}

export function resolveProgrammeArtwork(thumbnailUrl, categorySlug, categories = PROGRAMME_CATEGORIES) {
  if (typeof thumbnailUrl === 'string' && thumbnailUrl.trim().length > 0) {
    return thumbnailUrl.trim();
  }
  const match = categories.find((cat) => cat.slug === categorySlug);
  return match && match.art ? match.art : DEFAULT_CATEGORY_ART;
}

export function formatIstDateTime(iso) {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(dt);
}

export function formatIstDateId(iso) {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(dt);
}

export function formatIstDateHeading(iso) {
  if (!iso) return 'Scheduled Date';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return 'Scheduled Date';
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(dt);
}

export function formatIstTimeRange(startsIso, endsIso) {
  if (!startsIso) return 'Time TBA';
  const s = new Date(startsIso);
  if (Number.isNaN(s.getTime())) return 'Time TBA';
  const fmt = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: 'numeric',
    minute: '2-digit',
  });
  const startLabel = fmt.format(s);
  if (!endsIso) return `${startLabel} IST`;
  const e = new Date(endsIso);
  if (Number.isNaN(e.getTime())) return `${startLabel} IST`;
  return `${startLabel} – ${fmt.format(e)} IST`;
}

/**
 * Computes user-facing registration availability metadata (advisory UI display only;
 * authoritative enforcement always runs in `submit_student_registration` on PostgreSQL).
 */
export function evaluateProgrammeRegistrationWindow(prog, globalRegistrationState = 'open') {
  const nowMs = Date.now();
  const opensMs = prog.registration_opens_at ? new Date(prog.registration_opens_at).getTime() : null;
  const deadlineMs = prog.registration_deadline ? new Date(prog.registration_deadline).getTime() : null;
  const limit = prog.participant_limit ? Number(prog.participant_limit) : null;
  const occupied = sanitizeCount(prog.occupied_capacity);
  const remaining = limit !== null ? Math.max(0, limit - occupied) : null;

  if (globalRegistrationState === 'paused') {
    return { available: false, code: 'PAUSED', label: 'Registrations Paused', remaining };
  }
  if (prog.registration_status !== 'open') {
    return { available: false, code: 'CLOSED', label: 'Registration Closed', remaining };
  }
  if (opensMs && !Number.isNaN(opensMs) && nowMs < opensMs) {
    return {
      available: false,
      code: 'NOT_OPEN_YET',
      label: `Opens ${formatIstDateTime(prog.registration_opens_at)}`,
      remaining,
    };
  }
  if (deadlineMs && !Number.isNaN(deadlineMs) && nowMs > deadlineMs) {
    return { available: false, code: 'DEADLINE_PASSED', label: 'Deadline Passed', remaining };
  }
  if (limit !== null && remaining !== null && remaining <= 0) {
    return { available: false, code: 'CAPACITY_FULL', label: 'Capacity Full', remaining: 0 };
  }
  return {
    available: true,
    code: 'OPEN',
    label: remaining !== null ? `Open (${remaining} left)` : 'Registration Open',
    remaining,
  };
}

/**
 * Downloads a published programme thumbnail via Supabase Storage RLS (`programme-media`).
 * Unpublished/draft thumbnails are rejected by database policy and fall back to category art.
 */
export async function resolvePublishedThumbnailUrl(client, storagePath) {
  if (!client || typeof storagePath !== 'string' || !storagePath.trim()) return null;
  const key = storagePath.trim();
  if (thumbnailBlobUrlCache.has(key)) {
    return thumbnailBlobUrlCache.get(key);
  }
  try {
    const { data, error } = await client.storage.from('programme-media').download(key);
    if (error || !data) {
      thumbnailBlobUrlCache.set(key, null);
      return null;
    }
    const url = URL.createObjectURL(data);
    thumbnailBlobUrlCache.set(key, url);
    return url;
  } catch {
    return null;
  }
}

function createZeroDepartments() {
  return OFFICIAL_DEPARTMENTS.map((dept) => ({
    ...dept,
    points: 0,
    officialRank: null,
  }));
}

/**
 * Normalizes authoritative `v_public_department_standings` rows into the strict
 * 3-department contract (CHE, EE, ME). Never invents points or ranks when empty.
 */
export function normalizeStandingsSnapshot(rows = []) {
  const byCode = new Map();
  if (Array.isArray(rows)) {
    rows.forEach((r) => {
      const code = String(r.code || '').toUpperCase();
      if (code === 'CHE' || code === 'EE' || code === 'ME') {
        byCode.set(code, r);
      }
    });
  }

  let hasPublishedResults = false;
  let latestUpdatedIso = null;

  const departments = OFFICIAL_DEPARTMENTS.map((dept) => {
    const match = byCode.get(dept.code);
    if (match) {
      if (match.has_published_results) hasPublishedResults = true;
      if (match.updated_at && (!latestUpdatedIso || new Date(match.updated_at) > new Date(latestUpdatedIso))) {
        latestUpdatedIso = match.updated_at;
      }
      return {
        ...dept,
        points: sanitizeCount(match.points),
        officialRank: match.official_rank != null ? Number(match.official_rank) : null,
      };
    }
    return { ...dept, points: 0, officialRank: null };
  });

  return {
    departments,
    hasPublishedResults,
    updatedAt: latestUpdatedIso ? formatIstDateTime(latestUpdatedIso) : null,
    updatedAtIso: latestUpdatedIso,
  };
}

export async function fetchAuthoritativeStandings() {
  const fallback = normalizeStandingsSnapshot([]);
  if (!isSupabaseConfigured()) return fallback;
  const client = await getSupabaseClient();
  if (!client) return fallback;

  try {
    const { data, error } = await client.from('v_public_department_standings').select('*');
    if (error || !Array.isArray(data)) {
      return { ...fallback, backendError: Boolean(error && error.code !== 'PGRST205') };
    }
    return normalizeStandingsSnapshot(data);
  } catch {
    return { ...fallback, backendError: true };
  }
}

function createBaseFestivalMeta() {
  return {
    datesLabel: 'Dates TBA',
    venue: FESTIVAL_INFO.shortVenue,
    schedulePublished: false,
    registrationState: 'closed',
  };
}

function normalizeCategoryRows(catRows, progRows = [], assetPrefix = '') {
  const countBySlug = new Map();
  progRows.forEach((p) => {
    const slug = p.category_slug;
    if (slug) countBySlug.set(slug, (countBySlug.get(slug) || 0) + 1);
  });

  const source =
    Array.isArray(catRows) && catRows.length > 0
      ? catRows.map((c) => ({
          id: c.id,
          slug: c.slug,
          name: c.name,
          description: c.description || '',
          art: `${assetPrefix}${String(c.artwork_path || DEFAULT_CATEGORY_ART).replace(/^\/+/, '')}`,
          icon: `${assetPrefix}${String(c.icon_path || 'assets/icons/trophy.svg').replace(/^\/+/, '')}`,
        }))
      : PROGRAMME_CATEGORIES.map((c) => ({
          ...c,
          art: `${assetPrefix}${c.art}`,
          icon: `${assetPrefix}${c.icon}`,
        }));

  return source.map((c) => ({
    ...c,
    eventCount: countBySlug.get(c.slug) || 0,
  }));
}

async function queryPublicFestivalBundle() {
  if (!isSupabaseConfigured()) return null;
  const client = await getSupabaseClient();
  if (!client) return null;

  try {
    const [settingsRes, catsRes, progsRes, schedRes, statsRes, standingsRes, annRes] = await Promise.all([
      client.from('v_public_festival_settings').select('*').limit(1).maybeSingle(),
      client
        .from('programme_categories')
        .select('id, slug, name, description, artwork_path, icon_path, display_order')
        .eq('availability_status', 'active')
        .order('display_order', { ascending: true })
        .order('name', { ascending: true }),
      client.from('v_public_programmes').select('*').order('is_featured', { ascending: false }).order('name', { ascending: true }),
      client.from('v_public_schedules').select('*').order('starts_at', { ascending: true }),
      client.rpc('public_get_homepage_festival_stats'),
      client.from('v_public_department_standings').select('*'),
      client.from('v_public_announcements').select('*').order('published_at', { ascending: false }).limit(4),
    ]);

    if (progsRes.error && catsRes.error && standingsRes.error) {
      return null;
    }

    return {
      client,
      settings: settingsRes.data || null,
      categories: catsRes.data || [],
      programmes: progsRes.data || [],
      schedules: schedRes.data || [],
      stats: statsRes.data || null,
      standings: standingsRes.data || [],
      announcements: annRes.data || [],
    };
  } catch {
    return null;
  }
}

/** Homepage data contract */
export async function fetchHomepageData() {
  const base = {
    festival: createBaseFestivalMeta(),
    scoreboard: {
      departments: createZeroDepartments(),
      hasPublishedResults: false,
      updatedAt: null,
    },
    stats: {
      publishedEvents: 0,
      approvedParticipants: 0,
      activeDepartments: OFFICIAL_DEPARTMENTS.length,
      issuedCertificates: 0,
    },
    announcements: [],
    categories: PROGRAMME_CATEGORIES.map((category) => ({
      ...category,
      eventCount: 0,
    })),
  };

  const bundle = await queryPublicFestivalBundle();
  if (!bundle) return base;

  if (bundle.settings) {
    base.festival = {
      datesLabel: bundle.settings.dates_label || 'Dates TBA',
      venue: bundle.settings.venue_name || FESTIVAL_INFO.shortVenue,
      schedulePublished: Boolean(bundle.settings.schedule_published),
      registrationState: bundle.settings.registration_state || 'closed',
    };
  }

  base.scoreboard = normalizeStandingsSnapshot(bundle.standings || []);
  base.announcements = (bundle.announcements || []).map((a) => ({
    id: a.id,
    title: a.title,
    summary: a.summary || a.body || '',
    publishedAt: formatIstDateTime(a.published_at),
  }));
  base.categories = normalizeCategoryRows(bundle.categories, bundle.programmes);
  base.stats.publishedEvents = sanitizeCount(
    bundle.stats?.publishedEvents ?? bundle.programmes.length
  );
  base.stats.approvedParticipants = sanitizeCount(bundle.stats?.approvedParticipants ?? 0);
  base.stats.activeDepartments = sanitizeCount(
    bundle.stats?.activeDepartments ?? OFFICIAL_DEPARTMENTS.length
  ) || OFFICIAL_DEPARTMENTS.length;

  return base;
}

/** Events page data contract (supports unlimited future categories & programmes) */
export async function fetchEventsPageData() {
  const base = {
    festival: createBaseFestivalMeta(),
    stats: {
      publishedEvents: 0,
      approvedParticipants: 0,
    },
    categories: PROGRAMME_CATEGORIES.map((category) => ({
      ...category,
      eventCount: 0,
    })),
    programmes: [],
    guidelinesPublished: false,
    guidelines: [],
  };

  const bundle = await queryPublicFestivalBundle();
  if (!bundle) return base;

  const globalRegState = bundle.settings?.registration_state || 'open';
  if (bundle.settings) {
    base.festival = {
      datesLabel: bundle.settings.dates_label || 'Dates TBA',
      venue: bundle.settings.venue_name || FESTIVAL_INFO.shortVenue,
      schedulePublished: Boolean(bundle.settings.schedule_published),
      registrationState: globalRegState,
    };
    base.guidelinesPublished = Boolean(bundle.settings.guidelines_published);
    base.guidelines = Array.isArray(bundle.settings.general_guidelines)
      ? bundle.settings.general_guidelines.map(String)
      : [];
  }

  base.categories = normalizeCategoryRows(bundle.categories, bundle.programmes);
  base.stats.publishedEvents = sanitizeCount(
    bundle.stats?.publishedEvents ?? bundle.programmes.length
  );
  base.stats.approvedParticipants = sanitizeCount(bundle.stats?.approvedParticipants ?? 0);

  const scheduleByProg = new Map();
  bundle.schedules.forEach((s) => {
    if (!scheduleByProg.has(s.programme_id)) {
      scheduleByProg.set(s.programme_id, s);
    }
  });

  base.programmes = await Promise.all(
    bundle.programmes.map(async (p) => {
      const slot = scheduleByProg.get(p.id);
      const thumbBlobUrl = p.thumbnail_storage_path
        ? await resolvePublishedThumbnailUrl(bundle.client, p.thumbnail_storage_path)
        : null;
      const availability = evaluateProgrammeRegistrationWindow(p, globalRegState);

      return {
        id: p.id,
        slug: p.slug,
        name: p.name,
        description: p.description || '',
        categorySlug: p.category_slug,
        categoryName: p.category_name,
        participationType: p.participation_type === 'group' ? 'Group' : 'Individual',
        participationTypeRaw: p.participation_type,
        minGroupSize: p.min_group_size,
        maxGroupSize: p.max_group_size,
        groupSizeLabel:
          p.participation_type === 'group'
            ? `${p.min_group_size}–${p.max_group_size} members`
            : '1 participant',
        eligibility: p.eligibility_notes || 'Enrolled GPC Ezhukone students (CHE, EE, ME)',
        rules: p.rules_text || p.description || 'Official competition rules apply.',
        participantLimit: p.participant_limit,
        capacityCountMode: p.capacity_count_mode || 'entries',
        occupiedCapacity: sanitizeCount(p.occupied_capacity),
        registrationOpensLabel: formatIstDateTime(p.registration_opens_at),
        registrationDeadlineLabel: formatIstDateTime(p.registration_deadline) || 'Until closed by faculty',
        availabilityLabel: availability.label,
        registrationAvailable: availability.available,
        scheduleLabel: slot
          ? `${formatIstDateHeading(slot.starts_at)} · ${formatIstTimeRange(slot.starts_at, slot.ends_at)}`
          : 'Schedule TBA',
        scheduleStatus: slot?.schedule_status || null,
        venue: slot?.venue || p.default_venue || 'Venue TBA',
        isFeatured: Boolean(p.is_featured),
        thumbnailUrl: thumbBlobUrl,
      };
    })
  );

  return base;
}

const POSITION_ORDER = Object.freeze({
  '1st': 1,
  '2nd': 2,
  '3rd': 3,
  grade_a: 4,
  grade_b: 5,
  grade_c: 6,
  special: 7,
});

/** Live Score page data contract (Phase 12 — Authoritative Views) */
export async function fetchLiveScorePageData() {
  const defaultCats = PROGRAMME_CATEGORIES.map((cat) => ({
    slug: cat.slug,
    name: cat.name,
  }));

  const base = {
    festival: createBaseFestivalMeta(),
    stats: {
      publishedEvents: 0,
      approvedParticipants: 0,
    },
    scoreboard: {
      departments: createZeroDepartments(),
      hasPublishedResults: false,
      updatedAt: null,
      realtimeConnected: false,
    },
    categories: defaultCats,
    categoryBreakdown: OFFICIAL_DEPARTMENTS.map((dept) => ({
      code: dept.code,
      name: dept.shortName,
      categoryPoints: Object.fromEntries(defaultCats.map((cat) => [cat.slug, 0])),
      total: 0,
    })),
    recentUpdates: [],
    eventScores: [],
  };

  if (!isSupabaseConfigured()) return base;
  const client = await getSupabaseClient();
  if (!client) return base;

  try {
    const [settingsRes, catsRes, standingsRes, resultsRes, statsRes] = await Promise.all([
      client.from('v_public_festival_settings').select('*').limit(1).maybeSingle(),
      client
        .from('programme_categories')
        .select('slug, name, display_order')
        .eq('availability_status', 'active')
        .order('display_order', { ascending: true })
        .order('name', { ascending: true }),
      client.from('v_public_department_standings').select('*'),
      client.from('v_public_results').select('*').order('published_at', { ascending: false }),
      client.rpc('public_get_homepage_festival_stats'),
    ]);

    if (standingsRes.error && resultsRes.error) {
      return { ...base, backendError: standingsRes.error.code !== 'PGRST205' };
    }

    if (settingsRes.data) {
      base.festival = {
        datesLabel: settingsRes.data.dates_label || 'Dates TBA',
        venue: settingsRes.data.venue_name || FESTIVAL_INFO.shortVenue,
        schedulePublished: Boolean(settingsRes.data.schedule_published),
        registrationState: settingsRes.data.registration_state || 'closed',
      };
    }

    base.stats.publishedEvents = sanitizeCount(statsRes.data?.publishedEvents ?? 0);
    base.stats.approvedParticipants = sanitizeCount(statsRes.data?.approvedParticipants ?? 0);

    const categories =
      Array.isArray(catsRes.data) && catsRes.data.length > 0
        ? catsRes.data.map((c) => ({ slug: c.slug, name: c.name }))
        : defaultCats;
    base.categories = categories;

    const standings = normalizeStandingsSnapshot(standingsRes.data || []);
    base.scoreboard = {
      ...standings,
      realtimeConnected: true,
    };

    const pubRows = Array.isArray(resultsRes.data) ? resultsRes.data : [];
    const deptByCode = new Map(OFFICIAL_DEPARTMENTS.map((d) => [d.code, d]));

    // Build category breakdown + event-wise score ledger from published results
    const catTotalsByDept = Object.fromEntries(
      OFFICIAL_DEPARTMENTS.map((d) => [
        d.code,
        Object.fromEntries(categories.map((c) => [c.slug, 0])),
      ])
    );

    const eventMap = new Map();

    pubRows.forEach((row) => {
      const code = String(row.department_code || '').toUpperCase();
      if (!catTotalsByDept[code]) return;
      const pts = row.counts_toward_department_total === false ? 0 : sanitizeCount(row.awarded_points);

      const catSlug = row.category_slug || '';
      if (catSlug && Object.prototype.hasOwnProperty.call(catTotalsByDept[code], catSlug)) {
        catTotalsByDept[code][catSlug] += pts;
      }

      const key = row.programme_id || row.programme_name;
      if (!eventMap.has(key)) {
        eventMap.set(key, {
          programmeId: row.programme_id,
          eventName: row.programme_name,
          categoryName: row.category_name || 'General',
          CHE: 0,
          EE: 0,
          ME: 0,
          publishedAt: row.published_at,
        });
      }
      const ev = eventMap.get(key);
      ev[code] = (ev[code] || 0) + pts;
    });

    const totalByDept = Object.fromEntries(standings.departments.map((d) => [d.code, d.points]));
    base.categoryBreakdown = OFFICIAL_DEPARTMENTS.map((dept) => ({
      code: dept.code,
      name: dept.shortName,
      categoryPoints: catTotalsByDept[dept.code],
      total: sanitizeCount(totalByDept[dept.code]),
    }));

    base.recentUpdates = pubRows.slice(0, 8).map((row) => {
      const dept = deptByCode.get(row.department_code);
      return {
        eventName: `${row.programme_name} — ${row.position_label}`,
        departmentName: `${dept ? dept.shortName : row.department_code} (${row.public_winner_display})`,
        points: row.counts_toward_department_total === false ? 0 : sanitizeCount(row.awarded_points),
        publishedAt: formatIstDateTime(row.published_at),
      };
    });

    base.eventScores = Array.from(eventMap.values());
    return base;
  } catch {
    return { ...base, backendError: true };
  }
}

/** Results page data contract (Phase 12 — Published Results Only, Zero PRN/Email Leaks) */
export async function fetchResultsPageData() {
  const defaultCats = PROGRAMME_CATEGORIES.map((cat) => ({
    slug: cat.slug,
    name: cat.name,
    icon: cat.icon,
  }));

  const base = {
    festival: createBaseFestivalMeta(),
    stats: {
      publishedEvents: 0,
      approvedParticipants: 0,
    },
    scoreboard: {
      departments: createZeroDepartments(),
      hasPublishedResults: false,
      updatedAt: null,
    },
    categories: defaultCats,
    departments: OFFICIAL_DEPARTMENTS,
    results: [],
  };

  if (!isSupabaseConfigured()) return base;
  const client = await getSupabaseClient();
  if (!client) return base;

  try {
    const [settingsRes, catsRes, standingsRes, resultsRes, statsRes] = await Promise.all([
      client.from('v_public_festival_settings').select('*').limit(1).maybeSingle(),
      client
        .from('programme_categories')
        .select('slug, name, icon_path, display_order')
        .eq('availability_status', 'active')
        .order('display_order', { ascending: true })
        .order('name', { ascending: true }),
      client.from('v_public_department_standings').select('*'),
      client.from('v_public_results').select('*').order('published_at', { ascending: false }),
      client.rpc('public_get_homepage_festival_stats'),
    ]);

    if (standingsRes.error && resultsRes.error) {
      return { ...base, backendError: standingsRes.error.code !== 'PGRST205' };
    }

    if (settingsRes.data) {
      base.festival = {
        datesLabel: settingsRes.data.dates_label || 'Dates TBA',
        venue: settingsRes.data.venue_name || FESTIVAL_INFO.shortVenue,
        schedulePublished: Boolean(settingsRes.data.schedule_published),
        registrationState: settingsRes.data.registration_state || 'closed',
      };
    }

    base.stats.publishedEvents = sanitizeCount(statsRes.data?.publishedEvents ?? 0);
    base.stats.approvedParticipants = sanitizeCount(statsRes.data?.approvedParticipants ?? 0);
    base.scoreboard = normalizeStandingsSnapshot(standingsRes.data || []);

    if (Array.isArray(catsRes.data) && catsRes.data.length > 0) {
      base.categories = catsRes.data.map((c) => ({
        slug: c.slug,
        name: c.name,
        icon: String(c.icon_path || 'assets/icons/trophy.svg').replace(/^\/+/, ''),
      }));
    }

    // Group published rows by programme while keeping public-safe fields only
    const byProgramme = new Map();
    (resultsRes.data || []).forEach((row) => {
      const key = row.programme_id || row.programme_name;
      if (!byProgramme.has(key)) {
        byProgramme.set(key, {
          programmeId: row.programme_id,
          eventName: row.programme_name,
          categorySlug: row.category_slug,
          categoryName: row.category_name || 'General',
          participationType: row.participation_type === 'group' ? 'Group' : 'Individual',
          participationTypeRaw: row.participation_type === 'group' ? 'group' : 'individual',
          publishedAt: row.published_at,
          publishedAtLabel: formatIstDateTime(row.published_at),
          placements: [],
        });
      }
      const group = byProgramme.get(key);
      const posOrder = POSITION_ORDER[row.position_code] || 99;
      group.placements.push({
        position: posOrder,
        positionCode: row.position_code,
        positionLabel: row.position_label,
        winnerName: row.public_winner_display,
        teamName: row.participation_type === 'group' ? row.public_winner_display : null,
        departmentCode: row.department_code,
        points: row.counts_toward_department_total === false ? 0 : sanitizeCount(row.awarded_points),
        publishedAtLabel: formatIstDateTime(row.published_at),
      });
    });

    byProgramme.forEach((item) => {
      item.placements.sort((a, b) => a.position - b.position);
    });

    base.results = Array.from(byProgramme.values());
    return base;
  } catch {
    return { ...base, backendError: true };
  }
}

/** Gallery page data contract (Connected to `v_public_gallery` + RLS `gallery-media` Storage) */
export async function fetchGalleryPageData() {
  const base = {
    stats: {
      photos: 0,
      videos: 0,
      albums: 0,
      eventsCovered: 0,
    },
    items: [],
  };

  if (!isSupabaseConfigured()) return base;
  const client = await getSupabaseClient();
  if (!client) return base;

  try {
    const { data, error } = await client
      .from('v_public_gallery')
      .select('*')
      .order('display_order', { ascending: true })
      .order('published_at', { ascending: false })
      .limit(120);

    if (error || !Array.isArray(data) || data.length === 0) return base;

    const albumSet = new Set();
    const progSet = new Set();
    let photos = 0;
    let videos = 0;

    const items = await Promise.all(
      data.map(async (row) => {
        if (row.album_id) albumSet.add(row.album_id);
        if (row.programme_id) progSet.add(row.programme_id);
        let mediaUrl = row.external_video_url || null;
        if (row.media_type === 'photo') {
          photos += 1;
          if (row.storage_object_path) {
            try {
              const { data: blob } = await client.storage.from('gallery-media').download(row.storage_object_path);
              if (blob) mediaUrl = URL.createObjectURL(blob);
            } catch {
              mediaUrl = null;
            }
          }
        } else {
          videos += 1;
        }
        return {
          id: row.id,
          type: row.media_type,
          title: row.title,
          caption: row.caption || '',
          category: row.category_slug || 'other',
          albumTitle: row.album_title || null,
          url: mediaUrl,
          publishedAt: formatIstDateTime(row.published_at),
        };
      })
    );

    return {
      stats: {
        photos,
        videos,
        albums: albumSet.size,
        eventsCovered: progSet.size,
      },
      items,
    };
  } catch {
    return base;
  }
}

/** About page data contract */
export async function fetchAboutPageData() {
  const base = {
    stats: {
      publishedEvents: 0,
      approvedParticipants: 0,
      activeDepartments: OFFICIAL_DEPARTMENTS.length,
      festivalCount: 1,
    },
    departments: OFFICIAL_DEPARTMENTS,
  };

  if (!isSupabaseConfigured()) return base;
  try {
    const client = await getSupabaseClient();
    if (!client) return base;
    const { data } = await client.rpc('public_get_homepage_festival_stats');
    if (data) {
      base.stats.publishedEvents = sanitizeCount(data.publishedEvents);
      base.stats.approvedParticipants = sanitizeCount(data.approvedParticipants);
    }
  } catch {
    // Keep clean zero counters
  }
  return base;
}

/** Schedule page data contract (Asia/Kolkata grouping & rescheduled/cancelled indicators) */
export async function fetchSchedulePageData() {
  const base = {
    dates: [],
    categories: PROGRAMME_CATEGORIES.map((cat) => ({
      slug: cat.slug,
      name: cat.name,
    })),
    venues: [],
    items: [],
  };

  if (!isSupabaseConfigured()) return base;
  try {
    const client = await getSupabaseClient();
    if (!client) return base;

    const [{ data: cats }, { data: schedRows, error }] = await Promise.all([
      client
        .from('programme_categories')
        .select('slug, name, display_order')
        .eq('availability_status', 'active')
        .order('display_order', { ascending: true }),
      client.from('v_public_schedules').select('*').order('starts_at', { ascending: true }),
    ]);

    if (Array.isArray(cats) && cats.length > 0) {
      base.categories = cats.map((c) => ({ slug: c.slug, name: c.name }));
    }

    if (error || !Array.isArray(schedRows) || schedRows.length === 0) {
      return base;
    }

    const dateMap = new Map();
    const venueSet = new Set();

    base.items = schedRows.map((row) => {
      const dateId = row.schedule_date_ist || formatIstDateId(row.starts_at);
      const dateLabel = formatIstDateHeading(row.starts_at);
      if (dateId && !dateMap.has(dateId)) {
        dateMap.set(dateId, { id: dateId, label: dateLabel });
      }
      if (row.venue) venueSet.add(row.venue);

      const rawStatus = String(row.schedule_status || 'scheduled');
      const statusLabel = rawStatus.charAt(0).toUpperCase() + rawStatus.slice(1);

      return {
        id: row.id,
        programmeId: row.programme_id,
        programmeSlug: row.programme_slug,
        eventName: row.programme_name,
        participationType: row.participation_type === 'group' ? 'Group' : 'Individual',
        categorySlug: row.category_slug,
        categoryName: row.category_name,
        dateId,
        dateLabel,
        timeLabel: formatIstTimeRange(row.starts_at, row.ends_at),
        venue: row.venue,
        status: statusLabel,
        statusRaw: rawStatus,
        previousTimeLabel: row.previous_starts_at ? formatIstDateTime(row.previous_starts_at) : null,
        previousVenue: row.previous_venue || null,
        rescheduleReason: row.reschedule_reason || null,
      };
    });

    base.dates = Array.from(dateMap.values());
    base.venues = Array.from(venueSet).sort();
    return base;
  } catch {
    return base;
  }
}

/** Announcements page data contract (Connected to `v_public_announcements`) */
export async function fetchAnnouncementsPageData() {
  const base = {
    categories: ['All', 'General', 'Registration', 'Schedule', 'Results'],
    announcements: [],
  };

  if (!isSupabaseConfigured()) return base;
  const client = await getSupabaseClient();
  if (!client) return base;

  try {
    const { data, error } = await client
      .from('v_public_announcements')
      .select('*')
      .order('published_at', { ascending: false })
      .limit(100);

    if (error || !Array.isArray(data)) return base;

    return {
      ...base,
      announcements: data.map((a) => ({
        id: a.id,
        title: a.title,
        summary: a.summary || '',
        body: a.body || a.summary || '',
        category: a.category ? a.category.charAt(0).toUpperCase() + a.category.slice(1) : 'General',
        priority: a.priority || 'normal',
        publishedAt: formatIstDateTime(a.published_at),
      })),
    };
  } catch {
    return base;
  }
}

/**
 * Narrowly scoped Realtime subscription for published `programmes` and `programme_schedules`
 * (Section 19: zero polling loops; automatic cleanup on pagehide).
 */
export async function subscribePublicFestivalUpdates(onRefresh) {
  if (!isSupabaseConfigured() || typeof onRefresh !== 'function') return () => {};
  const client = await getSupabaseClient();
  if (!client || typeof client.channel !== 'function') return () => {};

  let timer = null;
  const trigger = () => {
    if (timer) window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      onRefresh();
    }, 600);
  };

  const channel = client
    .channel(`sarvam-public-festival-${Math.random().toString(36).slice(2, 8)}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'programmes' }, trigger)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'programme_schedules' }, trigger)
    .subscribe();

  const cleanup = () => {
    if (timer) window.clearTimeout(timer);
    try {
      client.removeChannel(channel);
    } catch {
      // Ignore disconnect errors on navigation
    }
  };

  window.addEventListener('pagehide', cleanup, { once: true });
  return cleanup;
}
