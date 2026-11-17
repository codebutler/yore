// apps/amp/sequencer.ts — per-track activity sequencer for Amp. Renders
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
// Labels are ordinary widgets (so the mute dots stay clickable and don't
// scroll out of view). The full song has a scroll extent, while its
// VectorCanvas (a path per track) draws only the visible horizontal slice.

import {
  Box,
  VectorCanvas,
  Icon,
  accentColor as accent,
  foregroundColor as fg,
  rgbColor as rgb,
  transparentColor as transparent,
  Text,
} from "../../sdk/gui/toolkit.ts";
import type { VectorCanvasNode, VectorCanvasPoint } from "../../sdk/gui/toolkit.ts";
import { itemAt } from "../../sdk/std/array.ts";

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
   *  currentSec. Repaints only the visible slice when the scroll offset changes. */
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
function colorFor(idx: number) {
  const hue = ((idx * 137.5) % 360) / 60;
  const x = Math.round(180 + 50 * Math.cos(hue));
  const y = Math.round(150 + 50 * Math.sin(hue));
  return rgb(x, y, 220);
}

// The retained paint API accepts closed RGB values rather than CSS color
// strings. Keep the CSS HSL string for the canvas and derive the equivalent
// RGB value for the label dot/border.
function colorValueFor(idx: number) {
  const hue = ((idx * 137.5) % 360) / 60;
  const chroma = 0.54;
  const x = chroma * (1 - Math.abs((hue % 2) - 1));
  const match = 0.28;
  const [red, green, blue] =
    hue < 1
      ? [chroma, x, 0]
      : hue < 2
        ? [x, chroma, 0]
        : hue < 3
          ? [0, chroma, x]
          : hue < 4
            ? [0, x, chroma]
            : hue < 5
              ? [x, 0, chroma]
              : [chroma, 0, x];
  return rgb(
    Math.round((red + match) * 255),
    Math.round((green + match) * 255),
    Math.round((blue + match) * 255),
  );
}

function trackName(track: SequencerTrack, idx: number): string {
  if (track.name && track.name.trim()) return track.name.trim();
  if (track.instrument && track.instrument.name) return track.instrument.name;
  if (typeof track.channel === "number") return "Channel " + String(track.channel + 1);
  return "Track " + String(idx + 1);
}

function activeTracks(midi: SequencerMidi): SequencerTrack[] {
  return midi.tracks.filter((t) => t.notes.length > 0);
}

interface SeqState {
  midi: SequencerMidi;
  tracks: SequencerTrack[];
  rows: Array<{ row: Box; dot: Text; cat: Icon }>;
  muted: Set<number>;
  catChannels: Set<number>;
  onMuteToggle?: (trackIdx: number, channel: number, muted: boolean) => void;
}

