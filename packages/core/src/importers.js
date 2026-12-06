/**
 * Bidirectional DAW marker importers:
 * - REAPER Marker/Region CSV (.csv)
 * - Audacity Labels (.txt)
 * - Pro Tools Session Info / Tab-Delimited Marker Text (.txt)
 * - Standard MIDI File (.mid)
 * - Auto-detection wrapper supporting both binary and text inputs
 */

import { cleanLabelText, parseTimestamp, roundSeconds } from "./time.js";
import { assignMarkerIds, extractTags, parseMixNotes } from "./parser.js";
import { decodeMidiMarkers } from "./midi.js";

/**
 * Parse RFC 4180 CSV into rows of string cells.
 * @param {string} text
 * @returns {string[][]}
 */
function parseCsvRows(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r") {
      if (src[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows;
}

/**
 * Import REAPER Marker/Region CSV (#,Name,Start,End,Length,Color).
 * @param {string} csvText
 */
export function importReaperCsv(csvText) {
  const rows = parseCsvRows(String(csvText || ""));
  const warnings = [];
  const rawMarkers = [];

  if (rows.length === 0) {
    return { format: "reaper", markers: [], warnings: ["Empty CSV input"], metadata: {} };
  }

  // Locate header row
  let headerIdx = -1;
  let colMap = { id: 0, name: 1, start: 2, end: 3, length: 4, color: 5 };

  for (let i = 0; i < Math.min(rows.length, 5); i++) {
    const lower = rows[i].map((c) => c.trim().toLowerCase());
    if (lower.includes("name") && lower.includes("start")) {
      headerIdx = i;
      colMap = {
        id: lower.indexOf("#"),
        name: lower.indexOf("name"),
        start: lower.indexOf("start"),
        end: lower.indexOf("end"),
        length: lower.indexOf("length"),
        color: lower.indexOf("color"),
      };
      break;
    }
  }

  const startRow = headerIdx >= 0 ? headerIdx + 1 : 0;

  for (let r = startRow; r < rows.length; r++) {
    const cols = rows[r];
    if (!cols || cols.every((c) => !c.trim())) continue;

    const idCell = colMap.id >= 0 ? (cols[colMap.id] || "").trim() : "";
    const nameCell = colMap.name >= 0 ? cleanLabelText(cols[colMap.name] || "") : "";
    const startCell = colMap.start >= 0 ? (cols[colMap.start] || "").trim() : "";
    const endCell = colMap.end >= 0 ? (cols[colMap.end] || "").trim() : "";
    const lenCell = colMap.length >= 0 ? (cols[colMap.length] || "").trim() : "";
    const colorCell = colMap.color >= 0 ? (cols[colMap.color] || "").trim() : "";

    const startSec = parseTimestamp(startCell, { allowBareSeconds: true });
    if (startSec === null) {
      warnings.push(`Row ${r + 1}: could not parse REAPER start time "${startCell}".`);
      continue;
    }

    let endSec = null;
    if (endCell) {
      const parsedEnd = parseTimestamp(endCell, { allowBareSeconds: true });
      if (parsedEnd !== null && parsedEnd > startSec) {
        endSec = parsedEnd;
      }
    } else if (lenCell && /^r/i.test(idCell)) {
      const parsedLen = parseTimestamp(lenCell, { allowBareSeconds: true });
      if (parsedLen !== null && parsedLen > 0) {
        endSec = roundSeconds(startSec + parsedLen);
      }
    }

    const label = nameCell || (endSec !== null ? "Region" : "Marker");
    const { text, tags } = extractTags(label);

    rawMarkers.push({
      id: idCell || "",
      index: 0,
      startSec,
      endSec,
      isRange: endSec !== null && endSec > startSec,
      text: text || label,
      tags,
      section: null,
      label,
      color: colorCell || null,
      lineNumber: r + 1,
      raw: cols.join(","),
    });
  }

  rawMarkers.sort((a, b) => a.startSec - b.startSec);
  const markers = assignMarkerIds(rawMarkers);

  return {
    format: "reaper",
    markers,
    warnings,
    metadata: { rowCount: markers.length },
  };
}

/**
 * Import Audacity Labels TXT (start\tend\tlabel).
 * Skips Audacity spectral extension lines beginning with "\".
 *
 * @param {string} txt
 */
export function importAudacityLabels(txt) {
  const lines = String(txt || "")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n");

  const warnings = [];
  const rawMarkers = [];

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed) continue;
    // Audacity extended frequency range lines start with "\"
    if (trimmed.startsWith("\\")) continue;

    const parts = raw.split("\t");
    if (parts.length < 2) {
      warnings.push(`Line ${i + 1}: skipped non-tab-delimited line.`);
      continue;
    }

    const startSec = parseTimestamp(parts[0].trim(), { allowBareSeconds: true });
    const endSecParsed = parseTimestamp(parts[1].trim(), { allowBareSeconds: true });
    if (startSec === null) {
      warnings.push(`Line ${i + 1}: invalid Audacity start time "${parts[0]}".`);
      continue;
    }

    let endSec = null;
    if (endSecParsed !== null && endSecParsed > startSec + 1e-6) {
      endSec = endSecParsed;
    }

    const label = cleanLabelText(parts.slice(2).join(" ")) || "Label";
    const { text, tags } = extractTags(label);

    rawMarkers.push({
      id: "",
      index: 0,
      startSec,
      endSec,
      isRange: endSec !== null,
      text: text || label,
      tags,
      section: null,
      label,
      color: null,
      lineNumber: i + 1,
      raw: trimmed,
    });
  }

  rawMarkers.sort((a, b) => a.startSec - b.startSec);
  const markers = assignMarkerIds(rawMarkers);

  return {
    format: "audacity",
    markers,
    warnings,
    metadata: { rowCount: markers.length },
  };
}

