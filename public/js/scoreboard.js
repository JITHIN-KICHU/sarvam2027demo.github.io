/**
 * SARVAM 2027 — Shared Department Scoreboard Renderer
 * Used by both desktop and mobile layouts via responsive CSS.
 * Enforces RES-09: zero initial totals and tie-aware standings (no false ranks).
 */

import { sanitizeCount } from './data-service.js';
import { animateNumber } from './motion.js';
import { createEl } from './ui.js';

const previousDepartmentScores = new WeakMap();

/**
 * Computes tie-aware department standings.
 * When no official results have been published (or all scores are 0),
 * rank is null so no unsupported 1st/2nd/3rd placement is implied.
 *
 * @param {Array<{code: string, name: string, shortName: string, points: number}>} departments
 * @param {boolean} hasPublishedResults
 */
export function computeStandings(departments, hasPublishedResults) {
  const normalized = departments.map((dept) => ({
    ...dept,
    points: sanitizeCount(dept.points),
  }));

  const anyPositiveScore = normalized.some((dept) => dept.points > 0);
  if (!hasPublishedResults || !anyPositiveScore) {
    return normalized.map((dept) => ({
      ...dept,
      rank: null,
    }));
  }

  const sorted = [...normalized].sort((a, b) => {
    if (b.points !== a.points) return b.points - a.points;
    return a.code.localeCompare(b.code);
  });

  let currentRank = 1;
  const ranked = sorted.map((dept, index) => {
    if (index > 0 && dept.points < sorted[index - 1].points) {
      currentRank = index + 1;
    }
    return {
      ...dept,
      rank: currentRank,
    };
  });

  const rankCounts = new Map();
  ranked.forEach((d) => rankCounts.set(d.rank, (rankCounts.get(d.rank) || 0) + 1));

  return ranked.map((dept) => ({
    ...dept,
    isTied: (rankCounts.get(dept.rank) || 0) > 1,
  }));
}

const MEDAL_ASSETS = Object.freeze({
  1: { src: 'assets/medals/gold.png', label: '1st place medal' },
  2: { src: 'assets/medals/silver.png', label: '2nd place medal' },
  3: { src: 'assets/medals/bronze.png', label: '3rd place medal' },
});

/**
 * Renders the three-department scoreboard cleanly into the container.
 * Uses supplied medal PNGs only when official non-zero rankings exist.
 *
 * @param {HTMLElement | null} container
 * @param {HTMLElement | null} statusEl
 * @param {{departments: Array, hasPublishedResults: boolean, updatedAt: string | null}} scoreboardData
 */
export function renderScoreboard(container, statusEl, scoreboardData) {
  if (!container) return;

  const standings = computeStandings(
    scoreboardData.departments,
    Boolean(scoreboardData.hasPublishedResults)
  );

  const prevScores = previousDepartmentScores.get(container) || new Map();
  const nextScores = new Map();
  const fragment = document.createDocumentFragment();

  standings.forEach((dept) => {
    const item = createEl('div', {
      className: 'dept-item',
      role: 'listitem',
    });

    const medal = dept.rank !== null ? MEDAL_ASSETS[dept.rank] : null;
    let badgeEl;

    if (medal) {
      badgeEl = createEl('img', {
        className: 'dept-medal',
        attrs: {
          src: medal.src,
          alt: `${dept.name} — ${medal.label}`,
          width: '44',
          height: '46',
        },
      });
    } else {
      badgeEl = createEl('span', {
        className: 'dept-badge',
        text: dept.code,
        attrs: {
          'aria-label': `${dept.name} (${dept.code})`,
        },
      });
    }

    const info = createEl('div', { className: 'dept-info' });
    const nameEl = createEl('div', {
      className: 'dept-name',
      text: dept.shortName,
    });
    const prevVal = prevScores.has(dept.code) ? prevScores.get(dept.code) : dept.points;
    const scoreEl = createEl('div', {
      className: 'dept-score',
      text: String(prevVal),
      attrs: { 'aria-label': `${dept.points} points`, 'data-motion-value': String(prevVal) },
    });
    nextScores.set(dept.code, dept.points);
    animateNumber(scoreEl, dept.points);

    info.append(nameEl, scoreEl);
    item.append(badgeEl, info);
    fragment.appendChild(item);
  });

  previousDepartmentScores.set(container, nextScores);
  container.replaceChildren(fragment);

  if (statusEl) {
    const hasTie = standings.some((d) => d.isTied);
    const connNote =
      scoreboardData.connectionStatus === 'offline'
        ? ' • Offline (last saved scores)'
        : scoreboardData.connectionStatus === 'disconnected'
          ? ' • Reconnecting...'
          : scoreboardData.connectionStatus === 'connected'
            ? ' • Live'
            : '';

    if (scoreboardData.hasPublishedResults && scoreboardData.updatedAt) {
      const tieNote = hasTie ? ' • Tied standings (no tie-breaker applied)' : '';
      statusEl.textContent = `Updated ${scoreboardData.updatedAt}${tieNote}${connNote}`;
    } else if (scoreboardData.hasPublishedResults) {
      const tieNote = hasTie ? 'Tied standings — no tie-breaker applied' : 'Official published standings';
      statusEl.textContent = `${tieNote}${connNote}`;
    } else {
      statusEl.textContent = `All departments start at 0 until official results are published.${connNote}`;
    }
  }
}

