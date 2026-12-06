import {
  encodeMidiMarkers,
  exportAudacityLabels,
  exportMarkdownChecklist,
  exportPlainTextChecklist,
  exportProToolsText,
  exportReaperCsv,
  formatTimeRange,
  importMarkersAuto,
  parseMixNotes,
} from "/core/index.js";

const DEMO_BAND_EMAIL = `From: Mads <mads@band.dk>
Subject: Re: Night Drive mix v2 notes

Hey Rasmus,
Loved mix v2! The drums feel huge already. Just a few small notes from rehearsal:

Intro:
- 0:04.5 [edit] tiny mouth click right before acoustic guitar enters
• 0:45 [drums] snare fill hits about 1dB too hard

Chorus 1
1. 1:24-1:38 [vox] lead vocal slightly buried under the fuzz guitars
2) 01:24.5 [gtr] left rhythm guitar a little bright around 3kHz
* [02:10] bring up backing vocals and tambourine

## Bridge
- 00:02:45–00:03:02 [bass] love the low end here, keep room mics wide
- 0:55, 1:55 [vox] quick de-ess on the word "summer"
- Vocal pops slightly on "stay" (03:18)

Thanks a lot, speak soon!
Cheers, Mads`;

const state = {
  mode: "notes", // "notes" | "reverse"
  markers: [],
  skippedLines: [],
  warnings: [],
  sourceFormat: "notes",
  sourceName: null,
  previewFormat: "markdown", // "markdown" | "plain"
};

const el = {
  tabNotes: document.getElementById("tab-notes"),
  tabReverse: document.getElementById("tab-reverse"),
  panelNotes: document.getElementById("panel-notes"),
  panelReverse: document.getElementById("panel-reverse"),
  notesInput: document.getElementById("notes-input"),
  loadDemoBtn: document.getElementById("load-demo-btn"),
  clearNotesBtn: document.getElementById("clear-notes-btn"),
  optTitle: document.getElementById("opt-title"),
  optBpm: document.getElementById("opt-bpm"),
  optOffset: document.getElementById("opt-offset"),
  optRangeMode: document.getElementById("opt-range-mode"),
  optSampleRate: document.getElementById("opt-sample-rate"),
  optAscii: document.getElementById("opt-ascii"),
  optIncludeSection: document.getElementById("opt-include-section"),
  optSort: document.getElementById("opt-sort"),
  reverseDropzone: document.getElementById("reverse-dropzone"),
  pickDawBtn: document.getElementById("pick-daw-btn"),
  clearReverseBtn: document.getElementById("clear-reverse-btn"),
  dawFileInput: document.getElementById("daw-file-input"),
  reversePasteInput: document.getElementById("reverse-paste-input"),
  reverseError: document.getElementById("reverse-error"),
  outputSection: document.getElementById("output-section"),
  outputLabel: document.getElementById("output-label"),
  summaryTitle: document.getElementById("summary-title"),
  summaryStats: document.getElementById("summary-stats"),
  statusToast: document.getElementById("status-toast"),
  warningsBox: document.getElementById("warnings-box"),
  markersTbody: document.getElementById("markers-tbody"),
  skippedPanel: document.getElementById("skipped-panel"),
  skippedSummary: document.getElementById("skipped-summary"),
  skippedList: document.getElementById("skipped-list"),
  checklistPreview: document.getElementById("checklist-preview"),
  togglePreviewFmtBtn: document.getElementById("toggle-preview-fmt-btn"),
  dlMidiBtn: document.getElementById("dl-midi-btn"),
  dlReaperBtn: document.getElementById("dl-reaper-btn"),
  dlAudacityBtn: document.getElementById("dl-audacity-btn"),
  dlProtoolsBtn: document.getElementById("dl-protools-btn"),
  copyMdBtn: document.getElementById("copy-md-btn"),
  dlMdBtn: document.getElementById("dl-md-btn"),
  copyPlainBtn: document.getElementById("copy-plain-btn"),
};

function getOptions() {
  const bpmVal = Number(el.optBpm.value);
  const offsetVal = Number(el.optOffset.value);
  const srVal = Number(el.optSampleRate.value);
  return {
    title: (el.optTitle.value || "Mix Notes").trim() || "Mix Notes",
    bpm: Number.isFinite(bpmVal) && bpmVal > 0 ? bpmVal : 120,
    offsetSec: Number.isFinite(offsetVal) ? offsetVal : 0,
    rangeMode: el.optRangeMode.value || "label",
    sampleRate: Number.isFinite(srVal) && srVal > 0 ? srVal : 48000,
    ascii: Boolean(el.optAscii.checked),
    includeSection: Boolean(el.optIncludeSection.checked),
    sort: Boolean(el.optSort.checked),
  };
}

