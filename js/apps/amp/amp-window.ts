// amp-window.ts — Amp's DOM-free driver. The toolkit views (view.ts) build the
// chrome as widgets (transport buttons, sliders, toggles, the display grid)
// and hand this file retained widgets for the now-playing marquee, shared
// seek-bar, visualizer, playlist, and sequencer. #807 DOM-free port: every
// surface is direct Widget composition; no document/window reads or native
// node types cross this module. The only remaining stylesheet is cluster
// chrome that targets sibling window frames and therefore cannot be expressed
// by a body widget's own style modifiers.

import { fontsReady } from "../../../sdk/platform/dom.ts";
import { adoptDocumentCss } from "../../../sdk/platform/engine-host.ts";
import { ditherPattern } from "../../../sdk/gui/dither.ts";
import {
  accent,
  Box,
  Canvas,
  fg,
  Icon,
  keyframes,
  Span,
  type Keyframes,
} from "../../../sdk/gui/toolkit.ts";
import { applyReorder } from "../../../sdk/gui/drag-reorder.ts";
import { hasAnalysers, readFrequencyData, readWaveData } from "../../../sdk/platform/audio.ts";
import { isMobile } from "../../mobile.ts";
import { createSeekBar } from "../../components/seek-bar.ts";
import { mountSequencer, type SequencerHandle, type SequencerMidi } from "./sequencer.ts";
import type { AmpStore, VizMode } from "./store.ts";
import type { Track } from "./amp-model.ts";

// MIDI payload from js/midi-playback.js (checkJs:false — opaque here); cast
// once to sequencer.ts's SequencerMidi at the one call site that reaches in.
type MidiData = unknown;

// ── CSS: cluster CHROME (global) ─────────────────────────────────────────────
// Light-DOM host selectors on the window frame — outside every shadow root, so
// they MUST be adopted into the document (a shadow-adopted sheet can't reach a
// sibling of its host). The classic compact-titlebar block that used to live
// here (14px bar / 8px buttons / 11px title on every cluster member) is GONE:
// WindowSurface resolves titlebar metrics INLINE at construction, so a
// stylesheet override of any specificity can never shrink them — the cluster
// windows now mount with `compact: true` instead (index.ts), which yields the
// exact same metrics through the surface's own compact mode. What remains is
// what a mount opt can't express: subordinate windows regain their × (the
// generic cluster chrome in window-surface.ts's FRAME_CSS hides all
// subordinate window buttons — the cluster minimizes as a unit through the
// lead — but each Amp panel dismisses individually; same specificity as the
// hide rule, this sheet is adopted later so it wins), and the mobile Viz
// separator tint (overrides window-surface.ts's generic `[group="amp"]`
// mobile border).
const CLUSTER_CHROME_CSS = `
.yore-window[app="amp"][group="amp"]:not([group-lead]) yore-close {
  display: block;
}
html.mobile .yore-window[app="amp"][name="Viz"] {
  border-top-color: rgb(var(--c-accent) / 0.55) !important;
}
`;

let chromeAdopted = false;
export function adoptClusterChrome(): void {
  if (chromeAdopted) return;
  chromeAdopted = true;
  // CLUSTER_CHROME_CSS targets OTHER windows' light-DOM chrome (sibling
  // .yore-window frames), so it belongs to the document rather than any one
  // app-body Widget.
  adoptDocumentCss("amp-cluster-chrome", CLUSTER_CHROME_CSS);
}

const NOW_PLAYING_SEPARATOR = "   •   ";
const STEP_MS = 350;
let nowPlayingTicker: Keyframes | null = null;
function tickerFrames(): Keyframes {
  return (nowPlayingTicker ??= keyframes("amp-now-playing-ticker", {
    from: { transform: "translateX(0)" },
    to: { transform: "translateX(-50%)" },
  }));
}

const VIZ_ZOOM = 1.04;
const VIZ_FADE = 0.95;
const VIZ_ROTATE = 0.012;

