// js/apps/amp/sequencer.ts — per-track activity sequencer for Amp. Renders
// one row per non-empty MIDI track at a real px-per-second scale so timing
// reads musically, then auto-scrolls horizontally during playback so the
// playhead stays centered in the scroll viewport (PLAYHEAD_FRAC).
//
// Two-pane layout inside the panel body:
//
//   ┌─────────┬──────────────────────────────────┐
//   │ ● Drums │ ██ ██ ██ ██ ██ ██ ██ ██  ...     │
//   │ ● Bass  │ ███    ███    ███    ███         │
//   │ ● Piano │ ██ ████   ██  █████              │
//   │         │              ╵  playhead         │
//   └─────────┴──────────────────────────────────┘
//     labels      horizontally-scrolling notes
//
// Labels are plain DOM (so the mute dots stay clickable and don't scroll
// out of view). Notes are a single offscreen-rendered canvas wider than
// the scroll pane; tick() just snaps scrollLeft each frame.
//
// DOM-typed driver (real `dom` lib via tsconfig.drivers.json, zero `any`):
// reached from amp-window.ts, which passes the parsed-MIDI payload through
// opaquely (its own `MidiData = unknown` seam) and casts it once to
// `SequencerMidi` at the call site — the one named-interface cast the parsed
// MIDI object needs, since it originates from the untyped js/midi-playback.js.

const PX_PER_SEC = 60;
const PLAYHEAD_FRAC = 0.5;
const ROW_HEIGHT = 20;
const ROW_GAP = 2;

export interface SequencerNote {
  time: number;
  duration: number;
}
export interface SequencerTrack {
  name?: string;
  instrument?: { name?: string };
  channel?: number;
  notes: SequencerNote[];
}
export interface SequencerMidi {
  tracks: SequencerTrack[];
  duration?: number;
}

interface SeqCtx {
  root: HTMLElement;
  midi: SequencerMidi;
  tracks: SequencerTrack[];
  labels: HTMLElement;
  scroll: HTMLElement;
  canvas: HTMLCanvasElement;
  playhead: HTMLElement | null;
  muted: Set<number>;
  catChannels: Set<number>;
  onMuteToggle?: (trackIdx: number, channel: number, muted: boolean) => void;
  cssW: number;
  labelsInner?: HTMLElement;
}

// Deterministic-but-distinct hue per track index. Golden-angle spacing
// keeps adjacent tracks visually separable.
function colorFor(idx: number): string {
  return `hsl(${(idx * 137.5) % 360} 60% 55%)`;
}

function trackName(track: SequencerTrack, idx: number): string {
  if (track.name && track.name.trim()) return track.name.trim();
  if (track.instrument && track.instrument.name) return track.instrument.name;
  if (typeof track.channel === "number") return "Channel " + (track.channel + 1);
  return "Track " + (idx + 1);
}

function activeTracks(midi: SequencerMidi): SequencerTrack[] {
  return midi.tracks.filter((t) => t.notes && t.notes.length > 0);
}

// Per-root state. Keyed by the panel root element so multiple sequencer
// instances (hypothetically) wouldn't collide.
const state = new WeakMap<HTMLElement, SeqCtx>();

function findEls(root: HTMLElement): {
  labels: HTMLElement | null;
  scroll: HTMLElement | null;
  canvas: HTMLCanvasElement | null;
  playhead: HTMLElement | null;
} {
  return {
    labels: root.querySelector<HTMLElement>(".amp-sequencer-labels"),
    scroll: root.querySelector<HTMLElement>(".amp-sequencer-scroll"),
    canvas: root.querySelector<HTMLCanvasElement>(".amp-sequencer-canvas"),
    playhead: root.querySelector<HTMLElement>(".amp-sequencer-playhead"),
  };
}

