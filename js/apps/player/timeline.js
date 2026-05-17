// Track-activity timeline for the music player. Renders one horizontal
// row per non-empty MIDI track, with each note drawn as a small
// time-positioned bar across the song's duration. A vertical playhead
// sweeps across as playback advances.
//
// The note layer is rendered once per MIDI / per resize into an
// offscreen canvas; the on-screen canvas just blits the cache + draws
// the playhead each frame so the rAF hot path stays cheap.
//
// Per-row UI: a small toggle dot at the far left turns the track on/off
// (visual only here — the caller wires the dot's hit-test result to the
// backend's per-channel mute). Clicks past the label area seek the song.

// Row geometry matches the playlist's visual rhythm so the two stacked
// windows feel like the same kind of list. Playlist row = 14px VT323
// text + 3px+3px padding ≈ 20px tall.
const ROW_HEIGHT  = 20;
const LABEL_FONT  = '14px VT323, monospace';
// Dot lives in the left gutter; label starts after it.
const DOT_X       = 10;
const DOT_R       = 5;
const LABEL_X     = 22;
const LABEL_WIDTH = 110;
const RIGHT_PAD   = 6;
const ROW_GAP     = 2;

// Deterministic-but-distinct hue per track index. Golden-angle spacing
// keeps adjacent tracks visually separable.
function colorFor(idx) {
  return `hsl(${(idx * 137.5) % 360} 60% 55%)`;
}

function trackName(track, idx) {
  if (track.name && track.name.trim()) return track.name.trim();
  if (track.instrument && track.instrument.name) return track.instrument.name;
  if (typeof track.channel === 'number') return 'Channel ' + (track.channel + 1);
  return 'Track ' + (idx + 1);
}

function activeTracks(midi) {
  return midi.tracks.filter(t => t.notes && t.notes.length > 0);
}

// Cache keyed by the canvas element. Holds the offscreen note layer,
// the muted-track set (by activeTracks index), and the duration we
// rendered against so we can detect a fresh MIDI or resize.
const caches = new WeakMap();

function ensureCache(canvas) {
  let c = caches.get(canvas);
  if (!c) {
    c = { offscreen: null, duration: 1, width: 0, height: 0, midi: null, muted: new Set() };
    caches.set(canvas, c);
  }
  return c;
}

function buildOffscreen(canvas, midi) {
  const tracks = activeTracks(midi);
  const cache = ensureCache(canvas);
  // Width fills the scroll container (minus its scrollbar). Height is
  // determined by the track count × ROW_HEIGHT — the canvas drives the
  // scroll, never the other way around. Canvas backing store is sized to
  // the device-pixel ratio so labels render crisply on HiDPI displays;
  // ctx.scale(dpr) lets us keep drawing in CSS pixel units below.
  const parent = canvas.parentElement;
  const cssW = Math.max(1, (parent && parent.clientWidth) || canvas.clientWidth || 320);
  const cssH = Math.max(ROW_HEIGHT, tracks.length * ROW_HEIGHT);
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  canvas.style.height = cssH + 'px';

  const off = document.createElement('canvas');
  off.width = canvas.width;
  off.height = canvas.height;
  const ctx = off.getContext('2d');
  ctx.scale(dpr, dpr);

  const rowH = ROW_HEIGHT;
  const timeW = cssW - LABEL_WIDTH - RIGHT_PAD;
  const dur = midi.duration || 1;

  // Canvas's 'color' inherits from CSS — pull --c-fg through that.
  const fg = getComputedStyle(canvas).color;

  // Row striping for legibility.
  ctx.fillStyle = 'rgba(0,0,0,0.045)';
  for (let i = 0; i < tracks.length; i++) {
    if (i % 2 === 0) ctx.fillRect(LABEL_WIDTH, i * rowH, timeW, rowH);
  }

  ctx.font = LABEL_FONT;
  ctx.textBaseline = 'middle';
  for (let i = 0; i < tracks.length; i++) {
    const t = tracks[i];
    const y = i * rowH;
    const cy = y + rowH / 2;
    const color = colorFor(i);
    const isMuted = cache.muted.has(i);

    // Toggle dot — filled when on, hollow ring when muted.
    ctx.beginPath();
    ctx.arc(DOT_X, cy, DOT_R, 0, Math.PI * 2);
    if (isMuted) {
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = color;
      ctx.stroke();
    } else {
      ctx.fillStyle = color;
      ctx.fill();
    }

    // Label text.
    ctx.fillStyle = fg;
    ctx.globalAlpha = isMuted ? 0.45 : 1;
    const maxChars = Math.max(4, Math.floor((LABEL_WIDTH - LABEL_X - 2) / 7));
    ctx.fillText(trackName(t, i).slice(0, maxChars), LABEL_X, cy + 1);
    ctx.globalAlpha = 1;

    // Notes.
    ctx.fillStyle = color;
    ctx.globalAlpha = isMuted ? 0.18 : 1;
    const noteH = Math.max(2, rowH - ROW_GAP * 2);
    for (const note of t.notes) {
      const x = LABEL_WIDTH + (note.time / dur) * timeW;
      const w = Math.max(1, (note.duration / dur) * timeW);
      ctx.fillRect(x, y + ROW_GAP, w, noteH);
    }
    ctx.globalAlpha = 1;
  }

  cache.offscreen = off;
  cache.duration = dur;
  cache.width = cssW;
  cache.height = cssH;
  cache.dpr = dpr;
  cache.midi = midi;
}

