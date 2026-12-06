import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

import {
  decodeMidiMarkers,
  decodeVlq,
  encodeMidiMarkers,
  encodeVlq,
  exportAudacityLabels,
  exportMarkdownChecklist,
  exportPlainTextChecklist,
  exportProToolsText,
  exportReaperCsv,
  formatAudacityTime,
  formatReaperTime,
  formatTimestamp,
  importAudacityLabels,
  importMarkersAuto,
  importMidiFile,
  importProToolsText,
  importReaperCsv,
  parseMixNotes,
  parseTimestamp,
  transliterateAscii,
} from "../src/index.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI_PATH = resolve(__dirname, "../bin/mix-notes-markers.mjs");

test("timestamp parsing and formatting covers M:SS, MM:SS.sss, comma decimals, H:MM:SS, SMPTE, and units", () => {
  assert.equal(parseTimestamp("0:45"), 45);
  assert.equal(parseTimestamp("01:24"), 84);
  assert.equal(parseTimestamp("01:24.5"), 84.5);
  assert.equal(parseTimestamp("01:24,25"), 84.25);
  assert.equal(parseTimestamp("00:01:24"), 84);
  assert.equal(parseTimestamp("1:05:12.500"), 3912.5);
  assert.equal(parseTimestamp("00:01:00:15", { fps: 30 }), 60.5);
  assert.equal(parseTimestamp("1m24s"), 84);
  assert.equal(parseTimestamp("1h02m03.5s"), 3723.5);

  // Reject invalid / false-positive tokens
  assert.equal(parseTimestamp("80s"), null);
  assert.equal(parseTimestamp("1:75"), null);
  assert.equal(parseTimestamp("120"), null);
  assert.equal(parseTimestamp("120.5", { allowBareSeconds: true }), 120.5);

  assert.equal(formatTimestamp(45), "00:45");
  assert.equal(formatTimestamp(84.5), "01:24.5");
  assert.equal(formatTimestamp(3912.5), "1:05:12.5");
  assert.equal(formatReaperTime(84.5), "1:24.500");
  assert.equal(formatReaperTime(3912.25), "1:05:12.250");
  assert.equal(formatAudacityTime(84.5), "84.500000");
});

