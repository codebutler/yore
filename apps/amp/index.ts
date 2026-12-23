import { desktopEnvironment, isMobile } from "../../sdk/system/environment.ts";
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
// AudioContext etc. don't exist here); window identity is the interned
// semantic Window from mountToolkitWindow, key events are WindowKeySample, and
// audio/MIDI/backend instances use typed platform/domain capabilities. All
// UI lives in view.ts and all imperative surfaces in amp-window.ts. No
// module-level mutable state — create() builds a fresh instance per launch.

import { mountToolkitWindow, onAppWindowClose } from "../../sdk/system/windows/toolkit-app.ts";
import {
  showWindowGroup,
  hideWindowGroup,
  hideSingleWindow,
  showSingleWindow,
  unmaximizeWindow,
} from "../../sdk/system/windows.ts";
import {
  onLayout,
  setWindowGeom,
  seedWindowSize,
  reflowCluster,
} from "../../sdk/system/windows/state.ts";
import { getMasterVolume, setMasterVolume, isMuted, setMuted } from "../../sdk/system/audio.ts";
import {
  ensureAudio,
  audioState,
  resumeAudio,
  readFrequencyData,
} from "../../sdk/system/audio/device.ts";
import { property } from "../../sdk/system/bus.ts";
import { createAudioMedia, type AudioMedia } from "../../sdk/system/audio/device.ts";
import { list as vfsList, stat as vfsStat, folder } from "../../sdk/system/files.ts";
import type { FileEntry } from "../../sdk/system/files/opener.ts";
import {
  add as addTray,
  remove as removeTray,
  update as updateTray,
  onClick as onTrayClick,
  onContextMenu as onTrayContextMenu,
} from "../../sdk/system/tray.ts";
import { openMenu, openContextMenu } from "../../sdk/gui/menu.ts";
import { Menu, type Window, type WindowKeySample } from "../../sdk/gui/toolkit.ts";
import { getProc, openApp, toggleAppVisibility, quitApp } from "../../sdk/system/apps.ts";
import { offerPlayer } from "../../sdk/system/audio/now-playing.ts";
import { setMusic, clearMusic } from "../../sdk/system/awareness.ts";
import { loadMidiFile, startPlaybackLoop } from "../../sdk/system/midi-playback.ts";
import { createBackend, observeAmpFailure, type AmpBackend, type AmpMidi } from "./backend.ts";
import {
  BACKEND_OPTIONS,
  formatTime,
  libraryFromEntries,
  isAudioEntry,
  isListName,
  isMidiEntry,
  isStreamList,
  nowPlayingTitle,
  pickAdjacentIndex,
  secondsToMs,
} from "./amp-model.ts";
import type { Track } from "./amp-model.ts";
import { createAmpStore } from "./store.ts";
import { createAmpDriver } from "./amp-window.ts";
import { storage } from "../../sdk/system/prefs/app-state.ts";
import { buildControlsView, buildPlaylistView, buildSequencerView, buildVizView } from "./view.ts";
import type { PanelId } from "./store.ts";
import {
  chooseDocument,
  noteDocumentRecent,
  type DocumentCfg,
} from "../../sdk/system/documents.ts";

// Promise rejection handlers forward the logger's opaque completion; keep
// runtime console member lookup, receiver and promise adoption unchanged.
declare const console: Omit<typeof globalThis.console, "warn"> & {
  warn(...args: unknown[]): unknown;
};

// Default cluster geometry (multiples of the 10px cell grid).
const PLAYER_W = 360;
const PLAYLIST_W = 320;
const CTRL_H = 130;
const VIZ_H = 150;
const SEQUENCER_H = 140;
const PLAYLIST_H = CTRL_H + VIZ_H;

