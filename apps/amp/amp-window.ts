import { desktopEnvironment } from "../../sdk/system/environment.ts";
// amp-window.ts — Amp's DOM-free driver. The toolkit views (view.ts) build the
// chrome as widgets (transport buttons, sliders, toggles, the display grid)
// and hand this file retained widgets for the now-playing marquee, shared
// seek-bar, visualizer, playlist, and sequencer. #807 DOM-free port: every
// surface is direct Widget composition; no document/window reads or native
// node types cross this module.

import { fontsReady } from "../../sdk/system/environment/host.ts";
import {
  Box,
  Canvas,
  Icon,
  Menu,
  Overlay,
  accentColor as accent,
  foregroundColor as fg,
  windowColor as bgWindow,
  openQuickOpen,
  rgbColor,
  Text,
} from "../../sdk/gui/toolkit.ts";
import { pushHandler } from "../../sdk/system/keyboard.ts";
import { openContextMenu } from "../../sdk/gui/menu.ts";
import { environmentOf, mountedEnvironmentOf } from "../../sdk/gui/environment.ts";
import {
  startMilkdrop,
  type MilkdropOptions,
  type MilkdropProgress,
  type MilkdropSession,
} from "../../sdk/lib/milkdrop.ts";
import {
  createClickArbiter,
  createPresetPlaylist,
  DOUBLE_CLICK_MS,
  milkdropKeyAction,
  type ClickArbiter,
  type MilkdropKeyAction,
  type PresetPlaylist,
} from "./milkdrop-playlist.ts";
import { applyReorder } from "../../sdk/gui/drag-reorder.ts";
import { hasAnalysers, readFrequencyData, readWaveData } from "../../sdk/system/audio/device.ts";
import { isMobile } from "../../sdk/system/environment.ts";
import { createSeekBar } from "../../sdk/gui/seek-bar.ts";
import { mountSequencer, type SequencerHandle } from "./sequencer.ts";
import type { AmpStore, VizMode } from "./store.ts";
import type { Track } from "./amp-model.ts";
import { observeAmpFailure, type AmpMidi } from "./backend.ts";
import { canvasPainterWorker, type PainterWorker } from "../../sdk/gui/canvas-surface.ts";
import type { VizFrame } from "./viz-frame.ts";
import { itemAt } from "../../sdk/std/array.ts";

const NOW_PLAYING_SEPARATOR = "   •   ";
const STEP_MS = 350;
/** How long a preset's name (or a shuffle/lock note) shows over MilkDrop. */
const MILKDROP_LABEL_MS = 2500;
const VIZ_CYCLE: readonly VizMode[] = ["wave", "circle", "bars", "milkdrop"];
const VIZ_LABELS: Readonly<Record<VizMode, string>> = {
  wave: "Wave",
  circle: "Circle",
  bars: "Bars",
  milkdrop: "MilkDrop",
};

export interface AmpDriverCallbacks {
  onSeek: (sec: number) => void;
  onPlayTrack: (track: Track) => unknown;
  onReorder: () => void;
  onVizFrame?: () => void;
  onBackendMenu: (x: number, y: number) => void;
  onMuteToggle: (trackIdx: number, channel: number, muted: boolean) => void;
}

/** What the driver uses that a test stands in for. */
export interface AmpDriverOptions {
  /** Starts MilkDrop on a fresh canvas (default: `startMilkdrop`). */
  readonly startSession?: (canvas: Canvas, options: MilkdropOptions) => Promise<MilkdropSession>;
  /** Opens the visualizer's right-click menu (default: `openContextMenu` on the host's desktop). */
  readonly openMenu?: (x: number, y: number, menu: Menu, host: Box) => void;
  /** Uniform [0, 1) for the preset shuffle (default: `Math.random`). */
  readonly random?: () => number;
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
  /** A key for MilkDrop; true when it took it (only while a session is showing). */
  milkdropKey(key: string): boolean;
  /** Opens Choose Preset… over the Viz panel (MilkDrop mode, once it is running). */
  openPresetChooser(): void;
  /** The Viz window closed (true) or opened again: MilkDrop ends with it and restarts. */
  setVizClosed(closed: boolean): void;
  /** Nobody can see the Viz window (true: minimized, hidden, another
   *  desktop), or somebody can again. MilkDrop parks while so, unless it is
   *  full screen (the overlay is not the Viz window). */
  setVizSuspended(suspended: boolean): void;

