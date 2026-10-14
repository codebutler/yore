import { desktopEnvironment } from "../../sdk/system/environment.ts";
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
  Text,
} from "../../sdk/gui/toolkit.ts";
import { applyReorder } from "../../sdk/gui/drag-reorder.ts";
import { hasAnalysers, readFrequencyData, readWaveData } from "../../sdk/platform/audio.ts";
import { isMobile } from "../../sdk/system/environment.ts";
import { createSeekBar } from "../../sdk/gui/seek-bar.ts";
import { mountSequencer, type SequencerHandle } from "./sequencer.ts";
import type { AmpStore, VizMode } from "./store.ts";
import type { Track } from "./amp-model.ts";
import type { AmpMidi } from "./backend.ts";
import { canvasPainterWorker, type PainterWorker } from "../../sdk/gui/canvas-surface.ts";
import type { VizFrame } from "./viz-frame.ts";

const NOW_PLAYING_SEPARATOR = "   •   ";
const STEP_MS = 350;

export interface AmpDriverCallbacks {
  onSeek: (sec: number) => void;
  onPlayTrack: (track: Track) => void;
  onReorder: () => void;
  onVizFrame?: () => void;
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
  let nowPlayingText: Text | null = null;
  let vizCanvas: Canvas | null = null;
  let playlist: Box | null = null;
  const playlistRows = new Map<
    string,
    { row: Box; number: Text; status: Icon; hovered: boolean }
  >();
  let seqHandle: SequencerHandle | null = null;
  let seek: ReturnType<typeof createSeekBar> | null = null;

  // The visualizer draws in its painter worker (viz-worker.ts), which keeps
  // the waveform trail; the bars' falling peak caps are kept here.
  let vizWorker: PainterWorker | null = null;
  let cancelVizFrame: (() => void) | null = null;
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
    // Bitcount's colored glyphs ignore foreground; the technical face follows the accent.
    host
      .technicalFont()
      .size(16)
      .lineHeight(1.1)
      .align("left")
      .foreground(accent(0.9))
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
    const span = new Text(text).style("inline").inlineBlock().foreground(accent(0.9));
    host.replaceChildren([span]);
    nowPlayingText = span;
    const measure = (): void => {
      if (span.measure().width <= host.rect().width + 2) return;
      span.text(text + NOW_PLAYING_SEPARATOR + text + NOW_PLAYING_SEPARATOR);
      const charCount = (text + NOW_PLAYING_SEPARATOR).length;
      span.marquee(charCount * STEP_MS, charCount);
    };
    fontsReady().then(() =>
      desktopEnvironment().services.scheduler.frame(() => {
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
      .reorderable({ axis: "y" })
      .onItemReorder(({ item: source, target, after }) => {
        const reordered = applyReorder(store.library, (item) => item.file, source, target, after);
        store.reorderLibrary(reordered.map((item) => item.file));
        renderPlaylist();
        cb.onReorder();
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
      const number = new Text(String(i + 1).padStart(2, "0"))
        .style("inline")
        .foreground(fg(0.45))
        .minW(22)
        .align("right");
      const title = new Text(item.title).style("inline").grow().minW(0).ellipsis();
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
        .borderBottom(i < store.library.length - 1 ? accent(0.15) : null, 1, "dashed")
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
    host.flexCol();
    const canvas = new Canvas()
      .grow()
      .minH(0)
      .ariaLabel("Audio visualization")
      .cursor("pointer")
      .fill()
      .noBorder()
      .background(accent(isMobile() ? 0.18 : 0.05))
      .foreground(accent(0.9))
      .pixelated();
    host.child(canvas);
    vizCanvas = canvas;
    vizWorker = canvasPainterWorker(canvas, new URL("./viz-worker.ts", import.meta.url));
    canvas.onClick(() => cycleVizMode());
    wireContextMenu(host);
  }

  function cycleVizMode(): void {
    const cycle: VizMode[] = ["wave", "circle", "bars"];
    const idx = cycle.indexOf(store.vizMode.get());
    store.vizMode.set(cycle[(idx + 1) % cycle.length]);
    clearVizForModeSwitch();
  }

  function postViz(frame: VizFrame): void {
    if (!vizCanvas || !vizWorker) return;
    vizWorker.post(frame);
    vizCanvas.refresh();
  }

  function clearVizForModeSwitch(): void {
    postViz({ mode: "clear" });
    if (barPeaks && barPeakVel && barPeakHold) {
      barPeaks.fill(0);
      barPeakVel.fill(0);
      barPeakHold.fill(0);
    }
  }

  function vizDraw(): void {
    if (!vizCanvas || !hasAnalysers()) return;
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
      const levels: number[] = [];
      const peaks: number[] = [];
      for (let i = 0; i < N_BARS; i++) {
        const lo = Math.floor(MIN_BIN * Math.exp(logRatio * (i / N_BARS)));
        const hi = Math.max(lo, Math.floor(MIN_BIN * Math.exp(logRatio * ((i + 1) / N_BARS))) - 1);
        let peak = 0;
        for (let b = lo; b <= hi && b < raw.length; b++) if (raw[b] > peak) peak = raw[b];
        const v = peak / 255;
        levels.push(v);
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
        peaks.push(barPeaks[i] > v + 0.02 ? barPeaks[i] : -1);
      }
      postViz({ mode, levels, peaks });
      return;
    }
    const data = readWaveData();
    if (!data) return;
    postViz({ mode, samples: Array.from(data) });
  }

  function startViz(): void {
    if (cancelVizFrame) return;
    const tick = (): void => {
      vizDraw();
      cb.onVizFrame?.();
      cancelVizFrame = desktopEnvironment().services.scheduler.frame(tick);
    };
    cancelVizFrame = desktopEnvironment().services.scheduler.frame(tick);
  }
  function pauseViz(): void {
    cancelVizFrame?.();
    cancelVizFrame = null;
  }
  function stopViz(): void {
    pauseViz();
    postViz({ mode: "clear" });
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
