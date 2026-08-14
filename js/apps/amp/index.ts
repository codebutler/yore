// index.ts — Amp's DOM-free orchestrator (toolkit). Owns the group="amp" window
// cluster: a lead player window (compact skinned titlebar) plus the Viz,
// Playlist, and Sequencer companion panels, all mounted via mountToolkitWindow
// with the classic cluster manifest (group/groupLead/dockTo/dockSide/…). Owns
// the whole transport (load / play / pause / stop / seek / tempo / prev / next /
// shuffle / repeat), the MIDI backend selection + hot-swap (synthesis stays off
// the main thread via the FluidSynth worker in midi-fluidsynth.js), the audio
// (mp3/wav) path, the tray icon + spectrum EQ, the cluster layout / mobile
// stack, and file opening. This file is checked under the no-DOM gate
// (tsconfig.nodom.json — lib omits "dom", so HTMLElement/Element/KeyboardEvent/
// AudioContext etc. don't exist here); every yore-window handle, key event,
// audio element, MIDI payload, and backend instance is described by a local
// structural interface (AmpWin/AmpKeyEvent/AmpAudioEl/AmpMidiInfo/AmpBackend)
// instead of naming a real DOM type. All UI lives in view.ts and all
// imperative surfaces in amp-window.ts. No module-level mutable state —
// create() builds a fresh instance per launch.

import { mountToolkitWindow } from "../../gui-app.ts";
import {
  showWindowGroup,
  hideWindowGroup,
  hideSingleWindow,
  showSingleWindow,
  unmaximizeWindow,
  TOPIC_BEFORE_CLOSE,
} from "../../window-actions.ts";
import {
  onLayout,
  setWindowGeom,
  seedWindowSize,
  reflowCluster,
  TOPIC_WINDOWS_CHANGED,
} from "../../window-manager/index.ts";
import { on as busOn } from "../../bus.ts";
import { getMasterVolume, setMasterVolume, isMuted, setMuted } from "../../audio.ts";
import {
  ensureAudio,
  getAudioCtx,
  getMasterGain,
  getAnalyserFFT,
} from "../../../sdk/platform/audio.ts";
import { isTextInput } from "../../keyboard.ts";
import { isMobile } from "../../mobile.ts";
import { pickPath } from "../../file-picker.ts";
import { list as vfsList, stat as vfsStat } from "../../vfs/index.ts";
import {
  add as addTray,
  remove as removeTray,
  update as updateTray,
  setStyleVars as setTrayStyleVars,
} from "../../taskbar/tray.ts";
import { openMenu, openContextMenu, type MenuItem } from "../../../sdk/gui/menu.ts";
import { windowHandle } from "../../../sdk/platform/window.ts";
import { openApp, toggleAppVisibility, quitApp } from "../../app-registry.ts";
import { setMusic, clearMusic } from "../../activity.ts";
import { loadMidiFile, startPlaybackLoop } from "../../midi-playback.ts";
import { createBackend } from "./backend.ts";
import {
  BACKEND_OPTIONS,
  formatTime,
  libraryFromEntries,
  nowPlayingTitle,
  pickAdjacentIndex,
  secondsToMs,
} from "./amp-model.ts";
import type { Track } from "./amp-model.ts";
import { createAmpStore } from "./store.ts";
import { adoptClusterChrome, createAmpDriver } from "./amp-window.ts";
import { buildControlsView, buildPlaylistView, buildSequencerView, buildVizView } from "./view.ts";
import type { PanelId } from "./store.ts";

// Default cluster geometry (multiples of the 10px cell grid).
const PLAYER_W = 360;
const PLAYLIST_W = 320;
const CTRL_H = 130;
const VIZ_H = 150;
const SEQUENCER_H = 140;
const PLAYLIST_H = CTRL_H + VIZ_H;

const PANEL_TITLE: Record<PanelId, string> = {
  viz: "Viz",
  playlist: "Playlist",
  sequencer: "Sequencer",
};

// ── Structural types (no-DOM gate: no HTMLElement/Element/KeyboardEvent/
// AudioContext/AudioNode names may appear in this file) ─────────────────────

// A yore-window handle. Mirrors the ambient HTMLElement augmentation in
// js/types/globals.d.ts (setKeyHandler et al.) without naming HTMLElement.
interface AmpWin {
  classList: { contains(cls: string): boolean };
  dataset: { closed?: string };
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  getAttribute(name: string): string | null;
  addEventListener(type: string, listener: () => void): void;
  remove(): void;
  setKeyHandler?(fn: (e: AmpKeyEvent) => boolean | void): void;
}

