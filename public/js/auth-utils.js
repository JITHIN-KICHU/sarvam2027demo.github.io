/**
 * SARVAM 2027 — Shared Student Authentication Utilities (Phase 03)
 * Reusable validation, password strength, visibility toggles, and status components.
 *
 * SECURITY BOUNDARY (Phase 03 Frontend-Only):
 * - No Supabase, Brevo, or Gemini connections yet.
 * - Never store passwords or OTPs in localStorage, sessionStorage, or cookies.
 * - Never log passwords, PRNs, or OTP codes to console.
 * - Never simulate successful login, OTP verification, account activation, or password reset.
 */

import { createEl } from './ui.js';
import { initPublicShell } from './shared-nav.js';

/**
 * Reusable Authentication State Definitions (covers all Section 11 states).
 * States marked `backendOnly: true` CANNOT be rendered without an explicit
 * verified backend response flag (reserved for Phase 05 Supabase Auth integration).
 */
export const AUTH_STATES = Object.freeze({
  'invalid-credentials': {
    type: 'error',
    title: 'Invalid Login Credentials',
    message: 'The Permanent Register Number or password did not match our records. Please check and try again.',
  },
  'account-unavailable': {
    type: 'error',
    title: 'Account Unavailable',
    message:
      'This student account is currently unavailable or deactivated. Please contact your department faculty coordinator.',
  },
  'incorrect-otp': {
    type: 'error',
    title: 'Incorrect Verification Code',
    message: 'The 6-digit verification code entered is not valid. Please check the code and try again.',
  },
  'expired-otp': {
    type: 'warning',
    title: 'Verification Code Expired',
    message: 'Your 6-digit verification code has expired. Please request a new code to continue.',
  },
  'expired-recovery-link': {
    type: 'warning',
    title: 'Recovery Link Invalid or Expired',
    message:
      'No verified password recovery session was found, or this recovery link has expired. Request a new password reset link to continue.',
  },
  'password-mismatch': {
    type: 'error',
    title: 'Passwords Do Not Match',
    message: 'The confirmation password must match your new password exactly.',
  },
  'weak-password': {
    type: 'error',
    title: 'Password Does Not Meet Requirements',
    message: 'Please choose a password or passphrase with at least 12 characters.',
  },
  'network-error': {
    type: 'error',
    title: 'Network Connection Failure',
    message: 'Unable to reach the authentication service. Check your internet connection and try again.',
  },
  'rate-limited': {
    type: 'warning',
    title: 'Too Many Attempts',
    message: 'Please wait briefly before making another authentication request.',
  },
  'verification-success': {
    type: 'success',
    title: 'Identity Verified',
    message: 'Your email verification has been confirmed by the server.',
    backendOnly: true,
  },
  'password-updated': {
    type: 'success',
    title: 'Password Updated',
    message: 'Your personal password has been updated securely.',
    backendOnly: true,
  },
  'session-required': {
    type: 'warning',
    title: 'Authentication Session Required',
    message:
      'This protected step cannot be accessed directly. Please sign in through the Student Login page first.',
  },
  'temp-password-reuse': {
    type: 'error',
    title: 'Personal Password Must Be Unique',
    message:
      'Your personal password cannot be the same as your initial temporary activation password. Please choose a unique personal password.',
  },
  'invalid-current-password': {
    type: 'error',
    title: 'Incorrect Current Password',
    message: 'The current password you entered did not match your account. Please try again.',
  },
  'unauthorized-admin': {
    type: 'error',
    title: 'Unauthorized Administrator Account',
    message:
      'This account does not have active faculty administrator privileges for SARVAM 2027.',
  },
  'invalid-mfa-code': {
    type: 'error',
    title: 'Invalid Authenticator Code',
    message:
      'The 6-digit TOTP authenticator code could not be verified. Check your authenticator app and try again.',
  },
  'service-unavailable': {
    type: 'warning',
    title: 'Authentication Service Unavailable',
    message:
      'The backend authentication service or email provider is currently unavailable or awaiting deployment configuration.',
  },
  'recovery-dispatched': {
    type: 'success',
    title: 'Recovery Request Processed',
    message:
      'If an active, verified student account matches that Permanent Register Number, password recovery instructions have been sent to its registered college email address.',
    backendOnly: true,
  },
  'otp-resent': {
    type: 'success',
    title: 'Verification Code Sent',
    message: 'A new single-use 6-digit verification code has been sent to your registered email address.',
    backendOnly: true,
  },
  'backend-pending': {
    type: 'info',
    title: 'Authentication Backend Pending',
    message:
      'Frontend validation passed. Live PRN authentication, email OTP verification, and password updates will be connected to Supabase Auth and Brevo during backend integration. No credentials were saved or transmitted.',
  },
});

