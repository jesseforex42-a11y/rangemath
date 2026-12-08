/**
 * Security & input sanitization utilities for AlphaRail Studio RangeMath.
 * Strips Unicode BiDi / RTL override spoofing characters and validates numbers.
 */

const BIDI_AND_CONTROL_RE =
  /[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C\u0000-\u001F\u007F-\u009F]/g;

/**
 * Strip Unicode BiDi overrides, zero-width directional marks, and control chars.
 * @param {unknown} value
 * @param {number} [maxLen=120]
 * @returns {string}
 */
export function sanitizeLabel(value, maxLen = 120) {
  if (value === null || value === undefined) return "";
  const cleaned = String(value)
    .replace(BIDI_AND_CONTROL_RE, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
}

/**
 * Parse a finite positive number with fallback.
 * @param {unknown} value
 * @param {number} fallback
 * @param {{ min?: number, max?: number }} [bounds]
 * @returns {number}
 */
export function toFiniteNumber(value, fallback, bounds = {}) {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  if (bounds.min !== undefined && n < bounds.min) return bounds.min;
  if (bounds.max !== undefined && n > bounds.max) return bounds.max;
  return n;
}