function slugifyFileName(title) {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "mix-notes";
}

function showToast(msg) {
  el.statusToast.textContent = msg;
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => {
    if (el.statusToast.textContent === msg) el.statusToast.textContent = "";
  }, 3200);
}

function triggerDownload(content, filename, mimeType) {
  const blob =
    content instanceof Uint8Array
      ? new Blob([content], { type: mimeType })
      : new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function copyText(text, label) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(`Copied ${label} to clipboard.`);
  } catch {
    const tmp = document.createElement("textarea");
    tmp.value = text;
    document.body.appendChild(tmp);
    tmp.select();
    document.execCommand("copy");
    tmp.remove();
    showToast(`Copied ${label} to clipboard.`);
  }
}

function renderOutput() {
  const { markers, skippedLines, warnings } = state;
  const opts = getOptions();

  if (markers.length === 0 && skippedLines.length === 0 && warnings.length === 0) {
    el.outputSection.hidden = true;
    return;
  }

  el.outputSection.hidden = false;
  const pointCount = markers.filter((m) => !m.isRange).length;
  const rangeCount = markers.filter((m) => m.isRange).length;

  el.outputLabel.textContent =
    state.mode === "reverse"
      ? `imported from ${state.sourceFormat}${state.sourceName ? ` (${state.sourceName})` : ""}`
      : "parsed markers";

  el.summaryTitle.textContent = `${markers.length} ${markers.length === 1 ? "marker" : "markers"} ready`;

  const statParts = [];
  if (pointCount > 0) statParts.push(`${pointCount} point ${pointCount === 1 ? "marker" : "markers"}`);
  if (rangeCount > 0) statParts.push(`${rangeCount} ${rangeCount === 1 ? "region" : "regions"}`);
  if (skippedLines.length > 0) statParts.push(`${skippedLines.length} chatter lines skipped`);
  if (state.mode === "notes") statParts.push(`MIDI: ${opts.bpm} BPM / 480 PPQN`);
  el.summaryStats.innerHTML = "";
  for (const part of statParts) {
    const span = document.createElement("span");
    span.textContent = part;
    el.summaryStats.appendChild(span);
  }

  // Disable download buttons if zero markers
  const disableExports = markers.length === 0;
  for (const btn of [
    el.dlMidiBtn,
    el.dlReaperBtn,
    el.dlAudacityBtn,
    el.dlProtoolsBtn,
    el.copyMdBtn,
    el.dlMdBtn,
    el.copyPlainBtn,
  ]) {
    btn.disabled = disableExports;
  }

  // Warnings
  if (warnings.length > 0) {
    el.warningsBox.hidden = false;
    el.warningsBox.textContent = warnings.join(" ");
  } else {
    el.warningsBox.hidden = true;
  }

  // Table rows
  el.markersTbody.innerHTML = "";
  if (markers.length === 0) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 5;
    td.className = "muted";
    td.textContent = "No timestamps detected yet. Add a time like 0:45 or 1:24-1:38 next to a note.";
    tr.appendChild(td);
    el.markersTbody.appendChild(tr);
  } else {
    for (const m of markers) {
      const tr = document.createElement("tr");

      const tdId = document.createElement("td");
      tdId.className = "num muted";
      tdId.textContent = m.id;
      tr.appendChild(tdId);

      const tdTime = document.createElement("td");
      tdTime.className = "num";
      tdTime.textContent = formatTimeRange(m.startSec, m.endSec);
      tr.appendChild(tdTime);

      const tdType = document.createElement("td");
      const badge = document.createElement("span");
      badge.className = m.isRange ? "badge badge-region" : "badge badge-marker";
      badge.textContent = m.isRange ? "Region" : "Marker";
      tdType.appendChild(badge);
      tr.appendChild(tdType);

      const tdSec = document.createElement("td");
      tdSec.className = "muted";
      tdSec.textContent = m.section || "-";
      tr.appendChild(tdSec);

      const tdNote = document.createElement("td");
      if (m.tags && m.tags.length > 0) {
        const tagWrap = document.createElement("span");
        tagWrap.className = "tag-list";
        for (const tag of m.tags) {
          const tSpan = document.createElement("span");
          tSpan.className = "badge badge-tag";
          tSpan.textContent = `[${tag}]`;
          tagWrap.appendChild(tSpan);
        }
        tdNote.appendChild(tagWrap);
      }
      const noteSpan = document.createElement("span");
      noteSpan.className = "marker-note";
      noteSpan.textContent = m.text || m.label;
      tdNote.appendChild(noteSpan);
      tr.appendChild(tdNote);

      el.markersTbody.appendChild(tr);
    }
  }

  // Skipped lines
  if (skippedLines.length > 0) {
    el.skippedPanel.hidden = false;
    el.skippedSummary.textContent = `Skipped non-timestamp lines (${skippedLines.length})`;
    el.skippedList.innerHTML = "";
    for (const s of skippedLines) {
      const li = document.createElement("li");
      const ln = document.createElement("span");
      ln.className = "skipped-ln";
      ln.textContent = `L${s.lineNumber}`;
      li.appendChild(ln);
      li.appendChild(document.createTextNode(s.text));
      el.skippedList.appendChild(li);
    }
  } else {
    el.skippedPanel.hidden = true;
  }

  // Checklist preview
  renderChecklistPreview();
}