const ALERT_ICONS = Object.freeze({
  error:
    'M12 9v4m0 4h.01M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z',
  warning: 'M12 8v4m0 4h.01M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2Z',
  info: 'M12 16v-4m0-4h.01M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2Z',
  success: 'M9 12l2 2 4-4m6 2a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
});

/**
 * Safely creates an SVG icon element using DOM APIs (no innerHTML).
 * @param {string} pathData
 * @param {string} className
 * @returns {SVGSVGElement}
 */
function createSvgIcon(pathData, className = '') {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  if (className) svg.setAttribute('class', className);

  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', pathData);
  svg.appendChild(path);
  return svg;
}

/**
 * Renders one of the reusable authentication state banners safely via DOM APIs.
 * Guard prevents backend-only success states from rendering without a verified response.
 *
 * @param {HTMLElement|null} container
 * @param {keyof typeof AUTH_STATES} stateKey
 * @param {{ title?: string, message?: string, verifiedBackendResponse?: boolean, actions?: Array<{label: string, href: string, variant?: string}> }} [options]
 */
export function renderAuthAlert(container, stateKey, options = {}) {
  if (!container) return;

  const state = AUTH_STATES[stateKey];
  if (!state) return;

  if (state.backendOnly && options.verifiedBackendResponse !== true) {
    return;
  }

  const alertBox = createEl('div', {
    className: `auth-alert auth-alert--${state.type}`,
    role: state.type === 'error' ? 'alert' : 'status',
  });

  alertBox.appendChild(createSvgIcon(ALERT_ICONS[state.type] || ALERT_ICONS.info, 'auth-alert-icon'));

  const content = createEl('div', { className: 'auth-alert-content' });
  content.appendChild(createEl('strong', { className: 'auth-alert-title', text: options.title || state.title }));
  content.appendChild(createEl('p', { className: 'auth-alert-message', text: options.message || state.message }));

  if (Array.isArray(options.actions) && options.actions.length > 0) {
    const actionsRow = createEl('div', { className: 'auth-alert-actions' });
    options.actions.forEach((act) => {
      const link = createEl('a', {
        className: act.variant === 'primary' ? 'btn btn--primary btn--sm' : 'btn btn--outline btn--sm',
        text: act.label,
        attrs: { href: act.href },
      });
      actionsRow.appendChild(link);
    });
    content.appendChild(actionsRow);
  }

  alertBox.appendChild(content);
  container.replaceChildren(alertBox);
}

/**
 * Clears an authentication alert container.
 * @param {HTMLElement|null} container
 */
export function clearAuthAlert(container) {
  if (container) container.replaceChildren();
}

/**
 * Sets an accessible field-level validation error.
 * @param {HTMLElement|null} inputEl
 * @param {HTMLElement|null} errorEl
 * @param {string} message
 */
export function setFieldError(inputEl, errorEl, message) {
  if (inputEl) inputEl.setAttribute('aria-invalid', 'true');
  if (errorEl) errorEl.textContent = message;
}

/**
 * Clears a field-level validation error.
 * @param {HTMLElement|null} inputEl
 * @param {HTMLElement|null} errorEl
 */
