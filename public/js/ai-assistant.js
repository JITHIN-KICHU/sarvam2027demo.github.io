/**
 * SARVAM 2027 — "May I Help You?" Shared AI Assistant Interface (Phase 15)
 * Centralized component mounted on all public website pages and non-sensitive
 * student portal pages. Excluded from student auth, admin login/MFA, admin
 * dashboard, and sensitive password/security pages.
 *
 * SECURITY & INTEGRATION BOUNDARY:
 * - Connects strictly to the server-side `ai-assistant` Edge Function (Gemini API).
 * - Never exposes Gemini API keys in browser JavaScript.
 * - Never sends auth tokens, passwords, OTPs, PRNs, emails, or private student PII.
 * - Never persists conversation data in localStorage or sessionStorage.
 * - Renders responses via `textContent` only (never executes AI-generated HTML/scripts).
 * - Clearly labels official Public FAQ fallbacks when Gemini is offline/unavailable.
 */

import { invokeEdgeFunction, isSupabaseConfigured } from './supabase-client.js';
import { createEl } from './ui.js';

export const SUGGESTED_QUESTIONS = Object.freeze([
  'What are the upcoming events?',
  'How can I register for a programme?',
  'Show me the live scores.',
  'Where can I view the results?',
  'How can I download my certificate?',
  'What is the festival schedule?',
  'How can I reset my password?',
]);

const WELCOME_MESSAGE =
  'Welcome to SARVAM 2027! Ask in English or Malayalam about public festival events, schedules, venues, live scores, results, or how to use the portal. Please never enter passwords, OTPs, or private student details here.';

function detectLocalSensitiveInput(text) {
  if (/(sb_secret_|AIza[0-9A-Za-z_-]{20,}|xkeysib-|xsmtpsib-|eyJ[A-Za-z0-9_-]{20,})/i.test(text)) {
    return 'API keys or tokens cannot be submitted to the festival assistant.';
  }
  if (/(my\s+password\s+is|password\s*[:=]\s*\S+|otp\s*(code)?\s*(is|:|=)\s*\d{4,8})/i.test(text)) {
    return 'For your privacy, never enter passwords or OTP codes here. Use Student Login or Forgot Password directly.';
  }
  return null;
}

function getLocalPublicFaqFallback(text) {
  const q = String(text || '').toLowerCase();
  if (/register|registration/i.test(q)) {
    return 'Sign in through Student Login using your PRN and password, then open Available Programmes during an active registration window.';
  }
  if (/certificate/i.test(q)) {
    return 'Approved and published certificates can be previewed and downloaded privately in Student Portal → My Certificates after signing in.';
  }
  if (/password|otp|reset|forgot/i.test(q)) {
    return 'Use Forgot Password on the Student Login page to recover access via your registered email, or open Profile → Privacy & Security after signing in.';
  }
  if (/score|standing|lead/i.test(q)) {
    return 'Check real-time official standings for CHE, EE, and ME on the Live Score page.';
  }
  if (/result|winner/i.test(q)) {
    return 'View faculty-approved official placements on the Results page, or personal points in Student Portal → My Scores.';
  }
  if (/schedule|venue|date|time/i.test(q)) {
    return 'Published event dates, IST timings, and campus venues are listed on the Event Schedule page.';
  }
  return 'Browse Events, Event Schedule, Live Score, Results, and Announcements from the main menu, or sign in via Student Login for personal participation details.';
}

function makeSvg(paths, size = 20) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  paths.forEach((d) => {
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  });
  return svg;
}

/**
 * Reusable AI sparkle SVG icon (primary 4-point star + secondary accent sparkle).
 * @param {number} [size=19]
 */
function makeSparkleIcon(size = 19) {
  return makeSvg(
    [
      'M12 3l1.85 5.15L19 10l-5.15 1.85L12 17l-1.85-5.15L5 10l5.15-1.85L12 3Z',
      'M19 3v3M17.5 4.5h3',
      'M5 17v2.5M3.75 18.25h2.5',
    ],
    size
  );
}

/**
 * Sanitizes a user question before rendering or future server-side submission.
 * @param {string} rawText
 * @returns {string}
 */
