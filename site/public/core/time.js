/**
 * Timestamp parsing, formatting, and label sanitization utilities.
 * Zero external dependencies. Runs in Node.js and modern browsers.
 */

const ROUND_FACTOR = 1_000_000;

/**
 * Round seconds to microsecond precision to avoid IEEE 754 drift.
 * @param {number} value
 * @returns {number}
 */
export function roundSeconds(value) {
  if (!Number.isFinite(value)) return 0;
  const clamped = Math.max(0, value);
  return Math.round(clamped * ROUND_FACTOR) / ROUND_FACTOR;
}

/**
 * Parse a single timestamp string into seconds.
 * Supports:
 * - M:SS, MM:SS, M:SS.s, MM:SS.sss, MM:SS,sss
 * - H:MM:SS, HH:MM:SS, HH:MM:SS.sss
 * - SMPTE timecode HH:MM:SS:FF or HH:MM:SS;FF (using options.fps, default 30)
 * - Compact units like 1m24s, 1m24.5s, 1h02m15s
 * - Plain numeric seconds when allowBareSeconds is true (e.g. REAPER/Audacity)
 *
 * @param {string} raw
 * @param {{ fps?: number, allowBareSeconds?: boolean }} [options]
 * @returns {number | null}
 */
export function parseTimestamp(raw, options = {}) {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (!s) return null;

  const fps = typeof options.fps === "number" && options.fps > 0 ? options.fps : 30;

  // 1. SMPTE Timecode HH:MM:SS:FF or HH:MM:SS;FF
  const smpte = /^(\d{1,2}):([0-5]\d):([0-5]\d)[:;](\d{2})$/.exec(s);
  if (smpte) {
    const hours = Number(smpte[1]);
    const mins = Number(smpte[2]);
    const secs = Number(smpte[3]);
    const frames = Number(smpte[4]);
    if (frames >= Math.ceil(fps)) return null;
    return roundSeconds(hours * 3600 + mins * 60 + secs + frames / fps);
  }

  // 2. H:MM:SS(.fff) or HH:MM:SS(,fff)
  const hms = /^(\d{1,2}):([0-5]\d):([0-5]\d)(?:[.,](\d{1,6}))?$/.exec(s);
  if (hms) {
    const hours = Number(hms[1]);
    const mins = Number(hms[2]);
    const secs = Number(hms[3]);
    const frac = hms[4] ? Number(`0.${hms[4]}`) : 0;
    return roundSeconds(hours * 3600 + mins * 60 + secs + frac);
  }

  // 3. M:SS(.fff) or MM:SS(,fff) (allows >59 minutes, e.g. 74:12 on a long live set)
  const ms = /^(\d{1,3}):([0-5]\d)(?:[.,](\d{1,6}))?$/.exec(s);
  if (ms) {
    const mins = Number(ms[1]);
    const secs = Number(ms[2]);
    const frac = ms[3] ? Number(`0.${ms[3]}`) : 0;
    return roundSeconds(mins * 60 + secs + frac);
  }

  // 4. Compact explicit units: 1h02m15s or 1m24.5s (requires m + s so "80s" never false-matches)
  const units = /^(?:(\d{1,2})h\s*)?(\d{1,3})m\s*([0-5]?\d(?:[.,]\d{1,6})?)s$/i.exec(s);
  if (units) {
    const hours = units[1] ? Number(units[1]) : 0;
    const mins = Number(units[2]);
    const secs = Number(units[3].replace(",", "."));
    if (!Number.isFinite(secs) || secs >= 60) return null;
    return roundSeconds(hours * 3600 + mins * 60 + secs);
  }

  // 5. Bare numeric seconds (only when explicitly enabled, e.g. Audacity or REAPER CSV)
  if (options.allowBareSeconds) {
    const bare = /^(\d+(?:[.,]\d+)?)$/.exec(s);
    if (bare) {
      const val = Number(bare[1].replace(",", "."));
      if (Number.isFinite(val)) return roundSeconds(val);
    }
  }

  return null;
}

/**
 * Format seconds into a readable timestamp (MM:SS, MM:SS.s, or H:MM:SS).
 *
 * @param {number} seconds
 * @param {{
 *   includeHours?: boolean,
 *   padHours?: boolean,
 *   padMinutes?: boolean,
 *   decimals?: "auto" | number
 * }} [options]
 * @returns {string}
 */