export function clearFieldError(inputEl, errorEl) {
  if (inputEl) inputEl.removeAttribute('aria-invalid');
  if (errorEl) errorEl.textContent = '';
}

/**
 * Validates PRN as text so leading zeros are always preserved and no fixed length is assumed.
 * @param {string} rawValue
 * @returns {{ valid: boolean, value: string, message: string }}
 */
export function validatePRN(rawValue) {
  const value = typeof rawValue === 'string' ? rawValue.trim() : '';
  if (!value) {
    return {
      valid: false,
      value: '',
      message: 'Please enter your Permanent Register Number (PRN).',
    };
  }
  if (/\s/.test(value)) {
    return {
      valid: false,
      value,
      message: 'Permanent Register Number should not contain spaces.',
    };
  }
  return { valid: true, value, message: '' };
}

/**
 * Validates a required password field without stripping valid passphrase spaces.
 * @param {string} value
 * @param {string} [fieldLabel='password']
 * @returns {{ valid: boolean, message: string }}
 */
export function validateRequiredPassword(value, fieldLabel = 'password') {
  if (typeof value !== 'string' || value.length === 0) {
    return {
      valid: false,
      message: `Please enter your ${fieldLabel}.`,
    };
  }
  return { valid: true, message: '' };
}

/**
 * Evaluates password strength according to SARVAM 2027 rules:
 * - Minimum 12 characters required.
 * - Long passwords and multi-word passphrases supported.
 * - No unnecessary special-character restrictions.
 *
 * @param {string} password
 * @returns {{
 *   score: 0|1|2|3|4,
 *   level: 'empty'|'weak'|'fair'|'strong',
 *   label: string,
 *   meetsMinimum: boolean,
 *   rules: { minLength: boolean, hasLetters: boolean, hasVariety: boolean, passphraseBonus: boolean }
 * }}
 */
export function evaluatePasswordStrength(password) {
  const value = typeof password === 'string' ? password : '';
  const length = value.length;

  const minLength = length >= 12;
  const hasLower = /[a-z]/.test(value);
  const hasUpper = /[A-Z]/.test(value);
  const hasDigit = /[0-9]/.test(value);
  const hasSymbolOrSpace = /[^A-Za-z0-9]/.test(value);
  const hasLetters = hasLower || hasUpper;

  const varietyCount = [hasLower, hasUpper, hasDigit, hasSymbolOrSpace].filter(Boolean).length;
  const hasVariety = varietyCount >= 3;
  const passphraseBonus = length >= 16;

  if (length === 0) {
    return {
      score: 0,
      level: 'empty',
      label: 'Enter a password',
      meetsMinimum: false,
      rules: { minLength: false, hasLetters: false, hasVariety: false, passphraseBonus: false },
    };
  }

  if (!minLength) {
    return {
      score: 1,
      level: 'weak',
      label: 'Too short (minimum 12 characters)',
      meetsMinimum: false,
      rules: { minLength, hasLetters, hasVariety, passphraseBonus },
    };
  }

  let points = 2;
  if (varietyCount >= 3 || length >= 15) points += 1;
  if ((varietyCount >= 3 && length >= 14) || length >= 18) points += 1;

  if (points <= 2) {
    return {
      score: 2,
      level: 'weak',
      label: 'Weak — add length or variety',
      meetsMinimum: true,
      rules: { minLength, hasLetters, hasVariety, passphraseBonus },
    };
  }

  if (points === 3) {
    return {
      score: 3,
      level: 'fair',
      label: 'Fair — good length',
      meetsMinimum: true,
      rules: { minLength, hasLetters, hasVariety, passphraseBonus },
    };
  }

  return {
    score: 4,
    level: 'strong',
    label: 'Strong password',
    meetsMinimum: true,
    rules: { minLength, hasLetters, hasVariety, passphraseBonus },
  };
}

/**
 * Validates new + confirm password pair (and optional current password check).
 * @param {string} newPassword
 * @param {string} confirmPassword
 * @param {string} [currentPassword]
 * @returns {{ valid: boolean, newError: string, confirmError: string, alertState: string|null }}
 */