/**
 * Renders the 3-department standing cards for Live Score & Results pages.
 * Keeps all three cards on an equal neutral level when scores are tied at 0;
 * uses supplied medal PNGs and elevates a sole 1st-place leader only when
 * official non-zero published rankings exist.
 *
 * @param {HTMLElement | null} container
 * @param {{departments: Array, hasPublishedResults: boolean}} scoreboardData
 */
export function renderDepartmentPodium(container, scoreboardData) {
  if (!container) return;

  const standings = computeStandings(
    scoreboardData.departments,
    Boolean(scoreboardData.hasPublishedResults)
  );

  // Only highlight a sole leader if rank 1 is unique (no tie for 1st)
  const rank1Count = standings.filter((d) => d.rank === 1).length;
  const hasSoleLeader = rank1Count === 1;

  // On desktop podium order (2nd, 1st, 3rd) only when ranked; otherwise CHE, EE, ME
  const displayOrder =
    hasSoleLeader && standings.length === 3
      ? [standings[1], standings[0], standings[2]]
      : standings;

  const prevScores = previousDepartmentScores.get(container) || new Map();
  const nextScores = new Map();
  const fragment = document.createDocumentFragment();

  displayOrder.forEach((dept) => {
    const isLeader = hasSoleLeader && dept.rank === 1;
    const card = createEl('article', {
      className: isLeader ? 'podium-card podium-card--leader' : 'podium-card',
    });

    const deptWrap = createEl('div', { className: 'podium-dept-wrap' });
    const medal = dept.rank !== null ? MEDAL_ASSETS[dept.rank] : null;
    let badgeEl;

    if (medal) {
      badgeEl = createEl('img', {
        className: 'podium-medal',
        attrs: {
          src: medal.src,
          alt: `${dept.name} — ${medal.label}`,
          width: '46',
          height: '48',
        },
      });
    } else {
      badgeEl = createEl('span', {
        className: 'podium-badge',
        text: dept.code,
        attrs: { 'aria-label': `${dept.name} (${dept.code})` },
      });
    }

    const nameEl = createEl('h3', {
      className: 'podium-dept-name',
      text: dept.shortName,
    });

    deptWrap.append(badgeEl, nameEl);

    const scoreWrap = createEl('div');
    const prevVal = prevScores.has(dept.code) ? prevScores.get(dept.code) : dept.points;
    const scoreEl = createEl('p', {
      className: 'podium-score',
      text: String(prevVal),
      attrs: { 'data-motion-value': String(prevVal) },
    });
    const unitEl = createEl('span', {
      className: 'podium-unit',
      text: ' pts',
    });
    scoreEl.appendChild(unitEl);
    nextScores.set(dept.code, dept.points);
    animateNumber(scoreEl, dept.points, { suffixNode: unitEl });
    scoreWrap.appendChild(scoreEl);

    card.append(deptWrap, scoreWrap);
    fragment.appendChild(card);
  });

  previousDepartmentScores.set(container, nextScores);
  container.replaceChildren(fragment);
}
