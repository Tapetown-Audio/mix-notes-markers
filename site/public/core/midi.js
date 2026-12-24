/**
 * Zero-dependency Standard MIDI File (SMF) binary encoder and decoder
 * focused on DAW timeline markers (Meta Event 0xFF 0x06) and tempo maps (0xFF 0x51).
 *
 * Compatible with Pro Tools (File > Import > MIDI), Logic Pro, Cubase,
 * Studio One, and REAPER. Ableton Live has no marker import that we know of.
 */

import {
  cleanLabelText,
  formatTimeRange,
  roundSeconds,
  transliterateAscii,
} from "./time.js";
import { assignMarkerIds, extractTags } from "./parser.js";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: false });

/**
 * Encode a non-negative integer as a MIDI Variable-Length Quantity (VLQ).
 * @param {number} value
 * @returns {number[]}
 */
export function encodeVlq(value) {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`MIDI VLQ value must be a non-negative finite integer, got ${value}`);
  }
  let v = Math.floor(value);
  const bytes = [v & 0x7f];
  v = Math.floor(v / 128);
  while (v > 0) {
    bytes.unshift((v & 0x7f) | 0x80);
    v = Math.floor(v / 128);
  }
  if (bytes.length > 4) {
    throw new RangeError(`MIDI VLQ value ${value} exceeds maximum 28-bit MIDI delta time`);
  }
  return bytes;
}

/**
 * Decode a MIDI Variable-Length Quantity starting at offset.
 * @param {Uint8Array} bytes
 * @param {number} offset
 * @returns {{ value: number, nextOffset: number }}
 */
export function decodeVlq(bytes, offset) {
  let value = 0;
  let pos = offset;
  for (let i = 0; i < 4; i++) {
    if (pos >= bytes.length) {
      throw new Error("Unexpected end of MIDI stream while reading VLQ");
    }
    const b = bytes[pos++];
    value = value * 128 + (b & 0x7f);
    if ((b & 0x80) === 0) {
      return { value, nextOffset: pos };
    }
  }
  throw new Error("Invalid MIDI VLQ: exceeded 4 bytes");
}

function writeUint16BE(target, offset, value) {
  target[offset] = (value >>> 8) & 0xff;
  target[offset + 1] = value & 0xff;
}

function writeUint32BE(target, offset, value) {
  target[offset] = (value >>> 24) & 0xff;
  target[offset + 1] = (value >>> 16) & 0xff;
  target[offset + 2] = (value >>> 8) & 0xff;
  target[offset + 3] = value & 0xff;
}

function readUint16BE(bytes, offset) {
  return ((bytes[offset] << 8) | bytes[offset + 1]) >>> 0;
}

function readUint32BE(bytes, offset) {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

function asciiBytes(str) {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) {
    out[i] = str.charCodeAt(i) & 0x7f;
  }
  return out;
}

function sanitizeMidiLabel(raw, { ascii = false, maxLabelLength = 255 } = {}) {
  let cleaned = ascii ? transliterateAscii(raw) : cleanLabelText(raw);
  if (!cleaned) cleaned = "Marker";
  if (typeof maxLabelLength === "number" && maxLabelLength > 0 && cleaned.length > maxLabelLength) {
    cleaned = cleaned.slice(0, maxLabelLength).trim();
  }
  return cleaned;
}

/**
 * Encode an array of markers into a Standard MIDI File Type 0 binary (Uint8Array).
 *
 * Default tempo is 120 BPM with 480 PPQN (= exact 960 ticks/second, ~1.04 ms resolution).
 *
 * @param {Array<{ startSec: number, endSec?: number | null, isRange?: boolean, label?: string, text?: string }>} markers
 * @param {{
 *   bpm?: number,
 *   ppqn?: number,
 *   startOffsetSec?: number,
 *   trackName?: string,
 *   rangeMode?: "label" | "start-end" | "start-only",
 *   ascii?: boolean,
 *   maxLabelLength?: number,
 *   includeTimeSignature?: boolean
 * }} [options]
 * @returns {Uint8Array}
 */