function buildLabels(labelsEl: HTMLElement, tracks: SequencerTrack[], ctx: SeqCtx): void {
  while (labelsEl.firstChild) labelsEl.removeChild(labelsEl.firstChild);
  // Rows live inside an inner wrapper so we can translateY it in lockstep
  // with the scroll pane's vertical scroll (labelsEl itself has overflow:
  // hidden so it can't scroll natively).
  const inner = document.createElement("div");
  inner.className = "seq-labels-inner";
  ctx.labelsInner = inner;
  labelsEl.appendChild(inner);
  tracks.forEach((t, i) => {
    const row = document.createElement("div");
    row.className = "seq-track-label";
    row.style.height = ROW_HEIGHT + "px";
    if (ctx.muted.has(i)) row.classList.add("is-muted");

    const dot = document.createElement("span");
    dot.className = "seq-track-dot";
    dot.style.setProperty("--seq-track-color", colorFor(i));
    dot.addEventListener("click", (e) => {
      e.stopPropagation();
      const nowMuted = !ctx.muted.has(i);
      if (nowMuted) ctx.muted.add(i);
      else ctx.muted.delete(i);
      row.classList.toggle("is-muted", nowMuted);
      renderCanvas(ctx);
      if (ctx.onMuteToggle) {
        const channel = typeof t.channel === "number" ? t.channel : -1;
        ctx.onMuteToggle(i, channel, nowMuted);
      }
    });
    row.appendChild(dot);

    const name = document.createElement("span");
    name.className = "seq-track-name";
    name.textContent = trackName(t, i);
    row.appendChild(name);

    // Cat-mode indicator: shown when this track's channel is currently
    // being re-routed through the cat synth. Hidden by default; the
    // .has-cat class on the row makes it visible.
    const cat = document.createElement("span");
    cat.className = "seq-track-cat px-icon px-cat";
    cat.title = "Cat mode: this track is replaced with cat sounds";
    row.appendChild(cat);

    const isCat = typeof t.channel === "number" && ctx.catChannels.has(t.channel);
    row.classList.toggle("has-cat", isCat);

    inner.appendChild(row);
  });
}

// Public: update which channels are routed through the cat synth and
// repaint the per-row indicator. Called by Amp after backend
// loadMidi resolves and after a backend swap.
export function setCatChannels(root: HTMLElement, channels: number[]): void {
  const ctx = state.get(root);
  if (!ctx) return;
  ctx.catChannels = new Set(channels || []);
  const rows = ctx.labelsInner?.querySelectorAll<HTMLElement>(".seq-track-label");
  if (!rows) return;
  ctx.tracks.forEach((t, i) => {
    const row = rows[i];
    if (!row) return;
    const isCat = typeof t.channel === "number" && ctx.catChannels.has(t.channel);
    row.classList.toggle("has-cat", isCat);
  });
}

function renderCanvas(ctx: SeqCtx): void {
  const { canvas, scroll, midi, tracks } = ctx;
  if (!canvas || !scroll || !midi) return;
  const dur = midi.duration || 1;
  const dpr = window.devicePixelRatio || 1;
  const cssW = Math.max(1, Math.ceil(dur * PX_PER_SEC));
  // Match the canvas height to the actual track grid so labels line up
  // 1:1 with note rows even when the scroll pane is taller (extra space
  // shows as background below the last row).
  const cssH = Math.max(ROW_HEIGHT, tracks.length * ROW_HEIGHT);
  canvas.style.width = cssW + "px";
  canvas.style.height = cssH + "px";
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  const c = canvas.getContext("2d");
  if (!c) return;
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, cssW, cssH);

  // Row striping for legibility.
  c.fillStyle = "rgba(0, 0, 0, 0.045)";
  for (let i = 0; i < tracks.length; i++) {
    if (i % 2 === 0) c.fillRect(0, i * ROW_HEIGHT, cssW, ROW_HEIGHT);
  }

  // Bar-line ticks every second so the eye reads tempo even without
  // an explicit ruler. Subtle so they don't compete with notes.
  c.fillStyle = "rgba(0, 0, 0, 0.06)";
  for (let s = 1; s * PX_PER_SEC < cssW; s++) {
    c.fillRect(s * PX_PER_SEC, 0, 1, cssH);
  }

  const noteH = Math.max(2, ROW_HEIGHT - ROW_GAP * 2);
  for (let i = 0; i < tracks.length; i++) {
    const t = tracks[i];
    const isMuted = ctx.muted.has(i);
    c.fillStyle = colorFor(i);
    c.globalAlpha = isMuted ? 0.2 : 1;
    for (const note of t.notes) {
      const x = note.time * PX_PER_SEC;
      const w = Math.max(1, note.duration * PX_PER_SEC);
      c.fillRect(x, i * ROW_HEIGHT + ROW_GAP, w, noteH);
    }
    c.globalAlpha = 1;
  }

  ctx.cssW = cssW;
}