test("messy real-world band email fixture parses bullets, ranges, tags, headings, and reports chatter cleanly", () => {
  const messyEmail = `From: Mads <mads@band.dk>
Subject: Re: Night Drive mix v2 notes!

Hey Rasmus,
Loved the new mix!! The 80s snare vibe is killer. Just a few small things we caught in the rehearsal room:

Intro:
- 0:04.5 subtle mouth click before acoustic enters [edit]
• 0:45 [drums] snare feels about 1dB too loud on the fill

Chorus 1
1. 1:24-1:38 [vox] lead vocal slightly buried under fuzz guitars
2) 01:24.5 [gtr] left guitar swells a bit harsh at 3kHz
* [02:10] bring up backing vocals + tambourine

## Bridge
- 00:02:45–00:03:02 bass sustains nicely, keep the room mics wide
- 0:55, 1:55 [vox] slight sibilance on "summer"
- Vocal pops on the word "stay" (03:18)

Also check https://bandcamp.com:443/track/night-drive when you get a chance.
Thanks so much, speak tomorrow!
Best, Mads`;

  const res = parseMixNotes(messyEmail);

  assert.equal(res.warnings.length, 0);
  assert.deepEqual(res.sections, ["Intro", "Chorus 1", "Bridge"]);
  assert.equal(res.markers.length, 9);

  // Chronological order verified
  const starts = res.markers.map((m) => m.startSec);
  for (let i = 1; i < starts.length; i++) {
    assert.ok(starts[i] >= starts[i - 1], `Expected sorted markers, got ${starts}`);
  }

  // First marker: 0:04.5 [edit]
  assert.equal(res.markers[0].startSec, 4.5);
  assert.equal(res.markers[0].isRange, false);
  assert.deepEqual(res.markers[0].tags, ["edit"]);
  assert.equal(res.markers[0].section, "Intro");
  assert.equal(res.markers[0].label, "[edit] subtle mouth click before acoustic enters");

  // Multi-timestamp line "0:55, 1:55" produced two separate markers
  const sib = res.markers.filter((m) => m.text.includes('sibilance on "summer"'));
  assert.equal(sib.length, 2);
  assert.equal(sib[0].startSec, 55);
  assert.equal(sib[1].startSec, 115);

  // Range with hyphen: 1:24-1:38 -> R1
  const chorusRange = res.markers.find((m) => m.startSec === 84 && m.isRange);
  assert.ok(chorusRange);
  assert.equal(chorusRange.id, "R1");
  assert.equal(chorusRange.endSec, 98);
  assert.deepEqual(chorusRange.tags, ["vox"]);
  assert.equal(chorusRange.section, "Chorus 1");

  // Range with en-dash + HH:MM:SS: 00:02:45–00:03:02 -> R2
  const bridgeRange = res.markers.find((m) => m.startSec === 165 && m.isRange);
  assert.ok(bridgeRange);
  assert.equal(bridgeRange.id, "R2");
  assert.equal(bridgeRange.endSec, 182);
  assert.equal(bridgeRange.section, "Bridge");

  // Inline trailing timestamp (03:18)
  const inlineNote = res.markers.find((m) => m.startSec === 198);
  assert.ok(inlineNote);
  assert.equal(inlineNote.text, 'Vocal pops on the word "stay"');

  // Chatter & email headers transparently reported in skippedLines, URL not false-matched
  assert.ok(res.skippedLines.some((s) => s.reason === "email-header" && s.text.startsWith("From:")));
  assert.ok(res.skippedLines.some((s) => s.text.includes("80s snare vibe")));
  assert.ok(res.skippedLines.some((s) => s.text.includes("https://bandcamp.com:443")));
  assert.equal(res.stats.rangeCount, 2);
  assert.equal(res.stats.pointCount, 7);
});

test("MIDI VLQ roundtrip covers 1-byte, 2-byte, 3-byte, and 4-byte boundary values", () => {
  const values = [0, 1, 127, 128, 255, 16383, 16384, 80640, 2097151, 2097152, 4348800];
  for (const v of values) {
    const encoded = encodeVlq(v);
    const decoded = decodeVlq(new Uint8Array(encoded), 0);
    assert.equal(decoded.value, v);
    assert.equal(decoded.nextOffset, encoded.length);
  }
});

test("Standard MIDI File (.mid) binary encode -> decode roundtrip preserves exact timestamps, labels, and >1hr timecodes", () => {
  const notes = `
0:00 Intro count-in
0:45 [drums] snare too loud
01:24.5 [vox] lift lead vocal +1dB
01:24-01:38 [gtr] widen chorus guitars
1:12:45.250 Live encore crowd fade in Århus (Søndermarken)
`;
  const { markers } = parseMixNotes(notes);
  const midiBytes = encodeMidiMarkers(markers, {
    bpm: 120,
    ppqn: 480,
    trackName: "Søndermarken Live",
    rangeMode: "label",
  });

  // Verify binary SMF Type 0 structure directly
  assert.equal(String.fromCharCode(...midiBytes.slice(0, 4)), "MThd");
  assert.equal(midiBytes[9], 0); // Format 0
  assert.equal(midiBytes[11], 1); // 1 track
  assert.equal((midiBytes[12] << 8) | midiBytes[13], 480); // 480 PPQN
  assert.equal(String.fromCharCode(...midiBytes.slice(14, 18)), "MTrk");
  // Ends with 00 FF 2F 00
  assert.deepEqual(Array.from(midiBytes.slice(-4)), [0x00, 0xff, 0x2f, 0x00]);

  // Decode and verify exact timestamps & labels
  const decoded = decodeMidiMarkers(midiBytes);
  assert.equal(decoded.metadata.format, 0);
  assert.equal(decoded.metadata.ppqn, 480);
  assert.equal(decoded.metadata.initialBpm, 120);
  assert.equal(decoded.metadata.trackName, "Søndermarken Live");
  assert.equal(decoded.markers.length, markers.length);

  for (let i = 0; i < markers.length; i++) {
    assert.ok(
      Math.abs(decoded.markers[i].startSec - markers[i].startSec) < 0.0011,
      `Timestamp mismatch at #${i}: ${decoded.markers[i].startSec} vs ${markers[i].startSec}`
    );
  }

  assert.equal(decoded.markers[1].label, "[drums] snare too loud");
  assert.equal(decoded.markers[2].label, "[gtr] widen chorus guitars (01:24-01:38)");
  assert.equal(decoded.markers[4].startSec, 4365.25);
  assert.equal(decoded.markers[4].label, "Live encore crowd fade in Århus (Søndermarken)");
});