export function formatTimestamp(seconds, options = {}) {
  const safe = roundSeconds(seconds);
  const {
    includeHours = false,
    padHours = false,
    padMinutes = true,
    decimals = "auto",
  } = options;

  let fixedDecimals = 0;
  if (typeof decimals === "number" && decimals >= 0) {
    fixedDecimals = Math.min(6, Math.floor(decimals));
  } else {
    const frac = safe - Math.floor(safe);
    if (frac >= 0.0005 && frac <= 0.9995) {
      const roundedMs = Math.round(frac * 1000);
      if (roundedMs % 100 === 0) fixedDecimals = 1;
      else if (roundedMs % 10 === 0) fixedDecimals = 2;
      else fixedDecimals = 3;
    }
  }

  const scale = 10 ** fixedDecimals;
  const totalScaled = Math.round(safe * scale);
  const wholeSeconds = Math.floor(totalScaled / scale);
  const fracUnits = totalScaled % scale;

  const hours = Math.floor(wholeSeconds / 3600);
  const showHours = includeHours || hours > 0;
  const mins = showHours
    ? Math.floor((wholeSeconds % 3600) / 60)
    : Math.floor(wholeSeconds / 60);
  const secs = wholeSeconds % 60;

  const secStr = String(secs).padStart(2, "0");
  const fracStr =
    fixedDecimals > 0 ? `.${String(fracUnits).padStart(fixedDecimals, "0")}` : "";

  if (showHours) {
    const hrStr = padHours ? String(hours).padStart(2, "0") : String(hours);
    const minStr = String(mins).padStart(2, "0");
    return `${hrStr}:${minStr}:${secStr}${fracStr}`;
  }

  const minStr = padMinutes ? String(mins).padStart(2, "0") : String(mins);
  return `${minStr}:${secStr}${fracStr}`;
}

/**
 * Format seconds for REAPER Marker/Region CSV (M:SS.mmm or H:MM:SS.mmm).
 * @param {number} seconds
 * @returns {string}
 */
export function formatReaperTime(seconds) {
  return formatTimestamp(seconds, {
    includeHours: false,
    padHours: false,
    padMinutes: false,
    decimals: 3,
  });
}

/**
 * Format seconds for Audacity Labels TXT (6 decimal places in seconds).
 * @param {number} seconds
 * @returns {string}
 */
export function formatAudacityTime(seconds) {
  return roundSeconds(seconds).toFixed(6);
}

/**
 * Format a marker timestamp or start-end range.
 * @param {number} startSec
 * @param {number | null | undefined} endSec
 * @param {Parameters<typeof formatTimestamp>[1]} [options]
 * @returns {string}
 */
export function formatTimeRange(startSec, endSec, options = {}) {
  const start = formatTimestamp(startSec, options);
  if (typeof endSec === "number" && Number.isFinite(endSec) && endSec > startSec) {
    return `${start}-${formatTimestamp(endSec, options)}`;
  }
  return start;
}

/**
 * Clean control characters and collapse whitespace in a marker label.
 * @param {string} text
 * @returns {string}
 */
export function cleanLabelText(text) {
  if (typeof text !== "string") return "";
  return text
    .replace(/[\r\n\t\u0000-\u001F\u007F]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

const ASCII_MAP = new Map([
  ["æ", "ae"],
  ["Æ", "AE"],
  ["ø", "oe"],
  ["Ø", "OE"],
  ["å", "aa"],
  ["Å", "AA"],
  ["ß", "ss"],
  ["œ", "oe"],
  ["Œ", "OE"],
  ["ł", "l"],
  ["Ł", "L"],
  ["đ", "d"],
  ["Đ", "D"],
  ["\u2018", "'"],
  ["\u2019", "'"],
  ["\u201C", '"'],
  ["\u201D", '"'],
  ["\u2013", "-"],
  ["\u2014", "-"],
  ["\u2026", "..."],
  ["\u00A0", " "],
]);

const DIGRAPH_UPPER = new Map([
  ["Æ", ["Ae", "AE"]],
  ["Ø", ["Oe", "OE"]],
  ["Å", ["Aa", "AA"]],
  ["Œ", ["Oe", "OE"]],
]);

/**
 * Transliterate a label to clean printable 7-bit ASCII for legacy DAW MIDI importers.
 * @param {string} text
 * @returns {string}
 */
export function transliterateAscii(text) {
  const chars = Array.from(cleanLabelText(text));
  let out = "";
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const digraph = DIGRAPH_UPPER.get(ch);
    if (digraph) {
      const next = chars[i + 1] || "";
      const isAllCaps = next && next === next.toUpperCase() && next !== next.toLowerCase();
      out += isAllCaps ? digraph[1] : digraph[0];
      continue;
    }
    const mapped = ASCII_MAP.get(ch);
    if (mapped !== undefined) {
      out += mapped;
    } else {
      out += ch;
    }
  }
  return out
    .normalize("NFKD")
    .replace(/[\u0300-\u036F]/g, "")
    .replace(/[^\x20-\x7E]/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}