export function validateNewPasswordPair(newPassword, confirmPassword, currentPassword = '') {
  const newCheck = validateRequiredPassword(newPassword, 'new password');
  if (!newCheck.valid) {
    return {
      valid: false,
      newError: newCheck.message,
      confirmError: '',
      alertState: null,
    };
  }

  const strength = evaluatePasswordStrength(newPassword);
  if (!strength.meetsMinimum) {
    return {
      valid: false,
      newError: 'Password must be at least 12 characters long.',
      confirmError: '',
      alertState: 'weak-password',
    };
  }

  if (currentPassword && newPassword === currentPassword) {
    return {
      valid: false,
      newError: 'New password must be different from your current password.',
      confirmError: '',
      alertState: null,
    };
  }

  const confirmCheck = validateRequiredPassword(confirmPassword, 'confirmation password');
  if (!confirmCheck.valid) {
    return {
      valid: false,
      newError: '',
      confirmError: 'Please re-enter your new password to confirm.',
      alertState: null,
    };
  }

  if (newPassword !== confirmPassword) {
    return {
      valid: false,
      newError: '',
      confirmError: 'Passwords do not match.',
      alertState: 'password-mismatch',
    };
  }

  return { valid: true, newError: '', confirmError: '', alertState: null };
}

/**
 * Binds accessible show/hide password controls inside the given root.
 * Each toggle button must specify `data-password-toggle="target-input-id"`.
 * @param {Document|HTMLElement} [root=document]
 */
export function initPasswordToggles(root = document) {
  const eyeOpenPath = 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z';
  const eyePupilCircle = { cx: '12', cy: '12', r: '3' };
  const eyeClosedPath =
    'M17.94 17.94A10.94 10.94 0 0 1 12 19c-6.5 0-10-7-10-7a21.8 21.8 0 0 1 5.06-5.94M9.9 4.24A10.94 10.94 0 0 1 12 5c6.5 0 10 7 10 7a21.8 21.8 0 0 1-3.17 4.49M1 1l22 22';

  function buildEyeSvg(isVisible) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.9');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');

    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', isVisible ? eyeClosedPath : eyeOpenPath);
    svg.appendChild(path);

    if (!isVisible) {
      const circle = document.createElementNS(ns, 'circle');
      circle.setAttribute('cx', eyePupilCircle.cx);
      circle.setAttribute('cy', eyePupilCircle.cy);
      circle.setAttribute('r', eyePupilCircle.r);
      svg.appendChild(circle);
    }
    return svg;
  }

  root.querySelectorAll('[data-password-toggle]').forEach((btn) => {
    const targetId = btn.getAttribute('data-password-toggle');
    const input = targetId ? document.getElementById(targetId) : null;
    if (!input) return;

    const fieldName = btn.getAttribute('data-field-name') || 'password';

    function syncVisualState() {
      const isVisible = input.type === 'text';
      btn.setAttribute('aria-pressed', isVisible ? 'true' : 'false');
      btn.setAttribute('aria-label', isVisible ? `Hide ${fieldName}` : `Show ${fieldName}`);
      btn.replaceChildren(buildEyeSvg(isVisible));
    }

    syncVisualState();

    btn.addEventListener('click', () => {
      input.type = input.type === 'password' ? 'text' : 'password';
      syncVisualState();
    });
  });
}

/**
 * Connects a new-password input (and optional confirm input) to a live strength meter UI.
 * @param {{
 *   passwordInput: HTMLInputElement|null,
 *   confirmInput?: HTMLInputElement|null,
 *   barsEl: HTMLElement|null,
 *   labelEl: HTMLElement|null,
 *   ruleElements: { minLength?: HTMLElement|null, variety?: HTMLElement|null, passphrase?: HTMLElement|null, match?: HTMLElement|null }
 * }} config
 */