// window-manager/index.js's workingArea() rect, as onLayout hands it.
interface AmpWorkArea {
  top: number;
  left: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

// The entry shape openFile/openFilePicker/openAudioEntry read (a VFS record)
// or Filer's synthetic Open-With payload) — deliberately loose/optional since
// callers (Filer, the file picker, external "Open With ▸") don't all agree on
// which fields are present.
interface AmpOpenEntry {
  kind?: string;
  mime?: string;
  file?: string;
  title?: string;
  artist?: string;
  name?: string;
  origName?: string;
  path?: string;
}

function openEntryFromVfs(entry: FileEntry): AmpOpenEntry {
  const text = (key: string): string | undefined => {
    const value = entry[key];
    return typeof value === "string" ? value : undefined;
  };
  return {
    kind: text("kind"),
    mime: text("mime"),
    file: text("file"),
    title: text("title"),
    artist: text("artist"),
    name: text("name"),
    origName: text("origName"),
    path: text("path"),
  };
}

export function create() {
  const store = createAmpStore();
  let lastClockSecond = -1;
  const clockDebug = (...parts: unknown[]): void => {
    if (storage.get("yore.amp.clockDebug") === "1") console.debug("[amp-clock]", ...parts);
  };

  // Window handles (opaque).
  let leadWin: Window | null = null;
  let vizWin: Window | null = null;
  let playlistWin: Window | null = null;
  let seqWin: Window | null = null;
  const panelWinFor = (id: PanelId): Window | null =>
    id === "viz" ? vizWin : id === "playlist" ? playlistWin : seqWin;

  // Non-reactive playback plumbing.
  let backend: AmpBackend | null = null;
  let backendInitPromise: Promise<void> | null = null;
  let midi: AmpMidi | null = null;
  let midiBuffer: ArrayBuffer | null = null;
  let skipToSec = 0;
  let audioEl: AudioMedia | null = null;
  let closed = false;
  const isClosed = () => closed;
  let sourceRevision = 0;
  let transportRevision = 0;
  let backendRevision = 0;
  const retiringMedia = new Set<Promise<void>>();
  const mediaCleanupErrors: unknown[] = [];
  function retireMedia(media: AudioMedia | null): void {
    if (!media) return;
    const pending = media.dispose().catch((error: unknown) => {
      mediaCleanupErrors.push(error);
    });
    retiringMedia.add(pending);
    void pending.then(() => retiringMedia.delete(pending));
  }
  let loadPromise: Promise<void> | null = null;
  const pendingBackendWork = () => [backendInitPromise, loadPromise];
  let progressLoop: { stop(): void } | null = null;

  const isAudioMode = (): boolean => !!audioEl;

  const driver = createAmpDriver(store, {
    onSeek: (sec) => {
      seekTo(sec);
    },
    onPlayTrack: (track) => openAndPlay(track),
    onReorder: () => {
      const cur = store.currentItem.get();
      if (cur) driver.highlightPlaylist(cur.file);
    },
    onVizFrame: () => {
      refreshTrayPlayingState();
      updateTrayEqBars();
    },
    onBackendMenu: (x, y) => {
      openBackendMenu(x, y);
    },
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
      const entries = await vfsList(folder("music"));
      store.setLibrary(libraryFromEntries(entries));
    } catch (e) {
      console.error("[amp] failed to load the Music folder:", e);
      store.setLibrary([]);
    }
  }

  // ── backend ──────────────────────────────────────────────────────────────
  function observeBackend(owner: AmpBackend): void {
    owner.onError = (error) => {
      if (isClosed() || backend !== owner) return;
      store.playing.set(false);
      stopProgressLoop();
      driver.stopViz();
      setDisplayState("stopped");
      driver.setNowPlaying(
        "Playback failed: " + (error instanceof Error ? error.message : String(error)),
      );
      publishActivity();
    };
  }
  function ensureBackendInit(): Promise<void> {
    if (backendInitPromise) return backendInitPromise;
    ensureAudio();
    backendInitPromise = (async () => {
      if (!backend) {
        const next = await createBackend(store.backendName.get());
        if (closed) {
          await next.dispose?.();
          return;
        }
        backend = next;
      }
      observeBackend(backend);
      await backend.init();
    })();
    return backendInitPromise;
  }

  function openBackendMenu(x: number, y: number): void {
    if (isAudioMode()) return;
    const cur = store.backendKey();
    openMenu(
      {
        menu: new Menu().replaceItems(
          BACKEND_OPTIONS.map((opt) =>
            new Menu(opt.label)
              .indicator("radio")
              .checked(opt.key === cur)
              .onClick(() => void swapBackend(opt.backend, opt.sf)),
          ),
        ),
        x,
        y,
      },
      desktopEnvironment(),
    );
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
  function swapBackend(name: string, soundfontUrl: string | null): Promise<void> {
    const previous = backendInitPromise;
    const generation = ++backendRevision;
    const transport = ++transportRevision;
    const operation = (async () => {
      await previous?.catch(() => {});
      if (isClosed() || generation !== backendRevision) return;
      ensureAudio();
      const wasPlaying = store.playing.get();
      let pos = 0;
      try {
        pos = backend?.getPositionSec() ?? 0;
      } catch {
        /* Failed playback can be replaced. */
      }
      stopProgressLoop();
      const old = backend;
      backend = null;
      const errors: unknown[] = [];
      try {
        old?.stop();
      } catch (error) {
        errors.push(error);
      }
      try {
        await old?.dispose?.();
      } catch (error) {
        errors.push(error);
      }
      if (errors.length) throw new AggregateError(errors, "MIDI backend retirement failed");
      if (isClosed() || generation !== backendRevision) return;
      store.setBackend(name, soundfontUrl);
      const next = await createBackend(name);
      if (isClosed() || generation !== backendRevision) {
        await next.dispose?.();
        return;
      }
      backend = next;
      observeBackend(next);
      await next.init();
      if (isClosed() || generation !== backendRevision) return;
      if (midi && midiBuffer) {
        loadPromise = next.loadMidi(midi, midiBuffer, store.currentItem.get()?.file);
        await loadPromise;
      }
      if (isClosed() || generation !== backendRevision) return;
      syncSequencerCatChannels();
      if (wasPlaying && transport === transportRevision) {
        await next.play(pos);
        if (isClosed() || generation !== backendRevision || transport !== transportRevision) return;
        store.playing.set(true);
        setDisplayState("playing");
        driver.startViz();
        startProgressLoop();
        publishActivity();
      } else if (pos > 0 && transport === transportRevision) next.seek(pos);
    })();
    backendInitPromise = operation;
    void operation.catch((error: unknown) => {
      if (isClosed() || generation !== backendRevision) return;
      store.playing.set(false);
      driver.setNowPlaying(
        "Backend failed: " + (error instanceof Error ? error.message : String(error)),
      );
    });
    return operation;
  }

  // ── display helpers ─────────────────────────────────────────────────────
  function setDisplayState(state: "playing" | "paused" | "stopped"): void {
    store.displayState.set(state);
  }

  function updateTimeReadout(curSec: number): void {
    const dur = audioEl ? audioEl.duration || 0 : midi ? midi.duration : 0;
    if (Math.floor(curSec) !== lastClockSecond) {
      lastClockSecond = Math.floor(curSec);
      clockDebug("readout", audioEl ? "media" : "midi", { curSec, dur });
    }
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
    if (item)
      player.update({
        title: item.title,
        state: store.playing.get() ? "playing" : store.displayState.get(),
        duration: audioEl ? audioEl.duration || 0 : (midi?.duration ?? 0),
      });
  }

  const player = offerPlayer({
    play: () => void playerPlay(),
    pause: playerPause,
    stop: playerStop,
    next: playerNext,
    previous: playerPrev,
    seek: seekTo,
    position: () =>
      audioEl ? audioEl.currentTime : backend && midi ? backend.getPositionSec() : 0,
  });

  // ── transport ────────────────────────────────────────────────────────────
  async function openPlayer(item: Track): Promise<void> {
    if (store.currentItem.get()?.file === item.file) return;
    const generation = ++sourceRevision;
    playerStop();
    if (audioEl) {
      retireMedia(audioEl);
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
      const source =
        item.kind === "midi"
          ? await (await import("../../sdk/system/files.ts")).readURL(item.file)
          : item.file;
      const loaded = await loadMidiFile(source);
      if (isClosed() || generation !== sourceRevision) return;
      const loadedMidi = loaded.midi;
      midi = loadedMidi;
      midiBuffer = loaded.buffer;
      skipToSec = loaded.skipToSec;
      store.timeTot.set(formatTime(loadedMidi.duration));
      driver.seekSetMax(secondsToMs(loadedMidi.duration));
      driver.seekSetValue(0);
      driver.setPlaylistLoading(item.file, false);
      driver.seqInit(loadedMidi);
      loadPromise = ensureBackendInit().then(async () => {
        if (isClosed() || generation !== sourceRevision || !backend) return;
        await backend.loadMidi(loadedMidi, loaded.buffer, item.file);
      });
      loadPromise
        .then(syncSequencerCatChannels)
        .catch((e: unknown) => console.warn("backend loadMidi failed:", e));
    } catch (e) {
      if (isClosed() || generation !== sourceRevision) return;
      driver.setPlaylistLoading(item.file, false);
      driver.setNowPlaying("Failed to load: " + item.file);
      console.error(e);
    }
  }

  async function openAndPlay(item: Track): Promise<void> {
    if (isClosed()) return;
    if (item.kind === "audio")
      return openAudioEntry({ kind: "audio", path: item.file, title: item.title });
    const isSame = store.currentItem.get()?.file === item.file;
    await openPlayer(item);
    if (
      isClosed() ||
      store.currentItem.get()?.file !== item.file ||
      (isSame && store.playing.get())
    )
      return;
    await playerPlay();
  }

  async function playerPlay(): Promise<void> {
    if (isClosed()) return;
    const generation = ++transportRevision;
    if (audioEl) {
      if (store.playing.get()) return;
      const current = audioEl;
      try {
        await current.play();
      } catch (e) {
        if (
          !isClosed() &&
          current === audioEl &&
          generation === transportRevision &&
          !(e instanceof Error && e.name === "AbortError")
        )
          audioFailed(e);
        return;
      }
      if (isClosed() || current !== audioEl || generation !== transportRevision) return;
      const item = store.currentItem.get();
      if (item) driver.setNowPlaying(item.title);
      store.playing.set(true);
      setDisplayState("playing");
      driver.startViz();
      refreshTrayPlayingState();
      publishActivity();
      return;
    }
    if (!midi || store.playing.get()) return;
    ensureAudio();
    if (audioState() === "suspended") await resumeAudio();

    if (!backendInitPromise || !backend || !backend.isReady(midi)) driver.setNowPlaying("Loading…");
    try {
      await ensureBackendInit();
      if (loadPromise) await loadPromise;
      else {
        if (!midiBuffer) throw new Error("Loaded MIDI has no source bytes");
        await backend?.loadMidi(midi, midiBuffer, store.currentItem.get()?.file);
      }
    } catch (e) {
      driver.setNowPlaying("Backend init failed");
      console.error(e);
      return;
    }
    if (isClosed() || generation !== transportRevision || !backend) return;
    const item = store.currentItem.get();
    if (item) driver.setNowPlaying(item.title);

    let startPos = backend.getPositionSec();
    if (startPos < 0.01 && skipToSec > 0) startPos = skipToSec;
    const owner = backend;
    try {
      await owner.play(startPos);
    } catch (error) {
      if (!isClosed() && generation === transportRevision) owner.onError?.(error);
      return;
    }
    if (isClosed() || generation !== transportRevision || backend !== owner) return;
    store.playing.set(true);
    setDisplayState("playing");
    driver.startViz();
    startProgressLoop();
    refreshTrayPlayingState();
    publishActivity();
  }

  function playerPause(): void {
    transportRevision++;
    if (audioEl) audioEl.pause();
    else if (backend) backend.pause();
    store.playing.set(false);
    setDisplayState("paused");
    if (!audioEl) stopProgressLoop();
    driver.pauseViz();
    refreshTrayPlayingState();
    publishActivity();
  }

  function playerStop(): void {
    transportRevision++;
    if (audioEl) {
      audioEl.pause();
      audioEl.seek(0);
    } else if (backend) backend.stop();
    store.playing.set(false);
    driver.seekSetValue(0);
    store.timeCur.set("0:00");
    setDisplayState("stopped");
    if (!audioEl) stopProgressLoop();
    driver.stopViz();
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
    const i = pickAdjacent(1, true);
    const track = store.library[i];
    if (i >= 0 && track) void openAndPlay(track);
  }
  function playerPrev(): void {
    const i = pickAdjacent(-1, true);
    const track = store.library[i];
    if (i >= 0 && track) void openAndPlay(track);
  }

  function handleTrackEnd(): void {
    clockDebug("track end", {
      item: store.currentItem.get()?.file,
      position: backend?.getPositionSec(),
    });
    if (store.repeatMode.get() === "one") {
      playerStop();
      void playerPlay();
      return;
    }
    const next = pickAdjacent(1, store.repeatMode.get() === "all");
    const track = store.library[next];
    if (next >= 0 && track) void openAndPlay(track);
    else playerStop();
  }

  function seekTo(sec: number): void {
    if (audioEl) {
      const dur = audioEl.duration || 0;
      const clamped = Math.max(0, Math.min(dur, sec));
      audioEl.seek(clamped);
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
    clockDebug("progress start", { source: "backend audio position", duration: midi.duration });
    progressLoop = startPlaybackLoop({
      backend: activeBackend,
      midi,
      onClock: (cur: number) => {
        if (!driver.seekIsScrubbing()) updateTimeReadout(cur);
      },
      onTick: (cur: number) => {
        if (!driver.seekIsScrubbing()) driver.seekSetValue(secondsToMs(cur));
        const lat = activeBackend.getLatencySec ? activeBackend.getLatencySec() : 0;
        driver.seqTick(Math.max(0, cur - lat));
      },
      onEnd: () => {
        clockDebug("progress end", {
          position: activeBackend.getPositionSec(),
          duration: midi?.duration,
        });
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
    });
    onTrayClick("amp", () => {
      observeAmpFailure(toggleAppVisibility("amp"), "[amp] tray activation failed:");
    });
    onTrayContextMenu("amp", (e) =>
      openContextMenu(e.x, e.y, buildTrayMenu(), desktopEnvironment()),
    );
  }
  function buildTrayMenu(): Menu {
    const item = store.currentItem.get();
    const menu = new Menu().add(new Menu(item ? item.title : "NO TRACK LOADED").header());
    if (store.playing.get()) {
      menu.add(
        new Menu("Pause").icon("pause-solid").onClick(() => {
          playerPause();
        }),
      );
    } else {
      menu.add(
        new Menu("Play")
          .icon("play-solid")
          .enabled(!!midi || !!audioEl)
          .onClick(() => playerPlay()),
      );
    }
    menu.add(
      new Menu("Stop")
        .icon("stop")
        .enabled(!!midi || !!audioEl)
        .onClick(() => {
          playerStop();
        }),
    );
    menu.add(new Menu().separator());
    menu.add(
      new Menu("Previous").icon("prev").onClick(() => {
        playerPrev();
      }),
    );
    menu.add(
      new Menu("Next").icon("next").onClick(() => {
        playerNext();
      }),
    );
    menu.add(new Menu().separator());
    menu.add(new Menu("Show Amp").enabled(!isVisible()).onClick(() => openApp("amp")));
    menu.add(new Menu("Quit").onClick(() => quitApp("amp")));
    return menu;
  }
  function refreshTrayLabel(): void {
    const item = store.currentItem.get();
    updateTray("amp", { label: item ? item.title : "Amp" });
    if (leadWin) leadWin.setTaskLabel(item ? item.title : null);
  }
  let lastTrayPlaying: boolean | null = null;
  function refreshTrayPlayingState(): void {
    const isHidden = !leadWin || leadWin.isClosed();
    const shouldShow = store.playing.get() && isHidden;
    if (shouldShow === lastTrayPlaying) return;
    lastTrayPlaying = shouldShow;
    updateTray("amp", { playing: shouldShow });
  }
  const trayEqDecay = [0, 0, 0];
  let trayEqBuf: Uint8Array<ArrayBuffer> | null = null;
  function updateTrayEqBars(): void {
    if (!lastTrayPlaying) return;
    const frequencies = readFrequencyData();
    if (!frequencies) return;
    if (!trayEqBuf || trayEqBuf.length !== frequencies.length) {
      trayEqBuf = new Uint8Array(frequencies.length);
    }
    trayEqBuf.set(frequencies);
    const bins = trayEqBuf;
    const peak = (lo: number, hi: number): number => {
      let m = 0;
      for (let i = lo; i <= hi && i < bins.length; i++) {
        const value = bins[i];
        if (value !== undefined && value > m) m = value;
      }
      return m / 255;
    };
    const bands = [peak(1, 4), peak(5, 15), peak(16, 40)];
    const equalizer: [number, number, number] = [0, 0, 0];
    const [low, mid, high] = bands;
    const [decayLow, decayMid, decayHigh] = trayEqDecay;
    if (
      low === undefined ||
      mid === undefined ||
      high === undefined ||
      decayLow === undefined ||
      decayMid === undefined ||
      decayHigh === undefined
    )
      throw new Error("Tray equalizer requires three bands");
    equalizer[0] = trayEqDecay[0] = Math.max(low, decayLow * 0.86);
    equalizer[1] = trayEqDecay[1] = Math.max(mid, decayMid * 0.86);
    equalizer[2] = trayEqDecay[2] = Math.max(high, decayHigh * 0.86);
    updateTray("amp", { equalizer });
  }

  // ── panel toggles ─────────────────────────────────────────────────────────
  function togglePanel(id: PanelId): void {
    const win = panelWinFor(id);
    if (!win) return;
    const isHidden = win.isMinimized() || win.isClosed();
    if (isHidden) showSingleWindow(win);
    else hideSingleWindow(win);
    syncPanelStates();
    relayoutMobile?.();
  }
  function syncPanelStates(): void {
    for (const id of ["viz", "playlist", "sequencer"] as PanelId[]) {
      const win = panelWinFor(id);
      const open = !!win && !win.isMinimized() && !win.isClosed();
      store.panelOpen[id].set(open);
    }
    // A closed Viz window ends MilkDrop's engine; opening it starts a fresh one.
    driver.setVizClosed(!vizWin || vizWin.isClosed());
  }

  // ── keyboard ────────────────────────────────────────────────────────────
  function onPlayerKey(e: WindowKeySample): boolean {
    if (e.meta || e.ctrl || e.alt || e.inText) return false;
    switch (e.key) {
      case " ":
        if (store.playing.get()) playerPause();
        else void playerPlay();
        return true;
      case "ArrowLeft":
        if (e.shift) playerPrev();
        else if (audioEl) seekTo(audioEl.currentTime - 5);
        else if (backend && midi) seekTo(backend.getPositionSec() - 5);
        return true;
      case "ArrowRight":
        if (e.shift) playerNext();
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
    onPlay: () => playerPlay(),
    onPause: () => {
      playerPause();
    },
    onStop: () => {
      playerStop();
    },
    onPrev: () => {
      playerPrev();
    },
    onNext: () => {
      playerNext();
    },
    onEject: () => openFilePicker(),
    onToggleShuffle: () => {
      store.setShuffle(!store.shuffle.get());
    },
    onCycleRepeat: () => {
      store.cycleRepeat();
    },
    onToggleCat: () => toggleCatVocals(),
    onToggleMute: () => {
      toggleMute();
    },
    onVolume: (v: number) => {
      setVolume(v);
    },
    onToggleTime: () => {
      toggleTimeMode();
    },
    onTogglePanel: (id: PanelId) => {
      togglePanel(id);
    },
  };

  async function mountPlayerWindows(): Promise<void> {
    const mobile = isMobile();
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
          mobileGroupStack: true,
          compact: true,
          groupLead: true,
          width: PLAYER_W,
          height: CTRL_H,
          onClose: () => quitApp("amp"),
        },
        (window) => buildControlsView(window, { store, driver, cb: controlsCb }),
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
          mobileGroupStack: true,
          compact: true,
          width: PLAYER_W,
          height: VIZ_H,
          independentClose: true,
          mobileClusterSeparator: "strong",
          dockTo: "Amp",
          dockSide: "bottom",
        },
        (window) => buildVizView(window, driver),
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
          mobileGroupStack: true,
          compact: true,
          width: PLAYLIST_W,
          height: PLAYLIST_H,
          independentClose: true,
          mobileClusterSeparator: "subtle",
          ...(mobile
            ? { dockTo: "Viz", dockSide: "bottom" as const }
            : { dockTo: "Amp", dockSide: "right" as const, dockFitHeight: true }),
        },
        (window) => buildPlaylistView(window, driver),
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
          mobileGroupStack: true,
          compact: true,
          width: PLAYER_W,
          height: SEQUENCER_H,
          independentClose: true,
          mobileClusterSeparator: "subtle",
          ...(mobile
            ? { dockTo: "Playlist", dockSide: "bottom" as const }
            : { dockTo: "Viz", dockSide: "bottom" as const, dockFitWidth: false }),
          userClosed: true,
        },
        (window) => buildSequencerView(window, driver),
      ),
    ]);
    leadWin = lead.win;
    vizWin = viz.win;
    playlistWin = playlist.win;
    seqWin = seq.win;

    // Re-layout the sequencer grid when its window's geometry settles
    // (drag/resize end) — the platform handle's onGeometryChange replaced the
    // yore-window-geom-changed CustomEvent (#874 W2).
    seqWin.onGeometryChange(() => {
      driver.seqRelayout();
    });
    // A Viz window nobody can see (minimized, hidden, another desktop) parks
    // MilkDrop: a worker on its own clock does not stop by itself
    // (.claude/rules/workers.md). The handler reports changes only, so seed it.
    driver.setVizSuspended(vizWin.isSuspended());
    vizWin.onSuspendedChange((suspended) => {
      clockDebug("viz suspended", suspended);
      driver.setVizSuspended(suspended);
    });
    leadWin.onSuspendedChange((suspended) => {
      clockDebug("player suspended", suspended);
    });
    leadWin.onKey((e) => {
      if (onPlayerKey(e)) e.consume();
    });
    vizWin.onKey((e) => {
      if (!e.ctrl && !e.meta && !e.alt && !e.inText && driver.milkdropKey(e.key)) e.consume();
    });

    const { restoreClusterDocks, restoreClusterOpenState } =
      await import("../../sdk/system/windows/cluster.ts");
    if (!mobile) restoreClusterDocks("amp");
    restoreClusterOpenState("amp");

    installLayout();
    syncPanelStates();
    relayoutMobile?.();
  }

  // Cluster layout: desktop docking + a mobile vertical stack (classic parity).
  function installLayout(): void {
    function layoutMobile(wa: AmpWorkArea): void {
      for (const w of [leadWin, vizWin, playlistWin, seqWin]) {
        if (w) unmaximizeWindow(w);
      }
      const ctrlH = 160;
      const isOpen = (id: PanelId): boolean => {
        const el = panelWinFor(id);
        return !!el && !el.isClosed() && !el.isMinimized();
      };
      const subs = (["viz", "playlist", "sequencer"] as PanelId[]).filter(isOpen);
      const free = Math.max(0, wa.height - ctrlH);
      const each = subs.length ? Math.floor(free / subs.length) : 0;
      const x = wa.left;
      const w = wa.width;
      let y = wa.top;
      leadWin?.setGeometry({ left: x, top: y, width: w, height: ctrlH });
      y += ctrlH;
      for (let i = 0; i < subs.length; i++) {
        const panelId = subs[i];
        if (!panelId) throw new RangeError(`Panel index ${String(i)} is out of range`);
        const h = i === subs.length - 1 ? wa.top + wa.height - y : each;
        panelWinFor(panelId)?.setGeometry({ left: x, top: y, width: w, height: h });
        y += h;
      }
    }

    let mobileLastWA: AmpWorkArea | null = null;
    if (isMobile()) {
      relayoutMobile = () => {
        if (mobileLastWA) layoutMobile(mobileLastWA);
      };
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
  let relayoutMobile: (() => void) | null = null;
  let removePanelCloseListener: (() => void) | null = null;
  let removeVolumeListener: (() => void) | null = null;
  async function ensureMounted(): Promise<void> {
    if (closed) throw new Error("Amp is closed");
    if (mounted) return;
    mounted = true;
    await loadLibraryFromVFS();
    if (isClosed()) return;
    await mountPlayerWindows();
    // The volume is the computer's: it is set elsewhere too, and may be known
    // only after Amp has opened.
    removeVolumeListener = property("yore.audio", null).on(syncVolumeUI);
    setDisplayState("stopped");
    if (!store.currentItem.get()) driver.setNowPlaying("— No file —");
    // Subordinate panels can be closed via their own × — resync toggles.
    removePanelCloseListener = onAppWindowClose("amp", () => {
      queueMicrotask(() => {
        syncPanelStates();
        relayoutMobile?.();
      });
    });
  }

  async function mount(): Promise<void> {
    await ensureMounted();
    if (isClosed()) return;
    ensureTrayIcon();
  }

  async function show(): Promise<void> {
    await ensureMounted();
    if (isClosed()) return;
    ensureTrayIcon();
    if (!leadWin) return;
    showWindowGroup(leadWin);
    relayoutMobile?.();
    if (isMobile()) {
      void import("../../sdk/system/windows/cluster.ts").then(() => {
        relayoutMobile?.();
      });
    }
    clockDebug("cluster shown");
    syncPanelStates();
    refreshTrayPlayingState();
  }

  function hide(): void {
    if (leadWin) hideWindowGroup(leadWin);
    clockDebug("cluster hidden");
    refreshTrayPlayingState();
  }

  function isVisible(): boolean {
    return !!(leadWin && !leadWin.isMinimized());
  }

  async function onQuit(): Promise<void> {
    closed = true;
    sourceRevision++;
    transportRevision++;
    backendRevision++;
    const cleanup = (action: () => void) => {
      try {
        action();
      } catch (error) {
        mediaCleanupErrors.push(error);
      }
    };
    cleanup(() => removePanelCloseListener?.());
    cleanup(() => removeVolumeListener?.());
    removeVolumeListener = null;
    removePanelCloseListener = null;
    cleanup(playerPause);
    cleanup(() => {
      player.dispose();
    });
    retireMedia(audioEl);
    audioEl = null;
    cleanup(stopProgressLoop);
    cleanup(() => {
      driver.teardown();
    });
    for (const w of [leadWin, vizWin, playlistWin, seqWin]) cleanup(() => w?.dispose());
    cleanup(() => {
      removeTray("amp");
    });
    leadWin = vizWin = playlistWin = seqWin = null;
    mounted = false;
    // Abort worker-owned asset reads before waiting for initialization. Browser
    // backends retain their existing awaited initialization/retirement order.
    cleanup(() => backend?.cancelPending?.());
    await Promise.all(
      pendingBackendWork().map((pending) => pending?.catch(() => {}) ?? Promise.resolve()),
    );
    try {
      await backend?.dispose?.();
    } catch (error) {
      mediaCleanupErrors.push(error);
    }
    backend = null;
    await Promise.all(retiringMedia);
    if (mediaCleanupErrors.length)
      throw new AggregateError(mediaCleanupErrors, "Amp audio cleanup failed");
  }

  // ── file opening ──────────────────────────────────────────────────────────
  async function openFile(entry: AmpOpenEntry | null | undefined): Promise<void> {
    if (!entry) return;
    if (entry.path) noteDocumentRecent(music, entry.path);
    if (entry.path && isMidiEntry(entry)) {
      // Explicit Open re-reads the file so edits since the previous playback
      // are heard even when the same inode is already selected.
      if (store.currentItem.get()?.file === entry.path) store.currentItem.set(null);
      await show();
      return openAndPlay({ kind: "midi", file: entry.path, title: nowPlayingTitle(entry) });
    }
    if (isAudioEntry(entry)) return openAudioEntry(entry);
    if (!entry.file) return;
    const title = entry.artist
      ? entry.artist + " · " + (entry.title ?? entry.file)
      : (entry.title ?? entry.file);
    const item: Track = { file: entry.file, title };
    await show();
    return openAndPlay(item);
  }

  // Eject is the desktop's document dialog: music only, with the files
  // played lately on its Recent tab.
  const music: DocumentCfg = {
    app: "amp",
    appLabel: "Amp",
    fileIcon: "px-audio-waveform",
    canCreate: false,
    fileAccept: "audio/*,.mid,.midi,.rmi",
    get startFolder() {
      return folder("music");
    },
    open: (path) => openPath(path),
  };

  // A screen modal, not a sheet: the player window is smaller than the
  // dialog, and the cluster's other windows would paint over a sheet on it.
  async function openFilePicker(): Promise<void> {
    await chooseDocument(music, { signal: getProc("amp").signal });
  }

  async function openPath(path: string): Promise<void> {
    let entry: AmpOpenEntry | undefined;
    try {
      const record = await vfsStat(path);
      entry = record ? openEntryFromVfs(record) : undefined;
    } catch (e) {
      console.error("[amp] stat failed for", path, e);
      return;
    }
    if (!entry) return;
    return openFile({ ...entry, path });
  }

  async function openAudioEntry(entry: AmpOpenEntry): Promise<void> {
    const path = entry.path;
    if (!path || closed) return;
    const generation = ++sourceRevision;
    await show();
    if (isClosed() || generation !== sourceRevision) return;
    playerStop();
    midi = null;
    midiBuffer = null;
    skipToSec = 0;
    driver.seqReset();
    retireMedia(audioEl);
    const media = createAudioElement();
    audioEl = media;
    store.audioMode.set(true);
    const item: Track = { kind: "audio", file: path, title: nowPlayingTitle(entry) };
    if (!store.library.some((track) => track.file === path)) {
      store.setLibrary([...store.library, item]);
      driver.renderPlaylist();
    }
    store.currentItem.set(item);
    driver.highlightPlaylist(path);
    driver.setNowPlaying(item.title);
    refreshTrayLabel();
    store.timeCur.set("0:00");
    store.timeTot.set("…");
    driver.seekSetMax(0);
    try {
      const { readBlob, readURL } = await import("../../sdk/system/files.ts");
      const head = await (await readBlob(path)).slice(0, 64).text();
      if (isStreamList(head) && !isListName(path))
        throw new Error("this file is a list of addresses, not a sound");
      const url = await readURL(path);
      if (isClosed() || generation !== sourceRevision || audioEl !== media) return;
      media.source(url);
      await playerPlay();
    } catch (error) {
      if (!isClosed() && generation === sourceRevision) audioFailed(error);
    }
  }

  function audioFailed(error: unknown): void {
    transportRevision++;
    try {
      audioEl?.pause();
    } catch (cleanup) {
      error = new AggregateError([error, cleanup], "Audio failure and pause failed");
    }
    store.playing.set(false);
    setDisplayState("stopped");
    driver.stopViz();
    driver.setNowPlaying(
      "Audio failed: " + (error instanceof Error ? error.message : String(error)),
    );
    refreshTrayPlayingState();
    publishActivity();
    console.error("[amp] audio playback failed:", error);
  }

  function createAudioElement(): AudioMedia {
    const media = createAudioMedia();
    media.onLoadedMetadata(() => {
      const dur = media.duration || 0;
      driver.seekSetMax(secondsToMs(dur));
      driver.seekSetValue(0);
      updateTimeReadout(0);
      publishActivity();
    });
    media.onTimeUpdate(() => {
      if (driver.seekIsScrubbing()) return;
      driver.seekSetValue(secondsToMs(media.currentTime));
      updateTimeReadout(media.currentTime);
    });
    media.onEnded(() => {
      if (!isClosed() && audioEl === media) {
        clockDebug("media ended", { position: media.currentTime, duration: media.duration });
        handleTrackEnd();
      }
    });
    media.onError((error) => {
      if (!isClosed() && audioEl === media) audioFailed(error);
    });
    return media;
  }

  return { show, hide, isVisible, mount, onQuit, openFile };
}
