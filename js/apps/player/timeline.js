// Track-activity timeline for the music player. Renders one horizontal
// row per non-empty MIDI track, with each note drawn as a small
// time-positioned bar across the song's duration. A vertical playhead
// sweeps across as playback advances.
//
// The note layer is rendered once per MIDI / per resize into an
// offscreen canvas; the on-screen canvas just blits the cache + draws
// the playhead each frame so the rAF hot path stays cheap.

const LABEL_WIDTH = 84;
const RIGHT_PAD   = 6;
const ROW_GAP     = 1;
// Fixed row height — the canvas grows vertically with the track count
// so the scroll container can scroll when the song has more tracks than
// fit in the window. Resizing the window NEVER squeezes the rows.
const ROW_HEIGHT  = 14;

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

// Cache keyed by the canvas element. Holds the offscreen note layer +
// the duration it was rendered against, so we can detect when a fresh
// MIDI or resize requires a rebuild.
const caches = new WeakMap();

function buildOffscreen(canvas, midi) {
  const tracks = activeTracks(midi);
  // Width fills the scroll container (minus its scrollbar). Height is
  // determined by the track count × ROW_HEIGHT — the canvas drives the
  // scroll, never the other way around.
  const parent = canvas.parentElement;
  const cssW = Math.max(1, (parent && parent.clientWidth) || canvas.width || 320);
  const cssH = Math.max(ROW_HEIGHT, tracks.length * ROW_HEIGHT);
  canvas.width = cssW;
  canvas.height = cssH;
  canvas.style.height = cssH + 'px';

  const off = document.createElement('canvas');
  off.width = cssW;
  off.height = cssH;
  const ctx = off.getContext('2d');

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

  // Track labels + notes.
  ctx.font = '11px VT323, monospace';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < tracks.length; i++) {
    const t = tracks[i];
    const y = i * rowH;
    ctx.fillStyle = fg;
    ctx.fillText(trackName(t, i).slice(0, 14), 4, y + rowH / 2);
    ctx.fillStyle = colorFor(i);
    const noteH = Math.max(2, rowH - ROW_GAP * 2);
    for (const note of t.notes) {
      const x = LABEL_WIDTH + (note.time / dur) * timeW;
      const w = Math.max(1, (note.duration / dur) * timeW);
      ctx.fillRect(x, y + ROW_GAP, w, noteH);
    }
  }

  caches.set(canvas, { offscreen: off, duration: dur, width: cssW, height: cssH, midi });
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
  if (!cache) return;
  // Width is driven by the scroll container; height is fixed per row
  // count and never reshrinks. So we only rebuild when the container
  // width changes (window resize on the X axis).
  const parent = canvas.parentElement;
  const targetW = (parent && parent.clientWidth) || cache.width;
  if (targetW && targetW !== cache.width) {
    buildOffscreen(canvas, cache.midi);
    cache = caches.get(canvas);
    if (!cache) return;
  }
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(cache.offscreen, 0, 0);

  const timeW = canvas.width - LABEL_WIDTH - RIGHT_PAD;
  const x = LABEL_WIDTH + Math.max(0, Math.min(1, currentSec / cache.duration)) * timeW;
  ctx.fillStyle = 'rgba(220, 60, 60, 0.95)';
  ctx.fillRect(x | 0, 0, 1, canvas.height);
}

// Public: clear cache so the next redraw forces a rebuild (used when a
// new MIDI loads or the canvas size changes).
export function invalidate(canvas) {
  if (canvas) caches.delete(canvas);
}
