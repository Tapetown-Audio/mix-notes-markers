# mix-notes-markers (`@tapetown-audio/mix-notes-markers`)

Mix Notes to Markers takes mix notes with timestamps and turns them into markers for Pro Tools, REAPER, Logic Pro, Cubase, Studio One (now Fender Studio Pro) and Audacity, plus a checklist you can tick off. Use it at [markers.tapetownstudio.com](https://markers.tapetownstudio.com/).

Zero-dependency plain-text mix revision notes to DAW markers converter by [Tapetown Studio](https://www.tapetownstudio.com/) in Aarhus, Denmark.

- **Web App:** `https://markers.tapetownstudio.com/` (browser-local, zero uploads, zero accounts, zero tracking)
- **Package & CLI:** `@tapetown-audio/mix-notes-markers` (`packages/core/`)
- **License:** MIT

## Problem It Solves

Bands send mix revision notes in emails, WhatsApp threads, and Google Docs (`0:45 snare too loud`, `1:24-1:38 [vox] vocal buried`, `[02:10] bring up backing vocals`). Typing every timestamp into a DAW timeline by hand wastes mix time, and Pro Tools still has no native plain-text or CSV marker importer.

`mix-notes-markers` parses real, unstructured client notes and writes clean marker files for every major DAW, and converts exported DAW marker files back into clean checklists.

## Supported Formats

| Direction | Format | DAW Compatibility |
| :--- | :--- | :--- |
| Export & Import | **Standard MIDI File (`.mid`)** (`0xFF 0x51` tempo + `0xFF 0x06` markers, SMF Type 0) | Pro Tools (`File > Import > MIDI`), Logic Pro, Cubase, Studio One / Fender Studio Pro |
| Export & Import | **REAPER CSV (`.csv`)** (`#,Name,Start,End,Length,Color`) | REAPER (`Region/Marker Manager -> Import`; single times as `M1` markers, ranges as `R1` regions) |
| Export & Import | **Audacity Labels (`.txt`)** (`start\tend\tlabel`, 6 decimal places) | Audacity (`File > Import > Labels`) |
| Export & Import | **Pro Tools Session Info (`.txt`)** (`M A R K E R S  L I S T I N G`) | Pro Tools (`File > Export > Session Info as Text`, supports Min:Sec, SMPTE, and Bars\|Beats sample fallback) |
| Export | **Markdown & Plain-Text Checklists** (`- [ ] 01:24 ...`) | Email, GitHub, Notion, client portals |

## Quick Start (Library)

```js
import {
  parseMixNotes,
  encodeMidiMarkers,
  exportReaperCsv,
  exportAudacityLabels,
  exportMarkdownChecklist,
  importMarkersAuto,
} from "@tapetown-audio/mix-notes-markers";

const email = `
Hey Rasmus, loved mix v2! Just a couple tweaks:
Chorus 1:
- 0:45 [drums] snare slightly loud on the fill
- 1:24-1:38 [vox] lift lead vocal +1dB
`;

const parsed = parseMixNotes(email);
const midiBytes = encodeMidiMarkers(parsed.markers, { bpm: 120, ppqn: 480 });
const reaperCsv = exportReaperCsv(parsed.markers);
const audacityTxt = exportAudacityLabels(parsed.markers);
const checklistMd = exportMarkdownChecklist(parsed.markers, { title: "Night Drive Rev 2" });

// Reverse import from any DAW export (.mid, REAPER .csv, Audacity .txt, Pro Tools .txt)
const imported = importMarkersAuto(midiBytes);
console.log(imported.markers);
```

## Quick Start (CLI)

```sh
# Not on npm: clone it and run it with Node.js 18+
git clone https://github.com/Tapetown-Audio/mix-notes-markers.git

# Convert plain-text notes to a Standard MIDI marker file for Pro Tools / Logic / Cubase
node mix-notes-markers/packages/core/bin/mix-notes-markers.mjs notes.txt -f midi -o song-markers.mid

# Convert notes to REAPER Marker/Region CSV
node mix-notes-markers/packages/core/bin/mix-notes-markers.mjs notes.txt -f reaper -o song-markers.csv

# Convert an exported Pro Tools Session Info text file back to a Markdown checklist
node mix-notes-markers/packages/core/bin/mix-notes-markers.mjs session-info.txt -f markdown -o checklist.md

# Pipe from stdin to JSON
cat notes.txt | node mix-notes-markers/packages/core/bin/mix-notes-markers.mjs -f json
```

## Local Development & Tests

```sh
npm test        # Runs all unit & CLI tests via node:test (zero dependencies)
npm run build   # Syncs packages/core/src/ -> site/public/core/
npm run dev     # Builds and serves site/public locally at http://127.0.0.1:8789
```

## Repository Layout

- `packages/core/src/` - Zero-dependency ESM parser, SMF binary MIDI encoder/decoder, DAW exporters, reverse importers, and TypeScript `index.d.ts`
- `packages/core/bin/mix-notes-markers.mjs` - Node.js CLI binary
- `packages/core/test/mix-notes-markers.test.js` - Automated unit and CLI roundtrip tests
- `site/` - Asset-only Cloudflare Workers web app (`markers.tapetownstudio.com`)
- `INTEGRATION_ARTISTS_APP.md` - Drop-in integration guide for `artists.tapetownstudio.com`
- `DEPLOY_CHECKLIST.md` - Cloudflare for SaaS and Wix DNS deployment checklist
- `CITATION.cff` - Citation File Format v1.2.0 metadata

## About Tapetown Studio

Built and maintained by [Tapetown Studio](https://www.tapetownstudio.com/): mix studio in central Aarhus (open and operating), recording studio on Djursland, and building [The Reserve](https://thereserve.dk/) at Friland on Djursland inside Mols Bjerge National Park (about 30 minutes from Aarhus, under 10 minutes from Aarhus Airport), opening in 2027.

- **Rasmus Bredvig** - producer and mixing engineer ([tapetownstudio.com/rasmus-bredvig](https://www.tapetownstudio.com/rasmus-bredvig))
- **Gustav Scheel** - mixing and mastering engineer ([tapetownstudio.com/gustav-scheel](https://www.tapetownstudio.com/gustav-scheel))

Mastering is handled in-house (Gustav Scheel), and with Emil Thomsen at ET Mastering.