/**
 * Import Pro Tools "Export Session Info as Text" (.txt) or standalone tab-delimited marker table.
 * Supports Min:Sec, SMPTE Timecode, and Samples (via TIME REFERENCE + SAMPLE RATE fallback
 * when LOCATION is Bars|Beats).
 *
 * @param {string} txt
 * @param {{ sampleRate?: number, fps?: number, timecodeStartSec?: number }} [options]
 */
export function importProToolsText(txt, options = {}) {
  const lines = String(txt || "")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n");

  const warnings = [];
  let sessionName = null;
  let sampleRate =
    typeof options.sampleRate === "number" && options.sampleRate > 0
      ? options.sampleRate
      : 48000;
  let fps = typeof options.fps === "number" && options.fps > 0 ? options.fps : 30;
  const timecodeStartSec =
    typeof options.timecodeStartSec === "number" && Number.isFinite(options.timecodeStartSec)
      ? options.timecodeStartSec
      : 0;

  // Read top metadata block if present
  for (const line of lines) {
    const sessMatch = /^SESSION NAME:\s*(.+)$/i.exec(line.trim());
    if (sessMatch) sessionName = cleanLabelText(sessMatch[1]);

    const srMatch = /^SAMPLE RATE:\s*([0-9]+(?:\.[0-9]+)?)/i.exec(line.trim());
    if (srMatch && !options.sampleRate) {
      const parsedSr = Number(srMatch[1]);
      if (parsedSr > 0) sampleRate = parsedSr;
    }

    const tcMatch = /^TIMECODE FORMAT:\s*([0-9]+(?:\.[0-9]+)?)/i.exec(line.trim());
    if (tcMatch && !options.fps) {
      const parsedFps = Number(tcMatch[1]);
      if (parsedFps > 0) fps = parsedFps;
    }
  }

  // Locate M A R K E R S  L I S T I N G or header line (#\tLOCATION\t...)
  let headerLineIdx = -1;
  let inMarkersSection = false;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (/^M\s+A\s+R\s+K\s+E\s+R\s+S\s+L\s+I\s+S\s+T\s+I\s+N\s+G$/i.test(trimmed)) {
      inMarkersSection = true;
      continue;
    }
    if (
      /^#\s*\t\s*LOCATION\b/i.test(trimmed) ||
      (inMarkersSection && /\bLOCATION\b/i.test(trimmed) && /\bNAME\b/i.test(trimmed))
    ) {
      headerLineIdx = i;
      break;
    }
  }

  if (headerLineIdx === -1) {
    return {
      format: "protools",
      markers: [],
      warnings: ["No Pro Tools markers table (M A R K E R S  L I S T I N G) found."],
      metadata: { sessionName, sampleRate, fps },
    };
  }

  const headers = lines[headerLineIdx]
    .split("\t")
    .map((h) => h.trim().toUpperCase());

  const idxLoc = headers.findIndex((h) => h === "LOCATION");
  const idxRef = headers.findIndex((h) => h === "TIME REFERENCE");
  const idxUnits = headers.findIndex((h) => h === "UNITS");
  const idxName = headers.findIndex((h) => h === "NAME");
  const idxComments = headers.findIndex((h) => h === "COMMENTS");

  const rawMarkers = [];

  for (let i = headerLineIdx + 1; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed) {
      if (rawMarkers.length > 0) break;
      continue;
    }
    // Stop if another Pro Tools spaced-caps section begins
    if (/^[A-Z](?:\s+[A-Z]){3,}/.test(trimmed) && !trimmed.includes("\t")) {
      break;
    }

    const cols = raw.split("\t").map((c) => c.trim());
    if (cols.length < 2) continue;

    const locStr = idxLoc >= 0 ? cols[idxLoc] || "" : cols[1] || "";
    const refStr = idxRef >= 0 ? cols[idxRef] || "" : "";
    const unitsStr = idxUnits >= 0 ? (cols[idxUnits] || "").toLowerCase() : "";
    const nameStr =
      idxName >= 0 ? cleanLabelText(cols[idxName] || "") : cleanLabelText(cols[cols.length - 1] || "");
    const commentsStr = idxComments >= 0 ? cleanLabelText(cols[idxComments] || "") : "";

    let startSec = null;

    // 1. Try LOCATION directly (Min:Sec or SMPTE Timecode)
    const isSmpteLoc = /^\d{1,2}:[0-5]\d:[0-5]\d[:;]\d{2}$/.test(locStr);
    if (locStr && !locStr.includes("|")) {
      const parsedLoc = parseTimestamp(locStr, { fps });
      if (parsedLoc !== null) {
        startSec = isSmpteLoc
          ? roundSeconds(Math.max(0, parsedLoc - timecodeStartSec))
          : parsedLoc;
      }
    }

    // 2. Fallback to TIME REFERENCE in Samples (works for Bars|Beats sessions too!)
    if (startSec === null && refStr) {
      const refNum = Number(refStr.replace(/,/g, ""));
      if (Number.isFinite(refNum) && refNum >= 0 && (!unitsStr || unitsStr.includes("sample"))) {
        startSec = roundSeconds(refNum / sampleRate);
      }
    }

    if (startSec === null) {
      warnings.push(`Line ${i + 1}: could not parse Pro Tools marker location "${locStr}".`);
      continue;
    }

    // Check if COMMENTS holds an exported range like "Range: 01:24-01:38"
    let endSec = null;
    let remainingComment = commentsStr;
    const rangeMatch = /\bRange:\s*([0-9:.,]+)\s*-\s*([0-9:.,]+)/i.exec(commentsStr);
    if (rangeMatch) {
      const parsedEnd = parseTimestamp(rangeMatch[2]);
      if (parsedEnd !== null && parsedEnd > startSec) {
        endSec = parsedEnd;
      }
      remainingComment = cleanLabelText(
        commentsStr.replace(rangeMatch[0], "").replace(/^\||\|$/g, "")
      );
    }

    // Extract section metadata if present in COMMENTS
    let section = null;
    const secMatch = /\bSection:\s*([^|]+)/i.exec(remainingComment);
    if (secMatch) {
      section = cleanLabelText(secMatch[1]);
      remainingComment = cleanLabelText(
        remainingComment.replace(secMatch[0], "").replace(/^\||\|$/g, "")
      );
    }

    const combinedLabel = remainingComment
      ? cleanLabelText(`${nameStr} (${remainingComment})`)
      : nameStr || "Marker";
    const { text, tags } = extractTags(combinedLabel);

    rawMarkers.push({
      id: "",
      index: 0,
      startSec,
      endSec,
      isRange: endSec !== null && endSec > startSec,
      text: text || combinedLabel,
      tags,
      section,
      label: combinedLabel,
      color: null,
      lineNumber: i + 1,
      raw: trimmed,
    });
  }

  rawMarkers.sort((a, b) => a.startSec - b.startSec);
  const markers = assignMarkerIds(rawMarkers);

  return {
    format: "protools",
    markers,
    warnings,
    metadata: { sessionName, sampleRate, fps },
  };
}