  seqInit(midi: AmpMidi): void;
  seqTick(sec: number): void;
  seqReset(): void;
  seqSetCatChannels(channels: number[]): void;
  seqRelayout(): void;

  teardown(): void;
}

export function createAmpDriver(
  store: AmpStore,
  cb: AmpDriverCallbacks,
  options: AmpDriverOptions = {},
): AmpDriver {
  const startSession = options.startSession ?? startMilkdrop;
  const openMenu =
    options.openMenu ??
    ((x: number, y: number, menu: Menu, host: Box) =>
      void openContextMenu(x, y, menu, environmentOf(host)));
  const random = options.random ?? Math.random;
  const scheduler = () => desktopEnvironment().services.scheduler;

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
  // Whether audio is playing (startViz) — the painter modes draw only then;
  // MilkDrop keeps drawing on silence.
  let vizPlaying = false;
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
    const owner = mountedEnvironmentOf(host);
    const fontCompletion = fontsReady().then(() =>
      desktopEnvironment().services.scheduler.frame(() => {
        if (nowPlayingText !== span) return;
        if (span.lifecycle === "disposed" || host.lifecycle === "disposed") return;
        measure();
      }),
    );
    if (owner) owner.retirement.own(fontCompletion);
    else observeAmpFailure(fontCompletion, "[amp] font measurement failed:");
  }

  // ── seek bar ────────────────────────────────────────────────────────────
  function attachSeek(host: Box): void {
    seek = createSeekBar({
      ariaLabel: "Track position",
      onScrub: (ms: number) => {
        cb.onSeek(ms * 0.001);
      },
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
        .padY(isMobile() ? 8 : 3)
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

  function seqInit(midi: AmpMidi | null | undefined): void {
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
  // The host holds a slot for the picture (the painter canvas, and in
  // MilkDrop mode a GL canvas beside it, only one shown) and two overlays
  // above it: the preset name, and a status line (loading, unavailable).
  let vizHost: Box | null = null;
  let vizSlot: Box | null = null;
  let nameLabel: Text | null = null;
  let statusText: Text | null = null;

  function attachViz(host: Box): void {
    host.flexCol();
    const slot = new Box().flexCol().grow().minH(0);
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
    slot.child(canvas);
    const name = new Text("")
      .technicalFont()
      .size(16)
      .lineHeight(1.1)
      .foreground(accent(0.9))
      // A translucent window-colour backing keeps it legible over any preset,
      // bright or dark, on every renderer. It hugs the name, up to the
      // panel's width, where the name ellipsizes.
      .background(bgWindow().withOpacity(0.75))
      .padX(4)
      .padY(1)
      .absolute()
      .left(8)
      .bottom(6)
      .maxW("94%")
      .nowrap()
      .ellipsis()
      .noPointer()
      .hidden();
    // Clickable like the picture it covers: while MilkDrop loads its clicks
    // are the MilkDrop canvas's (activation first, then the double-click wait); a panel
    // with no canvas (an unavailable MilkDrop) cycles to the next mode.
    const status = new Text("")
      .uiFont()
      .size(14)
      .foreground(accent(0.9))
      .absolute()
      .inset(0)
      .p(12)
      .textAlign("center")
      .verticalAlignment("middle")
      .cursor("pointer")
      .hidden()
      .onClick((e) => {
        if (milkdropPointer) milkdropPointer.press(e.clickCount, e.activatedWindow);
        else cycleVizMode();
      })
      .onDoubleClick(() => milkdropPointer?.doubleClick());
    host.children([slot, name, status]);
    vizHost = host;
    vizSlot = slot;
    nameLabel = name;
    statusText = status;
    vizCanvas = canvas;
    vizWorker = canvasPainterWorker(canvas, new URL("./viz-worker.ts", import.meta.url));
    canvas.onClick(() => {
      cycleVizMode();
    });
    // The Viz's own menu: which visualizer, then the current one's options.
    // The marquee and the sequencer keep the backend menu.
    host.onRightClick((event) => {
      openVizMenu(event.x, event.y);
    });
  }

  function cycleVizMode(): void {
    const before = store.vizMode.get();
    const next = VIZ_CYCLE[(VIZ_CYCLE.indexOf(before) + 1) % VIZ_CYCLE.length];
    if (next !== undefined) setVizMode(next);
  }

  function setVizMode(next: VizMode): void {
    const before = store.vizMode.get();
    if (next === before) return;
    store.vizMode.set(next);
    if (before === "milkdrop") leaveMilkdrop();
    clearVizForModeSwitch();
    if (next === "milkdrop") enterMilkdrop();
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

  function vizDraw(time: number): void {
    const mode = store.vizMode.get();
    if (mode === "milkdrop") {
      milkdropFrame(time);
      return;
    }
    if (!vizPlaying || !vizCanvas || !hasAnalysers()) return;

    if (mode === "bars") {
      const raw = readFrequencyData();
      if (!raw) return;
      const N_BARS = 48;
      const MIN_BIN = 2;
      const MAX_BIN = raw.length - 1;
      const logRatio = Math.log(MAX_BIN / MIN_BIN);
      barPeaks ??= new Float32Array(N_BARS);
      barPeakVel ??= new Float32Array(N_BARS);
      barPeakHold ??= new Uint8Array(N_BARS);
      const levelsState = barPeaks;
      const velocityState = barPeakVel;
      const holdState = barPeakHold;
      const valueAt = (values: ArrayLike<number>, index: number): number => {
        const value = values[index];
        if (value === undefined)
          throw new RangeError(`Bar visualizer index ${String(index)} is out of range`);
        return value;
      };
      const HOLD_FRAMES = 18;
      const GRAVITY = 0.00045;
      const levels: number[] = [];
      const peaks: number[] = [];
      for (let i = 0; i < N_BARS; i++) {
        const lo = Math.floor(MIN_BIN * Math.exp(logRatio * (i / N_BARS)));
        const hi = Math.max(lo, Math.floor(MIN_BIN * Math.exp(logRatio * ((i + 1) / N_BARS))) - 1);
        let peak = 0;
        for (let b = lo; b <= hi && b < raw.length; b++) {
          const value = valueAt(raw, b);
          if (value > peak) peak = value;
        }
        const v = peak / 255;
        levels.push(v);
        const previousPeak = valueAt(levelsState, i);
        const hold = valueAt(holdState, i);
        if (v >= previousPeak) {
          levelsState[i] = v;
          velocityState[i] = 0;
          holdState[i] = HOLD_FRAMES;
        } else if (hold > 0) {
          holdState[i] = hold - 1;
        } else {
          const velocity = valueAt(velocityState, i) + GRAVITY;
          velocityState[i] = velocity;
          levelsState[i] = Math.max(0, previousPeak - velocity);
        }
        const currentPeak = valueAt(levelsState, i);
        peaks.push(currentPeak > v + 0.02 ? currentPeak : -1);
      }
      postViz({ mode, levels, peaks });
      return;
    }
    const data = readWaveData();
    if (!data) return;
    postViz({ mode, samples: Array.from(data) });
  }

  // The display-frame loop runs while audio plays, and while a MilkDrop
  // session runs, paused or stopped included (it animates on silence). A
  // MilkDrop still loading, or unavailable, has nothing to draw, nor has one
  // parked in a Viz window nobody can see.
  const loopWanted = (): boolean => vizPlaying || (!!milkdrop?.session && !milkdropParked());
  function ensureVizLoop(): void {
    if (cancelVizFrame) return;
    const tick = (time: number): void => {
      cancelVizFrame = null;
      if (!loopWanted()) return;
      vizDraw(time);
      if (vizPlaying) cb.onVizFrame?.();
      cancelVizFrame ??= scheduler().frame(tick);
    };
    cancelVizFrame = scheduler().frame(tick);
  }
  function cancelVizLoop(): void {
    cancelVizFrame?.();
    cancelVizFrame = null;
  }

  function startViz(): void {
    vizPlaying = true;
    ensureVizLoop();
  }
  function pauseViz(): void {
    vizPlaying = false;
    if (!loopWanted()) cancelVizLoop();
  }
  function stopViz(): void {
    pauseViz();
    postViz({ mode: "clear" });
  }

  // ── MilkDrop ────────────────────────────────────────────────────────────
  // localStorage["yore.amp.milkdropDebug"]="1" traces this side as
  // [amp-milkdrop] lines; the session's worker logs [milkdrop] under it too.
  function dbg(...args: (string | number)[]): void {
    if (store.milkdropDebug()) console.debug("[amp-milkdrop]", ...args);
  }

  interface MilkdropRun {
    /** The GL canvas this run's session owns (null once it is gone: unavailable). */
    canvas: Canvas | null;
    readonly abort: AbortController;
    session: MilkdropSession | null;
  }
  let milkdrop: MilkdropRun | null = null;
  let presetList: PresetPlaylist | null = null;
  let vizClosed = false;
  let milkdropSize: { width: number; height: number } | null = null;
  let lastFrameTime: number | null = null;
  // The live MilkDrop canvas's click handling, which the status line over it
  // (while it loads) shares.
  let milkdropPointer: {
    press(clickCount: number, activatedWindow: boolean): void;
    doubleClick(): void;
  } | null = null;
  // The Viz window is suspended (nobody can see it); parked = that, unless
  // full screen shows the picture anyway.
  let vizSuspended = false;
  let parkedSession: MilkdropSession | null = null;
  const milkdropParked = (): boolean => vizSuspended && !fullScreen;

  /** Tells the session whether anybody can see it; call on every change of
   *  suspension, full screen, or session. */
  function applySuspension(): void {
    const session = milkdrop?.session ?? null;
    const parked = milkdropParked();
    const want = parked ? session : null;
    if (session && want !== parkedSession) {
      session.suspend(parked);
      dbg(parked ? "parked" : "resumed");
      if (!parked) {
        // Resume with no time jump.
        lastFrameTime = null;
        ensureVizLoop();
      }
    }
    parkedSession = want;
  }
  let cancelLabel: (() => void) | null = null;

  // A Canvas is transferred to a worker once, so every MilkDrop run gets a
  // fresh one. A click on it waits DOUBLE_CLICK_MS to learn it is not the
  // first half of a double click, which toggles full screen.
  function createMilkdropCanvas(): Canvas {
    let activatedOnSingle = false;
    const canvas = new Canvas()
      .grow()
      .minH(0)
      .fill()
      .noBorder()
      .ariaLabel("MilkDrop visualization")
      .cursor("pointer");
    const clicks = createClickArbiter({
      delayMs: DOUBLE_CLICK_MS,
      onSingle: () => {
        if (!fullScreen && !activatedOnSingle) cycleVizMode();
      },
      setTimer: (fn, ms) => scheduler().delay(ms, fn),
    });
    // Full screen, single clicks do nothing.
    const pointer = {
      press(clickCount: number, activatedWindow: boolean): void {
        if (fullScreen) return;
        if (clickCount === 1) activatedOnSingle = activatedWindow;
        clicks.press(clickCount);
      },
      doubleClick(): void {
        if (fullScreen) fullScreen.close();
        else openFullScreen(canvas, clicks);
      },
    };
    milkdropPointer = pointer;
    canvas.own(() => {
      clicks.dispose();
      if (milkdropPointer === pointer) milkdropPointer = null;
    });
    canvas.onClick((e) => {
      pointer.press(e.clickCount, e.activatedWindow);
    });
    canvas.onDoubleClick(() => {
      pointer.doubleClick();
    });
    // onResize bubbles: only this canvas's own size is the session's.
    canvas.onResize((e) => {
      if (e.id !== canvas.id) return;
      milkdropSize = { width: e.width, height: e.height };
      milkdrop?.session?.resize(e.width, e.height);
    });
    return canvas;
  }

  // ── MilkDrop full screen ──
  // The live GL canvas moves into an Overlay over the whole desktop and back
  // (the session and its worker are the same throughout); a placeholder
  // keeps its place in the panel. The Overlay is not the Viz window, so
  // MilkDrop's keys reach it through the desktop's keyboard broker.
  let fullScreen: { close(): void } | null = null;

  function openFullScreen(canvas: Canvas, clicks: ClickArbiter): void {
    const slot = canvas.parent;
    const host = vizHost;
    // Only a running session's picture: while it loads there is nothing to show.
    if (fullScreen || !slot || !host || canvas.lifecycle !== "mounted") return;
    if (!milkdrop?.session || milkdrop.canvas !== canvas) return;
    clicks.dispose();
    const panelSize = milkdropSize;
    const placeholder = new Box().grow().minH(0);
    slot.insert(placeholder, slot.childNodes.indexOf(canvas));
    const stage = new Box().flexCol().relative().grow().minH(0).wFull();
    // Over the windows, the taskbar and the vignette.
    const overlay = new Overlay({ dismissOnEscape: true, layer: "presentation" })
      .background(rgbColor(0, 0, 0))
      .flexCol()
      .child(stage);
    // The preset name shows over the picture full screen too: the label
    // moves to the stage, after the canvas, and back on close.
    const label = nameLabel;
    const labelIndex = label ? host.childNodes.indexOf(label) : -1;
    let popKeys: (() => void) | null = null;
    let closed = false;
    const close = (): void => {
      if (closed) return;
      closed = true;
      fullScreen = null;
      popKeys?.();
      popKeys = null;
      const destination = placeholder.parent;
      if (destination && canvas.lifecycle !== "disposed") {
        // Settle the overlay's patches before the live canvas changes owners.
        canvas.flush();
        destination.insert(canvas, destination.childNodes.indexOf(placeholder));
        canvas.flush();
        // Back at the panel's size now; the renderer's own report follows.
        if (panelSize) {
          milkdropSize = panelSize;
          milkdrop?.session?.resize(panelSize.width, panelSize.height);
        }
      }
      if (label && label.lifecycle !== "disposed" && host.lifecycle !== "disposed")
        host.insert(label, Math.min(Math.max(labelIndex, 0), host.childNodes.length));
      placeholder.dispose();
      overlay.close();
      dbg("full screen off");
      applySuspension();
    };
    fullScreen = { close };
    overlay.onDismiss(close);
    overlay.open(environmentOf(host));
    canvas.flush();
    stage.child(canvas);
    if (label) stage.child(label);
    canvas.flush();
    popKeys = pushHandler("amp-milkdrop-full-screen", (e) => {
      if (e.ctrl || e.meta || e.alt || e.inText) return false;
      return milkdropKey(e.key);
    });
    dbg("full screen on");
    applySuspension();
  }

  function closeFullScreen(): void {
    fullScreen?.close();
  }

  function showStatus(text: string | null): void {
    if (!statusText) return;
    statusText.text(text ?? "").hidden(text === null);
  }

  function showLabel(text: string): void {
    if (!nameLabel) return;
    const label = nameLabel;
    label.text(text).hidden(false);
    cancelLabel?.();
    cancelLabel = scheduler().delay(MILKDROP_LABEL_MS, () => {
      cancelLabel = null;
      label.hidden(true);
    });
  }

  function hideLabel(): void {
    cancelLabel?.();
    cancelLabel = null;
    nameLabel?.hidden(true);
  }

  function enterMilkdrop(): void {
    if (milkdrop || vizClosed || !vizSlot) return;
    const canvas = createMilkdropCanvas();
    vizCanvas?.hidden(true);
    vizSlot.child(canvas);
    const run: MilkdropRun = { canvas, abort: new AbortController(), session: null };
    milkdrop = run;
    milkdropSize = null;
    lastFrameTime = null;
    showStatus("Loading MilkDrop…");
    const startedAt = scheduler().now();
    dbg("starting");
    startSession(canvas, {
      signal: run.abort.signal,
      debug: store.milkdropDebug(),
      onProgress: (progress) => {
        if (milkdrop !== run || run.abort.signal.aborted || run.session) return;
        showStatus(loadingText(progress));
      },
    }).then(
      (session) => {
        if (milkdrop !== run || run.abort.signal.aborted) {
          void session.dispose();
          return;
        }
        dbg(
          "ready in",
          Math.round(scheduler().now() - startedAt),
          "ms,",
          session.presets.length,
          "presets",
        );
        run.session = session;
        showStatus(null);
        runSession(run, session);
        applySuspension();
        ensureVizLoop();
      },
      (error: unknown) => {
        if (milkdrop !== run || run.abort.signal.aborted) return;
        const reason = error instanceof Error ? error.message : String(error);
        dbg("unavailable:", reason);
        milkdropGone(run, "MilkDrop is unavailable: " + reason);
      },
    );
  }

  /** "Loading MilkDrop… 42%", or the megabytes so far when the size is unknown. */
  function loadingText({ loaded, total }: MilkdropProgress): string {
    if (total)
      return `Loading MilkDrop… ${String(Math.min(100, Math.floor((loaded / total) * 100)))}%`;
    // Nothing yet (the engine came first): no "0.0 MB".
    if (!loaded) return "Loading MilkDrop…";
    return `Loading MilkDrop… ${(loaded / 1_000_000).toFixed(1)} MB`;
  }

  /** The run cannot draw (no WebGL2, the engine failed): no canvas, and say
   *  why over the panel's own background — never a black panel. */
  function milkdropGone(run: MilkdropRun, message: string): void {
    run.session = null;
    closeFullScreen();
    run.canvas?.dispose();
    run.canvas = null;
    hideLabel();
    showStatus(message);
  }

  function runSession(run: MilkdropRun, session: MilkdropSession): void {
    const names = session.presets.map((preset) => preset.name);
    // The pack does not change while Amp runs, so one playlist (and its
    // history) serves every MilkDrop run.
    presetList ??= createPresetPlaylist({
      count: names.length,
      names,
      shuffle: store.milkdropShuffle.get(),
      locked: store.milkdropLocked.get(),
      startName: store.milkdropPreset.get(),
      random,
    });
    const list = presetList;
    const live = () => milkdrop === run && run.session === session;
    session.onPresetLoaded((index) => {
      if (!live()) return;
      list.noteChanged(scheduler().now());
      const name = itemAt(names, index);
      dbg("preset", index, name ?? "?");
      if (name === undefined) return;
      store.setMilkdropPreset(name);
      showLabel(name);
    });
    session.onPresetFailed((index, reason) => {
      if (!live()) return;
      dbg("preset failed", index, reason);
      list.markFailed(index);
      // Only the preset asked for last moves on; the one showing stays.
      if (index !== list.current) return;
      const next = list.next();
      if (next !== index) session.load(next, "soft");
    });
    session.onError((error) => {
      if (!live()) return;
      dbg("stopped:", error.message);
      milkdropGone(run, "MilkDrop stopped: " + error.message);
    });
    if (milkdropSize) session.resize(milkdropSize.width, milkdropSize.height);
    const first = list.current;
    if (first !== null) {
      session.load(first, "hard");
      list.noteChanged(scheduler().now());
    }
  }

  function leaveMilkdrop(): void {
    const run = milkdrop;
    if (!run) return;
    milkdrop = null;
    parkedSession = null;
    dbg("leaving");
    closeFullScreen();
    run.abort.abort();
    void run.session?.dispose();
    run.session = null;
    run.canvas?.dispose();
    run.canvas = null;
    hideLabel();
    showStatus(null);
    vizCanvas?.hidden(false);
  }

  function milkdropFrame(time: number): void {
    const dt = lastFrameTime === null ? 0 : Math.max(0, (time - lastFrameTime) / 1000);
    lastFrameTime = time;
    const session = milkdrop?.session;
    if (!session || !presetList || milkdropParked()) return;
    session.pushAudio(vizPlaying && hasAnalysers() ? readWaveData() : null, dt);
    // The playlist's clock is now(), the same one noteChanged is given: a
    // host's frame timestamps need not share its epoch.
    const due = presetList.tick(scheduler().now());
    if (due !== null) session.load(due, "soft");
  }

  function milkdropAction(action: MilkdropKeyAction): void {
    switch (action) {
      case "shuffle": {
        const on = !store.milkdropShuffle.get();
        store.setMilkdropShuffle(on);
        presetList?.setShuffle(on);
        showLabel(on ? "Shuffle on" : "Shuffle off");
        return;
      }
      case "lock": {
        const on = !store.milkdropLocked.get();
        store.setMilkdropLocked(on);
        presetList?.setLocked(on);
        showLabel(on ? "Preset locked" : "Preset unlocked");
        return;
      }
      case "choose":
        openPresetChooser();
        return;
    }
    const session = milkdrop?.session;
    if (!session || !presetList) return;
    if (action === "previous") {
      const back = presetList.previous();
      if (back !== null) session.load(back, "soft");
      return;
    }
    session.load(presetList.next(), action === "hard" ? "hard" : "soft");
  }

  function milkdropKey(key: string): boolean {
    // Only a running session takes keys: not while it starts, once it is
    // unavailable, or with the Viz window closed (the mode stays MilkDrop).
    if (store.vizMode.get() !== "milkdrop" || vizClosed || !milkdrop?.session) return false;
    const action = milkdropKeyAction(key);
    if (!action) return false;
    milkdropAction(action);
    return true;
  }

  function openVizMenu(x: number, y: number): void {
    const host = vizHost;
    if (!host) return;
    const mode = store.vizMode.get();
    const modes = VIZ_CYCLE.map((value) =>
      new Menu(VIZ_LABELS[value])
        .indicator("radio")
        .checked(value === mode)
        .onClick(() => {
          setVizMode(value);
        }),
    );
    const options = mode === "milkdrop" ? [new Menu().separator(), ...milkdropMenuItems()] : [];
    openMenu(x, y, new Menu().replaceItems([...modes, ...options]), host);
  }

  function milkdropMenuItems(): Menu[] {
    const running = !!milkdrop?.session;
    const row = (text: string, hint: string, action: MilkdropKeyAction) =>
      new Menu(text).shortcutHint(hint).onClick(() => {
        milkdropAction(action);
      });
    return [
      row("Next Preset", "Space", "next").enabled(running),
      row("Previous Preset", "Backspace", "previous").enabled(running),
      row("Hard Cut", "H", "hard").enabled(running),
      new Menu().separator(),
      row("Shuffle Presets", "R", "shuffle")
        .indicator("check")
        .checked(store.milkdropShuffle.get()),
      row("Lock Preset", "Scroll Lock", "lock")
        .indicator("check")
        .checked(store.milkdropLocked.get()),
      new Menu().separator(),
      row("Choose Preset…", "L", "choose").enabled(running),
    ];
  }

  function openPresetChooser(): void {
    const host = vizHost;
    const session = milkdrop?.session;
    const list = presetList;
    if (!host || !session || !list) return;
    openQuickOpen(
      {
        anchor: host.rect(),
        items: session.presets.map((preset, i) => ({
          id: String(i),
          label: preset.name,
          detail: preset.folder,
          keywords: preset.folder,
        })),
        placeholder: "Find a preset",
      },
      environmentOf(host),
    ).onPick(({ id }) => {
      if (milkdrop?.session !== session) return;
      session.load(list.choose(Number(id)), "soft");
    });
  }

  function setVizSuspended(suspended: boolean): void {
    if (suspended === vizSuspended) return;
    vizSuspended = suspended;
    applySuspension();
  }

  function setVizClosed(closed: boolean): void {
    if (closed === vizClosed) return;
    vizClosed = closed;
    if (closed) leaveMilkdrop();
    else if (store.vizMode.get() === "milkdrop") enterMilkdrop();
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
    milkdropKey,
    openPresetChooser,
    setVizClosed,
    setVizSuspended,
    seqInit,
    seqTick,
    seqReset,
    seqSetCatChannels,
    seqRelayout,
    teardown() {
      leaveMilkdrop();
      stopViz();
      cancelVizLoop();
    },
  };
}
