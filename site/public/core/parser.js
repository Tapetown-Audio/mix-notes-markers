/**
 * Tolerant plain-text mix revision notes parser.
 * Turns messy client emails, WhatsApp threads, Google Docs, and bullet lists
 * into normalized chronological markers and regions.
 */

import { cleanLabelText, parseTimestamp, roundSeconds } from "./time.js";

// Single timestamp token (matches H:MM:SS(.f), M:SS(.f), or 1m24(.f)s).
// Negative lookbehind/lookahead prevent matching inside larger numbers or URLs.
const TS_ATOM =
  "(?:\\d{1,2}:[0-5]\\d:[0-5]\\d(?:[.,]\\d{1,6})?|\\d{1,3}:[0-5]\\d(?:[.,]\\d{1,6})?|(?:\\d{1,2}h\\s*)?\\d{1,3}m\\s*[0-5]?\\d(?:[.,]\\d{1,6})?s)";

// Range connector between two timestamps: -, en-dash, em-dash, ~, ->, "to"
const RANGE_SEP = "(?:\\s*(?:[-\\u2013\\u2014~]|->|\\bto\\b)\\s*)";

// Optional wrapping brackets/parens around a timestamp or timestamp range
const WRAPPED_TS_OR_RANGE = `(?:\\[\\s*(${TS_ATOM})(?:${RANGE_SEP}(${TS_ATOM}))?\\s*\\]|\\(\\s*(${TS_ATOM})(?:${RANGE_SEP}(${TS_ATOM}))?\\s*\\)|(${TS_ATOM})(?:${RANGE_SEP}(${TS_ATOM}))?)`;

// Leading WhatsApp / chat export metadata prefix, e.g.:
// "[14:32, 06/12/2026] Mads: " or "06/12/2026, 14:32 - Mads: "
const CHAT_EXPORT_PREFIX =
  /^\s*(?:\[\d{1,2}[:.]\d{2}(?::\d{2})?(?:\s*[ap]m)?,\s*\d{1,4}[./-]\d{1,2}[./-]\d{1,4}\]|\[\d{1,4}[./-]\d{1,2}[./-]\d{1,4},?\s*\d{1,2}[:.]\d{2}(?::\d{2})?(?:\s*[ap]m)?\]|\d{1,4}[./-]\d{1,2}[./-]\d{1,4},?\s*\d{1,2}[:.]\d{2}(?:\s*[ap]m)?\s*[-–])\s*[^:]{1,40}:\s*/i;

// Leading bullet, checkbox, or numbered list prefix
const LEADING_LIST_PREFIX =
  /^\s*(?:[-*\u2022\u2013\u2014+]\s+(?:\[[ xX]\]\s+)?|\[[ xX]\]\s+|\d{1,3}[.)]\s+(?!\d{2}\b))/;

// Email header lines to skip cleanly rather than misread as section headings
const EMAIL_HEADER_RE =
  /^(?:from|to|cc|bcc|sent|date|subject|re|fwd|reply-to)\s*:/i;

const GREETING_OR_META_RE =
  /^(?:hi|hey|hello|dear|thanks|thank you|cheers|best|regards|notes|mix notes|revision notes|feedback)\b/i;

