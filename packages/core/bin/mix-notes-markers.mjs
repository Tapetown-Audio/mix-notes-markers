#!/usr/bin/env node
/**
 * mix-notes-markers CLI
 * Convert messy plain-text mix revision notes <-> DAW markers (.mid, REAPER .csv,
 * Audacity .txt, Pro Tools .txt, Markdown/Plain-Text checklists, JSON).
 */

import { readFileSync, writeFileSync } from "node:fs";
import { extname } from "node:path";
import {
  encodeMidiMarkers,
  exportAudacityLabels,
  exportMarkdownChecklist,
  exportPlainTextChecklist,
  exportProToolsText,
  exportReaperCsv,
  importMarkersAuto,
  parseMixNotes,
} from "../src/index.js";

const VERSION = "1.0.0";

function printHelp() {
  process.stdout.write(`mix-notes-markers v${VERSION}
Convert plain-text mix revision notes to DAW markers, or DAW exports back to checklists.

Usage:
  mix-notes-markers [input-file] [options]
  cat notes.txt | mix-notes-markers --format midi -o markers.mid

Options:
  -f, --format <fmt>      Output format: midi|reaper|audacity|protools|markdown|text|json
  --from <fmt>            Input format: auto (default)|notes|midi|reaper|audacity|protools
  -o, --output <path>     Write output to file (defaults to stdout)
  --bpm <number>          MIDI tempo in BPM (default: 120)
  --ppqn <number>         MIDI ticks per quarter note (default: 480)
  --offset <seconds>      Add start offset in seconds (default: 0)
  --range-mode <mode>     MIDI ranges: label (default)|start-end|start-only
  --ascii                 Transliterate MIDI labels to strict 7-bit ASCII
  --sample-rate <hz>      Sample rate for Pro Tools text import/export (default: 48000)
  --title <text>          Session / checklist title (default: "Mix Notes")
  --include-section       Prefix DAW labels with song section heading
  --no-sort               Keep original order instead of chronological sort
  -v, --version           Print version
  -h, --help              Show this help

Examples:
  mix-notes-markers notes.txt -f midi -o song-markers.mid
  mix-notes-markers notes.txt -f reaper -o song-markers.csv
  mix-notes-markers session-info.txt -f markdown -o checklist.md
  mix-notes-markers markers.mid -f text
`);
}

function normalizeFormat(fmt) {
  if (!fmt) return null;
  const f = fmt.toLowerCase();
  if (f === "mid" || f === "midi" || f === "smf") return "midi";
  if (f === "reaper" || f === "csv") return "reaper";
  if (f === "audacity" || f === "labels") return "audacity";
  if (f === "protools" || f === "pt" || f === "ptx-txt") return "protools";
  if (f === "markdown" || f === "md") return "markdown";
  if (f === "text" || f === "txt" || f === "checklist") return "text";
  if (f === "json") return "json";
  return null;
}

function inferFormatFromPath(filePath) {
  if (!filePath) return null;
  const ext = extname(filePath).toLowerCase();
  if (ext === ".mid" || ext === ".midi") return "midi";
  if (ext === ".csv") return "reaper";
  if (ext === ".md") return "markdown";
  if (ext === ".json") return "json";
  if (ext === ".txt") return "text";
  return null;
}

function parseArgs(argv) {
  const opts = {
    inputFile: null,
    outputFile: null,
    format: null,
    from: "auto",
    bpm: 120,
    ppqn: 480,
    offset: 0,
    rangeMode: "label",
    ascii: false,
    sampleRate: 48000,
    title: "Mix Notes",
    includeSection: false,
    sort: true,
    help: false,
    version: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      opts.help = true;
    } else if (arg === "-v" || arg === "--version") {
      opts.version = true;
    } else if (arg === "-f" || arg === "--format") {
      opts.format = argv[++i];
    } else if (arg === "--from") {
      opts.from = argv[++i] || "auto";
    } else if (arg === "-o" || arg === "--output") {
      opts.outputFile = argv[++i];
    } else if (arg === "--bpm") {
      opts.bpm = Number(argv[++i]);
    } else if (arg === "--ppqn") {
      opts.ppqn = Number(argv[++i]);
    } else if (arg === "--offset") {
      opts.offset = Number(argv[++i]);
    } else if (arg === "--range-mode") {
      opts.rangeMode = argv[++i] || "label";
    } else if (arg === "--ascii") {
      opts.ascii = true;
    } else if (arg === "--sample-rate") {
      opts.sampleRate = Number(argv[++i]);
    } else if (arg === "--title") {
      opts.title = argv[++i] || "Mix Notes";
    } else if (arg === "--include-section") {
      opts.includeSection = true;
    } else if (arg === "--no-sort") {
      opts.sort = false;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (!opts.inputFile) {
      opts.inputFile = arg;
    } else {
      throw new Error(`Unexpected argument: ${arg}`);
    }
  }
  return opts;
}

