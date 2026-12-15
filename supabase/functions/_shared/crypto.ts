/**
 * SARVAM 2027 — Cryptographic OTP, Bound Token, Constant-Time Comparison & Email Masking Helpers
 * Uses Web Crypto CSPRNG (`crypto.getRandomValues`) and SHA-256 (`crypto.subtle.digest`).
 */

const encoder = new TextEncoder();

/**
 * Generates an unbiased 6-digit numeric OTP string (`000000`–`999999`) via rejection sampling.
 */
export function generateSixDigitOtp(): string {
  const maxUnbiased = Math.floor(0x100000000 / 1_000_000) * 1_000_000;
  const buf = new Uint32Array(1);
  while (true) {
    crypto.getRandomValues(buf);
    if (buf[0] < maxUnbiased) {
      return String(buf[0] % 1_000_000).padStart(6, '0');
    }
  }
}

/**
 * Generates a high-entropy URL-safe opaque token (default 32 bytes = 256 bits).
 */
export function generateOpaqueToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Computes lowercase hexadecimal SHA-256 digest of a UTF-8 string.
 */
export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

/**
 * Constant-time equality comparison for fixed-length hex hashes to prevent timing side-channels.
 */
export function timingSafeEqualHex(a: string | null | undefined, b: string | null | undefined): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length === 0 || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Masks a registered email address safely for display on the OTP challenge screen
 * (e.g., `student.name@gpcezhukone.ac.in` -> `st***e@gpcezhukone.ac.in`).
 */
export function maskEmailAddress(email: string): string {
  const trimmed = String(email || '').trim().toLowerCase();
  const atIndex = trimmed.indexOf('@');
  if (atIndex <= 0) return '***@***';

  const local = trimmed.slice(0, atIndex);
  const domain = trimmed.slice(atIndex + 1);

  if (local.length <= 2) {
    return `${local[0] || '*'}***@${domain}`;
  }
  return `${local.slice(0, 2)}***${local.slice(-1)}@${domain}`;
}

/**
 * Decodes unencrypted claims from an already server-verified Supabase JWT.
 */
export function decodeJwtPayload(jwt: string): Record<string, unknown> {
  try {
    const parts = jwt.split('.');
    if (parts.length !== 3) return {};
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    return JSON.parse(atob(padded));
  } catch {
    return {};
  }
}