export function encodeMidiMarkers(markers, options = {}) {
  const bpm = typeof options.bpm === "number" && options.bpm > 0 ? options.bpm : 120;
  const ppqn =
    typeof options.ppqn === "number" && Number.isInteger(options.ppqn) && options.ppqn >= 1 && options.ppqn <= 32767
      ? options.ppqn
      : 480;
  const startOffsetSec =
    typeof options.startOffsetSec === "number" && Number.isFinite(options.startOffsetSec)
      ? options.startOffsetSec
      : 0;
  const trackName = typeof options.trackName === "string" ? options.trackName : "Mix Notes";
  const rangeMode = options.rangeMode || "label";
  const ascii = Boolean(options.ascii);
  const maxLabelLength =
    typeof options.maxLabelLength === "number" ? options.maxLabelLength : 255;
  const includeTimeSignature = options.includeTimeSignature !== false;

  // Microseconds per quarter note (3-byte unsigned int)
  const mpqn = Math.max(1, Math.min(0xffffff, Math.round(60_000_000 / bpm)));
  const ticksPerSecond = (ppqn * 1_000_000) / mpqn;

  // Expand markers into chronological MIDI marker events
  /** @type {Array<{ tick: number, order: number, text: string }>} */
  const events = [];
  let order = 0;

  for (const m of markers || []) {
    if (!m || typeof m.startSec !== "number" || !Number.isFinite(m.startSec)) continue;
    const baseLabel = m.label || m.text || "Marker";
    const hasRange =
      typeof m.endSec === "number" && Number.isFinite(m.endSec) && m.endSec > m.startSec;

    const startTime = Math.max(0, m.startSec + startOffsetSec);
    const startTick = Math.round(startTime * ticksPerSecond);

    if (hasRange && rangeMode === "start-end") {
      const endTime = Math.max(startTime, m.endSec + startOffsetSec);
      const endTick = Math.round(endTime * ticksPerSecond);
      events.push({
        tick: startTick,
        order: order++,
        text: sanitizeMidiLabel(`${baseLabel} [START]`, { ascii, maxLabelLength }),
      });
      events.push({
        tick: endTick,
        order: order++,
        text: sanitizeMidiLabel(`${baseLabel} [END]`, { ascii, maxLabelLength }),
      });
    } else if (hasRange && rangeMode === "label") {
      const spanHint = formatTimeRange(m.startSec, m.endSec);
      events.push({
        tick: startTick,
        order: order++,
        text: sanitizeMidiLabel(`${baseLabel} (${spanHint})`, { ascii, maxLabelLength }),
      });
    } else {
      events.push({
        tick: startTick,
        order: order++,
        text: sanitizeMidiLabel(baseLabel, { ascii, maxLabelLength }),
      });
    }
  }

  events.sort((a, b) => (a.tick !== b.tick ? a.tick - b.tick : a.order - b.order));

  /** @type {number[]} */
  const trackBytes = [];

  const pushMeta = (deltaTick, metaType, payload) => {
    trackBytes.push(...encodeVlq(deltaTick), 0xff, metaType, ...encodeVlq(payload.length));
    for (let i = 0; i < payload.length; i++) {
      trackBytes.push(payload[i]);
    }
  };

  // 1. Track Name (0xFF 0x03) at tick 0
  if (trackName) {
    const cleanTrack = sanitizeMidiLabel(trackName, { ascii, maxLabelLength: 128 });
    pushMeta(0, 0x03, textEncoder.encode(cleanTrack));
  }

  // 2. Time Signature 4/4 (0xFF 0x58) at tick 0
  if (includeTimeSignature) {
    pushMeta(0, 0x58, [0x04, 0x02, 0x18, 0x08]);
  }

  // 3. Set Tempo (0xFF 0x51) at tick 0
  pushMeta(0, 0x51, [(mpqn >>> 16) & 0xff, (mpqn >>> 8) & 0xff, mpqn & 0xff]);

  // 4. Marker Meta-Events (0xFF 0x06)
  let prevTick = 0;
  for (const ev of events) {
    const delta = Math.max(0, ev.tick - prevTick);
    const payload = textEncoder.encode(ev.text);
    pushMeta(delta, 0x06, payload);
    prevTick = ev.tick;
  }

  // 5. End of Track (0xFF 0x2F 0x00)
  pushMeta(0, 0x2f, []);

  // Assemble MThd (14 bytes) + MTrk header (8 bytes) + track payload
  const totalLength = 14 + 8 + trackBytes.length;
  const out = new Uint8Array(totalLength);

  // MThd chunk
  out.set(asciiBytes("MThd"), 0);
  writeUint32BE(out, 4, 6); // header length
  writeUint16BE(out, 8, 0); // SMF Format 0
  writeUint16BE(out, 10, 1); // 1 track
  writeUint16BE(out, 12, ppqn);

  // MTrk chunk
  out.set(asciiBytes("MTrk"), 14);
  writeUint32BE(out, 18, trackBytes.length);
  out.set(trackBytes, 22);

  return out;
}