function readInputBuffer(inputFile) {
  if (inputFile && inputFile !== "-") {
    return readFileSync(inputFile);
  }
  if (process.stdin.isTTY) {
    throw new Error("No input file provided and stdin is empty. Run with --help for usage.");
  }
  return readFileSync(0);
}

function isMidiBuffer(buf) {
  return (
    buf.length >= 4 &&
    buf[0] === 0x4d &&
    buf[1] === 0x54 &&
    buf[2] === 0x68 &&
    buf[3] === 0x64
  );
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n`);
    process.exit(1);
  }

  if (opts.help) {
    printHelp();
    process.exit(0);
  }
  if (opts.version) {
    process.stdout.write(`${VERSION}\n`);
    process.exit(0);
  }

  const outFormat =
    normalizeFormat(opts.format) ||
    inferFormatFromPath(opts.outputFile) ||
    "markdown";

  if (opts.format && !normalizeFormat(opts.format)) {
    process.stderr.write(`Error: unsupported output format "${opts.format}".\n`);
    process.exit(1);
  }

  let rawBuffer;
  try {
    rawBuffer = readInputBuffer(opts.inputFile);
  } catch (err) {
    process.stderr.write(`Error reading input: ${err.message}\n`);
    process.exit(1);
  }

  let markers = [];
  let parseDetails = null;

  try {
    const looksLikeMidi =
      opts.from === "midi" ||
      (opts.from === "auto" &&
        (isMidiBuffer(rawBuffer) ||
          (opts.inputFile && /\.midi?$/i.test(opts.inputFile))));

    if (looksLikeMidi) {
      const imported = importMarkersAuto(new Uint8Array(rawBuffer), {
        format: "midi",
        filename: opts.inputFile || "",
      });
      markers = imported.markers;
      parseDetails = imported;
    } else if (opts.from === "notes") {
      const parsed = parseMixNotes(rawBuffer.toString("utf8"), {
        sort: opts.sort,
        offsetSec: Number.isFinite(opts.offset) ? opts.offset : 0,
      });
      markers = parsed.markers;
      parseDetails = { format: "notes", ...parsed };
    } else {
      const text = rawBuffer.toString("utf8");
      const imported = importMarkersAuto(text, {
        format: opts.from,
        filename: opts.inputFile || "",
        sampleRate: Number.isFinite(opts.sampleRate) ? opts.sampleRate : 48000,
      });
      if (imported.format === "notes" && (!opts.sort || opts.offset)) {
        const reparsed = parseMixNotes(text, {
          sort: opts.sort,
          offsetSec: Number.isFinite(opts.offset) ? opts.offset : 0,
        });
        markers = reparsed.markers;
        parseDetails = { format: "notes", ...reparsed };
      } else {
        markers = imported.markers;
        parseDetails = imported;
      }
    }
  } catch (err) {
    process.stderr.write(`Error parsing input: ${err.message}\n`);
    process.exit(1);
  }

  let outputData;
  if (outFormat === "midi") {
    outputData = encodeMidiMarkers(markers, {
      bpm: Number.isFinite(opts.bpm) ? opts.bpm : 120,
      ppqn: Number.isFinite(opts.ppqn) ? opts.ppqn : 480,
      startOffsetSec:
        parseDetails?.format === "notes"
          ? 0
          : Number.isFinite(opts.offset)
          ? opts.offset
          : 0,
      trackName: opts.title,
      rangeMode: opts.rangeMode,
      ascii: opts.ascii,
    });
  } else if (outFormat === "reaper") {
    outputData = exportReaperCsv(markers, { includeSection: opts.includeSection });
  } else if (outFormat === "audacity") {
    outputData = exportAudacityLabels(markers, { includeSection: opts.includeSection });
  } else if (outFormat === "protools") {
    outputData = exportProToolsText(markers, {
      sessionName: opts.title,
      sampleRate: Number.isFinite(opts.sampleRate) ? opts.sampleRate : 48000,
      includeSection: opts.includeSection,
    });
  } else if (outFormat === "text") {
    outputData = exportPlainTextChecklist(markers, { title: opts.title });
  } else if (outFormat === "json") {
    outputData = `${JSON.stringify(
      {
        sourceFormat: parseDetails?.format || "notes",
        count: markers.length,
        markers,
        warnings: parseDetails?.warnings || [],
      },
      null,
      2
    )}\n`;
  } else {
    outputData = exportMarkdownChecklist(markers, { title: opts.title });
  }

  if (opts.outputFile) {
    writeFileSync(opts.outputFile, outputData);
  } else if (outputData instanceof Uint8Array) {
    process.stdout.write(Buffer.from(outputData));
  } else {
    process.stdout.write(outputData);
  }
}

main();
