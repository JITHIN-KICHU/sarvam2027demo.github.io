/**
 * SARVAM 2027 — Shared Motion & Numerical Transition Controller (Phase 06)
 * Lightweight native IntersectionObserver reveals + requestAnimationFrame integer
 * counter transitions for future live scores and real statistics.
 *
 * - Zero external animation libraries.
 * - Full prefers-reduced-motion compliance.
 * - Never invents values or animates static zero states unnecessarily.
 * - Never applies decorative scroll reveals to Admin tables or bulk student rows.
 */

const activeNumberAnimations = new WeakMap();

/**
 * Returns true if the user's OS/browser requests reduced motion.
 * @returns {boolean}
 */
export function prefersReducedMotion() {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/**
 * Smoothly animates an integer statistic or department score from its previous
 * actual value to a newly received actual integer value using requestAnimationFrame.
 *
 * - Cancels any in-flight animation on the same element if a newer value arrives.
 * - Immediately updates without animating if reduced motion is enabled or values match.
 * - Preserves trailing unit child nodes (e.g., `<span class="podium-unit"> pts</span>`).
 *
 * @param {HTMLElement|null} element
 * @param {number} nextRawValue
 * @param {{ duration?: number, suffixNode?: Node|null }} [options]
 */
export function animateNumber(element, nextRawValue, options = {}) {
  if (!element) return;

  const target = Number.isFinite(Number(nextRawValue))
    ? Math.max(0, Math.floor(Number(nextRawValue)))
    : 0;

  const prevStored = element.dataset.motionValue;
  const previous = prevStored !== undefined ? Number(prevStored) : target;

  // Cancel any ongoing animation on this element when newer values arrive
  const existingFrame = activeNumberAnimations.get(element);
  if (existingFrame) {
    window.cancelAnimationFrame(existingFrame);
    activeNumberAnimations.delete(element);
  }

  const writeValue = (num) => {
    if (options.suffixNode) {
      element.textContent = String(num);
      element.appendChild(options.suffixNode);
    } else {
      element.textContent = String(num);
    }
  };

  element.dataset.motionValue = String(target);

  // Skip animation when values are equal (e.g. initial zero -> zero) or reduced motion requested
  if (previous === target || prefersReducedMotion()) {
    writeValue(target);
    return;
  }

  const duration = Math.min(900, Math.max(220, options.duration || 520));
  const startTime = performance.now();

  function step(now) {
    const elapsed = now - startTime;
    const progress = Math.min(1, elapsed / duration);
    // Smooth ease-out cubic curve
    const eased = 1 - Math.pow(1 - progress, 3);
    const current = Math.round(previous + (target - previous) * eased);
    writeValue(current);

    if (progress < 1) {
      const frameId = window.requestAnimationFrame(step);
      activeNumberAnimations.set(element, frameId);
    } else {
      writeValue(target);
      activeNumberAnimations.delete(element);
    }
  }

  const frameId = window.requestAnimationFrame(step);
  activeNumberAnimations.set(element, frameId);
}

/**
 * Smoothly updates a GPU-composited progress bar (`scaleX`) for future score bars.
 * @param {HTMLElement|null} barEl
 * @param {number} ratio Value between 0 and 1
 */
export function animateProgressBar(barEl, ratio) {
  if (!barEl) return;
  const clamped = Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0;
  barEl.style.transform = `scaleX(${clamped})`;
}

const PUBLIC_REVEAL_SELECTORS = [
  '.stats-strip',
  '.category-card',
  '.podium-card',
  '.stat-card',
  '.objective-card',
  '.dept-card',
  '.info-card',
  '.announcements-card',
  '.guidelines-card',
  '.filter-bar',
];

const STUDENT_REVEAL_SELECTORS = [
  '.student-identity-card',
  '.stat-tile',
  '.portal-card',
  '.portal-cta-banner',
  '.portal-highlight-card',
];

/**
 * Initializes the shared IntersectionObserver scroll-reveal system once per page.
 * Progressive enhancement: content stays visible if JS fails or reduced motion is enabled.
 * Strictly skipped on Faculty Admin pages and Auth pages.
 *
 * @param {{ scope?: 'public' | 'student' | 'admin' }} [options]
 */
export function initMotionSystem(options = {}) {
  const { scope = 'public' } = options;

  // Detect browser back/forward navigation to avoid replaying long entrances
  try {
    const navEntries = performance.getEntriesByType('navigation');
    if (navEntries && navEntries[0] && navEntries[0].type === 'back_forward') {
      document.body.classList.add('motion-repeat');
    }
  } catch {
    // Ignore unsupported Navigation Timing API
  }

  // Do not apply scroll reveals on Admin pages, Auth pages, or reduced motion
  if (
    scope === 'admin' ||
    document.body.classList.contains('admin-page') ||
    document.body.classList.contains('auth-page') ||
    prefersReducedMotion() ||
    typeof IntersectionObserver === 'undefined'
  ) {
    return;
  }

  const selectors = scope === 'student' ? STUDENT_REVEAL_SELECTORS : PUBLIC_REVEAL_SELECTORS;
  const candidates = new Set();

  document.querySelectorAll('[data-motion="reveal"]').forEach((el) => candidates.add(el));
  selectors.forEach((sel) => {
    document.querySelectorAll(sel).forEach((el) => candidates.add(el));
  });

  if (candidates.size === 0) return;

  document.documentElement.classList.add('js-motion');

  const viewportHeight = window.innerHeight || 800;
  const toObserve = [];
  let belowFoldIndex = 0;

  candidates.forEach((el) => {
    if (el.dataset.motionBound === 'true') return;
    el.dataset.motionBound = 'true';
    el.setAttribute('data-motion', 'reveal');

    const rect = el.getBoundingClientRect();
    // Elements already in the initial viewport reveal immediately without hiding
    if (rect.top < viewportHeight * 0.96) {
      el.classList.add('is-revealed');
    } else {
      const delayMs = (belowFoldIndex % 4) * 55;
      el.style.setProperty('--motion-delay', `${delayMs}ms`);
      belowFoldIndex += 1;
      toObserve.push(el);
    }
  });

  if (toObserve.length === 0) return;

  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('is-revealed');
        observer.unobserve(entry.target);
      });
    },
    {
      threshold: 0.08,
      rootMargin: '0px 0px -24px 0px',
    }
  );

  toObserve.forEach((el) => observer.observe(el));

  // Safety guarantee: never leave any element hidden if an edge-case viewport skips intersection
  window.setTimeout(() => {
    toObserve.forEach((el) => {
      if (!el.classList.contains('is-revealed')) {
        const rect = el.getBoundingClientRect();
        if (rect.top < (window.innerHeight || 900) + 120) {
          el.classList.add('is-revealed');
          observer.unobserve(el);
        }
      }
    });
  }, 1400);
}