/**
 * Convert an absolute MIDI tick into seconds using a sorted tempo map.
 * @param {number} targetTick
 * @param {number} ppqn
 * @param {Array<{ tick: number, mpqn: number }>} tempoEvents
 * @returns {number}
 */
function tickToSeconds(targetTick, ppqn, tempoEvents) {
  let currentTick = 0;
  let currentMpqn = 500_000; // MIDI default: 120 BPM
  let elapsedSec = 0;

  for (const ev of tempoEvents) {
    if (ev.tick > targetTick) break;
    if (ev.tick > currentTick) {
      elapsedSec += ((ev.tick - currentTick) * currentMpqn) / (ppqn * 1_000_000);
      currentTick = ev.tick;
    }
    currentMpqn = ev.mpqn;
  }

  if (targetTick > currentTick) {
    elapsedSec += ((targetTick - currentTick) * currentMpqn) / (ppqn * 1_000_000);
  }

  return roundSeconds(elapsedSec);
}

/**
 * Decode Standard MIDI File (Format 0 or Format 1) marker meta-events (0xFF 0x06)
 * into normalized markers with exact timestamps derived from the embedded tempo map.
 *
 * @param {Uint8Array | ArrayBuffer} input
 * @param {{ includeCuePoints?: boolean }} [options]
 */