/**
 * Import markers from a Standard MIDI File (.mid).
 * @param {Uint8Array | ArrayBuffer} bytes
 * @param {{ includeCuePoints?: boolean }} [options]
 */
export function importMidiFile(bytes, options = {}) {
  const decoded = decodeMidiMarkers(bytes, options);
  return {
    format: "midi",
    markers: decoded.markers,
    warnings: decoded.warnings,
    metadata: decoded.metadata,
  };
}

/**
 * Auto-detect input format (MIDI binary, REAPER CSV, Pro Tools Session Info TXT,
 * Audacity Labels TXT, or plain-text mix notes) and import into normalized markers.
 *
 * @param {string | Uint8Array | ArrayBuffer} input
 * @param {{
 *   filename?: string,
 *   format?: "auto" | "midi" | "reaper" | "audacity" | "protools" | "notes",
 *   sampleRate?: number,
 *   fps?: number,
 *   timecodeStartSec?: number,
 *   includeCuePoints?: boolean
 * }} [options]
 */
export function importMarkersAuto(input, options = {}) {
  const explicit = options.format && options.format !== "auto" ? options.format : null;
  const filename = (options.filename || "").toLowerCase();

  // Binary input -> MIDI
  if (input instanceof Uint8Array || input instanceof ArrayBuffer || ArrayBuffer.isView(input)) {
    return importMidiFile(input, options);
  }

  const text = String(input || "");
  if (explicit === "reaper") return importReaperCsv(text);
  if (explicit === "audacity") return importAudacityLabels(text);
  if (explicit === "protools") return importProToolsText(text, options);
  if (explicit === "notes") {
    const parsed = parseMixNotes(text);
    return {
      format: "notes",
      markers: parsed.markers,
      warnings: parsed.warnings,
      metadata: { stats: parsed.stats, skippedLines: parsed.skippedLines, sections: parsed.sections },
    };
  }

  // Content heuristics
  const trimmedStart = text.replace(/^\uFEFF/, "").trimStart();

  // 1. Pro Tools Session Info TXT
  if (
    /M\s+A\s+R\s+K\s+E\s+R\s+S\s+L\s+I\s+S\s+T\s+I\s+N\s+G/i.test(text) ||
    /^#\s*\t\s*LOCATION\t/im.test(text)
  ) {
    return importProToolsText(text, options);
  }

  // 2. REAPER CSV
  if (/^#,\s*Name,\s*Start/im.test(trimmedStart) || filename.endsWith(".csv")) {
    return importReaperCsv(text);
  }

  // 3. Audacity Labels TXT: lines matching "<float>\t<float>\t<label>"
  const firstNonEmpty = trimmedStart.split(/\r?\n/).find((l) => l.trim().length > 0) || "";
  if (/^\d+(?:\.\d+)?\t\d+(?:\.\d+)?\t/.test(firstNonEmpty)) {
    return importAudacityLabels(text);
  }

  // 4. Fallback: tolerant plain-text mix notes
  const parsed = parseMixNotes(text);
  return {
    format: "notes",
    markers: parsed.markers,
    warnings: parsed.warnings,
    metadata: { stats: parsed.stats, skippedLines: parsed.skippedLines, sections: parsed.sections },
  };
}