export function initPasswordStrengthUI(config) {
  const { passwordInput, confirmInput, barsEl, labelEl, ruleElements = {} } = config;
  if (!passwordInput) return;

  function setRuleMet(el, isMet) {
    if (!el) return;
    el.classList.toggle('is-met', Boolean(isMet));
    const dot = el.querySelector('.password-rule-dot');
    if (dot) dot.textContent = isMet ? '✓' : '';
  }

  function update() {
    const pw = passwordInput.value;
    const confirm = confirmInput ? confirmInput.value : '';
    const result = evaluatePasswordStrength(pw);

    if (barsEl) {
      barsEl.setAttribute('data-score', String(result.score));
    }
    if (labelEl) {
      labelEl.textContent = result.label;
      labelEl.setAttribute('data-level', result.level);
    }

    setRuleMet(ruleElements.minLength, result.rules.minLength);
    setRuleMet(ruleElements.variety, result.rules.hasVariety);
    setRuleMet(ruleElements.passphrase, result.rules.passphraseBonus);
    if (ruleElements.match) {
      setRuleMet(ruleElements.match, pw.length > 0 && confirm.length > 0 && pw === confirm);
    }
  }

  passwordInput.addEventListener('input', update);
  if (confirmInput) {
    confirmInput.addEventListener('input', update);
  }
  update();
}

const buttonOriginalChildren = new WeakMap();

/**
 * Prevents duplicate submissions and updates accessible loading state on an auth form.
 * Preserves original button icon/label nodes when restoring after submission.
 * @param {HTMLFormElement} form
 * @param {HTMLButtonElement|null} submitBtn
 * @param {boolean} isSubmitting
 * @param {string} [loadingLabel='Processing...']
 */
export function setFormSubmitting(form, submitBtn, isSubmitting, loadingLabel = 'Processing...') {
  if (!form || !submitBtn) return;

  if (isSubmitting) {
    form.dataset.submitting = 'true';
    submitBtn.disabled = true;
    submitBtn.setAttribute('aria-busy', 'true');
    if (!buttonOriginalChildren.has(submitBtn)) {
      buttonOriginalChildren.set(
        submitBtn,
        Array.from(submitBtn.childNodes).map((node) => node.cloneNode(true))
      );
    }
    const spinner = createEl('span', { className: 'auth-spinner', attrs: { 'aria-hidden': 'true' } });
    const label = createEl('span', { text: loadingLabel });
    submitBtn.replaceChildren(spinner, label);
  } else {
    delete form.dataset.submitting;
    submitBtn.disabled = false;
    submitBtn.removeAttribute('aria-busy');
    const savedNodes = buttonOriginalChildren.get(submitBtn);
    if (savedNodes) {
      submitBtn.replaceChildren(...savedNodes.map((node) => node.cloneNode(true)));
    }
  }
}

/**
 * Initializes shared public navigation controls (drawer + Admin link) on auth pages.
 */
export function initAuthShell() {
  initPublicShell();
  initPasswordToggles(document);
}

const ACTIVATION_CTX_KEY = 'sarvam2027_activation_stage';

/**
 * Persists ONLY non-secret bound challenge pointers (`activationTxId`, opaque stage token,
 * masked email, and server expiry timestamps) in short-lived `sessionStorage`.
 * NEVER accepts or stores passwords, PRNs, OTP codes, or Supabase JWTs.
 *
 * @param {{
 *   activationTxId: string,
 *   stage: 'otp' | 'setup',
 *   token: string,
 *   maskedEmail?: string,
 *   expiresAt?: string,
 *   resendAvailableAt?: string,
 *   setupExpiresAt?: string
 * }} ctx
 */