test("MIDI encoder supports custom BPM/offset, start-end rangeMode, and ASCII transliteration", () => {
  const { markers } = parseMixNotes("1:00-1:10 [vox] Århus café chorus");

  const startEndMidi = encodeMidiMarkers(markers, {
    bpm: 96,
    ppqn: 960,
    startOffsetSec: 2.5,
    rangeMode: "start-end",
    ascii: true,
  });

  const decoded = decodeMidiMarkers(startEndMidi);
  assert.equal(decoded.metadata.initialBpm, 96);
  assert.equal(decoded.metadata.ppqn, 960);
  assert.equal(decoded.markers.length, 2);
  assert.ok(Math.abs(decoded.markers[0].startSec - 62.5) < 0.002);
  assert.ok(Math.abs(decoded.markers[1].startSec - 72.5) < 0.002);
  assert.equal(decoded.markers[0].label, "[vox] Aarh" + "us cafe chorus [START]");
  assert.equal(decoded.markers[1].label, "[vox] Aarh" + "us cafe chorus [END]");

  // Verify strict 7-bit ASCII transliteration directly (title case + all-caps)
  assert.equal(transliterateAscii("København — Århus café “live”"), 'Koebenhavn - Aarhus cafe "live"');
  assert.equal(transliterateAscii("ÅRHUS ØRESUND"), "AARHUS OERESUND");
});

test("WhatsApp chat exports, empty input, deduplication, and invalid MIDI buffers are handled cleanly", () => {
  const whatsapp = `[14:32, 06/12/2026] Mads: 0:45 snare too loud
06/12/2026, 14:33 - Sofie: 1:24-1:38 [vox] lift chorus vocal
[14:34, 06/12/2026] Mads: sounds awesome overall!
[14:35, 06/12/2026] Mads: 0:45 snare too loud`;

  const parsed = parseMixNotes(whatsapp, { deduplicate: true });
  assert.equal(parsed.markers.length, 2);
  assert.equal(parsed.markers[0].startSec, 45);
  assert.equal(parsed.markers[0].label, "snare too loud");
  assert.equal(parsed.markers[1].startSec, 84);
  assert.equal(parsed.markers[1].endSec, 98);
  assert.equal(parsed.skippedLines.length, 1);

  const empty = parseMixNotes("");
  assert.equal(empty.markers.length, 0);
  assert.equal(empty.stats.parsedCount, 0);

  assert.throws(() => decodeMidiMarkers(new Uint8Array([1, 2, 3])), /too small/i);
  assert.throws(() => decodeMidiMarkers(new TextEncoder().encode("NOT_A_MIDI_FILE_1234")), /MThd/);
});