// Public: build/refresh the note layer. Call on MIDI load + on canvas
// resize. Cheap to call when nothing has changed (it will rebuild, but
// that's still milliseconds for typical MIDIs).
export function redraw(canvas, midi) {
  if (!canvas || !midi) return;
  buildOffscreen(canvas, midi);
  drawFrame(canvas, 0);
}

// Public: per-frame draw. Blits the cached note layer + draws the
// playhead at `currentSec`. Builds the cache if the canvas was resized
// since last build.
export function drawFrame(canvas, currentSec) {
  if (!canvas) return;
  let cache = caches.get(canvas);
  if (!cache || !cache.offscreen) return;
  // Width is driven by the scroll container; height is fixed per row
  // count and never reshrinks. So we only rebuild when the container
  // width changes (window resize on the X axis) or the DPR shifts (e.g.
  // window dragged to a different-density monitor).
  const parent = canvas.parentElement;
  const targetW = (parent && parent.clientWidth) || cache.width;
  const dpr = window.devicePixelRatio || 1;
  if ((targetW && targetW !== cache.width) || dpr !== cache.dpr) {
    buildOffscreen(canvas, cache.midi);
    cache = caches.get(canvas);
    if (!cache) return;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(cache.dpr, 0, 0, cache.dpr, 0, 0);
  ctx.clearRect(0, 0, cache.width, cache.height);
  ctx.drawImage(cache.offscreen, 0, 0, cache.width, cache.height);

  const timeW = cache.width - LABEL_WIDTH - RIGHT_PAD;
  const x = LABEL_WIDTH + Math.max(0, Math.min(1, currentSec / cache.duration)) * timeW;
  ctx.fillStyle = 'rgba(220, 60, 60, 0.95)';
  ctx.fillRect(x | 0, 0, 1, cache.height);
}

// Public: clear cache so the next redraw forces a rebuild (used when a
// new MIDI loads or the canvas size changes). Mute state stays per
// canvas across MIDIs but is reset on load via resetMutes().
export function invalidate(canvas) {
  if (canvas) caches.delete(canvas);
}

export function resetMutes(canvas) {
  const cache = caches.get(canvas);
  if (cache) cache.muted.clear();
}

// Public: classify a click on the canvas. Returns
//   { kind: 'toggle', trackIndex, channel, muted }  — caller flips, then redraws
//   { kind: 'seek',   sec }
//   null                                              — click in dead space
// (x, y) are canvas-local CSS pixels.
export function hitTest(canvas, midi, x, y) {
  if (!canvas || !midi) return null;
  const tracks = activeTracks(midi);
  const rowIdx = Math.floor(y / ROW_HEIGHT);
  if (rowIdx < 0 || rowIdx >= tracks.length) return null;
  const cy = rowIdx * ROW_HEIGHT + ROW_HEIGHT / 2;
  const inDot = Math.abs(x - DOT_X) <= DOT_R + 3 && Math.abs(y - cy) <= DOT_R + 3;
  if (inDot) {
    const cache = ensureCache(canvas);
    const t = tracks[rowIdx];
    return {
      kind: 'toggle',
      trackIndex: rowIdx,
      channel: typeof t.channel === 'number' ? t.channel : -1,
      muted: cache.muted.has(rowIdx),
    };
  }
  if (x < LABEL_WIDTH) return null;
  const cache = caches.get(canvas);
  const widthCss = (cache && cache.width) || canvas.clientWidth;
  const timeW = widthCss - LABEL_WIDTH - RIGHT_PAD;
  if (timeW <= 0) return null;
  const dur = (cache && cache.duration) || midi.duration || 1;
  const pct = Math.max(0, Math.min(1, (x - LABEL_WIDTH) / timeW));
  return { kind: 'seek', sec: pct * dur };
}

export function setTrackMuted(canvas, trackIndex, muted) {
  const cache = ensureCache(canvas);
  if (muted) cache.muted.add(trackIndex);
  else cache.muted.delete(trackIndex);
  if (cache.midi) buildOffscreen(canvas, cache.midi);
}