// The subset of a real KeyboardEvent onPlayerKey reads.
interface AmpKeyEvent {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

// The subset of a real HTMLAudioElement the audio-file playback path reads.
interface AmpAudioEl {
  src: string;
  currentTime: number;
  duration: number;
  preload: string;
  play(): Promise<void>;
  pause(): void;
  addEventListener(type: string, listener: () => void): void;
}

// The slice of the parsed @tonejs/midi payload (js/midi-playback.ts) this
// file reads directly. The full shape lives in js/types/globals.d.ts's
// `TonejsMidi` global — not referenced here since that ambient .d.ts isn't
// pulled into this file's isolated no-DOM compilation unit.
interface AmpMidiInfo {
  duration: number;
}

// window-manager/index.js's workingArea() rect, as onLayout hands it.
interface AmpWorkArea {
  top: number;
  left: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

// The active MIDI backend — one of FluidSynthBackend / SoundfontBackend /
// HybridBackend (js/apps/amp/backend.ts's createBackend()). Their concrete
// signatures reference AudioContext/AudioNode and per-backend parsed-MIDI
// shapes, none of which are declared under this file's no-DOM lib — so
// audioCtx/destination/midi payloads stay opaque here, matching how
// getAudioCtx()/getMasterGain() (untyped sdk/platform/audio.ts) already
// resolve under this compilation. midiArrayBuffer stays a real ArrayBuffer (available in
// the "es2022" lib, no DOM needed).
interface AmpBackend {
  playing: boolean;
  init(audioCtx: unknown, destination: unknown): Promise<void>;
  dispose?(): void;
  loadMidi(midi: unknown, midiArrayBuffer: ArrayBuffer, file?: string): Promise<void>;
  isReady(midi?: unknown): boolean;
  play(fromSec: number): Promise<void>;
  pause(): void;
  stop(): void;
  seek(toSec: number): void;
  getPositionSec(): number;
  getLatencySec?(): number;
  setChannelMuted?(channel: number, muted: boolean): void;
  getCatChannels?(): number[];
}

async function loadBackend(name: string): Promise<AmpBackend> {
  return (await createBackend(name)) as unknown as AmpBackend;
}

function asAmpWin(el: unknown): AmpWin {
  return el as AmpWin;
}

// The entry shape openFile/openFilePicker/openAudioEntry read (a VFS record
// or Filer's synthetic Open-With payload) — deliberately loose/optional since
// callers (Filer, the file picker, external "Open With ▸") don't all agree on
// which fields are present.
interface AmpOpenEntry {
  kind?: string;
  file?: string;
  title?: string;
  artist?: string;
  name?: string;
  origName?: string;
  path?: string;
}

export function create() {
  adoptClusterChrome();

  const store = createAmpStore();

  // Window handles (opaque).
  let leadWin: AmpWin | null = null;
  let vizWin: AmpWin | null = null;
  let playlistWin: AmpWin | null = null;
  let seqWin: AmpWin | null = null;
  const panelWinFor = (id: PanelId): AmpWin | null =>
    id === "viz" ? vizWin : id === "playlist" ? playlistWin : seqWin;

  // Non-reactive playback plumbing.
  let backend: AmpBackend | null = null;
  let backendInitPromise: Promise<void> | null = null;
  let midi: AmpMidiInfo | null = null;
  let midiBuffer: ArrayBuffer | null = null;
  let skipToSec = 0;
  let audioEl: AmpAudioEl | null = null;
  let loadPromise: Promise<void> | null = null;
  let progressLoop: { stop(): void } | null = null;

  const isAudioMode = (): boolean => !!audioEl;

  const driver = createAmpDriver(store, {
    onSeek: (sec) => seekTo(sec),
    onPlayTrack: (track) => void openAndPlay(track),
    onReorder: () => {
      const cur = store.currentItem.get();
      if (cur) driver.highlightPlaylist(cur.file);
    },
    onBackendMenu: (x, y) => openBackendMenu(x, y),
    onMuteToggle: (_trackIdx, channel, muted) => {
      if (backend?.setChannelMuted && channel >= 0) {
        try {
          backend.setChannelMuted(channel, muted);
        } catch {
          /* best-effort */
        }
      }
    },
  });

  // ── library ────────────────────────────────────────────────────────────────
  async function loadLibraryFromVFS(): Promise<void> {
    try {
      const entries = await vfsList("/Home/Music");
      store.setLibrary(libraryFromEntries(entries));
    } catch (e) {
      console.error("[amp] failed to load /Home/Music:", e);
      store.setLibrary([]);
    }
  }

  // ── backend ──────────────────────────────────────────────────────────────
  function ensureBackendInit(): Promise<void> {
    if (backendInitPromise) return backendInitPromise;
    ensureAudio();
    backendInitPromise = (async () => {
      if (!backend) backend = await loadBackend(store.backendName.get());
      await backend.init(getAudioCtx(), getMasterGain());
    })();
    return backendInitPromise;
  }

  function openBackendMenu(x: number, y: number): void {
    if (isAudioMode()) return;
    const cur = store.backendKey();
    openMenu({
      x,
      y,
      items: BACKEND_OPTIONS.map((opt) => ({
        label: opt.label,
        indicator: "radio",
        current: opt.key === cur,
        action: () => void swapBackend(opt.backend, opt.sf),
      })),
    });
  }

  function syncSequencerCatChannels(): void {
    const chans = backend?.getCatChannels ? backend.getCatChannels() : [];
    driver.seqSetCatChannels(chans);
  }

  async function toggleCatVocals(): Promise<void> {
    const turningOn = !store.isCatMode.get();
    try {
      if (turningOn) await swapBackend("hybrid", null);
      else await swapBackend("fluidsynth", "soundfonts/GeneralUser-GS.sf3");
    } catch (e) {
      console.error("[amp] cat toggle failed:", e);
    }
  }

  // Hot-swap the MIDI backend without a reload: tear down, pick up, re-load the
  // active MIDI, resume if we were playing. Persists the choice.
  async function swapBackend(name: string, soundfontUrl: string | null): Promise<void> {
    ensureAudio();
    const wasPlaying = store.playing.get();
    const pos = backend?.getPositionSec ? backend.getPositionSec() : 0;
    stopProgressLoop();
    if (backend) {
      try {
        backend.stop();
      } catch {
        /* best-effort */
      }
      try {
        backend.dispose?.();
      } catch {
        /* best-effort */
      }
    }
    store.setBackend(name, soundfontUrl);
    const next = await loadBackend(name);
    await next.init(getAudioCtx(), getMasterGain());
    backend = next;
    backendInitPromise = Promise.resolve();

    if (midi && midiBuffer) {
      loadPromise = backend.loadMidi(midi, midiBuffer, store.currentItem.get()?.file);
      await loadPromise;
    }
    syncSequencerCatChannels();
    if (wasPlaying) {
      await backend.play(pos);
      store.playing.set(true);
      setDisplayState("playing");
      driver.startViz();
      startProgressLoop();
      publishActivity();
    } else if (pos > 0) {
      // Seed the new backend with the old position so the next Play resumes
      // there instead of from the start.
      try {
        backend.seek(pos);
      } catch {
        /* best-effort */
      }
    }
  }

  // ── display helpers ─────────────────────────────────────────────────────
  function setDisplayState(state: "playing" | "paused" | "stopped"): void {
    store.displayState.set(state);
  }

  function updateTimeReadout(curSec: number): void {
    const dur = audioEl ? audioEl.duration || 0 : midi ? midi.duration : 0;
    if (store.showRemaining.get() && dur > 0) {
      store.timeCur.set("-" + formatTime(Math.max(0, dur - curSec)));
    } else {
      store.timeCur.set(formatTime(curSec));
    }
    store.timeTot.set(dur > 0 ? "/ " + formatTime(dur) : "─");
  }

  function toggleTimeMode(): void {
    store.setShowRemaining(!store.showRemaining.get());
    const cur = audioEl ? audioEl.currentTime : backend && midi ? backend.getPositionSec() : 0;
    updateTimeReadout(cur);
  }

  function publishActivity(): void {
    const item = store.currentItem.get();
    if (store.playing.get() && item) setMusic({ title: item.title });
    else clearMusic();
  }

  // ── transport ────────────────────────────────────────────────────────────
  async function openPlayer(item: Track): Promise<void> {
    if (store.currentItem.get()?.file === item.file) return;
    playerStop();
    if (audioEl) {
      try {
        audioEl.src = "";
      } catch {
        /* best-effort */
      }
      audioEl = null;
      store.audioMode.set(false);
    }
    store.currentItem.set(item);
    refreshTrayLabel();
    driver.highlightPlaylist(item.file);
    driver.setPlaylistLoading(item.file, true);
    driver.setNowPlaying(item.title);
    store.timeCur.set("0:00");
    store.timeTot.set("…");

    try {
      const loaded = await loadMidiFile(item.file);
      const loadedMidi = loaded.midi;
      midi = loadedMidi;
      midiBuffer = loaded.buffer;
      skipToSec = loaded.skipToSec;
      store.timeTot.set(formatTime(loadedMidi.duration));
      driver.seekSetMax(secondsToMs(loadedMidi.duration));
      driver.seekSetValue(0);
      driver.setPlaylistLoading(item.file, false);
      driver.seqInit(loadedMidi);
      loadPromise = ensureBackendInit().then(() =>
        backend!.loadMidi(loadedMidi, midiBuffer!, item.file),
      );
      loadPromise
        .then(syncSequencerCatChannels)
        .catch((e: unknown) => console.warn("backend loadMidi failed:", e));
    } catch (e) {
      driver.setPlaylistLoading(item.file, false);
      driver.setNowPlaying("Failed to load: " + item.file);
      console.error(e);
    }
  }

  async function openAndPlay(item: Track): Promise<void> {
    const isSame = store.currentItem.get()?.file === item.file;
    await openPlayer(item);
    if (isSame && store.playing.get()) return;
    await playerPlay();
  }

  async function playerPlay(): Promise<void> {
    if (audioEl) {
      if (store.playing.get()) return;
      try {
        await audioEl.play();
      } catch (e) {
        console.warn("[amp] audio play failed:", e);
        return;
      }
      store.playing.set(true);
      setDisplayState("playing");
      refreshTrayPlayingState();
      publishActivity();
      return;
    }
    if (!midi || store.playing.get()) return;
    ensureAudio();
    const audioCtx = getAudioCtx()!;
    if (audioCtx.state === "suspended") await audioCtx.resume();

    if (!backendInitPromise || !backend || !backend.isReady(midi)) driver.setNowPlaying("Loading…");
    try {
      await ensureBackendInit();
      if (loadPromise) await loadPromise;
      else await backend?.loadMidi(midi, midiBuffer!, store.currentItem.get()?.file);
    } catch (e) {
      driver.setNowPlaying("Backend init failed");
      console.error(e);
      return;
    }
    if (!backend) return;
    const item = store.currentItem.get();
    if (item) driver.setNowPlaying(item.title);

    let startPos = backend.getPositionSec();
    if (startPos < 0.01 && skipToSec > 0) startPos = skipToSec;
    await backend.play(startPos);
    store.playing.set(true);
    setDisplayState("playing");
    driver.startViz();
    startProgressLoop();
    refreshTrayPlayingState();
    publishActivity();
  }

  function playerPause(): void {
    if (!store.playing.get()) return;
    if (audioEl) audioEl.pause();
    else if (backend) backend.pause();
    store.playing.set(false);
    setDisplayState("paused");
    if (!audioEl) {
      stopProgressLoop();
      driver.pauseViz();
    }
    refreshTrayPlayingState();
    publishActivity();
  }

  function playerStop(): void {
    if (audioEl) {
      audioEl.pause();
      audioEl.currentTime = 0;
    } else if (backend) backend.stop();
    store.playing.set(false);
    driver.seekSetValue(0);
    store.timeCur.set("0:00");
    setDisplayState("stopped");
    if (!audioEl) {
      stopProgressLoop();
      driver.stopViz();
    }
    refreshTrayPlayingState();
    publishActivity();
  }

  function pickAdjacent(direction: number, wrap: boolean): number {
    return pickAdjacentIndex({
      total: store.library.length,
      current: store.currentIndex(),
      shuffle: store.shuffle.get(),
      direction,
      wrap,
    });
  }
  function playerNext(): void {
    if (isAudioMode()) return;
    const i = pickAdjacent(1, true);
    if (i >= 0) void openAndPlay(store.library[i]);
  }
  function playerPrev(): void {
    if (isAudioMode()) return;
    const i = pickAdjacent(-1, true);
    if (i >= 0) void openAndPlay(store.library[i]);
  }

  function handleTrackEnd(): void {
    if (store.repeatMode.get() === "one") {
      playerStop();
      void playerPlay();
      return;
    }
    const next = pickAdjacent(1, store.repeatMode.get() === "all");
    if (next >= 0) void openAndPlay(store.library[next]);
    else playerStop();
  }

  function seekTo(sec: number): void {
    if (audioEl) {
      const dur = audioEl.duration || 0;
      const clamped = Math.max(0, Math.min(dur, sec));
      audioEl.currentTime = clamped;
      driver.seekSetValue(secondsToMs(clamped));
      updateTimeReadout(clamped);
      return;
    }
    if (!midi || !backend) return;
    const clamped = Math.max(0, Math.min(midi.duration, sec));
    backend.seek(clamped);
    driver.seekSetValue(secondsToMs(clamped));
    updateTimeReadout(clamped);
  }

  // ── progress loop ─────────────────────────────────────────────────────────
  function startProgressLoop(): void {
    if (progressLoop) return;
    const activeBackend = backend;
    if (!activeBackend || !midi) return;
    progressLoop = startPlaybackLoop({
      backend: activeBackend,
      midi,
      onTick: (cur: number) => {
        if (!driver.seekIsScrubbing()) {
          driver.seekSetValue(secondsToMs(cur));
          updateTimeReadout(cur);
        }
        const lat = activeBackend.getLatencySec ? activeBackend.getLatencySec() : 0;
        driver.seqTick(Math.max(0, cur - lat));
        refreshTrayPlayingState();
        updateTrayEqBars();
      },
      onEnd: () => {
        progressLoop = null;
        handleTrackEnd();
      },
    });
  }
  function stopProgressLoop(): void {
    progressLoop?.stop();
    progressLoop = null;
  }

  // ── volume ──────────────────────────────────────────────────────────────
  function syncVolumeUI(): void {
    store.volume.set(getMasterVolume());
    store.muted.set(isMuted());
  }
  function adjustVolume(delta: number): void {
    setMasterVolume(getMasterVolume() + delta);
    if (isMuted() && getMasterVolume() > 0) setMuted(false);
    syncVolumeUI();
  }
  function setVolume(v: number): void {
    setMasterVolume(v);
    if (isMuted() && getMasterVolume() > 0) setMuted(false);
    syncVolumeUI();
  }
  function toggleMute(): void {
    setMuted(!isMuted());
    syncVolumeUI();
  }

  // ── tray ────────────────────────────────────────────────────────────────
  function ensureTrayIcon(): void {
    addTray({
      id: "amp",
      label: "Amp",
      icon: "px-audio-waveform",
      onClick: () => toggleAppVisibility("amp"),
      onContextMenu: (e: { clientX: number; clientY: number }) =>
        openContextMenu(e.clientX, e.clientY, buildTrayMenu()),
    });
  }
  function buildTrayMenu(): MenuItem[] {
    const item = store.currentItem.get();
    const items: MenuItem[] = [{ header: item ? item.title : "NO TRACK LOADED" }];
    if (store.playing.get()) {
      items.push({ label: "Pause", icon: "px-pause-solid", action: () => playerPause() });
    } else {
      items.push({
        label: "Play",
        icon: "px-play-solid",
        action: () => void playerPlay(),
        disabled: !midi,
      });
    }
    items.push({ label: "Stop", icon: "px-stop", action: () => playerStop(), disabled: !midi });
    items.push({ separator: true });
    items.push({ label: "Previous", icon: "px-prev", action: () => playerPrev() });
    items.push({ label: "Next", icon: "px-next", action: () => playerNext() });
    items.push({ separator: true });
    items.push({ label: "Show Amp", action: () => void openApp("amp"), disabled: isVisible() });
    items.push({ label: "Quit", action: () => quitApp("amp") });
    return items;
  }
  function refreshTrayLabel(): void {
    const item = store.currentItem.get();
    updateTray("amp", { label: item ? item.title : "Amp" });
    if (leadWin) {
      if (item) leadWin.setAttribute("task-label", item.title);
      else leadWin.removeAttribute("task-label");
    }
  }
  let lastTrayPlaying: boolean | null = null;
  function refreshTrayPlayingState(): void {
    const isHidden = !leadWin || !!leadWin.dataset.closed;
    const shouldShow = !!(store.playing.get() && isHidden);
    if (shouldShow === lastTrayPlaying) return;
    lastTrayPlaying = shouldShow;
    updateTray("amp", { playing: shouldShow });
  }
  const trayEqDecay = [0, 0, 0];
  let trayEqBuf: Uint8Array<ArrayBuffer> | null = null;
  function updateTrayEqBars(): void {
    if (!lastTrayPlaying) return;
    const analyser = getAnalyserFFT();
    if (!analyser) return;
    if (!trayEqBuf || trayEqBuf.length !== analyser.frequencyBinCount) {
      trayEqBuf = new Uint8Array(analyser.frequencyBinCount);
    }
    analyser.getByteFrequencyData(trayEqBuf);
    const peak = (lo: number, hi: number): number => {
      let m = 0;
      for (let i = lo; i <= hi && i < trayEqBuf!.length; i++)
        if (trayEqBuf![i] > m) m = trayEqBuf![i];
      return m / 255;
    };
    const bands = [peak(1, 4), peak(5, 15), peak(16, 40)];
    const vars: Record<string, string> = {};
    for (let i = 0; i < 3; i++) {
      trayEqDecay[i] = Math.max(bands[i], trayEqDecay[i] * 0.86);
      vars["--eq-" + (i + 1)] = trayEqDecay[i].toFixed(3);
    }
    setTrayStyleVars("amp", vars);
  }

  // ── panel toggles ─────────────────────────────────────────────────────────
  function togglePanel(id: PanelId): void {
    const win = panelWinFor(id);
    if (!win) return;
    const isHidden = win.classList.contains("minimized") || win.dataset.closed;
    if (isHidden) showSingleWindow(win);
    else hideSingleWindow(win);
    syncPanelStates();
  }
  function syncPanelStates(): void {
    for (const id of ["viz", "playlist", "sequencer"] as PanelId[]) {
      const win = panelWinFor(id);
      const open = !!win && !win.classList.contains("minimized") && !win.dataset.closed;
      store.panelOpen[id].set(open);
    }
  }

  // ── keyboard ────────────────────────────────────────────────────────────
  function onPlayerKey(e: AmpKeyEvent): boolean {
    if (e.metaKey || e.ctrlKey || e.altKey) return false;
    // The driver hands us real KeyboardEvents; AmpKeyEvent is just the
    // structural subset this handler reads, so widen back for isTextInput.
    if (isTextInput(e as unknown as Event)) return false;
    switch (e.key) {
      case " ":
        if (store.playing.get()) playerPause();
        else void playerPlay();
        return true;
      case "ArrowLeft":
        if (e.shiftKey) playerPrev();
        else if (audioEl) seekTo(audioEl.currentTime - 5);
        else if (backend && midi) seekTo(backend.getPositionSec() - 5);
        return true;
      case "ArrowRight":
        if (e.shiftKey) playerNext();
        else if (audioEl) seekTo(audioEl.currentTime + 5);
        else if (backend && midi) seekTo(backend.getPositionSec() + 5);
        return true;
      case "ArrowUp":
        adjustVolume(0.05);
        return true;
      case "ArrowDown":
        adjustVolume(-0.05);
        return true;
      case "m":
      case "M":
        toggleMute();
        return true;
    }
    return false;
  }

  // ── mount cluster ─────────────────────────────────────────────────────────
  const controlsCb = {
    onPlay: () => void playerPlay(),
    onPause: () => playerPause(),
    onStop: () => playerStop(),
    onPrev: () => playerPrev(),
    onNext: () => playerNext(),
    onEject: () => void openFilePicker(),
    onToggleShuffle: () => store.setShuffle(!store.shuffle.get()),
    onCycleRepeat: () => store.cycleRepeat(),
    onToggleCat: () => void toggleCatVocals(),
    onToggleMute: () => toggleMute(),
    onVolume: (v: number) => setVolume(v),
    onToggleTime: () => toggleTimeMode(),
    onTogglePanel: (id: PanelId) => togglePanel(id),
  };

  async function mountPlayerWindows(): Promise<void> {
    const [lead, viz, playlist, seq] = await Promise.all([
      mountToolkitWindow(
        {
          app: "amp",
          title: "Amp",
          label: "Amp",
          minId: "dock-amp",
          minimized: true,
          startClosed: true,
          noResize: true,
          noMaximize: true,
          group: "amp",
          compact: true,
          groupLead: true,
          width: PLAYER_W,
          height: CTRL_H,
          onClose: () => quitApp("amp"),
        },
        (chrome) => buildControlsView(chrome, { store, driver, cb: controlsCb }),
      ),
      mountToolkitWindow(
        {
          app: "amp",
          title: "Viz",
          label: "Viz",
          minId: "dock-viz",
          minimized: true,
          startClosed: true,
          resizeY: true,
          noMaximize: true,
          group: "amp",
          compact: true,
          width: PLAYER_W,
          height: VIZ_H,
          dockTo: "Amp",
          dockSide: "bottom",
        },
        (chrome) => buildVizView(chrome, driver),
      ),
      mountToolkitWindow(
        {
          app: "amp",
          title: "Playlist",
          label: "Playlist",
          minId: "dock-playlist",
          minimized: true,
          startClosed: true,
          noResize: true,
          noMaximize: true,
          group: "amp",
          compact: true,
          width: PLAYLIST_W,
          height: PLAYLIST_H,
          dockTo: "Amp",
          dockSide: "right",
        },
        (chrome) => buildPlaylistView(chrome, driver),
      ),
      mountToolkitWindow(
        {
          app: "amp",
          title: "Sequencer",
          label: "Sequencer",
          minId: "dock-sequencer",
          minimized: true,
          startClosed: true,
          noMaximize: true,
          group: "amp",
          compact: true,
          width: PLAYER_W,
          height: SEQUENCER_H,
          dockTo: "Viz",
          dockSide: "bottom",
          userClosed: true,
        },
        (chrome) => buildSequencerView(chrome, driver),
      ),
    ]);
    leadWin = asAmpWin(lead.win);
    vizWin = asAmpWin(viz.win);
    playlistWin = asAmpWin(playlist.win);
    seqWin = asAmpWin(seq.win);

    // Cluster-topology attributes the classic set in each window's setup.
    playlistWin.setAttribute("dock-fit-height", "column");
    seqWin.setAttribute("dock-fit-width", "false");
    // Re-layout the sequencer grid when its window's geometry settles
    // (drag/resize end) — the platform handle's onGeomSettled replaced the
    // yore-window-geom-changed CustomEvent (#874 W2).
    windowHandle(seqWin).onGeomSettled(() => driver.seqRelayout());
    leadWin?.setKeyHandler?.((e) => onPlayerKey(e));

    const { restoreClusterDocks, restoreClusterOpenState } =
      await import("../../window-manager/cluster.ts");
    restoreClusterDocks("amp");
    restoreClusterOpenState("amp");

    installLayout();
    syncPanelStates();
  }

  // Cluster layout: desktop docking + a mobile vertical stack (classic parity).
  function installLayout(): void {
    function layoutMobile(wa: AmpWorkArea): void {
      for (const w of [leadWin, vizWin, playlistWin, seqWin]) {
        if (w?.classList.contains("maximized")) unmaximizeWindow(w);
      }
      const ctrlH = 132;
      const isOpen = (id: PanelId): boolean => {
        const el = panelWinFor(id);
        return !!el && el.dataset.closed !== "1" && !el.classList.contains("minimized");
      };
      const subs = (["viz", "playlist", "sequencer"] as PanelId[]).filter(isOpen);
      const free = Math.max(0, wa.height - ctrlH);
      const each = subs.length ? Math.floor(free / subs.length) : 0;
      const x = wa.left;
      const w = wa.width;
      let y = wa.top;
      setWindowGeom("Amp", { left: x, top: y, width: w, height: ctrlH }, "amp");
      y += ctrlH;
      for (let i = 0; i < subs.length; i++) {
        const h = i === subs.length - 1 ? wa.height - (y - wa.top) : each;
        setWindowGeom(PANEL_TITLE[subs[i]], { left: x, top: y, width: w, height: h }, "amp");
        y += h;
      }
    }

    let mobileLastWA: AmpWorkArea | null = null;
    if (isMobile()) {
      busOn(TOPIC_WINDOWS_CHANGED, () => {
        if (mobileLastWA) layoutMobile(mobileLastWA);
      });
    }

    onLayout(({ wa, snap }: { wa: AmpWorkArea; snap: (v: number) => number }) => {
      if (isMobile()) {
        mobileLastWA = wa;
        layoutMobile(wa);
        return;
      }
      const P = 30;
      const gap = 20;
      const sideWidth = 340;
      const midLeft = snap(wa.left + P + sideWidth + gap);
      const playerY = wa.top + P + 100;
      setWindowGeom("Amp", { left: midLeft, top: playerY, width: PLAYER_W, height: CTRL_H }, "amp");
      seedWindowSize("Viz", { width: PLAYER_W, height: VIZ_H }, "amp");
      seedWindowSize("Playlist", { width: PLAYLIST_W, height: PLAYLIST_H }, "amp");
      seedWindowSize("Sequencer", { width: PLAYER_W, height: SEQUENCER_H }, "amp");
      reflowCluster("amp");
    });
  }

  // ── lifecycle ────────────────────────────────────────────────────────────
  let mounted = false;
  async function ensureMounted(): Promise<void> {
    if (mounted) return;
    mounted = true;
    await loadLibraryFromVFS();
    await mountPlayerWindows();
    syncVolumeUI();
    setDisplayState("stopped");
    if (!store.currentItem.get()) driver.setNowPlaying("— No file —");
    // Subordinate panels can be closed via their own × — resync toggles.
    busOn(TOPIC_BEFORE_CLOSE, (closedWinRaw: unknown) => {
      const closedWin = closedWinRaw as AmpWin | null;
      if (closedWin && closedWin.getAttribute("group") === "amp") {
        queueMicrotask(syncPanelStates);
      }
    });
  }

  async function mount(): Promise<void> {
    await ensureMounted();
    ensureTrayIcon();
  }

  async function show(): Promise<void> {
    await ensureMounted();
    ensureTrayIcon();
    showWindowGroup(leadWin);
    syncPanelStates();
    refreshTrayPlayingState();
  }

  function hide(): void {
    if (leadWin) hideWindowGroup(leadWin);
    refreshTrayPlayingState();
  }

  function isVisible(): boolean {
    return !!(leadWin && !leadWin.classList.contains("minimized"));
  }

  function onQuit(): void {
    try {
      if (store.playing.get()) playerPause();
    } catch {
      /* ignore */
    }
    driver.teardown();
    for (const w of [leadWin, vizWin, playlistWin, seqWin]) {
      try {
        w?.remove();
      } catch {
        /* ignore */
      }
    }
    removeTray("amp");
    leadWin = vizWin = playlistWin = seqWin = null;
    mounted = false;
  }

  // ── file opening ──────────────────────────────────────────────────────────
  async function openFile(entry: AmpOpenEntry | null | undefined): Promise<void> {
    if (!entry) return;
    if (entry.kind === "audio") return openAudioEntry(entry);
    if (!entry.file) return;
    const title = entry.artist
      ? entry.artist + " · " + (entry.title ?? entry.file)
      : (entry.title ?? entry.file);
    const item: Track = { file: entry.file, title };
    await show();
    return openAndPlay(item);
  }

  async function openFilePicker(): Promise<void> {
    const path = await pickPath({
      title: "Open Music",
      mode: "file",
      startPath: "/Home/Music",
      okLabel: "Open",
    });
    if (!path) return;
    let entry: AmpOpenEntry | undefined;
    try {
      entry = ((await vfsStat(path)) as AmpOpenEntry | null) ?? undefined;
    } catch (e) {
      console.error("[amp] stat failed for", path, e);
      return;
    }
    if (!entry) return;
    return openFile({ ...entry, path });
  }

  async function openAudioEntry(entry: AmpOpenEntry): Promise<void> {
    const path = entry.path;
    if (!path) return;
    await show();
    playerStop();
    if (backend) {
      try {
        backend.stop();
      } catch {
        /* best-effort */
      }
    }
    midi = null;
    midiBuffer = null;
    skipToSec = 0;
    driver.seqReset();
    if (!audioEl) {
      audioEl = createAudioElement();
      store.audioMode.set(true);
    }
    const { readURL } = await import("../../vfs/index.ts");
    let url: string;
    try {
      url = await readURL(path);
    } catch (e) {
      console.error("[amp] readURL failed:", e);
      return;
    }
    audioEl.src = url;
    store.currentItem.set({ file: path, title: nowPlayingTitle(entry) });
    driver.setNowPlaying(nowPlayingTitle(entry));
    refreshTrayLabel();
    await playerPlay();
  }

  function createAudioElement(): AmpAudioEl {
    const AudioCtor = (globalThis as unknown as { Audio: new () => AmpAudioEl }).Audio;
    const el = new AudioCtor();
    el.preload = "metadata";
    el.addEventListener("loadedmetadata", () => {
      const dur = el.duration || 0;
      driver.seekSetMax(secondsToMs(dur));
      driver.seekSetValue(0);
      updateTimeReadout(0);
    });
    el.addEventListener("timeupdate", () => {
      if (driver.seekIsScrubbing()) return;
      driver.seekSetValue(secondsToMs(el.currentTime));
      updateTimeReadout(el.currentTime);
    });
    el.addEventListener("ended", () => {
      store.playing.set(false);
      setDisplayState("stopped");
      refreshTrayPlayingState();
      publishActivity();
    });
    return el;
  }

  return { show, hide, isVisible, mount, onQuit, openFile };
}