test("MIDI decoder handles multi-track Format 1 files with tempo changes and channel notes", () => {
  // Build a synthetic Format 1 MIDI file:
  // Track 0: Tempo 120 BPM (tick 0) -> Tempo 60 BPM (tick 960 = 1.0s) -> Marker "After slowdown" at tick 1440 (1.0s + 1.0s = 2.0s)
  // Track 1: Note On/Off events with running status + Marker "From track 2" at tick 480 (0.5s)
  const t0 = [
    0x00, 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20, // tick 0: 120 BPM (500,000 us/q)
    ...encodeVlq(960), 0xff, 0x51, 0x03, 0x0f, 0x42, 0x40, // tick 960 (1.0s): 60 BPM (1,000,000 us/q)
    ...encodeVlq(480), 0xff, 0x06, 14, ...Array.from(Buffer.from("After slowdown")), // tick 1440 (2.0s)
    0x00, 0xff, 0x2f, 0x00,
  ];
  const t1 = [
    0x00, 0x90, 0x3c, 0x64, // Note On C4
    0x60, 0x3c, 0x00, // Running status Note On vel 0
    ...encodeVlq(384), 0xff, 0x06, 12, ...Array.from(Buffer.from("From track 2")), // tick 480 (0.5s)
    0x00, 0xff, 0x2f, 0x00,
  ];

  const buf = Buffer.concat([
    Buffer.from("MThd"),
    Buffer.from([0, 0, 0, 6, 0, 1, 0, 2, 0x01, 0xe0]), // Format 1, 2 tracks, 480 PPQN
    Buffer.from("MTrk"),
    Buffer.from([0, 0, 0, t0.length]),
    Buffer.from(t0),
    Buffer.from("MTrk"),
    Buffer.from([0, 0, 0, t1.length]),
    Buffer.from(t1),
  ]);

  const decoded = decodeMidiMarkers(new Uint8Array(buf));
  assert.equal(decoded.metadata.format, 1);
  assert.equal(decoded.metadata.trackCount, 2);
  assert.equal(decoded.metadata.tempoChanges, 2);
  assert.equal(decoded.markers.length, 2);
  assert.equal(decoded.markers[0].label, "From track 2");
  assert.equal(decoded.markers[0].startSec, 0.5);
  assert.equal(decoded.markers[1].label, "After slowdown");
  assert.equal(decoded.markers[1].startSec, 2);
});