// Public: (re)build labels + canvas for a fresh MIDI. Call once per
// load. onMuteToggle(trackIdx, channel, muted) fires when a label dot
// is clicked — caller wires it to backend.setChannelMuted.
export function init(
  root: HTMLElement,
  midi: SequencerMidi,
  {
    onMuteToggle,
  }: { onMuteToggle?: (trackIdx: number, channel: number, muted: boolean) => void } = {},
): void {
  if (!root || !midi) return;
  const els = findEls(root);
  if (!els.labels || !els.scroll || !els.canvas) return;
  const tracks = activeTracks(midi);
  const ctx: SeqCtx = {
    root,
    midi,
    tracks,
    labels: els.labels,
    scroll: els.scroll,
    canvas: els.canvas,
    playhead: els.playhead,
    muted: new Set(),
    catChannels: new Set(),
    onMuteToggle,
    cssW: 0,
  };
  state.set(root, ctx);
  buildLabels(els.labels, tracks, ctx);
  renderCanvas(ctx);
  els.scroll.scrollLeft = 0;
  els.scroll.scrollTop = 0;
  // Mirror the scroll pane's vertical scroll onto the labels column.
  // Bound once per root — re-init for a new MIDI rebuilds the inner
  // wrapper but the listener resolves ctx fresh via the WeakMap.
  if (!els.scroll.dataset.labelsSyncBound) {
    els.scroll.dataset.labelsSyncBound = "1";
    const scroll = els.scroll;
    scroll.addEventListener("scroll", () => {
      const c = state.get(root);
      if (c?.labelsInner) c.labelsInner.style.transform = `translateY(${-scroll.scrollTop}px)`;
    });
  }
  positionPlayhead(ctx);
}

// Place the playhead overlay at PLAYHEAD_FRAC across the scroll pane.
// Done from JS (not pure CSS) so it tracks the scroll pane's actual
// width including subsequent resizes.
function positionPlayhead(ctx: SeqCtx): void {
  if (!ctx.playhead || !ctx.scroll) return;
  const x = ctx.scroll.clientWidth * PLAYHEAD_FRAC;
  // Playhead is sibling to scroll in the panel body; offset by the
  // scroll pane's own left coordinate so it sits inside the scroll
  // pane's viewport visually.
  ctx.playhead.style.left = ctx.scroll.offsetLeft + x + "px";
}

// Public: per-frame tick. Snaps scrollLeft so the playhead aligns
// with currentSec. Cheap — no canvas redraw on the hot path.
export function tick(root: HTMLElement, currentSec: number): void {
  const ctx = state.get(root);
  if (!ctx || !ctx.scroll) return;
  positionPlayhead(ctx);
  const playheadX = ctx.scroll.clientWidth * PLAYHEAD_FRAC;
  const target = Math.max(0, currentSec * PX_PER_SEC - playheadX);
  ctx.scroll.scrollLeft = target;
}

// Public: re-place the playhead after a panel resize (the per-frame
// tick covers this during playback; this handles the paused case).
export function relayout(root: HTMLElement): void {
  const ctx = state.get(root);
  if (ctx) positionPlayhead(ctx);
}

// Public: drop the cache + clear mute state. Used when a new MIDI
// loads — init() is what actually rebuilds.
export function resetMutes(root: HTMLElement): void {
  const ctx = state.get(root);
  if (ctx) ctx.muted.clear();
}

export function invalidate(root: HTMLElement): void {
  if (root) state.delete(root);
}