/** Build the two-pane sequencer widgets inside `host` once per panel mount. */
export function mountSequencer(host: Box): SequencerHandle {
  host.flexRow().relative().fill().clip().foreground(fg(0.85));

  const labelsInner = new Box();
  const labels = new Box()
    .flexNone()
    .w(90)
    .hFull()
    .minH(0)
    .clip()
    .borderRight(accent(0.25))
    .background(accent(0.06))
    .uiFont()
    .size(12)
    .child(labelsInner);
  const canvas = new VectorCanvas().absolute().top(0).noPointer();
  const extent = new Box().relative().flexNone().child(canvas);
  const scroll = new Box()
    .grow()
    .minW(0)
    .hFull()
    .minH(0)
    .scroll()
    .thinScrollbar()
    .background(accent(0.03))
    .child(extent);
  const playhead = new Box()
    .absolute()
    .top(0)
    .bottom(0)
    .w(1)
    .background(rgb(220, 60, 60, 0.95))
    .pointerEvents("none");

  host.children([labels, scroll, playhead]);

  let st: SeqState | null = null;
  let scrollTop = 0;
  let scrollLeft = 0;

  // Mirror the scroll pane's vertical scroll onto the labels column. Bound
  // once at mount time — no re-init-time rebind hazard (the classic
  // root+querySelector shape guarded this with a dataset flag; here the
  // listener is simply only ever attached once).
  scroll.onScroll(({ top, left }) => {
    scrollTop = top;
    if (st) {
      labelsInner.translate(0, -top);
      if (left !== scrollLeft) {
        scrollLeft = left;
        renderCanvas(st);
      }
    }
  });

  function buildLabels(tracks: SequencerTrack[], state: SeqState): void {
    labelsInner.clearChildren();
    state.rows = tracks.map((t, i) => {
      const colorValue = colorValueFor(i);
      const row = new Box().flexRow().items("center").gap(6).padX(6).boxBorder().h(ROW_HEIGHT);
      const dot = new Text()
        .style("inline")
        .flexNone()
        .w(10)
        .h(10)
        .rounded(999)
        .cursor("pointer")
        .onClick(() => {
          const nowMuted = !state.muted.has(i);
          if (nowMuted) state.muted.add(i);
          else state.muted.delete(i);
          row.foreground(fg(nowMuted ? 0.45 : 0.85));
          dot
            .background(nowMuted ? transparent() : colorValue)
            .border(nowMuted ? colorValue : transparent());
          renderCanvas(state);
          if (state.onMuteToggle) {
            const channel = typeof t.channel === "number" ? t.channel : -1;
            state.onMuteToggle(i, channel, nowMuted);
          }
          return { type: "consume" };
        });
      const muted = state.muted.has(i);
      row.foreground(fg(muted ? 0.45 : 0.85));
      dot.background(muted ? transparent() : colorValue).border(muted ? colorValue : transparent());

      const name = new Text(trackName(t, i)).style("inline").growAuto().minW(0).ellipsis();

      // Cat-mode indicator: shown when this track's channel is currently
      // being re-routed through the cat synth. Hidden by default; the
      // .has-cat class on the row makes it visible.
      const cat = new Icon("cat").tooltip("Cat mode: this track is replaced with cat sounds");

      const isCat = typeof t.channel === "number" && state.catChannels.has(t.channel);
      cat.hidden(!isCat);

      row.children([dot, name, cat]);
      labelsInner.child(row);
      return { row, dot, cat };
    });
  }

  function renderCanvas(state: SeqState): void {
    const { midi, tracks } = state;
    const dur = midi.duration || 1;
    const totalWidth = Math.max(1, Math.ceil(dur * PX_PER_SEC));
    const cssW = Math.max(1, Math.min(totalWidth, Math.ceil(scroll.rect().width)));
    const left = Math.min(scrollLeft, Math.max(0, totalWidth - cssW));
    // Match the canvas height to the actual track grid so labels line up
    // 1:1 with note rows even when the scroll pane is taller (extra space
    // shows as background below the last row).
    const cssH = Math.max(ROW_HEIGHT, tracks.length * ROW_HEIGHT);
    const rect = (x: number, y: number, w: number, h: number): VectorCanvasPoint[] => [
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
    ];
    const content: VectorCanvasNode[] = [];

    // Row striping for legibility.
    const stripes: VectorCanvasPoint[][] = [];
    for (let i = 0; i < tracks.length; i += 2)
      stripes.push(rect(0, i * ROW_HEIGHT, cssW, ROW_HEIGHT));
    content.push({
      kind: "path",
      rings: stripes,
      paint: { type: "solid", color: rgb(0, 0, 0, 0.045) },
    });

    // Bar-line ticks every second so the eye reads tempo even without
    // an explicit ruler. Subtle so they don't compete with notes.
    const ticks: VectorCanvasPoint[][] = [];
    for (let s = Math.max(1, Math.ceil(left / PX_PER_SEC)); s * PX_PER_SEC < left + cssW; s++)
      ticks.push(rect(s * PX_PER_SEC - left, 0, 1, cssH));
    content.push({
      kind: "path",
      rings: ticks,
      paint: { type: "solid", color: rgb(0, 0, 0, 0.06) },
    });

    // A track's notes are one path; a muted track's are faint, each note
    // its own shape so overlapping notes still read darker.
    const noteH = Math.max(2, ROW_HEIGHT - ROW_GAP * 2);
    for (let i = 0; i < tracks.length; i++) {
      const track = tracks[i];
      if (!track) continue;
      const notes: VectorCanvasPoint[][] = [];
      for (const note of track.notes) {
        const x = note.time * PX_PER_SEC;
        const w = Math.max(1, note.duration * PX_PER_SEC);
        if (x + w < left || x > left + cssW) continue;
        notes.push(rect(x - left, i * ROW_HEIGHT + ROW_GAP, w, noteH));
      }
      if (state.muted.has(i)) {
        const paint = { type: "solid", color: colorFor(i).withOpacity(0.2) } as const;
        for (const note of notes) content.push({ kind: "path", rings: [note], paint });
      } else {
        content.push({ kind: "path", rings: notes, paint: { type: "solid", color: colorFor(i) } });
      }
    }
    extent.w(totalWidth).h(cssH);
    canvas
      .left(left)
      .w(cssW)
      .h(cssH)
      .scene({ width: cssW, height: cssH, appearance: "plain", content, overlay: [] });
  }

  // Place the playhead overlay at PLAYHEAD_FRAC across the scroll pane.
  // Done from JS (not pure CSS) so it tracks the scroll pane's actual
  // width including subsequent resizes.
  function positionPlayhead(): void {
    const x = scroll.rect().width * PLAYHEAD_FRAC;
    playhead.left(90 + x);
  }

  function init(
    midi: SequencerMidi | null | undefined,
    opts: { onMuteToggle?: (trackIdx: number, channel: number, muted: boolean) => void } = {},
  ): void {
    if (!midi) return;
    const tracks = activeTracks(midi);
    const state: SeqState = {
      midi,
      tracks,
      rows: [],
      muted: new Set(),
      catChannels: new Set(),
      onMuteToggle: opts.onMuteToggle,
    };
    st = state;
    buildLabels(tracks, state);
    scrollLeft = 0;
    renderCanvas(state);
    scrollTop = 0;
    scroll.scrollTo(0, 0);
    positionPlayhead();
  }

  function tick(currentSec: number): void {
    if (!st) return;
    positionPlayhead();
    const playheadX = scroll.rect().width * PLAYHEAD_FRAC;
    const target = Math.max(0, currentSec * PX_PER_SEC - playheadX);
    scroll.scrollTo(target, scrollTop);
  }

  scroll.onResize(() => {
    relayout();
  });

  function relayout(): void {
    if (st) {
      positionPlayhead();
      renderCanvas(st);
    }
  }

  function resetMutes(): void {
    if (st) st.muted.clear();
  }

  function setCatChannels(channels: number[]): void {
    const state = st;
    if (!state) return;
    state.catChannels = new Set(channels);
    state.tracks.forEach((t, i) => {
      const row = itemAt(state.rows, i);
      if (!row) return;
      const isCat = typeof t.channel === "number" && state.catChannels.has(t.channel);
      row.cat.hidden(!isCat);
    });
  }

  return { init, tick, relayout, resetMutes, setCatChannels };
}
