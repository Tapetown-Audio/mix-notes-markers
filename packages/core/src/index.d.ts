export interface Marker {
  /** Canonical ID: M1, M2... for point markers, R1, R2... for range regions */
  id: string;
  /** 1-based sequential index across all markers */
  index: number;
  /** Start time in seconds */
  startSec: number;
  /** End time in seconds for range regions, or null for point markers */
  endSec: number | null;
  /** True when endSec > startSec */
  isRange: boolean;
  /** Clean note text without tags or timestamps */
  text: string;
  /** Extracted lowercase category tags (e.g. ["vox", "drums"]) */
  tags: string[];
  /** Nearest preceding song or section heading, or null */
  section: string | null;
  /** Display label combining tags and note text */
  label: string;
  /** Optional color string (e.g. REAPER hex color) */
  color: string | null;
  /** Original 1-based source line number when parsed from text */
  lineNumber: number | null;
  /** Original raw line or label text */
  raw: string;
}

export interface SkippedLine {
  lineNumber: number;
  text: string;
  reason: "email-header" | "no-timestamp";
}

export interface ParseStats {
  totalLines: number;
  parsedCount: number;
  pointCount: number;
  rangeCount: number;
  skippedCount: number;
  blankCount: number;
  sectionCount: number;
}

export interface ParseMixNotesOptions {
  /** Sort markers chronologically by startSec (default: true) */
  sort?: boolean;
  /** Shift all timestamps by this many seconds (default: 0) */
  offsetSec?: number;
  /** Prefix marker labels with their section heading (default: false) */
  includeSectionInLabel?: boolean;
  /** Include [tag] prefixes inside marker.label (default: true) */
  includeTagsInLabel?: boolean;
  /** Drop exact duplicate markers (default: false) */
  deduplicate?: boolean;
}

export interface ParseMixNotesResult {
  markers: Marker[];
  skippedLines: SkippedLine[];
  sections: string[];
  warnings: string[];
  stats: ParseStats;
}

export interface ParseTimestampOptions {
  /** Frames per second for SMPTE HH:MM:SS:FF parsing (default: 30) */
  fps?: number;
  /** Allow plain numeric seconds without colons (default: false) */
  allowBareSeconds?: boolean;
}

export interface FormatTimestampOptions {
  includeHours?: boolean;
  padHours?: boolean;
  padMinutes?: boolean;
  decimals?: "auto" | number;
}

export interface EncodeMidiOptions {
  /** Tempo in beats per minute (default: 120) */
  bpm?: number;
  /** Pulses (ticks) per quarter note, 1..32767 (default: 480 -> 960 ticks/sec at 120 BPM) */
  ppqn?: number;
  /** Optional start offset in seconds added to every marker (default: 0) */
  startOffsetSec?: number;
  /** MIDI Track Name meta-event 0xFF 0x03 (default: "Mix Notes") */
  trackName?: string;
  /** How range markers (start-end) are represented in MIDI: "label" | "start-end" | "start-only" */
  rangeMode?: "label" | "start-end" | "start-only";
  /** Transliterate marker labels to strict 7-bit ASCII (default: false, UTF-8) */
  ascii?: boolean;
  /** Maximum marker label character length (default: 255) */
  maxLabelLength?: number;
  /** Include 4/4 time signature meta-event at tick 0 (default: true) */
  includeTimeSignature?: boolean;
}

export interface MidiDecodeMetadata {
  format: number;
  trackCount: number;
  ppqn: number | null;
  isSmpte: boolean;
  initialBpm: number;
  tempoChanges: number;
  trackName: string | null;
}

export interface DecodeMidiResult {
  markers: Marker[];
  warnings: string[];
  metadata: MidiDecodeMetadata;
}

export interface ExportReaperOptions {
  includeSection?: boolean;
  defaultColor?: string;
}

export interface ExportAudacityOptions {
  includeSection?: boolean;
}

export interface ExportProToolsOptions {
  sessionName?: string;
  sampleRate?: number;
  includeSection?: boolean;
}

export interface ExportChecklistOptions {
  title?: string;
  groupBySection?: boolean;
  includeHours?: boolean;
}

export interface ImportProToolsOptions {
  sampleRate?: number;
  fps?: number;
  timecodeStartSec?: number;
}

export interface ImportResult<M = Record<string, unknown>> {
  format: "reaper" | "audacity" | "protools" | "midi" | "notes";
  markers: Marker[];
  warnings: string[];
  metadata: M;
}

export interface ImportAutoOptions extends ImportProToolsOptions {
  filename?: string;
  format?: "auto" | "midi" | "reaper" | "audacity" | "protools" | "notes";
  includeCuePoints?: boolean;
}

export function roundSeconds(value: number): number;
export function parseTimestamp(raw: string, options?: ParseTimestampOptions): number | null;
export function formatTimestamp(seconds: number, options?: FormatTimestampOptions): string;
export function formatReaperTime(seconds: number): string;
export function formatAudacityTime(seconds: number): string;
export function formatTimeRange(
  startSec: number,
  endSec?: number | null,
  options?: FormatTimestampOptions
): string;
export function cleanLabelText(text: string): string;
export function transliterateAscii(text: string): string;

export function parseMixNotes(input: string, options?: ParseMixNotesOptions): ParseMixNotesResult;
export function extractTags(rawNote: string): { text: string; tags: string[] };
export function buildMarkerLabel(
  text: string,
  tags?: string[],
  options?: { includeTags?: boolean; section?: string | null; includeSection?: boolean }
): string;
export function assignMarkerIds<T extends Partial<Marker> & { startSec: number }>(
  markers: T[]
): Array<T & Marker>;

export function encodeVlq(value: number): number[];
export function decodeVlq(
  bytes: Uint8Array,
  offset: number
): { value: number; nextOffset: number };
export function encodeMidiMarkers(
  markers: Array<Pick<Marker, "startSec"> & Partial<Marker>>,
  options?: EncodeMidiOptions
): Uint8Array;
export function decodeMidiMarkers(
  input: Uint8Array | ArrayBuffer,
  options?: { includeCuePoints?: boolean }
): DecodeMidiResult;

export function exportReaperCsv(
  markers: Array<Pick<Marker, "startSec"> & Partial<Marker>>,
  options?: ExportReaperOptions
): string;
export function exportAudacityLabels(
  markers: Array<Pick<Marker, "startSec"> & Partial<Marker>>,
  options?: ExportAudacityOptions
): string;
export function exportProToolsText(
  markers: Array<Pick<Marker, "startSec"> & Partial<Marker>>,
  options?: ExportProToolsOptions
): string;
export function exportMarkdownChecklist(
  markers: Array<Pick<Marker, "startSec"> & Partial<Marker>>,
  options?: ExportChecklistOptions
): string;
export function exportPlainTextChecklist(
  markers: Array<Pick<Marker, "startSec"> & Partial<Marker>>,
  options?: ExportChecklistOptions
): string;

export function importReaperCsv(csvText: string): ImportResult<{ rowCount: number }>;
export function importAudacityLabels(txt: string): ImportResult<{ rowCount: number }>;
export function importProToolsText(
  txt: string,
  options?: ImportProToolsOptions
): ImportResult<{ sessionName: string | null; sampleRate: number; fps: number }>;
export function importMidiFile(
  bytes: Uint8Array | ArrayBuffer,
  options?: { includeCuePoints?: boolean }
): ImportResult<MidiDecodeMetadata>;
export function importMarkersAuto(
  input: string | Uint8Array | ArrayBuffer,
  options?: ImportAutoOptions
): ImportResult;
