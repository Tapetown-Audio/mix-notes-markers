/**
 * Native DAW marker exporters and checklist formatters:
 * - REAPER Marker/Region CSV (#,Name,Start,End,Length,Color)
 * - Audacity Labels TXT (start\tend\tlabel, 6 decimal places)
 * - Pro Tools Session Info / Tab-Delimited Text TXT
 * - Markdown Checklist
 * - Plain-Text Email Checklist
 */

import {
  cleanLabelText,
  formatAudacityTime,
  formatReaperTime,
  formatTimeRange,
  formatTimestamp,
  roundSeconds,
} from "./time.js";
import { assignMarkerIds } from "./parser.js";

function csvEscape(value) {
  const str = String(value ?? "");
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function getExportLabel(marker, options = {}) {
  const base = cleanLabelText(marker.label || marker.text || "Marker");
  if (options.includeSection && marker.section) {
    const prefix = `${cleanLabelText(marker.section)}: `;
    if (!base.toLowerCase().startsWith(prefix.toLowerCase())) {
      return `${prefix}${base}`;
    }
  }
  return base;
}

/**
 * Export markers & regions to REAPER Region/Marker Manager CSV.
 * Single timestamps export as Markers (M1, M2...); ranges export as Regions (R1, R2...).
 *
 * @param {Array<{ startSec: number, endSec?: number | null, label?: string, text?: string, section?: string | null, color?: string | null }>} markers
 * @param {{ includeSection?: boolean, defaultColor?: string }} [options]
 * @returns {string}
 */
export function exportReaperCsv(markers, options = {}) {
  const normalized = assignMarkerIds(markers || []);
  const lines = ["#,Name,Start,End,Length,Color"];

  for (const m of normalized) {
    const name = getExportLabel(m, options);
    const start = formatReaperTime(m.startSec);
    const color = m.color || options.defaultColor || "";
    if (m.isRange && m.endSec !== null) {
      const end = formatReaperTime(m.endSec);
      const length = formatReaperTime(roundSeconds(m.endSec - m.startSec));
      lines.push(
        [m.id, csvEscape(name), start, end, length, csvEscape(color)].join(",")
      );
    } else {
      lines.push([m.id, csvEscape(name), start, "", "", csvEscape(color)].join(","));
    }
  }

  return `${lines.join("\n")}\n`;
}

/**
 * Export markers & regions to Audacity Labels TXT (start\tend\tlabel in seconds, 6 decimals).
 *
 * @param {Array<{ startSec: number, endSec?: number | null, label?: string, text?: string, section?: string | null }>} markers
 * @param {{ includeSection?: boolean }} [options]
 * @returns {string}
 */
export function exportAudacityLabels(markers, options = {}) {
  const normalized = assignMarkerIds(markers || []);
  const lines = [];

  for (const m of normalized) {
    const start = formatAudacityTime(m.startSec);
    const end = formatAudacityTime(m.isRange && m.endSec !== null ? m.endSec : m.startSec);
    const label = getExportLabel(m, options);
    lines.push(`${start}\t${end}\t${label}`);
  }

  return lines.length > 0 ? `${lines.join("\n")}\n` : "";
}

/**
 * Export markers to a Pro Tools Session Info / Tab-Delimited Marker Table (.txt).
 *
 * @param {Array<{ startSec: number, endSec?: number | null, label?: string, text?: string, section?: string | null }>} markers
 * @param {{ sessionName?: string, sampleRate?: number, includeSection?: boolean }} [options]
 * @returns {string}
 */
export function exportProToolsText(markers, options = {}) {
  const normalized = assignMarkerIds(markers || []);
  const sessionName = cleanLabelText(options.sessionName || "Mix Notes");
  const sampleRate =
    typeof options.sampleRate === "number" && options.sampleRate > 0
      ? options.sampleRate
      : 48000;

  const lines = [
    `SESSION NAME:\t${sessionName}`,
    `SAMPLE RATE:\t${sampleRate.toFixed(6)}`,
    `TIME FORMAT:\tMin:Sec`,
    "",
    "M A R K E R S  L I S T I N G",
    "#\tLOCATION\tTIME REFERENCE\tUNITS\tNAME\tCOMMENTS",
  ];

  for (const m of normalized) {
    const location = formatReaperTime(m.startSec);
    const samples = Math.round(m.startSec * sampleRate);
    const name = getExportLabel(m, options);
    const commentParts = [];
    if (m.isRange && m.endSec !== null) {
      commentParts.push(`Range: ${formatTimeRange(m.startSec, m.endSec)}`);
    }
    if (m.section && !options.includeSection) {
      commentParts.push(`Section: ${cleanLabelText(m.section)}`);
    }
    lines.push(
      [m.index, location, samples, "Samples", name, commentParts.join(" | ")].join("\t")
    );
  }

  return `${lines.join("\n")}\n`;
}

/**
 * Export markers to a clean Markdown checklist (- [ ] 01:24 ...).
 *
 * @param {Array<{ startSec: number, endSec?: number | null, label?: string, text?: string, section?: string | null }>} markers
 * @param {{ title?: string, groupBySection?: boolean, includeHours?: boolean }} [options]
 * @returns {string}
 */
export function exportMarkdownChecklist(markers, options = {}) {
  const normalized = assignMarkerIds(markers || []);
  const title = options.title !== undefined ? options.title : "Mix Revision Checklist";
  const hasSections = normalized.some((m) => Boolean(m.section));
  const groupBySection =
    options.groupBySection !== undefined ? Boolean(options.groupBySection) : hasSections;
  const includeHours = Boolean(options.includeHours);

  const lines = [];
  if (title) {
    lines.push(`# ${cleanLabelText(title)}`, "");
  }

  let currentSection = "__NONE__";
  for (const m of normalized) {
    if (groupBySection) {
      const sec = m.section || null;
      if (sec !== currentSection) {
        if (currentSection !== "__NONE__") lines.push("");
        if (sec) {
          lines.push(`## ${cleanLabelText(sec)}`);
        } else if (currentSection !== "__NONE__") {
          lines.push("## General");
        }
        currentSection = sec;
      }
    }

    const timeStr = formatTimeRange(m.startSec, m.endSec, { includeHours });
    const label = cleanLabelText(m.label || m.text || "Marker");
    lines.push(`- [ ] ${timeStr} ${label}`);
  }

  return lines.length > 0 ? `${lines.join("\n")}\n` : "";
}

/**
 * Export markers to a clean plain-text email checklist.
 *
 * @param {Array<{ startSec: number, endSec?: number | null, label?: string, text?: string, section?: string | null }>} markers
 * @param {{ title?: string, groupBySection?: boolean, includeHours?: boolean }} [options]
 * @returns {string}
 */
export function exportPlainTextChecklist(markers, options = {}) {
  const normalized = assignMarkerIds(markers || []);
  const title = options.title !== undefined ? options.title : "";
  const hasSections = normalized.some((m) => Boolean(m.section));
  const groupBySection =
    options.groupBySection !== undefined ? Boolean(options.groupBySection) : hasSections;
  const includeHours = Boolean(options.includeHours);

  const lines = [];
  if (title) {
    lines.push(cleanLabelText(title), "");
  }

  let currentSection = "__NONE__";
  for (const m of normalized) {
    if (groupBySection) {
      const sec = m.section || null;
      if (sec !== currentSection) {
        if (currentSection !== "__NONE__") lines.push("");
        if (sec) {
          lines.push(`${cleanLabelText(sec)}:`);
        } else if (currentSection !== "__NONE__") {
          lines.push("General:");
        }
        currentSection = sec;
      }
    }

    const timeStr = formatTimeRange(m.startSec, m.endSec, { includeHours });
    const label = cleanLabelText(m.label || m.text || "Marker");
    lines.push(`[ ] ${timeStr} - ${label}`);
  }

  return lines.length > 0 ? `${lines.join("\n")}\n` : "";
}

/**
 * Format timestamp helper re-export for convenience.
 */
export { formatTimestamp };