export interface AmpDriverCallbacks {
  onSeek: (sec: number) => void;
  onPlayTrack: (track: Track) => void;
  onReorder: () => void;
  onBackendMenu: (x: number, y: number) => void;
  onMuteToggle: (trackIdx: number, channel: number, muted: boolean) => void;
}

export interface AmpDriver {
  attachNowPlaying(host: Box): void;
  attachSeek(host: Box): void;
  attachViz(host: Box): void;
  attachPlaylist(host: Box): void;
  attachSequencer(host: Box): void;

  setNowPlaying(text: string): void;
  renderPlaylist(): void;
  highlightPlaylist(file: string | null): void;
  setPlaylistLoading(file: string | null, on: boolean): void;

  seekSetMax(ms: number): void;
  seekSetValue(ms: number): void;
  seekIsScrubbing(): boolean;

  startViz(): void;
  pauseViz(): void;
  stopViz(): void;
  clearVizForModeSwitch(): void;

  seqInit(midi: MidiData): void;
  seqTick(sec: number): void;
  seqReset(): void;
  seqSetCatChannels(channels: number[]): void;
  seqRelayout(): void;

  teardown(): void;
}

export function createAmpDriver(store: AmpStore, cb: AmpDriverCallbacks): AmpDriver {
  // Hosts / built surfaces. The marquee and playlist are ordinary retained
  // widgets; only the audio engine remains imperative.
  let nowPlayingHost: Box | null = null;
  let nowPlayingText: Span | null = null;
  let vizCanvas: Canvas | null = null;
  let playlist: Box | null = null;
  const playlistRows = new Map<
    string,
    { row: Box; number: Span; status: Icon; hovered: boolean }
  >();
  let seqHandle: SequencerHandle | null = null;
  let seek: ReturnType<typeof createSeekBar> | null = null;

  // Viz feedback buffer (device-px backing size tracked ourselves — Canvas
  // doesn't expose the current backing width/height, only writes) + bar peaks.
  let vizBuffer: Canvas | null = null;
  let vizBackingW = 0;
  let vizBackingH = 0;
  let rafId = 0;
  let barPeaks: Float32Array | null = null;
  let barPeakVel: Float32Array | null = null;
  let barPeakHold: Uint8Array | null = null;

  // Right-click anywhere over a driven surface opens the backend menu. Takes
  // the OPAQUE host handle — all four surfaces wire it identically.
  function wireContextMenu(host: Box): void {
    host.onRightClick((event) => {
      if (store.audioMode.get()) return;
      cb.onBackendMenu(event.x, event.y);
    });
  }

  // ── now-playing marquee ─────────────────────────────────────────────────
  function attachNowPlaying(host: Box): void {
    host
      .font('"Bitcount Single Ink", "VT323", monospace')
      .size(16)
      .lineHeight(1.1)
      .align("left")
      .color(fg(0.9))
      .nowrap()
      .wFull();
    nowPlayingHost = host;
    wireContextMenu(host);
  }

  function setNowPlaying(text: string): void {
    const host = nowPlayingHost;
    if (!host) return;
    // Replace the single text span (rather than mutating it) so the marquee
    // keyframe animation restarts from the top on every track change — the
    // pre-port clearChildren()+fresh-span behavior.
    nowPlayingText?.dispose();
    const span = new Span(text).display("inline-block").willChange("transform");
    host.replaceChildren(span);
    nowPlayingText = span;
    const measure = (): void => {
      if (span.scrollWidth() <= host.rect().width + 2) return;
      span.text(text + NOW_PLAYING_SEPARATOR + text + NOW_PLAYING_SEPARATOR);
      const charCount = (text + NOW_PLAYING_SEPARATOR).length;
      span.play(tickerFrames(), {
        ms: charCount * STEP_MS,
        loop: true,
        ease: `steps(${charCount})`,
      });
    };
    fontsReady().then(() => requestAnimationFrame(measure));
  }

  // ── seek bar ────────────────────────────────────────────────────────────
  function attachSeek(host: Box): void {
    seek = createSeekBar({
      ariaLabel: "Track position",
      onScrub: (ms: number) => cb.onSeek(ms * 0.001),
    });
    host.child(seek);
  }

  // ── playlist ────────────────────────────────────────────────────────────
  function attachPlaylist(host: Box): void {
    host.h("100%").minH(0);
    playlist = new Box()
      .flexCol()
      .scrollY()
      .scrollbarWidth("thin")
      .hFull()
      .minH(0)
      .bg(accent(0.04))
      .font('"VT323", monospace')
      .size(14)
      .reorderable({
        axis: "y",
        onReorder(source, target, after) {
          const reordered = applyReorder(store.library, (item) => item.file, source, target, after);
          store.reorderLibrary(reordered.map((item) => item.file));
          renderPlaylist();
          cb.onReorder();
        },
      });
    host.child(playlist);
    wireContextMenu(host);
    renderPlaylist();
  }

  function renderPlaylist(): void {
    const list = playlist;
    if (!list) return;
    for (const { row } of playlistRows.values()) row.dispose();
    playlistRows.clear();
    list.clearChildren();
    store.library.forEach((item, i) => {
      const number = new Span(String(i + 1).padStart(2, "0"))
        .color(fg(0.45))
        .minW(22)
        .align("right");
      const title = new Span(item.title).flex("1 1 auto").ellipsis();
      const status = new Icon("more-horizontal")
        .flexNone()
        .w(12)
        .h(12)
        .minW(12)
        .color(fg(0.55))
        .display("none");
      const state = {
        row: new Box(),
        number,
        status,
        hovered: false,
      };
      state.row
        .flexRow()
        .items("center")
        .gap(8)
        .padY(3)
        .padX(8)
        .cursor("pointer")
        .color(fg(0.75))
        .when(i < store.library.length - 1, (row) => row.borderBottom(accent(0.15), 1, "dashed"))
        .reorderItem(item.file)
        .onClick(() => cb.onPlayTrack(item))
        .onHoverChange((hovered) => {
          state.hovered = hovered;
          paintPlaylistRow(item.file, state);
        })
        .children([number, title, status]);
      playlistRows.set(item.file, state);
      list.child(state.row);
    });
    const cur = store.currentItem.get();
    highlightPlaylist(cur?.file ?? null);
  }

  function paintPlaylistRow(
    file: string,
    state: { row: Box; hovered: boolean },
    current = store.currentItem.get()?.file ?? null,
  ): void {
    const active = file === current;
    state.row.bg(accent(active ? 0.18 : state.hovered ? 0.08 : 0)).color(fg(active ? 1 : 0.75));
  }

  function highlightPlaylist(file: string | null): void {
    for (const [rowFile, state] of playlistRows) paintPlaylistRow(rowFile, state, file);
  }

  function setPlaylistLoading(file: string | null, on: boolean): void {
    for (const [rowFile, state] of playlistRows) {
      state.status.display(on && rowFile === file ? "block" : "none");
    }
  }

  // ── sequencer (delegated to sequencer.ts) ───────────────────────────────
  function attachSequencer(host: Box): void {
    seqHandle = mountSequencer(host);
    host.onRightClick((event) => {
      if (store.audioMode.get()) return;
      cb.onBackendMenu(event.x, event.y);
    });
  }

  function seqInit(midi: MidiData): void {
    if (!seqHandle || !midi) return;
    seqHandle.resetMutes();
    seqHandle.init(midi as SequencerMidi, { onMuteToggle: cb.onMuteToggle });
  }
  function seqTick(sec: number): void {
    seqHandle?.tick(sec);
  }
  function seqReset(): void {
    seqHandle?.resetMutes();
  }
  function seqSetCatChannels(channels: number[]): void {
    seqHandle?.setCatChannels(channels);
  }
  function seqRelayout(): void {
    seqHandle?.relayout();
  }

  // ── visualizer ──────────────────────────────────────────────────────────
  function attachViz(host: Box): void {
    const canvas = new Canvas()
      .cursor("pointer")
      .fill()
      .border("none")
      .bg(accent(isMobile() ? 0.18 : 0.05))
      .color(accent(0.9))
      .pixelated();
    host.child(canvas);
    vizCanvas = canvas;
    canvas.onClick(() => cycleVizMode());
    wireContextMenu(host);
  }

  function cycleVizMode(): void {
    const cycle: VizMode[] = ["wave", "circle", "bars"];
    const idx = cycle.indexOf(store.vizMode.get());
    store.vizMode.set(cycle[(idx + 1) % cycle.length]);
    clearVizForModeSwitch();
  }

  function clearVizForModeSwitch(): void {
    if (vizCanvas) {
      const box = vizCanvas.clientBox();
      vizCanvas.ctx().clearRect(0, 0, box.width, box.height);
    }
    if (vizBuffer) {
      vizBuffer.ctx().clearRect(0, 0, vizBackingW, vizBackingH);
    }
    if (barPeaks && barPeakVel && barPeakHold) {
      barPeaks.fill(0);
      barPeakVel.fill(0);
      barPeakHold.fill(0);
    }
  }

  function ensureVizCanvas(): void {
    const canvas = vizCanvas;
    if (!canvas) return;
    const box = canvas.clientBox();
    if (box.width === 0) return;
    const wantW = Math.round(box.width * box.dpr);
    const wantH = Math.round(box.height * box.dpr);
    if (wantW === vizBackingW && wantH === vizBackingH && vizBuffer) return;
    canvas.setBacking(wantW, wantH);
    vizBackingW = wantW;
    vizBackingH = wantH;
    const ctx = canvas.ctx();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.scale(box.dpr, box.dpr);
    if (!vizBuffer) vizBuffer = new Canvas();
    vizBuffer.setBacking(wantW, wantH);
  }

  function vizDraw(): void {
    const canvas = vizCanvas;
    if (!canvas || !hasAnalysers()) return;
    ensureVizCanvas();
    const ctx = canvas.ctx();
    const box = canvas.clientBox();
    const W = box.width;
    const H = box.height;
    const drawColor = canvas.computedStyle("color") || "rgba(40, 70, 140, 0.85)";
    const mode = store.vizMode.get();

    if (mode === "bars") {
      ctx.clearRect(0, 0, W, H);
      const raw = readFrequencyData();
      if (!raw) return;
      const N_BARS = 48;
      const MIN_BIN = 2;
      const MAX_BIN = raw.length - 1;
      const logRatio = Math.log(MAX_BIN / MIN_BIN);
      if (!barPeaks || barPeaks.length !== N_BARS) {
        barPeaks = new Float32Array(N_BARS);
        barPeakVel = new Float32Array(N_BARS);
        barPeakHold = new Uint8Array(N_BARS);
      }
      const HOLD_FRAMES = 18;
      const GRAVITY = 0.00045;
      // Bayer-dithered bar fills (sdk/gui/dither.ts, cached pattern — cheap
      // at 60fps); the peak caps below stay solid fg for a crisp edge.
      const barFill = ditherPattern(ctx, drawColor, 0.5) ?? drawColor;
      for (let i = 0; i < N_BARS; i++) {
        const x0 = Math.round((i / N_BARS) * W);
        const x1 = Math.round(((i + 1) / N_BARS) * W);
        const w = Math.max(1, x1 - x0 - 1);
        const lo = Math.floor(MIN_BIN * Math.exp(logRatio * (i / N_BARS)));
        const hi = Math.max(lo, Math.floor(MIN_BIN * Math.exp(logRatio * ((i + 1) / N_BARS))) - 1);
        let peak = 0;
        for (let b = lo; b <= hi && b < raw.length; b++) if (raw[b] > peak) peak = raw[b];
        const v = peak / 255;
        const barH = v * H;
        ctx.fillStyle = barFill;
        ctx.fillRect(x0, H - barH, w, barH);
        if (v >= barPeaks[i]) {
          barPeaks[i] = v;
          barPeakVel![i] = 0;
          barPeakHold![i] = HOLD_FRAMES;
        } else if (barPeakHold![i] > 0) {
          barPeakHold![i]--;
        } else {
          barPeakVel![i] += GRAVITY;
          barPeaks[i] = Math.max(0, barPeaks[i] - barPeakVel![i]);
        }
        if (barPeaks[i] > v + 0.02) {
          const peakY = Math.round(H - barPeaks[i] * H);
          ctx.fillStyle = drawColor;
          ctx.fillRect(x0, peakY, w, 2);
        }
      }
      if (vizBuffer) {
        vizBuffer.ctx().clearRect(0, 0, vizBackingW, vizBackingH);
      }
    } else if (mode === "circle") {
      ctx.clearRect(0, 0, W, H);
      if (vizBuffer) {
        ctx.save();
        ctx.globalAlpha = VIZ_FADE;
        ctx.translate(W / 2, H / 2);
        ctx.rotate(VIZ_ROTATE);
        ctx.scale(VIZ_ZOOM, VIZ_ZOOM);
        ctx.drawImage(vizBuffer.ctx().canvas, 0, 0, vizBackingW, vizBackingH, -W / 2, -H / 2, W, H);
        ctx.restore();
      }
      const data = readWaveData();
      if (!data) return;
      const cx = W / 2;
      const cy = H / 2;
      const baseR = Math.min(W, H) * 0.1;
      const ampR = Math.min(W, H) * 0.18;
      ctx.strokeStyle = drawColor;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let i = 0; i < data.length; i++) {
        const theta = (i / data.length) * Math.PI * 2;
        const amp = (data[i] - 128) / 128;
        const r = baseR + amp * ampR;
        const x = cx + Math.cos(theta) * r;
        const y = cy + Math.sin(theta) * r;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.stroke();
    } else {
      const dx = (W * (VIZ_ZOOM - 1)) / 2;
      const dy = (H * (VIZ_ZOOM - 1)) / 2;
      ctx.clearRect(0, 0, W, H);
      if (vizBuffer) {
        ctx.save();
        ctx.globalAlpha = VIZ_FADE;
        ctx.drawImage(
          vizBuffer.ctx().canvas,
          0,
          0,
          vizBackingW,
          vizBackingH,
          -dx,
          -dy,
          W + 2 * dx,
          H + 2 * dy,
        );
        ctx.restore();
      }
      const data = readWaveData();
      if (!data) return;
      ctx.strokeStyle = drawColor;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let i = 0; i < data.length; i++) {
        const x = (i / (data.length - 1)) * W;
        const y = (1 - data[i] / 255) * H;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }

    if ((mode === "wave" || mode === "circle") && vizBuffer) {
      const bctx = vizBuffer.ctx();
      bctx.clearRect(0, 0, vizBackingW, vizBackingH);
      bctx.drawImage(canvas.ctx().canvas, 0, 0);
    }
  }

  function startViz(): void {
    ensureVizCanvas();
    if (rafId) return;
    const tick = (): void => {
      vizDraw();
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  }
  function pauseViz(): void {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
  }
  function stopViz(): void {
    pauseViz();
    if (vizCanvas) {
      const box = vizCanvas.clientBox();
      vizCanvas.ctx().clearRect(0, 0, box.width, box.height);
    }
    if (vizBuffer) {
      vizBuffer.ctx().clearRect(0, 0, vizBackingW, vizBackingH);
    }
  }

  return {
    attachNowPlaying,
    attachSeek,
    attachViz,
    attachPlaylist,
    attachSequencer,
    setNowPlaying,
    renderPlaylist,
    highlightPlaylist,
    setPlaylistLoading,
    seekSetMax: (ms) => seek?.setMax(ms),
    seekSetValue: (ms) => seek?.setValue(ms),
    seekIsScrubbing: () => !!seek?.isScrubbing(),
    startViz,
    pauseViz,
    stopViz,
    clearVizForModeSwitch,
    seqInit,
    seqTick,
    seqReset,
    seqSetCatChannels,
    seqRelayout,
    teardown() {
      stopViz();
    },
  };
}
