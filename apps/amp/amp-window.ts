// amp-window.ts — Amp's DOM-free driver. The toolkit views (view.ts) build the
// chrome as widgets (transport buttons, sliders, toggles, the display grid)
// and hand this file retained widgets for the now-playing marquee, shared
// seek-bar, visualizer, playlist, and sequencer. #807 DOM-free port: every
// surface is direct Widget composition; no document/window reads or native
// node types cross this module.

import { fontsReady } from "../../sdk/platform/fonts.ts";
import {
  Box,
  Canvas,
  Icon,
  accentColor as accent,
  foregroundColor as fg,
  Span,
  rgbColor,
  transparentColor,
} from "../../sdk/gui/toolkit.ts";
import type { CanvasPathCommand, CanvasPrimitive } from "../../sdk/platform/renderer/types.ts";
import { scheduleFrame } from "../../sdk/platform/scheduling.ts";
import { applyReorder } from "../../sdk/gui/drag-reorder.ts";
import { hasAnalysers, readFrequencyData, readWaveData } from "../../sdk/platform/audio.ts";
import { isMobile } from "../../sdk/system/environment.ts";
import { createSeekBar } from "../../sdk/gui/seek-bar.ts";
import { mountSequencer, type SequencerHandle } from "./sequencer.ts";
import type { AmpStore, VizMode } from "./store.ts";
import type { Track } from "./amp-model.ts";
import type { AmpMidi } from "./backend.ts";
import {
  canvasClientBox,
  canvasResolution,
  canvasScene,
  colorPaint,
} from "../../sdk/gui/canvas-surface.ts";