function renderChecklistPreview() {
  const opts = getOptions();
  if (state.markers.length === 0) {
    el.checklistPreview.textContent = "";
    return;
  }
  if (state.previewFormat === "plain") {
    el.checklistPreview.textContent = exportPlainTextChecklist(state.markers, {
      title: opts.title,
    });
    el.togglePreviewFmtBtn.textContent = "Show Markdown";
  } else {
    el.checklistPreview.textContent = exportMarkdownChecklist(state.markers, {
      title: opts.title,
    });
    el.togglePreviewFmtBtn.textContent = "Show plain-text";
  }
}

function runNotesParse() {
  const opts = getOptions();
  const parsed = parseMixNotes(el.notesInput.value, {
    sort: opts.sort,
    offsetSec: opts.offsetSec,
  });
  state.markers = parsed.markers;
  state.skippedLines = parsed.skippedLines;
  state.warnings = parsed.warnings;
  state.sourceFormat = "notes";
  state.sourceName = null;
  renderOutput();
}

function showReverseError(message) {
  if (!message) {
    el.reverseError.hidden = true;
    el.reverseError.textContent = "";
  } else {
    el.reverseError.hidden = false;
    el.reverseError.textContent = message;
  }
}

async function handleReverseFile(file) {
  if (!file) return;
  showReverseError("");
  const opts = getOptions();
  const lower = file.name.toLowerCase();

  try {
    let imported;
    if (lower.endsWith(".mid") || lower.endsWith(".midi")) {
      const buf = await file.arrayBuffer();
      imported = importMarkersAuto(new Uint8Array(buf), { filename: file.name });
    } else {
      const text = await file.text();
      el.reversePasteInput.value = text;
      imported = importMarkersAuto(text, {
        filename: file.name,
        sampleRate: opts.sampleRate,
      });
    }

    state.markers = imported.markers;
    state.skippedLines = imported.metadata?.skippedLines || [];
    state.warnings = imported.warnings || [];
    state.sourceFormat = imported.format;
    state.sourceName = file.name;
    if (imported.metadata?.sessionName) {
      el.optTitle.value = imported.metadata.sessionName;
    } else if (imported.metadata?.trackName) {
      el.optTitle.value = imported.metadata.trackName;
    }
    renderOutput();
    showToast(`Imported ${imported.markers.length} markers from ${file.name} (${imported.format}).`);
  } catch (err) {
    showReverseError(`Could not parse ${file.name}: ${err.message}`);
  }
}

function handleReversePaste() {
  showReverseError("");
  const text = el.reversePasteInput.value;
  if (!text.trim()) {
    state.markers = [];
    state.skippedLines = [];
    state.warnings = [];
    renderOutput();
    return;
  }
  const opts = getOptions();
  try {
    const imported = importMarkersAuto(text, { sampleRate: opts.sampleRate });
    state.markers = imported.markers;
    state.skippedLines = imported.metadata?.skippedLines || [];
    state.warnings = imported.warnings || [];
    state.sourceFormat = imported.format;
    state.sourceName = "pasted text";
    renderOutput();
  } catch (err) {
    showReverseError(`Could not parse pasted text: ${err.message}`);
  }
}

function switchTab(mode) {
  state.mode = mode;
  const isNotes = mode === "notes";
  el.tabNotes.setAttribute("aria-selected", String(isNotes));
  el.tabReverse.setAttribute("aria-selected", String(!isNotes));
  el.panelNotes.hidden = !isNotes;
  el.panelReverse.hidden = isNotes;
  showReverseError("");

  if (isNotes) {
    runNotesParse();
  } else {
    handleReversePaste();
  }
}

// Event bindings
el.tabNotes.addEventListener("click", () => switchTab("notes"));
el.tabReverse.addEventListener("click", () => switchTab("reverse"));

el.notesInput.addEventListener("input", runNotesParse);

for (const input of [
  el.optTitle,
  el.optBpm,
  el.optOffset,
  el.optRangeMode,
  el.optSampleRate,
  el.optAscii,
  el.optIncludeSection,
  el.optSort,
]) {
  input.addEventListener("input", () => {
    if (state.mode === "notes") runNotesParse();
    else renderOutput();
  });
  input.addEventListener("change", () => {
    if (state.mode === "notes") runNotesParse();
    else renderOutput();
  });
}