export function sanitizeAssistantPrompt(rawText) {
  return String(rawText || '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim()
    .slice(0, 300);
}

/**
 * Sends a sanitized public festival question to the server-side `ai-assistant` Edge Function.
 * Never attaches auth tokens, student profiles, PRNs, or secrets.
 *
 * @param {string} rawMessage
 * @param {{ page?: string, history?: Array<{ role: string, text: string }> }} [context]
 * @returns {Promise<{ ok: boolean, code: string, source: string, title: string, message: string, reply?: string, fallbackFaq?: string }>}
 */
export async function submitAssistantMessage(rawMessage, context = {}) {
  const sanitized = sanitizeAssistantPrompt(rawMessage);
  if (!sanitized) {
    return {
      ok: false,
      code: 'EMPTY_MESSAGE',
      source: 'validation',
      title: 'Empty Question',
      message: 'Please enter a festival question before sending.',
    };
  }

  const blockedReason = detectLocalSensitiveInput(sanitized);
  if (blockedReason) {
    return {
      ok: false,
      code: 'SENSITIVE_DATA_BLOCKED',
      source: 'privacy_guard',
      title: 'Private Information Blocked',
      message: blockedReason,
    };
  }

  if (!isSupabaseConfigured()) {
    return {
      ok: false,
      code: 'SERVICE_UNAVAILABLE',
      source: 'public_faq',
      title: 'Official Public FAQ (AI Assistant Offline)',
      message: 'The live Gemini assistant endpoint is currently unavailable. Showing verified festival FAQ guidance instead.',
      fallbackFaq: getLocalPublicFaqFallback(sanitized),
    };
  }

  const safeHistory = Array.isArray(context.history)
    ? context.history.slice(-4).map((t) => ({
        role: t.role === 'model' ? 'model' : 'user',
        text: sanitizeAssistantPrompt(t.text),
      }))
    : [];

  const res = await invokeEdgeFunction(
    'ai-assistant',
    {
      message: sanitized,
      history: safeHistory,
      page: typeof context.page === 'string' ? context.page.slice(0, 80) : '/',
    },
    { timeoutMs: 16000 }
  );

  if (res.ok && res.data?.reply) {
    return {
      ok: true,
      code: 'OK',
      source: res.data.source || 'gemini_ai',
      title: 'SARVAM AI',
      message: '',
      reply: String(res.data.reply),
    };
  }

  if (res.code === 'SENSITIVE_DATA_BLOCKED') {
    return {
      ok: false,
      code: 'SENSITIVE_DATA_BLOCKED',
      source: 'privacy_guard',
      title: 'Private Information Blocked',
      message: res.message,
    };
  }

  return {
    ok: false,
    code: res.code || 'SERVICE_UNAVAILABLE',
    source: 'public_faq',
    title: 'Official Public FAQ (AI Service Temporarily Unavailable)',
    message: res.message || 'Unable to reach the live Gemini AI assistant right now.',
    fallbackFaq: res.data?.fallbackFaq || getLocalPublicFaqFallback(sanitized),
  };
}

/**
 * Mounts the shared "May I Help You?" assistant widget once per eligible page.
 */
export function initAiAssistant() {
  // Never mount on auth, password entry, OTP, recovery, security, or admin screens.
  if (
    document.body.classList.contains('auth-page') ||
    document.body.classList.contains('admin-page') ||
    document.body.dataset.disableAssistant === 'true' ||
    document.getElementById('sarvam-ai-fab')
  ) {
    return;
  }

  let lastTrigger = null;
  let lastQuery = '';
  let isBusy = false;
  let activeRequestToken = 0;
  let conversationHistory = []; // In-memory only; never persisted to localStorage/sessionStorage

  // -------------------------------------------------------------------------
  // 1. Floating Launcher Button (AI sparkle icon + "May I Help You?")
  // -------------------------------------------------------------------------
  const fab = createEl('button', {
    className: 'ai-fab',
    attrs: {
      id: 'sarvam-ai-fab',
      type: 'button',
      'aria-label': 'Open SARVAM AI — May I Help You? festival assistant',
      'aria-controls': 'sarvam-ai-panel',
      'aria-expanded': 'false',
    },
  });
  const fabIcon = createEl('span', { className: 'ai-fab-icon', attrs: { 'aria-hidden': 'true' } });
  fabIcon.appendChild(makeSparkleIcon(18));
  fab.append(fabIcon, createEl('span', { className: 'ai-fab-label', text: 'May I Help You?' }));

  // Mobile sheet backdrop
  const backdrop = createEl('div', {
    className: 'ai-sheet-backdrop',
    attrs: { id: 'sarvam-ai-backdrop', 'aria-hidden': 'true' },
  });

  // -------------------------------------------------------------------------
  // 2. Chat Window Panel (Desktop floating card / Mobile bottom sheet)
  // -------------------------------------------------------------------------
  const panel = createEl('section', {
    className: 'ai-panel',
    role: 'dialog',
    attrs: {
      id: 'sarvam-ai-panel',
      'aria-modal': 'false',
      'aria-labelledby': 'sarvam-ai-title',
      'aria-describedby': 'sarvam-ai-subtitle',
      'aria-hidden': 'true',
    },
  });

  // Header: SARVAM AI + Your Festival Assistant + Clear / Minimize / Close
  const header = createEl('div', { className: 'ai-header' });
  const headerBrand = createEl('div', { className: 'ai-header-brand' });
  const badge = createEl('span', { className: 'ai-header-badge', attrs: { 'aria-hidden': 'true' } });
  badge.appendChild(makeSparkleIcon(20));
  const titleGroup = createEl('div', { className: 'ai-header-copy' });
  titleGroup.append(
    createEl('h2', {
      className: 'ai-header-title',
      text: 'SARVAM AI',
      attrs: { id: 'sarvam-ai-title' },
    }),
    createEl('p', {
      className: 'ai-header-sub',
      text: 'Your Festival Assistant',
      attrs: { id: 'sarvam-ai-subtitle' },
    })
  );
  headerBrand.append(badge, titleGroup);

  const headerActions = createEl('div', { className: 'ai-header-actions' });

  const clearBtn = createEl('button', {
    className: 'ai-header-btn',
    attrs: {
      id: 'sarvam-ai-clear',
      type: 'button',
      'aria-label': 'Clear conversation',
      title: 'Clear conversation',
    },
  });
  clearBtn.appendChild(
    makeSvg(
      [
        'M3 6h18',
        'M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2',
        'M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6',
      ],
      17
    )
  );

  const minimizeBtn = createEl('button', {
    className: 'ai-header-btn',
    attrs: {
      id: 'sarvam-ai-minimize',
      type: 'button',
      'aria-label': 'Minimize assistant',
      'aria-pressed': 'false',
      title: 'Minimize assistant',
    },
  });
  minimizeBtn.appendChild(makeSvg(['M5 12h14'], 18));

  const closeBtn = createEl('button', {
    className: 'ai-header-btn',
    attrs: {
      id: 'sarvam-ai-close',
      type: 'button',
      'aria-label': 'Close assistant',
      title: 'Close assistant',
    },
  });
  closeBtn.appendChild(makeSvg(['M18 6 6 18', 'M6 6l12 12'], 18));

  headerActions.append(clearBtn, minimizeBtn, closeBtn);
  header.append(headerBrand, headerActions);

  // Scrollable Conversation Body
  const body = createEl('div', {
    className: 'ai-body',
    attrs: { id: 'sarvam-ai-body', tabindex: '0', 'aria-label': 'Conversation messages' },
  });

  const statusPill = createEl('div', { className: 'ai-status-pill' });
  statusPill.append(
    createEl('span', { className: 'ai-status-dot', attrs: { 'aria-hidden': 'true' } }),
    createEl('span', { text: 'SARVAM AI • Public Festival Information Only' })
  );

  const welcomeMsg = createEl('div', {
    className: 'ai-msg ai-msg--assistant',
    text: WELCOME_MESSAGE,
  });

  // Suggested Questions (Exact 7 approved prompts)
  const suggestionsWrap = createEl('div', { className: 'ai-suggestions' });
  suggestionsWrap.appendChild(
    createEl('p', { className: 'ai-suggestions-label', text: 'Suggested Questions' })
  );
  const suggestionsList = createEl('div', { className: 'ai-suggestions-list' });
  SUGGESTED_QUESTIONS.forEach((question) => {
    const chip = createEl('button', {
      className: 'ai-chip',
      text: question,
      attrs: { type: 'button', 'data-ai-question': question },
    });
    chip.addEventListener('click', () => {
      input.value = question;
      handleSubmitQuestion(question);
    });
    suggestionsList.appendChild(chip);
  });
  suggestionsWrap.appendChild(suggestionsList);

  const messagesEl = createEl('div', {
    className: 'ai-messages',
    attrs: { id: 'sarvam-ai-messages', 'aria-live': 'polite' },
  });

  const liveAnnouncer = createEl('span', {
    className: 'sr-only',
    attrs: { id: 'sarvam-ai-status-live', role: 'status', 'aria-live': 'polite' },
  });

  body.append(statusPill, welcomeMsg, suggestionsWrap, messagesEl, liveAnnouncer);

  // Anchored Input Footer
  const footer = createEl('div', { className: 'ai-footer' });
  const form = createEl('form', {
    className: 'ai-form',
    attrs: { id: 'sarvam-ai-form', novalidate: '' },
  });

  const inputLabel = createEl('label', {
    className: 'sr-only',
    text: 'Ask a public festival question',
    attrs: { for: 'sarvam-ai-input' },
  });
  const input = createEl('input', {
    className: 'ai-input',
    attrs: {
      id: 'sarvam-ai-input',
      type: 'text',
      maxlength: '300',
      autocomplete: 'off',
      enterkeyhint: 'send',
      placeholder: 'Ask about SARVAM 2027 events, scores, schedule...',
    },
  });
  const sendBtn = createEl('button', {
    className: 'ai-send-btn',
    attrs: { id: 'sarvam-ai-send', type: 'submit', 'aria-label': 'Send message' },
  });
  sendBtn.appendChild(makeSvg(['M22 2 11 13', 'M22 2 15 22l-4-9-9-4 20-7Z'], 18));

  form.append(inputLabel, input, sendBtn);
  footer.append(
    form,
    createEl('p', {
      className: 'ai-privacy-foot',
      text: 'Public festival guidance only. Never share passwords, OTPs, or private records.',
    })
  );

  panel.append(header, body, footer);
  document.body.append(fab, backdrop, panel);

  // -------------------------------------------------------------------------
  // 3. Conversation & Panel State Management
  // -------------------------------------------------------------------------
  function scrollMessagesToBottom() {
    body.scrollTop = body.scrollHeight;
  }

  function syncMobileViewportHeight() {
    if (window.innerWidth >= 960 || !panel.classList.contains('is-open') || panel.classList.contains('is-minimized')) {
      panel.style.removeProperty('--ai-vv-height');
      return;
    }
    if (window.visualViewport && window.visualViewport.height > 200) {
      panel.style.setProperty('--ai-vv-height', `${Math.round(window.visualViewport.height)}px`);
    }
  }

  function appendUnavailableError(retryQuery, response) {
    const errCard = createEl('div', { className: 'ai-error-card', role: 'status' });
    errCard.append(
      createEl('strong', {
        className: 'ai-error-title',
        text: response.title || 'Assistant Temporarily Unavailable',
      }),
      createEl('p', {
        text:
          response.message ||
          'The live Gemini assistant service is temporarily unavailable.',
      })
    );
    if (response.fallbackFaq) {
      errCard.appendChild(
        createEl('p', {
          attrs: { style: 'margin-top:8px;padding-top:8px;border-top:1px solid rgba(141,41,72,0.15);color:#291F25;' },
          text: `Verified FAQ: ${response.fallbackFaq}`,
        })
      );
    }
    if (response.code !== 'SENSITIVE_DATA_BLOCKED') {
      const retryBtn = createEl('button', {
        className: 'ai-retry-btn',
        text: 'Retry AI Assistant',
        attrs: { type: 'button' },
      });
      retryBtn.addEventListener('click', () => {
        if (retryQuery) handleSubmitQuestion(retryQuery, true);
      });
      errCard.appendChild(retryBtn);
    }
    messagesEl.appendChild(errCard);
    scrollMessagesToBottom();
  }

  async function handleSubmitQuestion(rawText, isRetry = false) {
    if (isBusy) return;
    const text = sanitizeAssistantPrompt(rawText);
    if (!text) {
      input.focus();
      return;
    }

    lastQuery = text;
    if (!isRetry) {
      messagesEl.appendChild(createEl('div', { className: 'ai-msg ai-msg--user', text }));
      input.value = '';
    }

    isBusy = true;
    sendBtn.disabled = true;
    const reqToken = ++activeRequestToken;

    const loader = createEl('div', { className: 'ai-loading-row', role: 'status' });
    loader.append(
      createEl('span', { className: 'ai-loading-spinner', attrs: { 'aria-hidden': 'true' } }),
      createEl('span', { text: 'SARVAM AI is checking public festival details...' })
    );
    messagesEl.appendChild(loader);
    scrollMessagesToBottom();

    const response = await submitAssistantMessage(text, {
      page: window.location.pathname,
      history: conversationHistory,
    });

    // If conversation was cleared while awaiting response, discard stale loader/result
    if (reqToken !== activeRequestToken) return;

    loader.remove();
    if (response.ok && response.reply) {
      conversationHistory.push({ role: 'user', text }, { role: 'model', text: response.reply.slice(0, 300) });
      if (conversationHistory.length > 4) conversationHistory = conversationHistory.slice(-4);
      messagesEl.appendChild(
        createEl('div', { className: 'ai-msg ai-msg--assistant', text: response.reply })
      );
      scrollMessagesToBottom();
    } else {
      appendUnavailableError(lastQuery, response);
    }

    isBusy = false;
    sendBtn.disabled = false;
  }

  function clearConversation() {
    activeRequestToken += 1;
    isBusy = false;
    lastQuery = '';
    conversationHistory = [];
    sendBtn.disabled = false;
    input.value = '';
    messagesEl.replaceChildren();
    body.scrollTop = 0;
    liveAnnouncer.textContent = 'Conversation cleared.';
    if (!panel.classList.contains('is-minimized')) {
      input.focus();
    }
  }

  function openPanel(trigger) {
    lastTrigger = trigger || document.activeElement;
    panel.classList.add('is-open');
    panel.classList.remove('is-minimized');
    panel.setAttribute('aria-hidden', 'false');
    minimizeBtn.setAttribute('aria-pressed', 'false');
    minimizeBtn.setAttribute('aria-label', 'Minimize assistant');
    fab.classList.add('is-hidden');
    fab.setAttribute('aria-expanded', 'true');

    if (window.innerWidth < 960) {
      backdrop.classList.add('is-open');
      backdrop.setAttribute('aria-hidden', 'false');
      panel.setAttribute('aria-modal', 'true');
      document.body.style.overflow = 'hidden';
      syncMobileViewportHeight();
    }
    input.focus();
  }

  function closePanel() {
    if (!panel.classList.contains('is-open')) return;
    panel.classList.remove('is-open', 'is-minimized');
    panel.style.removeProperty('--ai-vv-height');
    panel.setAttribute('aria-hidden', 'true');
    panel.setAttribute('aria-modal', 'false');
    backdrop.classList.remove('is-open');
    backdrop.setAttribute('aria-hidden', 'true');
    fab.classList.remove('is-hidden');
    fab.setAttribute('aria-expanded', 'false');
    document.body.style.overflow = '';
    if (lastTrigger && typeof lastTrigger.focus === 'function') {
      lastTrigger.focus();
    }
    lastTrigger = null;
  }

  function toggleMinimize() {
    const minimized = panel.classList.toggle('is-minimized');
    minimizeBtn.setAttribute('aria-pressed', minimized ? 'true' : 'false');
    minimizeBtn.setAttribute('aria-label', minimized ? 'Restore assistant' : 'Minimize assistant');
    minimizeBtn.setAttribute('title', minimized ? 'Restore assistant' : 'Minimize assistant');
    if (minimized) {
      panel.style.removeProperty('--ai-vv-height');
      panel.setAttribute('aria-modal', 'false');
      backdrop.classList.remove('is-open');
      backdrop.setAttribute('aria-hidden', 'true');
      document.body.style.overflow = '';
    } else if (window.innerWidth < 960) {
      backdrop.classList.add('is-open');
      backdrop.setAttribute('aria-hidden', 'false');
      panel.setAttribute('aria-modal', 'true');
      document.body.style.overflow = 'hidden';
      syncMobileViewportHeight();
      input.focus();
    } else {
      input.focus();
    }
  }

  // Event bindings
  fab.addEventListener('click', () => openPanel(fab));
  clearBtn.addEventListener('click', clearConversation);
  closeBtn.addEventListener('click', closePanel);
  minimizeBtn.addEventListener('click', toggleMinimize);
  backdrop.addEventListener('click', closePanel);

  // Clicking the minimized header brand restores the chat window conveniently
  headerBrand.addEventListener('click', () => {
    if (panel.classList.contains('is-minimized')) {
      toggleMinimize();
    }
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    handleSubmitQuestion(input.value);
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && panel.classList.contains('is-open')) {
      closePanel();
    }
  });

  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncMobileViewportHeight);
  }
  window.addEventListener('resize', syncMobileViewportHeight);
}