export function saveActivationContext(ctx) {
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  if (!ctx || !ctx.activationTxId || !ctx.token) return;

  const safeRecord = {
    activationTxId: String(ctx.activationTxId),
    stage: ctx.stage === 'setup' ? 'setup' : 'otp',
    token: String(ctx.token),
    maskedEmail: ctx.maskedEmail ? String(ctx.maskedEmail) : '',
    expiresAt: ctx.expiresAt ? String(ctx.expiresAt) : '',
    resendAvailableAt: ctx.resendAvailableAt ? String(ctx.resendAvailableAt) : '',
    setupExpiresAt: ctx.setupExpiresAt ? String(ctx.setupExpiresAt) : '',
  };

  try {
    window.sessionStorage.setItem(ACTIVATION_CTX_KEY, JSON.stringify(safeRecord));
  } catch {
    // Ignore storage quota errors in restricted private browsing modes
  }
}

/**
 * Reads the current short-lived activation stage pointer from `sessionStorage`.
 * Note: Frontend presence alone never unlocks account changes; the server verifies
 * `activationTxId` + `token` hash on both load and submission.
 */
export function readActivationContext() {
  if (typeof window === 'undefined' || !window.sessionStorage) return null;
  try {
    const raw = window.sessionStorage.getItem(ACTIVATION_CTX_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !parsed.activationTxId || !parsed.token) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Clears the short-lived activation stage context from `sessionStorage`.
 */
export function clearActivationContext() {
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  try {
    window.sessionStorage.removeItem(ACTIVATION_CTX_KEY);
  } catch {
    // Ignore storage access errors
  }
}

/**
 * Binds accessible 6-digit numeric entry, paste, backspace, Home/End, and arrow navigation
 * across 6 single-digit input elements (shared by Student OTP and Admin TOTP MFA).
 *
 * @param {HTMLInputElement[]} inputs
 * @param {() => void} [onClearError]
 * @returns {{ getCode: () => string, clearDigits: () => void }}
 */
export function bindSixDigitInputGrid(inputs, onClearError = () => {}) {
  const len = inputs.length;

  function fillFromIndex(startIndex, rawText) {
    const digits = String(rawText || '').replace(/\D/g, '').slice(0, len);
    if (!digits) return;

    onClearError();
    let idx = startIndex;
    for (let i = 0; i < digits.length && idx < len; i += 1) {
      inputs[idx].value = digits[i];
      idx += 1;
    }

    const nextFocusIndex = Math.min(idx, len - 1);
    inputs[nextFocusIndex].focus();
    inputs[nextFocusIndex].select();
  }

  inputs.forEach((input, index) => {
    input.addEventListener('input', (event) => {
      const cleaned = event.target.value.replace(/\D/g, '');
      onClearError();

      if (cleaned.length > 1) {
        fillFromIndex(0, cleaned);
        return;
      }

      event.target.value = cleaned;
      if (cleaned && index < len - 1) {
        inputs[index + 1].focus();
      }
    });

    input.addEventListener('keydown', (event) => {
      if (event.key === 'Backspace') {
        if (input.value) {
          input.value = '';
          onClearError();
          event.preventDefault();
        } else if (index > 0) {
          inputs[index - 1].value = '';
          inputs[index - 1].focus();
          onClearError();
          event.preventDefault();
        }
        return;
      }

      if (event.key === 'ArrowLeft' && index > 0) {
        event.preventDefault();
        inputs[index - 1].focus();
      } else if (event.key === 'ArrowRight' && index < len - 1) {
        event.preventDefault();
        inputs[index + 1].focus();
      } else if (event.key === 'Home') {
        event.preventDefault();
        inputs[0].focus();
      } else if (event.key === 'End') {
        event.preventDefault();
        inputs[len - 1].focus();
      }
    });

    input.addEventListener('paste', (event) => {
      event.preventDefault();
      const pasted = event.clipboardData ? event.clipboardData.getData('text') : '';
      const digits = pasted.replace(/\D/g, '');
      if (!digits) return;
      fillFromIndex(digits.length >= len ? 0 : index, digits);
    });

    input.addEventListener('focus', () => {
      input.select();
    });
  });

  return {
    getCode() {
      return inputs.map((el) => el.value).join('');
    },
    clearDigits() {
      inputs.forEach((el) => {
        el.value = '';
        el.removeAttribute('aria-invalid');
      });
    },
  };
}