el.loadDemoBtn.addEventListener("click", () => {
  el.optTitle.value = "Night Drive (Mix v2)";
  el.notesInput.value = DEMO_BAND_EMAIL;
  runNotesParse();
  showToast("Loaded sample band email.");
});

el.clearNotesBtn.addEventListener("click", () => {
  el.notesInput.value = "";
  runNotesParse();
});

// Reverse tab events
el.pickDawBtn.addEventListener("click", () => el.dawFileInput.click());
el.dawFileInput.addEventListener("change", () => {
  if (el.dawFileInput.files && el.dawFileInput.files[0]) {
    handleReverseFile(el.dawFileInput.files[0]);
    el.dawFileInput.value = "";
  }
});

el.clearReverseBtn.addEventListener("click", () => {
  el.reversePasteInput.value = "";
  state.markers = [];
  state.skippedLines = [];
  state.warnings = [];
  showReverseError("");
  renderOutput();
});

el.reversePasteInput.addEventListener("input", handleReversePaste);

el.reverseDropzone.addEventListener("dragover", (ev) => {
  ev.preventDefault();
  el.reverseDropzone.classList.add("is-dragover");
});
el.reverseDropzone.addEventListener("dragleave", () => {
  el.reverseDropzone.classList.remove("is-dragover");
});
el.reverseDropzone.addEventListener("drop", (ev) => {
  ev.preventDefault();
  el.reverseDropzone.classList.remove("is-dragover");
  const file = ev.dataTransfer?.files?.[0];
  if (file) handleReverseFile(file);
});

el.togglePreviewFmtBtn.addEventListener("click", () => {
  state.previewFormat = state.previewFormat === "markdown" ? "plain" : "markdown";
  renderChecklistPreview();
});

// Export button bindings
el.dlMidiBtn.addEventListener("click", () => {
  const opts = getOptions();
  const midiMarkers = opts.includeSection
    ? state.markers.map((m) => ({
        ...m,
        label: m.section ? `${m.section}: ${m.label}` : m.label,
      }))
    : state.markers;
  const bytes = encodeMidiMarkers(midiMarkers, {
    bpm: opts.bpm,
    ppqn: 480,
    startOffsetSec: state.mode === "reverse" ? opts.offsetSec : 0,
    trackName: opts.title,
    rangeMode: opts.rangeMode,
    ascii: opts.ascii,
  });
  const name = `${slugifyFileName(opts.title)}-markers.mid`;
  triggerDownload(bytes, name, "audio/midi");
  showToast(`Downloaded ${name}.`);
});

el.dlReaperBtn.addEventListener("click", () => {
  const opts = getOptions();
  const csv = exportReaperCsv(state.markers, { includeSection: opts.includeSection });
  const name = `${slugifyFileName(opts.title)}-reaper-markers.csv`;
  triggerDownload(csv, name, "text/csv;charset=utf-8");
  showToast(`Downloaded ${name}.`);
});

el.dlAudacityBtn.addEventListener("click", () => {
  const opts = getOptions();
  const txt = exportAudacityLabels(state.markers, { includeSection: opts.includeSection });
  const name = `${slugifyFileName(opts.title)}-audacity-labels.txt`;
  triggerDownload(txt, name, "text/plain;charset=utf-8");
  showToast(`Downloaded ${name}.`);
});

el.dlProtoolsBtn.addEventListener("click", () => {
  const opts = getOptions();
  const txt = exportProToolsText(state.markers, {
    sessionName: opts.title,
    sampleRate: opts.sampleRate,
    includeSection: opts.includeSection,
  });
  const name = `${slugifyFileName(opts.title)}-protools-markers.txt`;
  triggerDownload(txt, name, "text/plain;charset=utf-8");
  showToast(`Downloaded ${name}.`);
});

el.copyMdBtn.addEventListener("click", () => {
  const opts = getOptions();
  const md = exportMarkdownChecklist(state.markers, { title: opts.title });
  copyText(md, "Markdown checklist");
});

el.dlMdBtn.addEventListener("click", () => {
  const opts = getOptions();
  const md = exportMarkdownChecklist(state.markers, { title: opts.title });
  const name = `${slugifyFileName(opts.title)}-checklist.md`;
  triggerDownload(md, name, "text/markdown;charset=utf-8");
  showToast(`Downloaded ${name}.`);
});

el.copyPlainBtn.addEventListener("click", () => {
  const opts = getOptions();
  const plain = exportPlainTextChecklist(state.markers, { title: opts.title });
  copyText(plain, "plain-text checklist");
});
