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
// #807 DOM-free port: `mountSequencer(hostEl)` builds the two-pane structure
// ONCE (via sdk/platform's El/CanvasEl) and returns a `SequencerHandle` the
// caller (amp-window.ts) re-uses across every subsequent MIDI load —
// `CanvasEl` wraps `transferControlToOffscreen()`, a one-shot operation, so
// building a fresh canvas per song (the classic root+querySelector shape)
// would throw on the second load. State is closure-local per mount, not a
// WeakMap<HTMLElement,…> keyed by a root the no-DOM gate can't name.

import { createEl, addHostClass, mountHostChild, type El } from "../../../sdk/platform/dom.ts";
import { createCanvas, type CanvasEl } from "../../../sdk/platform/canvas.ts";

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

export interface SequencerHandle {
  /** (Re)build labels + canvas for a fresh MIDI. Call once per load.
   *  onMuteToggle(trackIdx, channel, muted) fires when a label dot is
   *  clicked — caller wires it to backend.setChannelMuted. */
  init(
    midi: SequencerMidi,
    opts?: { onMuteToggle?: (trackIdx: number, channel: number, muted: boolean) => void },
  ): void;
  /** Per-frame tick. Snaps scrollLeft so the playhead aligns with
   *  currentSec. Cheap — no canvas redraw on the hot path. */
  tick(currentSec: number): void;
  /** Re-place the playhead after a panel resize (the per-frame tick covers
   *  this during playback; this handles the paused case). */
  relayout(): void;
  /** Drop the mute-set. Used when a new MIDI loads — init() is what
   *  actually rebuilds. */
  resetMutes(): void;
  /** Update which channels are routed through the cat synth and repaint
   *  the per-row indicator. Called by Amp after backend loadMidi resolves
   *  and after a backend swap. */
  setCatChannels(channels: number[]): void;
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

interface SeqState {
  midi: SequencerMidi;
  tracks: SequencerTrack[];
  rowEls: El[];
  muted: Set<number>;
  catChannels: Set<number>;
  onMuteToggle?: (trackIdx: number, channel: number, muted: boolean) => void;
}

/** Build the two-pane sequencer DOM inside `hostEl` (an opaque `.hostEl()`
 *  handout) and return a handle to drive it. Call once per panel mount. */
export function mountSequencer(hostEl: unknown): SequencerHandle {
  addHostClass(hostEl, "amp-sequencer");

  const labels = createEl("div");
  labels.addClass("amp-sequencer-labels");
  const labelsInner = createEl("div");
  labelsInner.addClass("seq-labels-inner");
  labels.append(labelsInner);

  const scroll = createEl("div");
  scroll.addClass("amp-sequencer-scroll");
  const canvas: CanvasEl = createCanvas();
  canvas.addClass("amp-sequencer-canvas");
  // `createCanvas`'s own contract sanctions appending its `.el` where it should
  // live; every other canvas touch below goes through the handle's methods.
  scroll.append(canvas.el);

  const playhead = createEl("div");
  playhead.addClass("amp-sequencer-playhead");

  mountHostChild(hostEl, labels);
  mountHostChild(hostEl, scroll);
  mountHostChild(hostEl, playhead);

  let st: SeqState | null = null;

  // Mirror the scroll pane's vertical scroll onto the labels column. Bound
  // once at mount time — no re-init-time rebind hazard (the classic
  // root+querySelector shape guarded this with a dataset flag; here the
  // listener is simply only ever attached once).
  scroll.on("scroll", () => {
    if (!st) return;
    labelsInner.style("transform", `translateY(${-scroll.scrollTop()}px)`);
  });

  function buildLabels(tracks: SequencerTrack[], state: SeqState): void {
    labelsInner.clearChildren();
    state.rowEls = tracks.map((t, i) => {
      const row = createEl("div");
      row.addClass("seq-track-label");
      row.style("height", ROW_HEIGHT + "px");
      if (state.muted.has(i)) row.addClass("is-muted");

      const dot = createEl("span");
      dot.addClass("seq-track-dot");
      dot.style("--seq-track-color", colorFor(i));
      dot.onDelegated("click", (_t, e) => {
        e.stopPropagation();
        const nowMuted = !state.muted.has(i);
        if (nowMuted) state.muted.add(i);
        else state.muted.delete(i);
        row.toggleClass("is-muted", nowMuted);
        renderCanvas(state);
        if (state.onMuteToggle) {
          const channel = typeof t.channel === "number" ? t.channel : -1;
          state.onMuteToggle(i, channel, nowMuted);
        }
      });
      row.append(dot);

      const name = createEl("span");
      name.addClass("seq-track-name");
      name.text(trackName(t, i));
      row.append(name);

      // Cat-mode indicator: shown when this track's channel is currently
      // being re-routed through the cat synth. Hidden by default; the
      // .has-cat class on the row makes it visible.
      const cat = createEl("span");
      cat.addClass("seq-track-cat");
      cat.addClass("px-icon");
      cat.addClass("px-cat");
      cat.attr("title", "Cat mode: this track is replaced with cat sounds");
      row.append(cat);

      const isCat = typeof t.channel === "number" && state.catChannels.has(t.channel);
      row.toggleClass("has-cat", isCat);

      labelsInner.append(row);
      return row;
    });
  }

  function renderCanvas(state: SeqState): void {
    const { midi, tracks } = state;
    const dur = midi.duration || 1;
    const dpr = canvas.dpr();
    const cssW = Math.max(1, Math.ceil(dur * PX_PER_SEC));
    // Match the canvas height to the actual track grid so labels line up
    // 1:1 with note rows even when the scroll pane is taller (extra space
    // shows as background below the last row).
    const cssH = Math.max(ROW_HEIGHT, tracks.length * ROW_HEIGHT);
    canvas.style("width", cssW + "px");
    canvas.style("height", cssH + "px");
    canvas.setBacking(Math.round(cssW * dpr), Math.round(cssH * dpr));
    const c = canvas.ctx();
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
      const isMuted = state.muted.has(i);
      c.fillStyle = colorFor(i);
      c.globalAlpha = isMuted ? 0.2 : 1;
      for (const note of t.notes) {
        const x = note.time * PX_PER_SEC;
        const w = Math.max(1, note.duration * PX_PER_SEC);
        c.fillRect(x, i * ROW_HEIGHT + ROW_GAP, w, noteH);
      }
      c.globalAlpha = 1;
    }
  }

