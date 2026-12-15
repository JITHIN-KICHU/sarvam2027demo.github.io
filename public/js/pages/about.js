/**
 * SARVAM 2027 — About Page Controller
 * Populates dynamic aggregate statistics (0 events, 0 unique approved participants,
 * 3 configured departments, 1 festival), festival objectives, and participating departments.
 */

import { FESTIVAL_OBJECTIVES } from '../config.js';
import { fetchAboutPageData, sanitizeCount } from '../data-service.js';
import { initPublicShell } from '../shared-nav.js';
import { createEl } from '../ui.js';

function renderObjectives(container) {
  if (!container) return;
  const fragment = document.createDocumentFragment();

  FESTIVAL_OBJECTIVES.forEach((obj) => {
    const card = createEl('div', { className: 'objective-card' });
    const iconWrap = createEl('span', { className: 'objective-icon', attrs: { 'aria-hidden': 'true' } });
    iconWrap.appendChild(createEl('img', { attrs: { src: obj.icon, alt: '', width: '20', height: '20' } }));

    const body = createEl('div');
    body.append(
      createEl('h3', { className: 'objective-title', text: obj.title }),
      createEl('p', { className: 'objective-copy', text: obj.description })
    );

    card.append(iconWrap, body);
    fragment.appendChild(card);
  });

  container.replaceChildren(fragment);
}

function renderDepartments(container, departments) {
  if (!container) return;
  const fragment = document.createDocumentFragment();

  departments.forEach((dept) => {
    const card = createEl('article', { className: 'podium-card' });
    const wrap = createEl('div', { className: 'podium-dept-wrap' });
    wrap.append(
      createEl('span', { className: 'podium-badge', text: dept.code }),
      createEl('h3', { className: 'podium-dept-name', text: dept.name })
    );
    card.append(
      wrap,
      createEl('p', { className: 'podium-unit', text: 'Participating Department' })
    );
    fragment.appendChild(card);
  });

  container.replaceChildren(fragment);
}

async function initAboutPage() {
  initPublicShell();
  renderObjectives(document.getElementById('about-objectives-grid'));

  try {
    const data = await fetchAboutPageData();
    const evEl = document.getElementById('about-events-count');
    const partEl = document.getElementById('about-participants-count');
    const deptEl = document.getElementById('about-departments-count');
    const festEl = document.getElementById('about-festival-count');

    if (evEl) evEl.textContent = String(sanitizeCount(data.stats.publishedEvents));
    if (partEl) partEl.textContent = String(sanitizeCount(data.stats.approvedParticipants));
    if (deptEl) deptEl.textContent = String(sanitizeCount(data.stats.activeDepartments));
    if (festEl) festEl.textContent = String(sanitizeCount(data.stats.festivalCount));

    renderDepartments(document.getElementById('about-departments-grid'), data.departments);
  } catch {
    // Default static 0/0/3/1 values remain safely rendered in HTML
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initAboutPage, { once: true });
} else {
  initAboutPage();
}
