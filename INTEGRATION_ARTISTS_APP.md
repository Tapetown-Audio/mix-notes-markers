# Integrating `@tapetown-audio/mix-notes-markers` into `artists.tapetownstudio.com` ("I studiet")

`@tapetown-audio/mix-notes-markers` is a zero-dependency ES module with complete TypeScript definitions (`packages/core/src/index.d.ts`). It runs locally in the browser or on a Cloudflare Worker/Node backend with zero external packages.

`artists.tapetownstudio.com` already collects time-coded mix revision notes and exports Pro Tools markers. Dropping in `@tapetown-audio/mix-notes-markers` upgrades that export to one-click **Pro Tools / Logic Pro / Cubase / Ableton Live / Studio One (`.mid`)**, **REAPER Marker/Region CSV (`.csv`)**, **Audacity Labels (`.txt`)**, **Pro Tools Session Info (`.txt`)**, and **bulk paste import** (when an artist pastes a long email or WhatsApp list instead of clicking timestamps one by one).

---

## 1. Install / Import Options

### Option A: Copy `packages/core/src/` directly into your app
Copy `packages/core/src/` into e.g. `src/lib/mix-notes-markers/`:

```ts
import {
  parseMixNotes,
  encodeMidiMarkers,
  exportReaperCsv,
  exportProToolsText,
  exportMarkdownChecklist,
  importMarkersAuto,
  type Marker,
} from "@/lib/mix-notes-markers/index.js";
```

### Option B: Install from npm (once published) or local workspace path
```json
{
  "dependencies": {
    "@tapetown-audio/mix-notes-markers": "file:../mix-notes-markers/packages/core"
  }
}
```

---

## 2. Export Portal Revision Comments to Every DAW

If "I studiet" stores comments as `{ timeSec, endSec?, text, author?, category? }`, map them directly into `encodeMidiMarkers` or `exportReaperCsv`:

```ts
import {
  encodeMidiMarkers,
  exportReaperCsv,
  exportAudacityLabels,
  exportProToolsText,
} from "@tapetown-audio/mix-notes-markers";

interface PortalComment {
  timeSec: number;
  endSec?: number | null;
  text: string;
  author?: string;
  tag?: string;
}

function toMarkers(comments: PortalComment[]) {
  return comments.map((c) => ({
    startSec: c.timeSec,
    endSec: c.endSec ?? null,
    label: [c.tag ? `[${c.tag}]` : "", c.author ? `${c.author}:` : "", c.text]
      .filter(Boolean)
      .join(" "),
  }));
}

export function downloadDawMarkers(
  songTitle: string,
  comments: PortalComment[],
  format: "midi" | "reaper" | "audacity" | "protools",
  opts: { bpm?: number; startOffsetSec?: number; ascii?: boolean } = {}
) {
  const markers = toMarkers(comments);
  const slug = songTitle.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "mix-notes";

  if (format === "midi") {
    const bytes = encodeMidiMarkers(markers, {
      bpm: opts.bpm ?? 120,
      ppqn: 480,
      startOffsetSec: opts.startOffsetSec ?? 0,
      trackName: songTitle,
      rangeMode: "label",
      ascii: opts.ascii ?? false,
    });
    return {
      filename: `${slug}-markers.mid`,
      blob: new Blob([bytes], { type: "audio/midi" }),
    };
  }

  if (format === "reaper") {
    return {
      filename: `${slug}-reaper-markers.csv`,
      blob: new Blob([exportReaperCsv(markers)], { type: "text/csv;charset=utf-8" }),
    };
  }

  if (format === "audacity") {
    return {
      filename: `${slug}-audacity-labels.txt`,
      blob: new Blob([exportAudacityLabels(markers)], { type: "text/plain;charset=utf-8" }),
    };
  }

  return {
    filename: `${slug}-protools-markers.txt`,
    blob: new Blob([exportProToolsText(markers, { sessionName: songTitle })], {
      type: "text/plain;charset=utf-8",
    }),
  };
}
```

---

## 3. Bulk-Paste Band Notes into Portal Comments

Add a "Paste email / WhatsApp notes" modal in "I studiet" so bands who wrote notes offline can import them into time-coded comments in one click:

```ts
import { parseMixNotes } from "@tapetown-audio/mix-notes-markers";

export function parsePastedClientNotes(rawText: string) {
  const { markers, skippedLines, warnings } = parseMixNotes(rawText, { sort: true });
  return {
    comments: markers.map((m) => ({
      timeSec: m.startSec,
      endSec: m.endSec,
      text: m.text,
      tags: m.tags,
      section: m.section,
    })),
    skippedLines, // Show transparently so artists can verify no note lacked a timestamp
    warnings,
  };
}
```

---

## 4. Import Engineer Session Markers Back into the Portal

When Rasmus or Gustav export markers from Pro Tools (`Session Info as Text` or `.mid`) or REAPER (`.csv`), drop the file into `importMarkersAuto()` to populate a song's section timeline or resolved-revision checklist:

```ts
import { importMarkersAuto, exportMarkdownChecklist } from "@tapetown-audio/mix-notes-markers";

export async function importDawMarkerFile(file: File) {
  const isMidi = /\.(mid|midi)$/i.test(file.name);
  const input = isMidi ? new Uint8Array(await file.arrayBuffer()) : await file.text();
  const res = importMarkersAuto(input, { filename: file.name });
  return {
    detectedFormat: res.format,
    markers: res.markers,
    markdownChecklist: exportMarkdownChecklist(res.markers, { title: file.name }),
    warnings: res.warnings,
  };
}
```