// Common song-section heading keywords
const SECTION_KEYWORD_RE =
  /^(?:\[\s*)?(?:intro|verse|pre[-\s]?chorus|chorus|post[-\s]?chorus|bridge|solo|guitar solo|breakdown|drop|interlude|outro|coda|ending|refrain|hook|tag|turnaround|vamp|track\s*\d+|song\s*\d+|side\s*[a-d])(?:\s+[a-z0-9#./-]+){0,4}(?:\s*\])?:?$/i;

// Tag patterns inside notes: [vox], [drums], [lead-vox], #vox
const BRACKET_TAG_RE = /\[([a-zA-Z][a-zA-Z0-9_/-]{0,23})\]/g;
const HASH_TAG_RE = /(^|\s)#([a-zA-Z][a-zA-Z0-9_-]{1,23})(?=$|\s|[,.;:!?])/g;

// URLs so "https://example.com:8080" doesn't trigger false timestamp matches
const URL_RE = /\bhttps?:\/\/\S+/gi;

/**
 * Check if a non-timestamp line looks like a song or section heading.
 * @param {string} line
 * @returns {string | null}
 */
function detectSectionHeading(line) {
  const trimmed = line.trim();
  if (!trimmed) return null;

  // Markdown headings: # Song Title, ## Chorus 2, ### Bridge
  const mdHeading = /^#{1,6}\s+(.+?)\s*#*$/.exec(trimmed);
  if (mdHeading) {
    return cleanLabelText(mdHeading[1].replace(/:$/, ""));
  }

  if (EMAIL_HEADER_RE.test(trimmed)) return null;

  // Direct song-section keyword match (e.g. "Verse 1", "Chorus 2:", "[Bridge]", "Track 02 - Night Drive")
  if (SECTION_KEYWORD_RE.test(trimmed)) {
    return cleanLabelText(trimmed.replace(/^\[|\]$/g, "").replace(/:$/, ""));
  }

  // Track / Song heading with title: "Track 2 - Cold Water" or "Song 3: Harbor"
  const trackHeader = /^(?:track|song)\s+\d{1,2}\s*[-:\u2013\u2014]\s*(.{1,60})$/i.exec(trimmed);
  if (trackHeader) {
    return cleanLabelText(trimmed);
  }

  // Short colon-terminated heading like "Intro / First Verse:" or "Final Chorus:"
  if (
    trimmed.endsWith(":") &&
    trimmed.length >= 3 &&
    trimmed.length <= 50 &&
    !/[.!?]/.test(trimmed) &&
    !GREETING_OR_META_RE.test(trimmed)
  ) {
    const words = trimmed.slice(0, -1).trim().split(/\s+/);
    if (words.length <= 6) {
      return cleanLabelText(trimmed.slice(0, -1));
    }
  }

  return null;
}

/**
 * Extract [tag] and #tag annotations from a note body.
 * @param {string} rawNote
 * @returns {{ text: string, tags: string[] }}
 */
export function extractTags(rawNote) {
  const tags = [];
  const seen = new Set();

  let working = rawNote.replace(BRACKET_TAG_RE, (_m, tag) => {
    const norm = tag.toLowerCase();
    if (!seen.has(norm)) {
      seen.add(norm);
      tags.push(norm);
    }
    return " ";
  });

  working = working.replace(HASH_TAG_RE, (full, prefix, tag) => {
    const norm = tag.toLowerCase();
    if (!seen.has(norm)) {
      seen.add(norm);
      tags.push(norm);
    }
    return prefix;
  });

  const text = cleanLabelText(working.replace(/^[-:\u2013\u2014|,;]+\s*/, ""));
  return { text, tags };
}

/**
 * Format a normalized display label from tags + text.
 * @param {string} text
 * @param {string[]} tags
 * @param {{ includeTags?: boolean, section?: string | null, includeSection?: boolean }} [options]
 * @returns {string}
 */
export function buildMarkerLabel(text, tags = [], options = {}) {
  const { includeTags = true, section = null, includeSection = false } = options;
  const parts = [];
  if (includeSection && section) {
    parts.push(`${section}:`);
  }
  if (includeTags && tags.length > 0) {
    parts.push(tags.map((t) => `[${t}]`).join(" "));
  }
  if (text) {
    parts.push(text);
  }
  return cleanLabelText(parts.join(" ")) || "Marker";
}

/**
 * Strip leading list bullet/number markers without eating timestamps like "1:24".
 * @param {string} line
 * @returns {string}
 */
function stripListPrefix(line) {
  return line.replace(CHAT_EXPORT_PREFIX, "").replace(LEADING_LIST_PREFIX, "").trim();
}

/**
 * Parse one or more leading timestamps/ranges from a line.
 * Supports:
 * - "0:45 snare too loud"
 * - "[02:10] backing vocals up"
 * - "1:24-1:38 vocal buried"
 * - "0:45, 1:45 - vocal sibilance"
 * - "0:45 & 1:45 kick click"
 * - "@ 1:24 guitar feedback"
 *
 * @param {string} content
 * @returns {{ spans: Array<{ startSec: number, endSec: number | null, swapped: boolean }>, remainder: string } | null}
 */
function parseLeadingTimestamps(content) {
  let cursor = content.replace(/^(?:@|at)\s+/i, "").trim();
  const spans = [];

  const leadingRe = new RegExp(`^${WRAPPED_TS_OR_RANGE}(?=$|[\\s,:;\\-\\u2013\\u2014|)\\]&])`, "i");
  const multiJoinRe = /^\s*(?:,|&|\band\b|\+)\s*(?:(?:@|at)\s+)?/i;

  while (cursor.length > 0) {
    const match = leadingRe.exec(cursor);
    if (!match) break;

    const rawStart = match[1] || match[3] || match[5];
    const rawEnd = match[2] || match[4] || match[6] || null;
    const startSec = parseTimestamp(rawStart);
    if (startSec === null) break;

    let endSec = null;
    let swapped = false;
    if (rawEnd) {
      const parsedEnd = parseTimestamp(rawEnd);
      if (parsedEnd !== null) {
        if (parsedEnd < startSec) {
          endSec = startSec;
          spans.push({ startSec: parsedEnd, endSec, swapped: true });
          swapped = true;
        } else if (parsedEnd > startSec) {
          endSec = parsedEnd;
          spans.push({ startSec, endSec, swapped: false });
        } else {
          spans.push({ startSec, endSec: null, swapped: false });
        }
      } else {
        spans.push({ startSec, endSec: null, swapped: false });
      }
    } else {
      spans.push({ startSec, endSec: null, swapped: false });
    }

    cursor = cursor.slice(match[0].length);

    // Check if another timestamp immediately follows via ",", "&", or "and"
    const joinMatch = multiJoinRe.exec(cursor);
    if (joinMatch) {
      const afterJoin = cursor.slice(joinMatch[0].length);
      if (leadingRe.test(afterJoin)) {
        cursor = afterJoin;
        continue;
      }
    }
    break;
  }

  if (spans.length === 0) return null;

  // Strip separator between timestamp(s) and note body
  const remainder = cursor.replace(/^\s*(?:->|[-:\u2013\u2014|])\s*/, "").trim();
  return { spans, remainder };
}

/**
 * Fallback: detect an inline or trailing timestamp in a note line, such as:
 * - 'Vocal pop on "stay" (1:42)'
 * - "Snare sounds dull at 02:15"
 * - "Guitar solo too loud 2:30-2:48"
 *
 * @param {string} content
 * @returns {{ spans: Array<{ startSec: number, endSec: number | null, swapped: boolean }>, remainder: string } | null}
 */
function parseInlineTimestamp(content) {
  // Ignore URLs when scanning for inline timestamps
  const sanitizedForScan = content.replace(URL_RE, (m) => " ".repeat(m.length));

  const inlineRe = new RegExp(
    `(?:^|\\s)(?:(?:@|at)\\s+)?${WRAPPED_TS_OR_RANGE}(?=$|[\\s,.;!?])`,
    "gi"
  );

  let bestMatch = null;
  let match;
  while ((match = inlineRe.exec(sanitizedForScan)) !== null) {
    const rawStart = match[1] || match[3] || match[5];
    const rawEnd = match[2] || match[4] || match[6] || null;
    const startSec = parseTimestamp(rawStart);
    if (startSec === null) continue;
    bestMatch = {
      index: match.index,
      length: match[0].length,
      startSec,
      rawEnd,
    };
    break;
  }

  if (!bestMatch) return null;

  let startSec = bestMatch.startSec;
  let endSec = null;
  let swapped = false;
  if (bestMatch.rawEnd) {
    const parsedEnd = parseTimestamp(bestMatch.rawEnd);
    if (parsedEnd !== null) {
      if (parsedEnd < startSec) {
        endSec = startSec;
        startSec = parsedEnd;
        swapped = true;
      } else if (parsedEnd > startSec) {
        endSec = parsedEnd;
      }
    }
  }

  const before = content.slice(0, bestMatch.index).trim();
  const after = content.slice(bestMatch.index + bestMatch.length).trim();
  const joined = [
    before.replace(/[-:\u2013\u2014|,;]+$/, "").trim(),
    after.replace(/^[-:\u2013\u2014|,;]+/, "").trim(),
  ]
    .filter(Boolean)
    .join(" ");

  return {
    spans: [{ startSec, endSec, swapped }],
    remainder: joined,
  };
}

/**
 * Assign canonical IDs (M1, M2... for point markers; R1, R2... for range regions)
 * and 1-based sequential indices.
 *
 * @template T
 * @param {T[]} markers
 * @returns {T[]}
 */
export function assignMarkerIds(markers) {
  let mNum = 0;
  let rNum = 0;
  return markers.map((marker, idx) => {
    const isRange =
      typeof marker.endSec === "number" &&
      Number.isFinite(marker.endSec) &&
      marker.endSec > marker.startSec;
    const id = isRange ? `R${++rNum}` : `M${++mNum}`;
    return {
      ...marker,
      id,
      index: idx + 1,
      isRange,
      endSec: isRange ? roundSeconds(marker.endSec) : null,
      startSec: roundSeconds(marker.startSec),
    };
  });
}

/**
 * Parse raw plain-text mix revision notes into structured markers & regions.
 *
 * @param {string} input
 * @param {{
 *   sort?: boolean,
 *   offsetSec?: number,
 *   includeSectionInLabel?: boolean,
 *   includeTagsInLabel?: boolean,
 *   deduplicate?: boolean
 * }} [options]
 */
export function parseMixNotes(input, options = {}) {
  const {
    sort = true,
    offsetSec = 0,
    includeSectionInLabel = false,
    includeTagsInLabel = true,
    deduplicate = false,
  } = options;

  const textInput = typeof input === "string" ? input : "";
  const lines = textInput.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");

  const parsedMarkers = [];
  const skippedLines = [];
  const sections = [];
  const warnings = [];
  let currentSection = null;
  let blankCount = 0;

  for (let i = 0; i < lines.length; i++) {
    const lineNumber = i + 1;
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (!trimmed) {
      blankCount++;
      continue;
    }

    // Strip leading bullets/checkboxes/list numbers before checking timestamps
    const stripped = stripListPrefix(trimmed);

    // Try leading timestamp(s) first, then inline/trailing timestamp
    let found = parseLeadingTimestamps(stripped);
    if (!found && !EMAIL_HEADER_RE.test(trimmed)) {
      found = parseInlineTimestamp(stripped);
    }

    if (!found) {
      const heading = detectSectionHeading(trimmed);
      if (heading) {
        currentSection = heading;
        if (!sections.includes(heading)) sections.push(heading);
        continue;
      }
      skippedLines.push({
        lineNumber,
        text: trimmed,
        reason: EMAIL_HEADER_RE.test(trimmed) ? "email-header" : "no-timestamp",
      });
      continue;
    }

    const { text: cleanNote, tags } = extractTags(found.remainder);

    for (const span of found.spans) {
      if (span.swapped) {
        warnings.push(
          `Line ${lineNumber}: end time was earlier than start time; swapped range automatically.`
        );
      }
      const shiftedStart = roundSeconds(Math.max(0, span.startSec + offsetSec));
      const shiftedEnd =
        span.endSec !== null
          ? roundSeconds(Math.max(shiftedStart, span.endSec + offsetSec))
          : null;
      const isRange = shiftedEnd !== null && shiftedEnd > shiftedStart;

      const noteText = cleanNote || (currentSection ? currentSection : "Note");
      const label = buildMarkerLabel(noteText, tags, {
        includeTags: includeTagsInLabel,
        section: currentSection,
        includeSection: includeSectionInLabel,
      });

      parsedMarkers.push({
        id: "",
        index: 0,
        startSec: shiftedStart,
        endSec: isRange ? shiftedEnd : null,
        isRange,
        text: noteText,
        tags,
        section: currentSection,
        label,
        color: null,
        lineNumber,
        raw: trimmed,
      });
    }
  }

  let finalMarkers = parsedMarkers;
  if (sort) {
    finalMarkers = [...finalMarkers].sort((a, b) => {
      if (a.startSec !== b.startSec) return a.startSec - b.startSec;
      const aEnd = a.endSec ?? a.startSec;
      const bEnd = b.endSec ?? b.startSec;
      if (aEnd !== bEnd) return aEnd - bEnd;
      return (a.lineNumber ?? 0) - (b.lineNumber ?? 0);
    });
  }

  if (deduplicate) {
    const seen = new Set();
    finalMarkers = finalMarkers.filter((m) => {
      const key = `${m.startSec}|${m.endSec ?? ""}|${m.label.toLowerCase()}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  finalMarkers = assignMarkerIds(finalMarkers);

  const rangeCount = finalMarkers.filter((m) => m.isRange).length;
  const pointCount = finalMarkers.length - rangeCount;

  return {
    markers: finalMarkers,
    skippedLines,
    sections,
    warnings,
    stats: {
      totalLines: lines.length,
      parsedCount: finalMarkers.length,
      pointCount,
      rangeCount,
      skippedCount: skippedLines.length,
      blankCount,
      sectionCount: sections.length,
    },
  };
}