  // Place the playhead overlay at PLAYHEAD_FRAC across the scroll pane.
  // Done from JS (not pure CSS) so it tracks the scroll pane's actual
  // width including subsequent resizes.
  function positionPlayhead(): void {
    const x = scroll.clientWidth() * PLAYHEAD_FRAC;
    // Playhead is sibling to scroll in the panel body; offset by the
    // scroll pane's own left coordinate so it sits inside the scroll
    // pane's viewport visually.
    playhead.style("left", scroll.offsetLeft() + x + "px");
  }

  function init(
    midi: SequencerMidi,
    opts: { onMuteToggle?: (trackIdx: number, channel: number, muted: boolean) => void } = {},
  ): void {
    if (!midi) return;
    const tracks = activeTracks(midi);
    const state: SeqState = {
      midi,
      tracks,
      rowEls: [],
      muted: new Set(),
      catChannels: new Set(),
      onMuteToggle: opts.onMuteToggle,
    };
    st = state;
    buildLabels(tracks, state);
    renderCanvas(state);
    scroll.setScrollLeft(0);
    scroll.setScrollTop(0);
    positionPlayhead();
  }

  function tick(currentSec: number): void {
    if (!st) return;
    positionPlayhead();
    const playheadX = scroll.clientWidth() * PLAYHEAD_FRAC;
    const target = Math.max(0, currentSec * PX_PER_SEC - playheadX);
    scroll.setScrollLeft(target);
  }

  function relayout(): void {
    if (st) positionPlayhead();
  }

  function resetMutes(): void {
    if (st) st.muted.clear();
  }

  function setCatChannels(channels: number[]): void {
    if (!st) return;
    st.catChannels = new Set(channels || []);
    st.tracks.forEach((t, i) => {
      const row = st!.rowEls[i];
      if (!row) return;
      const isCat = typeof t.channel === "number" && st!.catChannels.has(t.channel);
      row.toggleClass("has-cat", isCat);
    });
  }

  return { init, tick, relayout, resetMutes, setCatChannels };
}