export function decodeMidiMarkers(input, options = {}) {
  const bytes =
    input instanceof Uint8Array
      ? input
      : input instanceof ArrayBuffer
      ? new Uint8Array(input)
      : ArrayBuffer.isView(input)
      ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
      : null;

  if (!bytes || bytes.length < 14) {
    throw new Error("Invalid MIDI file: buffer is too small");
  }

  const headerTag = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (headerTag !== "MThd") {
    throw new Error(`Invalid MIDI file: expected "MThd" header, got "${headerTag}"`);
  }

  const headerLen = readUint32BE(bytes, 4);
  if (headerLen < 6 || 8 + headerLen > bytes.length) {
    throw new Error(`Invalid MIDI header length: ${headerLen}`);
  }

  const format = readUint16BE(bytes, 8);
  const trackCount = readUint16BE(bytes, 10);
  const divisionRaw = readUint16BE(bytes, 12);

  const isSmpte = (divisionRaw & 0x8000) !== 0;
  let ppqn = 480;
  let smpteTicksPerSecond = 0;
  if (isSmpte) {
    const fpsByte = (divisionRaw >>> 8) & 0xff;
    const signedFps = fpsByte >= 128 ? fpsByte - 256 : fpsByte;
    const absFps = Math.abs(signedFps) === 29 ? 29.97 : Math.abs(signedFps) || 30;
    const ticksPerFrame = divisionRaw & 0xff;
    smpteTicksPerSecond = absFps * ticksPerFrame;
  } else {
    ppqn = divisionRaw || 480;
  }

  /** @type {Array<{ tick: number, mpqn: number, order: number }>} */
  const tempoEvents = [];
  /** @type {Array<{ tick: number, text: string, trackIndex: number, order: number, type: number }>} */
  const rawMarkers = [];
  let trackName = null;
  const warnings = [];

  let offset = 8 + headerLen;
  let trackIndex = 0;
  let eventOrder = 0;

  while (offset + 8 <= bytes.length) {
    const chunkTag = String.fromCharCode(
      bytes[offset],
      bytes[offset + 1],
      bytes[offset + 2],
      bytes[offset + 3]
    );
    const chunkLen = readUint32BE(bytes, offset + 4);
    const chunkStart = offset + 8;
    const chunkEnd = Math.min(bytes.length, chunkStart + chunkLen);

    if (chunkTag !== "MTrk") {
      offset = chunkEnd;
      continue;
    }

    let pos = chunkStart;
    let absTick = 0;
    let runningStatus = 0;

    while (pos < chunkEnd) {
      const vlq = decodeVlq(bytes, pos);
      absTick += vlq.value;
      pos = vlq.nextOffset;
      if (pos >= chunkEnd) break;

      let status = bytes[pos];
      if (status < 0x80) {
        if (!runningStatus) {
          throw new Error(`Invalid MIDI running status at byte ${pos}`);
        }
        status = runningStatus;
      } else {
        pos++;
        if (status < 0xf0) {
          runningStatus = status;
        } else if (status === 0xf0 || status === 0xf7 || status === 0xff) {
          runningStatus = 0;
        }
      }

      if (status === 0xff) {
        if (pos >= chunkEnd) break;
        const metaType = bytes[pos++];
        const lenRes = decodeVlq(bytes, pos);
        const dataStart = lenRes.nextOffset;
        const dataEnd = Math.min(chunkEnd, dataStart + lenRes.value);
        const data = bytes.subarray(dataStart, dataEnd);
        pos = dataEnd;

        if (metaType === 0x51 && data.length === 3) {
          const mpqn = (data[0] << 16) | (data[1] << 8) | data[2];
          if (mpqn > 0) {
            tempoEvents.push({ tick: absTick, mpqn, order: eventOrder++ });
          }
        } else if (metaType === 0x03 && trackName === null) {
          trackName = cleanLabelText(textDecoder.decode(data));
        } else if (metaType === 0x06) {
          rawMarkers.push({
            tick: absTick,
            text: cleanLabelText(textDecoder.decode(data)),
            trackIndex,
            order: eventOrder++,
            type: 0x06,
          });
        } else if (metaType === 0x07 && options.includeCuePoints) {
          rawMarkers.push({
            tick: absTick,
            text: cleanLabelText(textDecoder.decode(data)),
            trackIndex,
            order: eventOrder++,
            type: 0x07,
          });
        } else if (metaType === 0x2f) {
          break;
        }
      } else if (status === 0xf0 || status === 0xf7) {
        const lenRes = decodeVlq(bytes, pos);
        pos = Math.min(chunkEnd, lenRes.nextOffset + lenRes.value);
      } else {
        const highNibble = status & 0xf0;
        if (highNibble === 0xc0 || highNibble === 0xd0) {
          pos += 1;
        } else if (
          highNibble === 0x80 ||
          highNibble === 0x90 ||
          highNibble === 0xa0 ||
          highNibble === 0xb0 ||
          highNibble === 0xe0
        ) {
          pos += 2;
        } else {
          warnings.push(`Skipped unknown MIDI status byte 0x${status.toString(16)} at offset ${pos}`);
          break;
        }
      }
    }

    offset = chunkEnd;
    trackIndex++;
  }

  tempoEvents.sort((a, b) => (a.tick !== b.tick ? a.tick - b.tick : a.order - b.order));
  rawMarkers.sort((a, b) => (a.tick !== b.tick ? a.tick - b.tick : a.order - b.order));

  const initialMpqn =
    tempoEvents.length > 0 && tempoEvents[0].tick === 0 ? tempoEvents[0].mpqn : 500_000;
  const initialBpm = Math.round((60_000_000 / initialMpqn) * 1000) / 1000;

  const markers = assignMarkerIds(
    rawMarkers.map((rm) => {
      const startSec = isSmpte
        ? roundSeconds(rm.tick / smpteTicksPerSecond)
        : tickToSeconds(rm.tick, ppqn, tempoEvents);
      const { text, tags } = extractTags(rm.text);
      const label = rm.text || "Marker";
      return {
        id: "",
        index: 0,
        startSec,
        endSec: null,
        isRange: false,
        text: text || label,
        tags,
        section: null,
        label,
        color: null,
        lineNumber: null,
        raw: label,
      };
    })
  );

  return {
    markers,
    warnings,
    metadata: {
      format,
      trackCount,
      ppqn: isSmpte ? null : ppqn,
      isSmpte,
      initialBpm,
      tempoChanges: tempoEvents.length,
      trackName,
    },
  };
}