const NOW_PLAYING_SEPARATOR = "   •   ";
const STEP_MS = 350;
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

  seqInit(midi: AmpMidi): void;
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
  let vizBackingW = 0;
  let vizBackingH = 0;
  let cancelVizFrame: (() => void) | null = null;
  let vizTrail: Array<{ primitive: CanvasPrimitive; age: number }> = [];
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
      .displayFont()
      .size(16)
      .lineHeight(1.1)
      .align("left")
      .foreground(fg(0.9))
      .nowrap()
      .wFull()
      .clip();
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
    const span = new Span(text).inlineBlock();
    host.replaceChildren([span]);
    nowPlayingText = span;
    const measure = (): void => {
      if (span.measure().width <= host.rect().width + 2) return;
      span.text(text + NOW_PLAYING_SEPARATOR + text + NOW_PLAYING_SEPARATOR);
      const charCount = (text + NOW_PLAYING_SEPARATOR).length;
      span.marquee(charCount * STEP_MS, charCount);
    };
    fontsReady().then(() =>
      scheduleFrame(() => {
        if (nowPlayingText !== span) return;
        if (span.lifecycle === "disposed" || host.lifecycle === "disposed") return;
        measure();
      }),
    );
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
    const nextPlaylist = new Box()
      .flexCol()
      .scrollY()
      .thinScrollbar()
      .hFull()
      .minH(0)
      .background(accent(0.04))
      .uiFont()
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
    playlist = nextPlaylist;
    host.child(nextPlaylist);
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
        .foreground(fg(0.45))
        .minW(22)
        .align("right");
      const title = new Span(item.title).grow().minW(0).ellipsis();
      const status = new Icon("more-horizontal")
        .flexNone()
        .w(12)
        .h(12)
        .minW(12)
        .foreground(fg(0.55))
        .hidden();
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
        .foreground(fg(0.75))
        .when(i < store.library.length - 1, (row) => row.borderBottom(accent(0.15), 1, "dashed"))
        .reorderItem(item.file)
        .onClick(() => cb.onPlayTrack(item))
        .onPointer((event) => {
          if (event.phase !== "enter" && event.phase !== "leave") return;
          state.hovered = event.phase === "enter";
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
    state.row
      .background(accent(active ? 0.18 : state.hovered ? 0.08 : 0))
      .foreground(fg(active ? 1 : 0.75));
  }

  function highlightPlaylist(file: string | null): void {
    for (const [rowFile, state] of playlistRows) paintPlaylistRow(rowFile, state, file);
  }

  function setPlaylistLoading(file: string | null, on: boolean): void {
    for (const [rowFile, state] of playlistRows) {
      state.status.hidden(!(on && rowFile === file));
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

  function seqInit(midi: AmpMidi): void {
    if (!seqHandle || !midi) return;
    seqHandle.resetMutes();
    seqHandle.init(midi, { onMuteToggle: cb.onMuteToggle });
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
      .borderNone()
      .background(accent(isMobile() ? 0.18 : 0.05))
      .foreground(accent(0.9))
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
    vizTrail = [];
    const canvas = vizCanvas;
    if (canvas) {
      const box = canvasClientBox(canvas);
      if (box.width > 0 && box.height > 0) canvasScene(canvas, [], box.width, box.height);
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
    const box = canvasClientBox(canvas);
    if (box.width === 0) return;
    const wantW = Math.round(box.width * box.dpr);
    const wantH = Math.round(box.height * box.dpr);
    if (wantW === vizBackingW && wantH === vizBackingH) return;
    canvas.backing(wantW, wantH);
    canvasResolution(canvas, "device");
    vizBackingW = wantW;
    vizBackingH = wantH;
    // Scene coordinates are CSS pixels; the renderer owns device-pixel backing.
  }

  function vizDraw(): void {
    const canvas = vizCanvas;
    if (!canvas || !hasAnalysers()) return;
    ensureVizCanvas();
    const box = canvasClientBox(canvas);
    const W = box.width;
    const H = box.height;
    const drawColor = rgbColor(40, 70, 140, 0.85);
    const primitives: CanvasPrimitive[] = [];
    const mode = store.vizMode.get();

    if (mode === "bars") {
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
      // Bayer-dithered bar fills (the renderer owns the repeating pattern);
      // peak caps stay solid fg for a crisp edge.
      const barFill = drawColor;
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
        primitives.push({
          type: "rectangle",
          origin: [x0, H - barH],
          size: [w, barH],
          fill: colorPaint(barFill),
          dither: { density: 0.5, surface: colorPaint(transparentColor()) },
        });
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
          primitives.push({
            type: "rectangle",
            origin: [x0, peakY],
            size: [w, 2],
            fill: colorPaint(drawColor),
          });
        }
      }
    } else if (mode === "circle") {
      const data = readWaveData();
      if (!data) return;
      const cx = W / 2;
      const cy = H / 2;
      const baseR = Math.min(W, H) * 0.1;
      const ampR = Math.min(W, H) * 0.18;
      const commands: CanvasPathCommand[] = [];
      for (let i = 0; i < data.length; i++) {
        const theta = (i / data.length) * Math.PI * 2;
        const amp = (data[i] - 128) / 128;
        const r = baseR + amp * ampR;
        const x = cx + Math.cos(theta) * r;
        const y = cy + Math.sin(theta) * r;
        commands.push({ type: i === 0 ? "move" : "line", to: [x, y] });
      }
      commands.push({ type: "close" });
      const current: CanvasPrimitive = {
        type: "path",
        commands,
        stroke: colorPaint(drawColor),
        strokeWidth: 1.5,
      };
      primitives.push(...trailPrimitives(W, H));
      primitives.push(current);
      vizTrail = [
        { primitive: current, age: 0 },
        ...vizTrail.map((item) => ({ ...item, age: item.age + 1 })),
      ].slice(0, 60);
    } else {
      const data = readWaveData();
      if (!data) return;
      const commands: CanvasPathCommand[] = [];
      for (let i = 0; i < data.length; i++) {
        const x = (i / (data.length - 1)) * W;
        const y = (1 - data[i] / 255) * H;
        commands.push({ type: i === 0 ? "move" : "line", to: [x, y] });
      }
      const current: CanvasPrimitive = {
        type: "path",
        commands,
        stroke: colorPaint(drawColor),
        strokeWidth: 1.5,
      };
      primitives.push(...trailPrimitives(W, H));
      primitives.push(current);
      vizTrail = [
        { primitive: current, age: 0 },
        ...vizTrail.map((item) => ({ ...item, age: item.age + 1 })),
      ].slice(0, 60);
    }
    canvasScene(canvas, primitives, W, H);
  }

  function startViz(): void {
    ensureVizCanvas();
    if (cancelVizFrame) return;
    const tick = (): void => {
      vizDraw();
      cancelVizFrame = scheduleFrame(tick);
    };
    cancelVizFrame = scheduleFrame(tick);
  }
  function pauseViz(): void {
    cancelVizFrame?.();
    cancelVizFrame = null;
  }
  function stopViz(): void {
    pauseViz();
    vizTrail = [];
    const canvas = vizCanvas;
    if (canvas) {
      const box = canvasClientBox(canvas);
      if (box.width > 0 && box.height > 0) canvasScene(canvas, [], box.width, box.height);
    }
  }

  function trailPrimitives(W: number, H: number): CanvasPrimitive[] {
    const cx = W / 2;
    const cy = H / 2;
    return vizTrail.map(({ primitive, age }) => ({
      type: "group",
      opacity: VIZ_FADE ** (age + 1),
      transform: {
        translate: [cx, cy],
        rotate: VIZ_ROTATE * (age + 1),
        scale: [VIZ_ZOOM ** (age + 1), VIZ_ZOOM ** (age + 1)],
      },
      children: [
        {
          type: "group",
          transform: { translate: [-cx, -cy] },
          children: [primitive],
        },
      ],
    }));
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