test("REAPER Marker/Region CSV roundtrip preserves M# markers, R# regions, commas, quotes, and length", () => {
  const input = `
0:45 [drums] snare, kick, and hat balance
1:24-1:38 [vox] lift "chorus" hook +1.5dB
1:02:10-1:02:40 Encore applause fade
`;
  const { markers } = parseMixNotes(input);
  const csv = exportReaperCsv(markers);

  assert.match(csv, /^#,Name,Start,End,Length,Color\n/);
  assert.match(csv, /M1,"\[drums\] snare, kick, and hat balance",0:45\.000,,,/);
  assert.match(csv, /R1,"\[vox\] lift ""chorus"" hook \+1\.5dB",1:24\.000,1:38\.000,0:14\.000,/);
  assert.match(csv, /R2,Encore applause fade,1:02:10\.000,1:02:40\.000,0:30\.000,/);

  const reimported = importReaperCsv(csv);
  assert.equal(reimported.format, "reaper");
  assert.equal(reimported.warnings.length, 0);
  assert.equal(reimported.markers.length, 3);
  assert.equal(reimported.markers[0].isRange, false);
  assert.equal(reimported.markers[0].startSec, 45);
  assert.equal(reimported.markers[0].label, "[drums] snare, kick, and hat balance");
  assert.equal(reimported.markers[1].isRange, true);
  assert.equal(reimported.markers[1].startSec, 84);
  assert.equal(reimported.markers[1].endSec, 98);
  assert.equal(reimported.markers[1].label, '[vox] lift "chorus" hook +1.5dB');
  assert.equal(reimported.markers[2].startSec, 3730);
  assert.equal(reimported.markers[2].endSec, 3760);
});

test("Audacity Labels (.txt) roundtrip uses exact 6 decimal places and skips spectral lines", () => {
  const { markers } = parseMixNotes("0:12.5 click edit\n1:24-1:38.25 [vox] chorus lift");
  const txt = exportAudacityLabels(markers);

  assert.equal(
    txt,
    "12.500000\t12.500000\tclick edit\n84.000000\t98.250000\t[vox] chorus lift\n"
  );

  const withSpectral = `${txt}\\ 120.000000\t4500.000000\n`;
  const reimported = importAudacityLabels(withSpectral);
  assert.equal(reimported.format, "audacity");
  assert.equal(reimported.markers.length, 2);
  assert.equal(reimported.markers[0].isRange, false);
  assert.equal(reimported.markers[0].startSec, 12.5);
  assert.equal(reimported.markers[1].isRange, true);
  assert.equal(reimported.markers[1].startSec, 84);
  assert.equal(reimported.markers[1].endSec, 98.25);
});

test("Pro Tools Session Info (.txt) export and real-world import (Min:Sec, Bars|Beats sample fallback, SMPTE)", () => {
  const { markers } = parseMixNotes("Chorus 1:\n0:45 [drums] snare up\n1:24-1:38 [vox] vocal louder");
  const ptExport = exportProToolsText(markers, { sessionName: "Night Drive", sampleRate: 48000 });
  assert.match(ptExport, /M A R K E R S  L I S T I N G/);

  const roundtrip = importProToolsText(ptExport);
  assert.equal(roundtrip.metadata.sessionName, "Night Drive");
  assert.equal(roundtrip.metadata.sampleRate, 48000);
  assert.equal(roundtrip.markers.length, 2);
  assert.equal(roundtrip.markers[0].startSec, 45);
  assert.equal(roundtrip.markers[1].startSec, 84);
  assert.equal(roundtrip.markers[1].endSec, 98);
  assert.equal(roundtrip.markers[1].section, "Chorus 1");

  // Real-world Pro Tools Bars|Beats session export where LOCATION is Bars|Beats and TIME REFERENCE is Samples
  const barsBeatsSession = `SESSION NAME:\tHarbor_Mix_v3
SAMPLE RATE:\t48000.000000
BIT DEPTH:\t24-bit
TIMECODE FORMAT:\t25 Frame

M A R K E R S  L I S T I N G
#   \tLOCATION     \tTIME REFERENCE    \tUNITS    \tNAME                             \tCOMMENTS
1   \t5|1|000      \t480000            \tSamples  \tVerse 1 vocal breath             \tCheck de-esser
2   \t21|3|480     \t2400000           \tSamples  \tChorus 1 guitars                 \t

P L U G - I N S  L I S T I N G
MANUFACTURER\tPLUG-IN NAME
`;

  const ptImported = importProToolsText(barsBeatsSession);
  assert.equal(ptImported.markers.length, 2);
  assert.equal(ptImported.markers[0].startSec, 10);
  assert.equal(ptImported.markers[0].label, "Verse 1 vocal breath (Check de-esser)");
  assert.equal(ptImported.markers[1].startSec, 50);

  // SMPTE timecode starting at 01:00:00:00 with timecodeStartSec = 3600
  const smpteSession = `SESSION NAME:\tFilmCue
TIMECODE FORMAT:\t25 Frame

M A R K E R S  L I S T I N G
#\tLOCATION\tTIME REFERENCE\tUNITS\tNAME\tCOMMENTS
1\t01:00:45:00\t2160000\tSamples\tCue In\t
`;
  const smpteImported = importProToolsText(smpteSession, { timecodeStartSec: 3600 });
  assert.equal(smpteImported.markers.length, 1);
  assert.equal(smpteImported.markers[0].startSec, 45);
});

test("edge cases: out-of-order notes, inverted range warning, checklists, and auto-detect importer", () => {
  const input = `
3:10 outro fade too fast
1:38-1:24 inverted range typo
0:15 intro guitar hiss
`;
  const sorted = parseMixNotes(input);
  assert.equal(sorted.warnings.length, 1);
  assert.equal(sorted.markers[0].startSec, 15);
  assert.equal(sorted.markers[1].startSec, 84);
  assert.equal(sorted.markers[1].endSec, 98);
  assert.equal(sorted.markers[2].startSec, 190);

  const unsorted = parseMixNotes(input, { sort: false });
  assert.equal(unsorted.markers[0].startSec, 190);

  const md = exportMarkdownChecklist(sorted.markers, { title: "Rev 2" });
  assert.match(md, /^# Rev 2\n/);
  assert.match(md, /- \[ \] 00:15 intro guitar hiss/);
  assert.match(md, /- \[ \] 01:24-01:38 inverted range typo/);

  const plain = exportPlainTextChecklist(sorted.markers);
  assert.match(plain, /\[ \] 01:24-01:38 - inverted range typo/);

  // Auto-detect across all 5 formats
  assert.equal(importMarkersAuto(encodeMidiMarkers(sorted.markers)).format, "midi");
  assert.equal(importMarkersAuto(exportReaperCsv(sorted.markers)).format, "reaper");
  assert.equal(importMarkersAuto(exportAudacityLabels(sorted.markers)).format, "audacity");
  assert.equal(importMarkersAuto(exportProToolsText(sorted.markers)).format, "protools");
  assert.equal(importMarkersAuto("0:45 snare loud").format, "notes");
});

test("CLI roundtrip converts plain-text notes -> .mid -> Markdown checklist, REAPER CSV, and stdin pipe", () => {
  const workDir = mkdtempSync(join(tmpdir(), "mix-notes-cli-"));
  try {
    const notesPath = join(workDir, "notes.txt");
    const midiPath = join(workDir, "markers.mid");
    const csvPath = join(workDir, "markers.csv");

    writeFileSync(
      notesPath,
      "Hey team!\n- 0:45 [drums] snare louder\n- 1:24-1:38 [vox] chorus vocal up\n",
      "utf8"
    );

    // 1. Notes -> MIDI file
    execFileSync(process.execPath, [CLI_PATH, notesPath, "-f", "midi", "-o", midiPath]);
    const midiBytes = readFileSync(midiPath);
    assert.equal(midiBytes.subarray(0, 4).toString("ascii"), "MThd");

    // 2. MIDI file -> Markdown checklist via stdout
    const mdOut = execFileSync(process.execPath, [CLI_PATH, midiPath, "-f", "markdown"], {
      encoding: "utf8",
    });
    assert.match(mdOut, /- \[ \] 00:45 \[drums\] snare louder/);
    assert.match(mdOut, /- \[ \] 01:24 \[vox\] chorus vocal up \(01:24-01:38\)/);

    // 3. Notes -> REAPER CSV inferred from -o .csv extension
    execFileSync(process.execPath, [CLI_PATH, notesPath, "-o", csvPath]);
    const csvOut = readFileSync(csvPath, "utf8");
    assert.match(csvOut, /M1,\[drums\] snare louder,0:45\.000,,,/);
    assert.match(csvOut, /R1,\[vox\] chorus vocal up,1:24\.000,1:38\.000,0:14\.000,/);

    // 4. Stdin pipe -> JSON
    const jsonOut = execFileSync(process.execPath, [CLI_PATH, "-f", "json"], {
      input: "02:10 [bass] tighter low end\n",
      encoding: "utf8",
    });
    const parsedJson = JSON.parse(jsonOut);
    assert.equal(parsedJson.count, 1);
    assert.equal(parsedJson.markers[0].startSec, 130);
    assert.deepEqual(parsedJson.markers[0].tags, ["bass"]);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});
