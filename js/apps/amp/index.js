// MIDI player window: file grid + transport UI + visualizer. All
// scheduling, instrument loading, and note dispatch lives inside the
// backend object that gets injected at init time.
//
// We hand the backend both the parsed MIDI (from @tonejs/midi, for tempo/
// duration metadata and progress display) and the raw .mid ArrayBuffer
// (which FluidSynth's internal SMF player consumes directly).

import { importCss } from "../../css-import.js";
import { tooltip } from "../../tooltip.js";
// Amp's single stylesheet is adopted in TWO places (same pattern as
// Stickies):
//   1. Into each cluster window's shadow root, via each manifest's `styles` —
//      this styles the BODY content (.amp-*, .seq-*) which lives inside the
//      isolated windows' shadow roots. The windows are isolated, so the
//      page's CSS can't leak in and ours can't leak out. Tokens/cursor vars
//      still inherit through the boundary; the shared base + glyphs come from
//      js/app-styles.js.
//   2. Into the global document, just below — this carries the handful of
//      CLUSTER CHROME rules that target light-DOM window elements OUTSIDE
//      every shadow root (a shadow-adopted sheet can't reach a sibling of its
//      host): the per-subordinate cb-close re-enable
//      (`cb-window[group="amp"]:not([group-lead]) cb-close`), the lead's
//      compact titlebar (`cb-window[app="amp"][group-lead] cb-titlebar`), and
//      the mobile Viz top-border (`html.mobile cb-window[app="amp"][name="Viz"]`).
// Kept as a promise; resolveAppSheets awaits the manifest copy.
const styleSheet = importCss(import.meta.url, "./style.css");
styleSheet
  .then((sheet) => {
    if (!document.adoptedStyleSheets.includes(sheet)) {
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    }
  })
  .catch((e) => console.error("[amp] chrome stylesheet adopt failed:", e));

import {
  ensureAudio,
  getAudioCtx,
  getMasterGain,
  getAnalyserFFT,
  getAnalyserWave,
  getMasterVolume,
  setMasterVolume,
  isMuted,
  setMuted,
} from "../../audio.js";
import {
  showWindowGroup,
  hideWindowGroup,
  hideSingleWindow,
  showSingleWindow,
  TOPIC_BEFORE_CLOSE,
} from "../../window-actions.js";
import { on as busOn } from "../../bus.js";
import { createBackend } from "./backend.js";
import { isTextInput } from "../../keyboard.js";
import { mountWindow } from "../../app-mount.js";
import { isMobile } from "../../mobile.js";
import { unmaximizeWindow } from "../../window-actions.js";
import {
  onLayout,
  setWindowGeom,
  seedWindowSize,
  reflowCluster,
  TOPIC_WINDOWS_CHANGED,
} from "../../window-manager/index.js";
import * as sequencer from "./sequencer.js";
import { storage } from "../../app-state.js";
import { loadTemplate } from "../../template-loader.js";
import { list as vfsList, stat as vfsStat } from "../../vfs/index.js";
import { pickPath } from "../../file-picker.js";
import {
  add as addTray,
  remove as removeTray,
  update as updateTray,
  setStyleVars as setTrayStyleVars,
} from "../../taskbar/tray.js";
import { openContextMenu } from "../../context-menu.js";
import { openApp, toggleAppVisibility, quitApp } from "../../app-registry.js";
import { setMusic, clearMusic } from "../../activity.js";
import { createSeekBar } from "../../components/seek-bar.js";
import { loadMidiFile, startPlaybackLoop } from "../../midi-playback.js";
import { initBackendMenu } from "./menu.js";

// Track-progress scrubber. Singleton — stamped into #amp-progress
// when controls init runs. Values are in milliseconds for precision
// (the component is integer-valued internally).
let trackSeek = null;
const SEC_PER_MS = 1 / 1000;
const secondsToMs = (s) => Math.round(s * 1000);

// Default cluster geometry. Declared on each cb-window's manifest so
// mountWindow's fallback (DEFAULT_WIDTH/HEIGHT) doesn't fire on the
// await — otherwise the subs ship with 600×420 inline styles before
// the onLayout pass runs, and seedWindowSize then no-ops because the
// width is already set, leaving the cluster at the wrong default size.
// All values are multiples of CELL (10) so snap is a no-op.
const PLAYER_W = 360;
const PLAYLIST_W = 320;
const CTRL_H = 130;
const VIZ_H = 150;
const SEQUENCER_H = 140;
const PLAYLIST_H = CTRL_H + VIZ_H;

// Populated from vfs.list('/Home/Music') at init time. The VFS reads
// music/manifest.json once and shapes each entry as
// { file, title, artist, duration? }; we transform to Amp's
// historical { file, title: 'Artist · Title' } shape on load.
let MIDI_FILES = [];

async function loadPlaylistFromVFS() {
  try {
    const entries = await vfsList("/Home/Music");
    MIDI_FILES = entries
      .filter((e) => e.type === "music")
      .map((e) => ({
        file: e.file,
        title: e.artist ? `${e.artist} · ${e.title}` : e.title,
      }));
  } catch (e) {
    console.error("[amp] failed to load /Home/Music:", e);
    MIDI_FILES = [];
  }
}

let backend = null;
let backendInitPromise = null;

// Each cluster window is isolated, so its body lives in its own shadow
// root rather than the global document. Module-level functions used to
// reach content via byId('amp-…'); now they resolve
// through the per-window roots captured in each mountWindow setup
// callback. byId(id) walks the captured roots and returns the first hit
// (the amp-* ids partition cleanly across the four windows, so the first
// match is the right one). Cleared on quit so a fresh launch rebinds.
const roots = {
  controls: null,
  viz: null,
  playlist: null,
  sequencer: null,
};

/** @returns {HTMLElement|null} */
function byId(id) {
  for (const r of [roots.controls, roots.viz, roots.playlist, roots.sequencer]) {
    if (!r) continue;
    const el = r.getElementById(id);
    if (el) return /** @type {HTMLElement} */ (el);
  }
  return null;
}

const player = {
  midi: null,
  // Set when Amp is playing an OS-dragged audio file (kind='audio')
  // instead of a MIDI track. The transport functions (play/pause/seek)
  // branch on whether this is non-null — MIDI flow uses the backend +
  // player.midi; audio flow drives this HTMLAudioElement directly.
  audioEl: null,
  currentItem: null,
  playing: false,
  vizMode: "wave",
  rafId: null,
  vizSized: false,
  shuffle: storage.getBool("cb-shuffle"),
  repeatMode: storage.get("cb-repeat", "off"), // 'off' | 'all' | 'one'
  showRemaining: storage.getBool("cb-show-remaining"),
  loadingFile: null,
};

export const isAudioMode = () => !!player.audioEl;

function formatTime(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
}

// Publish to the activity broker — Pager presence picks this up and
// folds it into the next presence broadcast. Only the actively-playing
// state counts as "now playing"; pause/stop clear it.
function publishActivity() {
  if (player.playing && player.currentItem) setMusic({ title: player.currentItem.title });
  else clearMusic();
}

// The now-playing readout never wraps. If the text overflows, scroll it
// one char-width at a time and wrap around (the text is duplicated with a
// separator so the loop is seamless — when the first copy fully exits left,
// the second copy is exactly where the first one started).
const NOW_PLAYING_SEPARATOR = "   •   ";
const STEP_MS = 350;

function setNowPlaying(text) {
  const el = byId("amp-now-playing");
  if (!el) return;
  while (el.firstChild) el.removeChild(el.firstChild);
  const span = document.createElement("span");
  span.className = "amp-now-playing-text";
  span.textContent = text;
  el.appendChild(span);
  // Defer measurement until fonts are ready — measuring with the fallback
  // font produces wrong char widths and the duplicated-text loop point
  // ends up off, which looks like edges getting clipped mid-character.
  const measure = () => {
    const singleW = span.scrollWidth;
    if (singleW <= el.clientWidth + 2) {
      el.classList.remove("is-overflowing");
      return;
    }
    span.textContent = text + NOW_PLAYING_SEPARATOR;
    const unitW = span.scrollWidth;
    span.textContent = text + NOW_PLAYING_SEPARATOR + text + NOW_PLAYING_SEPARATOR;
    el.classList.add("is-overflowing");
    const charCount = (text + NOW_PLAYING_SEPARATOR).length;
    el.style.setProperty("--scroll-distance", unitW + "px");
    el.style.setProperty("--scroll-steps", String(charCount));
    el.style.setProperty("--scroll-duration", (charCount * STEP_MS) / 1000 + "s");
  };
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => requestAnimationFrame(measure));
  } else {
    requestAnimationFrame(measure);
  }
}

// Lazy-create the backend instance + initialise it. The backend module
// itself (FluidSynth WASM ≈ 2 MB + soundfont ≈ 25 MB) only downloads when
// the user actually starts playback. Until then the Amp UI is fully
// usable — playlist navigation, volume, mode toggles, etc.
function ensureBackendInit() {
  if (backendInitPromise) return backendInitPromise;
  ensureAudio();
  backendInitPromise = (async () => {
    if (!backend) {
      const { createBackend } = await import("./backend.js");
      const name = storage.get("cb-backend", "fluidsynth");
      backend = await createBackend(name);
    }
    await backend.init(getAudioCtx(), getMasterGain());
  })();
  return backendInitPromise;
}

// Winamp-style playlist inside Amp window. Each row is the song
// title; the current track gets `.is-current`.
export function populatePlaylist() {
  const list = byId("amp-playlist");
  if (!list) return;
  while (list.firstChild) list.removeChild(list.firstChild);
  MIDI_FILES.forEach((item, i) => {
    const li = document.createElement("li");
    li.className = "amp-playlist-item";
    li.dataset.file = item.file;
    li.addEventListener("click", () => {
      if (li._suppressClick) {
        li._suppressClick = false;
        return;
      }
      openAndPlay(item);
    });
    attachReorderHandlers(li, list);

    const num = document.createElement("span");
    num.className = "amp-playlist-num";
    num.textContent = String(i + 1).padStart(2, "0");
    li.appendChild(num);

    const title = document.createElement("span");
    title.className = "amp-playlist-title";
    title.textContent = item.title;
    li.appendChild(title);

    const status = document.createElement("span");
    status.className = "amp-playlist-status";
    li.appendChild(status);

    list.appendChild(li);
  });
}

// Winamp-style drag-to-reorder: no native drag image, the row stays in
// place visually while neighbours swap past it as the cursor crosses
// their midlines. Each swap is a pairwise DOM/array swap, so a fast
// drag past multiple rows produces a clean splice/insert overall.
function attachReorderHandlers(li, list) {
  li.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const startY = e.clientY;
    let dragging = false;

    const onMove = (ev) => {
      if (!dragging) {
        if (Math.abs(ev.clientY - startY) < 4) return;
        dragging = true;
        li.classList.add("is-dragging");
        document.body.style.cursor = "var(--cursor-grabbing)";
      }
      // The list lives in the Playlist window's shadow root;
      // document.elementFromPoint returns the shadow HOST (cb-body), not the
      // inner row, so hit-test through the root's own elementFromPoint.
      const hitRoot = /** @type {DocumentOrShadowRoot} */ (/** @type {any} */ (list.getRootNode()));
      const under = (hitRoot.elementFromPoint(ev.clientX, ev.clientY) || null)?.closest(
        ".amp-playlist-item",
      );
      if (!under || under === li || under.parentNode !== list) return;
      const liIdx = [...list.children].indexOf(li);
      const underIdx = [...list.children].indexOf(under);
      if (liIdx < underIdx) list.insertBefore(li, under.nextSibling);
      else list.insertBefore(li, under);
      syncPlaylistOrderFromDom(list);
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      if (!dragging) return;
      li.classList.remove("is-dragging");
      document.body.style.cursor = "";
      // pointerup is followed by a click on the same element; swallow it
      // so the dragged row doesn't start playing on release.
      li._suppressClick = true;
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  });
}

function syncPlaylistOrderFromDom(list) {
  const byFile = new Map(MIDI_FILES.map((f) => [f.file, f]));
  MIDI_FILES = [...list.children].map((el) => byFile.get(el.dataset.file)).filter(Boolean);
  list.querySelectorAll(".amp-playlist-item").forEach((el, i) => {
    const num = el.querySelector(".amp-playlist-num");
    if (num) num.textContent = String(i + 1).padStart(2, "0");
  });
}

function setPlaylistLoading(file, on) {
  player.loadingFile = on ? file : null;
  const list = byId("amp-playlist");
  if (!list) return;
  list.querySelectorAll(".amp-playlist-item").forEach((/** @type {HTMLElement} */ el) => {
    el.classList.toggle("is-loading", on && el.dataset.file === file);
  });
}

// Click-to-play: load the track, then start playback once the MIDI is
// fetched. If the same track is already loaded we just toggle play.
async function openAndPlay(item) {
  const isSame = player.currentItem && player.currentItem.file === item.file;
  await openPlayer(item);
  if (isSame && player.playing) return; // already playing this track
  // openPlayer() returns once player.midi is set; loadPromise is the
  // backend-side prep that playerPlay also awaits internally.
  playerPlay();
}

function highlightPlaylistItem(file) {
  const list = byId("amp-playlist");
  if (!list) return;
  list.querySelectorAll(".amp-playlist-item").forEach((/** @type {HTMLElement} */ el) => {
    el.classList.toggle("is-current", el.dataset.file === file);
  });
}

function playerLead() {
  return document.querySelector('cb-window[group="amp"][group-lead]');
}

export function isVisible() {
  const lead = playerLead();
  return !!(lead && !lead.classList.contains("minimized"));
}

// First-time mount: build the three windows, wire UI listeners. Cheap
// and synchronous — the heavy backend bits load later, only when the
// user actually presses play (see ensureBackendInit).
let _mounted = false;
async function ensureMounted() {
  if (_mounted) return;
  _mounted = true;
  await loadPlaylistFromVFS();
  await mountPlayerWindows();
  initMusicPlayer();
  // Backend-selector context menu (right-click anywhere in the Amp
  // cluster, or the gear button). Lives at the document level so it
  // doesn't need re-attaching when individual Amp windows come and
  // go — but only attached on first mount so the listeners aren't
  // paying for cb-window queries on every contextmenu before the
  // app has ever been launched.
  initBackendMenu();
}

// Tray icon is the "Amp is running" indicator. While it exists, the
// app stays loaded even after every window closes — that's how playback
// continues with no windows open. Click the icon to toggle the window;
// right-click for Quit. Split from ensureMounted so quit() can remove
// the tray icon and a subsequent show() re-adds it without re-mounting
// the windows.
function ensureTrayIcon() {
  // tray.add is idempotent.
  addTray({
    id: "amp",
    label: "Amp",
    icon: "px-audio-waveform",
    onClick: () => toggleAppVisibility("amp"),
    onContextMenu: (e) => openContextMenu(e.clientX, e.clientY, buildTrayMenu()),
  });
}

function buildTrayMenu() {
  const hasTrack = !!player.currentItem;
  const items = [];
  if (hasTrack) {
    items.push({ header: player.currentItem.title });
  } else {
    items.push({ header: "NO TRACK LOADED" });
  }
  if (player.playing) {
    items.push({ label: "Pause", icon: "px-pause-solid", action: () => playerPause() });
  } else {
    items.push({
      label: "Play",
      icon: "px-play-solid",
      action: () => playerPlay(),
      disabled: !player.midi,
    });
  }
  items.push({
    label: "Stop",
    icon: "px-stop",
    action: () => playerStop(),
    disabled: !player.midi,
  });
  items.push({ separator: true });
  items.push({ label: "Previous", icon: "px-prev", action: () => playerPrev() });
  items.push({ label: "Next", icon: "px-next", action: () => playerNext() });
  items.push({ separator: true });
  items.push({ label: "Show Amp", action: () => openApp("amp"), disabled: isVisible() });
  items.push({ label: "Quit", action: () => quitApp("amp") });
  return items;
}

// "Playing AND windows hidden" → animated EQ bars on the tray icon.
// Hidden means closed via X / Hide menu (data-closed) — NOT merely
// minimized to the taskbar, since a task button is already signalling
// the running Amp in that case.
// Cheap to call on every progress tick; we no-op when the boolean
// hasn't changed so the DOM update only fires on transitions.
let lastTrayPlaying = null;
function refreshTrayPlayingState() {
  const lead = /** @type {HTMLElement} */ (playerLead());
  const isHidden = !lead || !!lead.dataset.closed;
  const shouldShow = !!(player.playing && isHidden);
  if (shouldShow === lastTrayPlaying) return;
  lastTrayPlaying = shouldShow;
  updateTray("amp", { playing: shouldShow });
}

// Tray tooltip + taskbar button both reflect the loaded track, so hovering
// the icon (or just glancing at the taskbar while the window is hidden /
// minimized) tells you what's playing. Titlebar stays "Amp" — only the
// taskbar button reads `task-label`.
function refreshTrayLabel() {
  const label = player.currentItem ? player.currentItem.title : null;
  updateTray("amp", { label: label || "Amp" });
  const win = panelWin("Amp");
  if (!win) return;
  if (label) win.setAttribute("task-label", label);
  else win.removeAttribute("task-label");
}

// Real spectrum-driven EQ: sample 3 log-spaced bands from the FFT
// analyser each frame, instant-attack + exponential release, and write
// to CSS custom properties the tray bars read via transform: scaleY().
// Skipped when the bars aren't visible to avoid pointless DOM writes.
const trayEqDecay = [0, 0, 0];
let trayEqBuf = null;
function updateTrayEqBars() {
  if (!lastTrayPlaying) return;
  const analyser = getAnalyserFFT();
  if (!analyser) return;
  if (!trayEqBuf || trayEqBuf.length !== analyser.frequencyBinCount) {
    trayEqBuf = new Uint8Array(analyser.frequencyBinCount);
  }
  analyser.getByteFrequencyData(trayEqBuf);
  // Skip bin 0 (DC). Bands are rough lows / mids / highs at fftSize=128.
  const peak = (lo, hi) => {
    let m = 0;
    for (let i = lo; i <= hi && i < trayEqBuf.length; i++) if (trayEqBuf[i] > m) m = trayEqBuf[i];
    return m / 255;
  };
  const bands = [peak(1, 4), peak(5, 15), peak(16, 40)];
  const vars = {};
  for (let i = 0; i < 3; i++) {
    trayEqDecay[i] = Math.max(bands[i], trayEqDecay[i] * 0.86);
    vars["--eq-" + (i + 1)] = trayEqDecay[i].toFixed(3);
  }
  setTrayStyleVars("amp", vars);
}

// First-launch hook: build the windows (startClosed → no task buttons)
// and register the tray icon. Called by show() via ensureMounted; not
// invoked at boot anymore (apps that want to auto-launch live in
// /Home/Library/Startup as user-managed aliases).
export async function mount() {
  await ensureMounted();
  ensureTrayIcon();
}

export async function show() {
  await ensureMounted();
  ensureTrayIcon();
  showWindowGroup(playerLead());
  // showWindowGroup flips which subordinates are visible; the toggle
  // buttons in the main controls reflect that visibility, so sync them
  // now that the cluster's open state has changed.
  refreshPanelToggleButtons();
  refreshTrayPlayingState();
}

export function hide() {
  const lead = playerLead();
  if (lead) hideWindowGroup(lead);
  refreshTrayPlayingState();
}

// Full teardown — called via the tray Quit menu or by the registry's
// auto-quit when no windows + no tray icon remain. Stops audio, kills
// the viz loop, removes the cluster windows from the DOM, and drops
// the tray icon. The module code stays cached (ES modules don't
// unload), but _mounted resets so a fresh launch re-builds everything.
export function onQuit() {
  try {
    if (isPlayerPlaying()) playerPause();
  } catch {
    /* ignore */
  }
  stopVizLoop();
  // Remove every window in the cluster from the DOM so the next launch
  // doesn't get duplicates layered on top of the originals.
  for (const w of document.querySelectorAll('cb-window[group="amp"]')) w.remove();
  removeTray("amp");
  // Drop the captured per-window roots so the removed windows' shadow trees
  // are eligible for GC; the next launch's setup callbacks rebind them.
  roots.controls = roots.viz = roots.playlist = roots.sequencer = null;
  _mounted = false;
}

export async function openPlayer(item) {
  // Intentionally does NOT show/activate the window. Tray-menu Next/Prev
  // and the rAF auto-advance both go through here, and surfacing the
  // window from background-playback would be jarring. The explicit
  // "bring it forward" paths (show(), openFile()) handle that themselves.
  if (player.currentItem && player.currentItem.file === item.file) return;

  playerStop();
  // Switching from a dropped audio track back to a MIDI playlist item
  // — drop the audio element so the MIDI pipeline takes over.
  if (isAudioMode()) {
    try {
      player.audioEl.src = "";
    } catch {
      /* best-effort */
    }
    player.audioEl = null;
    refreshCatToggleButton();
  }
  player.currentItem = item;
  refreshTrayLabel();
  highlightPlaylistItem(item.file);
  setPlaylistLoading(item.file, true);
  setNowPlaying(item.title);
  byId("amp-time-cur").textContent = "0:00";
  byId("amp-time-tot").textContent = "…";

  try {
    // Fetch + unwrap RIFF + parse — one HTTP request suffices because
    // @tonejs/midi parses the buffer in-place and FluidSynth's SMF player
    // can consume the same bytes.
    const loaded = await loadMidiFile(item.file);
    player.midi = loaded.midi;
    player.midiBuffer = loaded.buffer;
    player.skipToSec = loaded.skipToSec;
    byId("amp-time-tot").textContent = formatTime(player.midi.duration);
    trackSeek?.setMax(secondsToMs(player.midi.duration));
    trackSeek?.setValue(0);
    setPlaylistLoading(item.file, false);
    // Build the Sequencer panel (labels + scrolling note canvas) for
    // this MIDI. tick() in the progress loop only updates scrollLeft.
    const seqRoot = byId("amp-sequencer");
    if (seqRoot) {
      sequencer.resetMutes(seqRoot);
      sequencer.init(seqRoot, player.midi, {
        onMuteToggle: (trackIdx, channel, muted) => {
          if (backend && backend.setChannelMuted && channel >= 0) {
            try {
              backend.setChannelMuted(channel, muted);
            } catch {
              /* best-effort */
            }
          }
        },
      });
    }
    // Kick the backend off in parallel — by the time the user clicks ▶,
    // init and per-MIDI prep should be done (or close to it). Stash the
    // promise so playerPlay can await the same load instead of starting a
    // second concurrent one.
    player.loadPromise = ensureBackendInit().then(() =>
      backend.loadMidi(player.midi, player.midiBuffer, item.file),
    );
    player.loadPromise
      .then(syncSequencerCatChannels)
      .catch((e) => console.warn("backend loadMidi failed:", e));
  } catch (e) {
    setPlaylistLoading(item.file, false);
    setNowPlaying("Failed to load: " + item.file);
    console.error(e);
  }
}

export async function playerPlay() {
  if (isAudioMode()) {
    if (player.playing) return;
    try {
      await player.audioEl.play();
    } catch (e) {
      console.warn("[amp] audio play failed:", e);
      return;
    }
    player.playing = true;
    byId("amp-play").style.display = "none";
    byId("amp-pause").style.display = "";
    setDisplayState("playing");
    refreshTrayPlayingState();
    publishActivity();
    return;
  }
  if (!player.midi || player.playing) return;
  ensureAudio();
  const audioCtx = getAudioCtx();
  if (audioCtx.state === "suspended") await audioCtx.resume();

  const originalTitle = byId("amp-now-playing").textContent;
  if (!backendInitPromise || !backend || !backend.isReady(player.midi)) {
    setNowPlaying("Loading…");
  }
  try {
    await ensureBackendInit();
    if (player.loadPromise) await player.loadPromise;
    else
      await backend.loadMidi(
        player.midi,
        player.midiBuffer,
        player.currentItem && player.currentItem.file,
      );
  } catch (e) {
    setNowPlaying("Backend init failed");
    console.error(e);
    return;
  }
  setNowPlaying(player.currentItem ? player.currentItem.title : originalTitle);

  let startPos = backend.getPositionSec ? backend.getPositionSec() : 0;
  if (startPos < 0.01 && player.skipToSec > 0) startPos = player.skipToSec;
  await backend.play(startPos);
  player.playing = true;
  byId("amp-play").style.display = "none";
  byId("amp-pause").style.display = "";
  setDisplayState("playing");
  startVizLoop();
  startProgressLoop();
  refreshTrayPlayingState();
  publishActivity();
}

export function playerPause() {
  if (!player.playing) return;
  if (isAudioMode()) player.audioEl.pause();
  else if (backend) backend.pause();
  player.playing = false;
  byId("amp-play").style.display = "";
  byId("amp-pause").style.display = "none";
  setDisplayState("paused");
  if (!isAudioMode()) {
    stopProgressLoop();
    pauseVizLoop();
  }
  refreshTrayPlayingState();
  publishActivity();
}

export function playerStop() {
  if (isAudioMode()) {
    player.audioEl.pause();
    player.audioEl.currentTime = 0;
  } else if (backend) backend.stop();
  player.playing = false;
  byId("amp-play").style.display = "";
  byId("amp-pause").style.display = "none";
  trackSeek?.setValue(0);
  byId("amp-time-cur").textContent = "0:00";
  setDisplayState("stopped");
  if (!isAudioMode()) {
    stopProgressLoop();
    stopVizLoop();
  }
  refreshTrayPlayingState();
  publishActivity();
}

function currentIndex() {
  if (!player.currentItem) return -1;
  return MIDI_FILES.findIndex((f) => f.file === player.currentItem.file);
}

// Pick the index of the track to move to. In shuffle mode, returns a random
// index that isn't the current one. Otherwise steps by `direction`; wraps
// only if `wrap` is true (used for repeat-all and explicit prev/next).
function pickAdjacent(direction, { wrap }) {
  const total = MIDI_FILES.length;
  if (total === 0) return -1;
  const cur = currentIndex();
  if (player.shuffle && total > 1) {
    let n;
    do {
      n = Math.floor(Math.random() * total);
    } while (n === cur);
    return n;
  }
  if (cur < 0) return 0;
  const next = cur + direction;
  if (next >= 0 && next < total) return next;
  return wrap ? (next + total) % total : -1;
}

export function playerNext() {
  // Prev/Next walk the MIDI playlist — no-op when an audio blob is
  // active (no playlist concept for OS-dragged tracks).
  if (isAudioMode()) return;
  const i = pickAdjacent(1, { wrap: true });
  if (i >= 0) openAndPlay(MIDI_FILES[i]);
}
export function playerPrev() {
  if (isAudioMode()) return;
  const i = pickAdjacent(-1, { wrap: true });
  if (i >= 0) openAndPlay(MIDI_FILES[i]);
}

export function setShuffle(on) {
  player.shuffle = !!on;
  storage.setBool("cb-shuffle", player.shuffle);
  updateModeButtons();
}
export function toggleShuffle() {
  setShuffle(!player.shuffle);
}

export function cycleRepeat() {
  const order = ["off", "all", "one"];
  const idx = order.indexOf(player.repeatMode);
  player.repeatMode = order[(idx + 1) % order.length];
  storage.set("cb-repeat", player.repeatMode);
  updateModeButtons();
}

// Panel toggles in the main Amp controls (Winamp's EQ/PL pattern):
// each button shows/hides one of the cluster subordinates and lights up
// while that panel is open. Title strings match the mountWindow manifests.
const PANEL_TOGGLES = [
  { btnId: "amp-toggle-viz", title: "Viz" },
  { btnId: "amp-toggle-playlist", title: "Playlist" },
  { btnId: "amp-toggle-sequencer", title: "Sequencer" },
];

function panelWin(title) {
  return document.querySelector(`cb-window[name="${title}"][group="amp"]`);
}

function togglePanel(title) {
  const win = /** @type {HTMLElement} */ (panelWin(title));
  if (!win) return;
  const isHidden = win.classList.contains("minimized") || win.dataset.closed;
  if (isHidden) showSingleWindow(win);
  else hideSingleWindow(win);
  refreshPanelToggleButtons();
}

function refreshPanelToggleButtons() {
  for (const { btnId, title } of PANEL_TOGGLES) {
    const btn = byId(btnId);
    const win = /** @type {HTMLElement} */ (panelWin(title));
    if (!btn || !win) continue;
    const isOpen = !win.classList.contains("minimized") && !win.dataset.closed;
    btn.classList.toggle("is-active", isOpen);
  }
}

// Cat-vocals toggle: a one-click switch between the default
// FluidSynth + GeneralUser-GS soundfont and the Hybrid backend
// (vocal channels routed through Meowsic-Cat). Power users can still
// reach the full backend menu via right-click on the cluster.
function isCatMode() {
  return storage.get("cb-backend", "fluidsynth") === "hybrid";
}
async function toggleCatVocals() {
  const turningOn = !isCatMode();
  const btn = byId("amp-cat-toggle");
  if (btn) btn.classList.toggle("is-active", turningOn);
  try {
    if (turningOn) await swapBackend("hybrid", null);
    else await swapBackend("fluidsynth", "soundfonts/GeneralUser-GS.sf3");
  } catch (e) {
    console.error("[amp] cat toggle failed:", e);
    refreshCatToggleButton();
  }
}
function refreshCatToggleButton() {
  const btn = /** @type {HTMLButtonElement} */ (byId("amp-cat-toggle"));
  if (!btn) return;
  btn.classList.toggle("is-active", isCatMode());
  // Cat Mode swaps the MIDI synth — meaningless while an MP3/WAV/etc.
  // plays through the <audio> element, so disable it until the user picks
  // a MIDI track again.
  const audio = isAudioMode();
  btn.disabled = audio;
  tooltip(btn, audio ? "Cat Mode (MIDI only)" : "Cat Mode");
}

// Pushes the current backend's cat-routed channel set into the sequencer
// so rows whose track.channel is in the set show the cat-mode indicator.
// Non-hybrid backends don't expose getCatChannels — sequencer clears.
function syncSequencerCatChannels() {
  const seqRoot = byId("amp-sequencer");
  if (!seqRoot) return;
  const chans = backend?.getCatChannels ? backend.getCatChannels() : [];
  sequencer.setCatChannels(seqRoot, chans);
}

function updateModeButtons() {
  const sh = byId("amp-shuffle");
  if (sh) {
    sh.classList.toggle("is-active", player.shuffle);
    tooltip(sh, "Shuffle: " + (player.shuffle ? "on" : "off"));
  }
  const rp = byId("amp-repeat");
  if (rp) {
    rp.classList.toggle("is-active", player.repeatMode !== "off");
    rp.dataset.mode = player.repeatMode;
    tooltip(rp, "Repeat: " + player.repeatMode);
  }
}

// Called when the progress loop detects the current track is complete.
// Branches on repeat mode:
//   one — restart the same track from 0
//   all — advance, wrapping at the end of the playlist
//   off — advance only if there's a next track; otherwise stop
function handleTrackEnd() {
  if (player.repeatMode === "one") {
    playerStop();
    playerPlay();
    return;
  }
  const next = pickAdjacent(1, { wrap: player.repeatMode === "all" });
  if (next >= 0) openAndPlay(MIDI_FILES[next]);
  else playerStop();
}

// Drag-aware seek used by the progress bar (drag) and keyboard arrows.
// Updates UI immediately and tells the active backend (audio el or
// MIDI backend) to reposition.
function seekTo(sec) {
  if (isAudioMode()) {
    const dur = player.audioEl.duration || 0;
    const clamped = Math.max(0, Math.min(dur, sec));
    player.audioEl.currentTime = clamped;
    trackSeek?.setValue(secondsToMs(clamped));
    updateTimeReadout(clamped);
    return;
  }
  if (!player.midi || !backend) return;
  const dur = player.midi.duration;
  const clamped = Math.max(0, Math.min(dur, sec));
  backend.seek(clamped);
  trackSeek?.setValue(secondsToMs(clamped));
  updateTimeReadout(clamped);
}

function updateTimeReadout(curSec) {
  const dur = isAudioMode() ? player.audioEl.duration || 0 : player.midi ? player.midi.duration : 0;
  const cur = byId("amp-time-cur");
  const tot = byId("amp-time-tot");
  if (!cur || !tot) return;
  if (player.showRemaining && dur > 0) {
    cur.textContent = "-" + formatTime(Math.max(0, dur - curSec));
  } else {
    cur.textContent = formatTime(curSec);
  }
  tot.textContent = dur > 0 ? "/ " + formatTime(dur) : "─";
}

function setDisplayState(state) {
  const el = byId("amp-display-state");
  if (!el) return;
  el.classList.remove("is-playing", "is-paused", "is-stopped");
  el.classList.add("is-" + state);
}

export function toggleTimeMode() {
  player.showRemaining = !player.showRemaining;
  storage.setBool("cb-show-remaining", player.showRemaining);
  const cur = isAudioMode()
    ? player.audioEl.currentTime
    : backend && player.midi
      ? backend.getPositionSec()
      : 0;
  updateTimeReadout(cur);
}

// Volume slider state. Slider value lives in audio.js (so the gain can be
// applied even before any backend has loaded); the UI just reflects it.
function syncVolumeUI() {
  const slider = /** @type {HTMLInputElement} */ (byId("amp-vol"));
  const mute = byId("amp-mute");
  if (slider) slider.value = String(Math.round(getMasterVolume() * 100));
  if (mute) {
    const m = isMuted();
    const ic = document.createElement("span");
    ic.className = "px-icon " + (m ? "px-volume-x" : "px-volume");
    mute.replaceChildren(ic);
    mute.classList.toggle("is-active", m);
    tooltip(mute, m ? "Unmute" : "Mute");
  }
}

export function adjustVolume(delta) {
  setMasterVolume(getMasterVolume() + delta);
  if (isMuted() && getMasterVolume() > 0) setMuted(false);
  syncVolumeUI();
}
export function toggleMute() {
  setMuted(!isMuted());
  syncVolumeUI();
}

// Cycle: wave (line) → circle (radial, corkscrew tunnel) → bars → wave …
const VIZ_CYCLE = ["wave", "circle", "bars"];
export function playerToggleViz() {
  const idx = VIZ_CYCLE.indexOf(player.vizMode);
  player.vizMode = VIZ_CYCLE[(idx + 1) % VIZ_CYCLE.length];
  // Wipe both canvas and feedback buffer so the mode swap doesn't carry
  // over ghost frames from the prior mode.
  const canvas = /** @type {HTMLCanvasElement} */ (byId("amp-viz"));
  if (canvas) canvas.getContext("2d").clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
  if (player.vizBuffer) {
    player.vizBuffer
      .getContext("2d")
      .clearRect(0, 0, player.vizBuffer.width, player.vizBuffer.height);
  }
  if (player.barPeaks) {
    player.barPeaks.fill(0);
    player.barPeakVel.fill(0);
    if (player.barPeakHold) player.barPeakHold.fill(0);
  }
}

export function isPlayerPlaying() {
  return player.playing;
}

// Hot-swap to a different MIDI backend without a page reload. Tears the
// current backend down, picks a new one up, re-loads the active MIDI,
// and resumes playback if we were playing. Persists the choice in
// localStorage so a future page load uses it by default.
export async function swapBackend(name, soundfontUrl) {
  // Cat-mode toggle can fire before the user has ever pressed Play, in
  // which case the audio context is still null. ensureAudio() is
  // idempotent — safe to call ahead of every backend init.
  ensureAudio();
  const wasPlaying = player.playing;
  const pos = backend && backend.getPositionSec ? backend.getPositionSec() : 0;
  // The progress loop polls `backend.playing` and exits when the old backend
  // is stopped below — but its handle is still held in `progressLoop`, which
  // would block the post-swap startProgressLoop() guard from starting a fresh
  // loop against the new backend.
  stopProgressLoop();
  if (backend) {
    try {
      backend.stop();
    } catch {}
    try {
      if (backend.dispose) backend.dispose();
    } catch {}
  }
  storage.set("cb-backend", name);
  if (soundfontUrl) storage.set("cb-soundfont", soundfontUrl);
  else storage.remove("cb-soundfont");

  const next = await createBackend(name);
  await next.init(getAudioCtx(), getMasterGain());
  backend = next;
  backendInitPromise = Promise.resolve();

  if (player.midi && player.midiBuffer) {
    player.loadPromise = backend.loadMidi(
      player.midi,
      player.midiBuffer,
      player.currentItem && player.currentItem.file,
    );
    await player.loadPromise;
  }
  syncSequencerCatChannels();
  if (wasPlaying) {
    await backend.play(pos);
    player.playing = true;
    byId("amp-play").style.display = "none";
    byId("amp-pause").style.display = "";
    setDisplayState("playing");
    startVizLoop();
    startProgressLoop();
    publishActivity();
  } else if (pos > 0) {
    // Seed the new backend with the old position so the next Play resumes
    // there instead of from the start. backend.seek puts the position into
    // the new backend's own `pausedAt`, which is what getPositionSec reads.
    try {
      backend.seek(pos);
    } catch {}
    player.pausePos = pos;
  }
}

// startPlaybackLoop (in midi-playback.js) handles the rAF poll and
// end-of-track detection; this wrapper just installs the per-frame UI
// updates (seekbar, time readout, sequencer playhead, tray) and the
// repeat-mode branch on track end.
let progressLoop = null;
function startProgressLoop() {
  if (progressLoop) return;
  progressLoop = startPlaybackLoop({
    backend,
    midi: player.midi,
    onTick: (cur) => {
      // setValue is a no-op while the user is scrubbing, so we don't need
      // a parallel `dragging` flag — the SeekBar component owns that state.
      // Time readout stays in sync for the same reason.
      if (!trackSeek || !trackSeek.isScrubbing()) {
        trackSeek?.setValue(secondsToMs(cur));
        updateTimeReadout(cur);
      }
      // Compensate for audio latency so the playhead lines up with what
      // the user hears, not what the synth has scheduled. getPositionSec
      // runs ahead of audio by the OS buffer + the synth's own batch
      // buffer; each backend reports its own total via getLatencySec.
      const seqRoot = byId("amp-sequencer");
      if (seqRoot) {
        const lat = backend.getLatencySec ? backend.getLatencySec() : 0;
        sequencer.tick(seqRoot, Math.max(0, cur - lat));
      }
      refreshTrayPlayingState();
      updateTrayEqBars();
    },
    onEnd: () => {
      progressLoop = null;
      handleTrackEnd();
    },
  });
}
function stopProgressLoop() {
  progressLoop?.stop();
  progressLoop = null;
}

function ensureVizCanvas() {
  const canvas = /** @type {HTMLCanvasElement} */ (byId("amp-viz"));
  if (!canvas || canvas.clientWidth === 0) return;
  const dpr = window.devicePixelRatio || 1;
  const wantW = canvas.clientWidth * dpr;
  const wantH = canvas.clientHeight * dpr;
  // Re-init whenever the CSS size changes (e.g. window resize). Without
  // this the backing-store stays at the original dimensions and the
  // browser stretches/skews the rendered viz to fit the new CSS box.
  if (canvas.width === wantW && canvas.height === wantH && player.vizBuffer) return;
  canvas.width = wantW;
  canvas.height = wantH;
  const ctx = canvas.getContext("2d");
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.scale(dpr, dpr);
  // Feedback buffer for wave/circle modes. Re-allocate at the new size; any
  // previously-accumulated trails are discarded with the size change.
  if (!player.vizBuffer) player.vizBuffer = document.createElement("canvas");
  player.vizBuffer.width = canvas.width;
  player.vizBuffer.height = canvas.height;
  player.vizSized = true;
}

// Wave-mode feedback effect: each frame copies the previous frame back
// onto the canvas scaled outward from center and slightly dimmed. New
// waveform draws on top. The result is old traces rippling outward like
// a wormhole.
const VIZ_ZOOM = 1.04; // per-frame outward scale (1.0 = no movement)
const VIZ_FADE = 0.95; // per-frame alpha (closer to 1.0 = longer trails)
const VIZ_ROTATE = 0.012; // per-frame radians; corkscrews the trails

function vizDraw() {
  const canvas = /** @type {HTMLCanvasElement} */ (byId("amp-viz"));
  const analyserFFT = getAnalyserFFT();
  const analyserWave = getAnalyserWave();
  if (!canvas || !analyserFFT) return;
  // Re-check canvas size every frame so a mid-play window resize doesn't
  // leave us drawing into a stale backing-store (which the browser would
  // stretch and visibly offset the viz).
  ensureVizCanvas();
  const ctx = canvas.getContext("2d");
  const W = canvas.clientWidth;
  const H = canvas.clientHeight;
  const isDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  const fg = isDark ? "rgba(140, 195, 255, 0.9)" : "rgba(40, 70, 140, 0.85)";

  if (player.vizMode === "bars") {
    ctx.clearRect(0, 0, W, H);
    const raw = new Uint8Array(analyserFFT.frequencyBinCount);
    analyserFFT.getByteFrequencyData(raw);
    // Map FFT bins → visual bars on a log scale. The FFT distributes bins
    // linearly across 0..Nyquist (~22kHz), so a plain mapping pushes all
    // musical energy into the leftmost few bars and leaves the right half
    // empty. Log mapping gives each octave roughly equal screen real estate.
    const N_BARS = 48;
    const MIN_BIN = 2; // skip DC + the lowest sub-bass bin
    const MAX_BIN = raw.length - 1;
    const logRatio = Math.log(MAX_BIN / MIN_BIN);
    if (!player.barPeaks || player.barPeaks.length !== N_BARS) {
      player.barPeaks = new Float32Array(N_BARS);
      player.barPeakVel = new Float32Array(N_BARS);
      player.barPeakHold = new Uint8Array(N_BARS);
    }
    const HOLD_FRAMES = 18; // briefly freeze the cap at a new peak
    const GRAVITY = 0.00045; // per-frame acceleration once falling
    ctx.fillStyle = fg;
    for (let i = 0; i < N_BARS; i++) {
      const x0 = Math.round((i / N_BARS) * W);
      const x1 = Math.round(((i + 1) / N_BARS) * W);
      const w = Math.max(1, x1 - x0 - 1);
      // FFT-bin range this visual bar covers (log-spaced).
      const lo = Math.floor(MIN_BIN * Math.exp(logRatio * (i / N_BARS)));
      const hi = Math.max(lo, Math.floor(MIN_BIN * Math.exp(logRatio * ((i + 1) / N_BARS))) - 1);
      let peak = 0;
      for (let b = lo; b <= hi && b < raw.length; b++) {
        if (raw[b] > peak) peak = raw[b];
      }
      const v = peak / 255;
      const barH = v * H;
      ctx.fillRect(x0, H - barH, w, barH);

      // Cap behaviour: snap up on a new peak and hold briefly, then fall
      // with gravity. Reset the velocity each time we hit a fresh max.
      if (v >= player.barPeaks[i]) {
        player.barPeaks[i] = v;
        player.barPeakVel[i] = 0;
        player.barPeakHold[i] = HOLD_FRAMES;
      } else if (player.barPeakHold[i] > 0) {
        player.barPeakHold[i]--;
      } else {
        player.barPeakVel[i] += GRAVITY;
        player.barPeaks[i] = Math.max(0, player.barPeaks[i] - player.barPeakVel[i]);
      }
      if (player.barPeaks[i] > v + 0.02) {
        const peakY = Math.round(H - player.barPeaks[i] * H);
        ctx.fillRect(x0, peakY, w, 2);
      }
    }
    // Bars don't use the feedback buffer; clear it so a mode-flip doesn't
    // resurrect ghost bars on the first wave frame.
    if (player.vizBuffer) {
      player.vizBuffer
        .getContext("2d")
        .clearRect(0, 0, player.vizBuffer.width, player.vizBuffer.height);
    }
  } else if (player.vizMode === "circle") {
    // Tunnel mode: radial waveform around center, with rotated outward
    // feedback. Each frame stamps a new wobbly ring; old rings expand and
    // corkscrew toward the edges. Reads as flying forward through rings.
    ctx.clearRect(0, 0, W, H);
    if (player.vizBuffer) {
      ctx.save();
      ctx.globalAlpha = VIZ_FADE;
      ctx.translate(W / 2, H / 2);
      ctx.rotate(VIZ_ROTATE);
      ctx.scale(VIZ_ZOOM, VIZ_ZOOM);
      ctx.drawImage(
        player.vizBuffer,
        0,
        0,
        player.vizBuffer.width,
        player.vizBuffer.height,
        -W / 2,
        -H / 2,
        W,
        H,
      );
      ctx.restore();
    }

    const data = new Uint8Array(analyserWave.frequencyBinCount);
    analyserWave.getByteTimeDomainData(data);
    const cx = W / 2;
    const cy = H / 2;
    const baseR = Math.min(W, H) * 0.1;
    const ampR = Math.min(W, H) * 0.18;
    ctx.strokeStyle = fg;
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
    // Wave mode: horizontal oscilloscope line with the original outward
    // feedback ripple — old waveforms expand symmetrically from center.
    const dx = (W * (VIZ_ZOOM - 1)) / 2;
    const dy = (H * (VIZ_ZOOM - 1)) / 2;
    ctx.clearRect(0, 0, W, H);
    if (player.vizBuffer) {
      ctx.save();
      ctx.globalAlpha = VIZ_FADE;
      ctx.drawImage(
        player.vizBuffer,
        0,
        0,
        player.vizBuffer.width,
        player.vizBuffer.height,
        -dx,
        -dy,
        W + 2 * dx,
        H + 2 * dy,
      );
      ctx.restore();
    }

    const data = new Uint8Array(analyserWave.frequencyBinCount);
    analyserWave.getByteTimeDomainData(data);
    ctx.strokeStyle = fg;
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

  // Snapshot the final canvas back into the buffer for the next frame's
  // feedback step. Only wave + circle modes use it; bars clears it above.
  if ((player.vizMode === "wave" || player.vizMode === "circle") && player.vizBuffer) {
    const bctx = player.vizBuffer.getContext("2d");
    bctx.clearRect(0, 0, player.vizBuffer.width, player.vizBuffer.height);
    bctx.drawImage(canvas, 0, 0);
  }
}

function startVizLoop() {
  ensureVizCanvas();
  if (player.rafId) return;
  const tick = () => {
    vizDraw();
    player.rafId = requestAnimationFrame(tick);
  };
  player.rafId = requestAnimationFrame(tick);
}
// Cancel the rAF loop only — leaves the last-drawn frame on screen so
// pausing freezes the visualization instead of blanking it.
function pauseVizLoop() {
  if (player.rafId) cancelAnimationFrame(player.rafId);
  player.rafId = null;
}

// Full reset: cancel rAF AND clear both the visible canvas and the
// feedback buffer. Used on stop / track change.
export function stopVizLoop() {
  pauseVizLoop();
  const canvas = /** @type {HTMLCanvasElement} */ (byId("amp-viz"));
  if (canvas) canvas.getContext("2d").clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
  if (player.vizBuffer) {
    player.vizBuffer
      .getContext("2d")
      .clearRect(0, 0, player.vizBuffer.width, player.vizBuffer.height);
  }
}

// Mounts the three Amp windows (controls / viz / playlist) as a single
// group, then re-runs the desktop layout so the trio gets its hardcoded
// position+size. Bodies are stamped from js/apps/amp/template.html so the
// markup lives in real HTML files, not in JS createElement chains.
export async function mountPlayerWindows() {
  // startClosed: built + data-closed=1 so no task buttons appear at
  // boot. show() clears data-closed via showWindowGroup when the user
  // actually opens Amp.
  await Promise.all([
    mountWindow({
      app: "amp",
      title: "Amp",
      minId: "dock-amp",
      minimized: true,
      startClosed: true,
      noResize: true,
      noMaximize: true,
      group: "amp",
      groupLead: true,
      width: PLAYER_W,
      height: CTRL_H,
      isolated: true,
      styles: [styleSheet],
      // × on the lead = full quit (stops audio, drops tray). Hide-to-tray
      // is the tray-icon toggle path — see ensureTrayIcon's onClick.
      onClose: () => quitApp("amp"),
      body: () => loadTemplate("js/apps/amp/template.html", "tpl-amp-controls"),
      setup: (win, root) => {
        roots.controls = root;
      },
    }),
    // Default cluster topology:
    //   Viz docks bottom of Amp.
    //   Playlist docks right of Amp and is sized to span Amp + Viz
    //     vertically (height seeded in the onLayout callback below).
    //   Sequencer is hidden by default (userClosed) — the SQ toggle in
    //     the main controls reveals it below Viz when the user wants it.
    mountWindow({
      app: "amp",
      title: "Viz",
      minId: "dock-viz",
      minimized: true,
      startClosed: true,
      resizeY: true,
      noMaximize: true,
      group: "amp",
      width: PLAYER_W,
      height: VIZ_H,
      dockTo: "Amp",
      dockSide: "bottom",
      isolated: true,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/amp/template.html", "tpl-amp-viz"),
      setup: (win, root) => {
        roots.viz = root;
      },
    }),
    mountWindow({
      app: "amp",
      title: "Playlist",
      minId: "dock-playlist",
      minimized: true,
      startClosed: true,
      // Height is derived: dock-fit-height (set in setup) pins the Playlist's
      // bottom to the bottom of the Amp+Viz column, so collapsing/resizing a
      // column member resizes it. With the height column-driven there's
      // nothing left to hand-resize (width is fixed), so no resize handle.
      noResize: true,
      noMaximize: true,
      group: "amp",
      width: PLAYLIST_W,
      height: PLAYLIST_H,
      dockTo: "Amp",
      dockSide: "right",
      isolated: true,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/amp/template.html", "tpl-amp-playlist"),
      setup: (win, root) => {
        roots.playlist = root;
        win.setAttribute("dock-fit-height", "column");
      },
    }),
    mountWindow({
      app: "amp",
      title: "Sequencer",
      minId: "dock-sequencer",
      minimized: true,
      startClosed: true,
      // Full (both-axis) resize: unlike Viz/Playlist, the sequencer's
      // note canvas scrolls horizontally, so a wider window reveals more
      // of the track — the most useful axis. dock-fit-width="false"
      // (set in setup) lets that user width survive cluster reflows.
      noMaximize: true,
      group: "amp",
      width: PLAYER_W,
      height: SEQUENCER_H,
      dockTo: "Viz",
      dockSide: "bottom",
      userClosed: true,
      isolated: true,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/amp/template.html", "tpl-amp-sequencer"),
      setup: (win, root) => {
        roots.sequencer = root;
        win.setAttribute("dock-fit-width", "false");
        // Reposition the playhead overlay when the panel is resized while
        // paused (the playback tick already handles it during playback).
        win.addEventListener("cb-window-geom-changed", () => sequencer.relayout(root));
      },
    }),
  ]);
  // Apply persisted dock topology + open/closed state before laying out so
  // subordinates land where the user last left them, with the panels they
  // had open last session reopened (overriding the userClosed defaults).
  const { restoreClusterDocks, restoreClusterOpenState } =
    await import("../../components/cb-window.js");
  restoreClusterDocks("amp");
  restoreClusterOpenState("amp");
  // Subscribe to layout passes — fires immediately on register (if the
  // initial pass has already run), and re-fires on viewport resize.
  // Subordinates seed sizes only; reflowCluster then positions them
  // from their dock-to / dock-side, so user redocks survive a viewport
  // resize.
  // Mobile stacker — Amp controls fixed on top, the visible
  // subordinates (Viz / Playlist / Sequencer) split the remaining
  // vertical space evenly. Members the user has closed (data-closed) or
  // minimized are skipped so closing one expands the others to fill.
  function layoutMobile(wa) {
    for (const w of document.querySelectorAll('cb-window[group="amp"].maximized')) {
      unmaximizeWindow(/** @type {HTMLElement} */ (w));
    }
    const ctrlH = 132;
    const isOpen = (title) => {
      const el = /** @type {HTMLElement|null} */ (
        document.querySelector(`cb-window[group="amp"][title="${title}"]`)
      );
      if (!el) return false;
      return el.dataset.closed !== "1" && !el.classList.contains("minimized");
    };
    const subs = ["Viz", "Playlist", "Sequencer"].filter(isOpen);
    const free = Math.max(0, wa.height - ctrlH);
    const each = subs.length ? Math.floor(free / subs.length) : 0;
    const x = wa.left;
    const w = wa.width;
    let y = wa.top;
    setWindowGeom("Amp", { left: x, top: y, width: w, height: ctrlH }, "amp");
    y += ctrlH;
    for (let i = 0; i < subs.length; i++) {
      // Last child absorbs the rounding remainder so the stack ends flush
      // with the working-area bottom instead of leaving a 1–2px sliver.
      const h = i === subs.length - 1 ? wa.height - (y - wa.top) : each;
      setWindowGeom(subs[i], { left: x, top: y, width: w, height: h }, "amp");
      y += h;
    }
  }

  let mobileLastWA = null;
  // Re-run the stack any time a cluster member shows or hides so the
  // visible subs reflow into the freed space (or back out of it). The
  // observer in window-manager already fires this topic on
  // class/data-closed changes.
  if (isMobile()) {
    busOn(TOPIC_WINDOWS_CHANGED, () => {
      if (mobileLastWA) layoutMobile(mobileLastWA);
    });
  }

  onLayout(({ wa, snap }) => {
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

// Wire up Amp's UI listeners. Called exactly once on first mount.
// Backend doesn't need to exist yet — playerPlay lazily creates it on
// first press.
export function initMusicPlayer() {
  populatePlaylist();
  const viz = byId("amp-viz");
  if (viz) {
    viz.style.cursor = "var(--cursor-pointer)";
    tooltip(viz, "Toggle visualization");
    viz.addEventListener("click", playerToggleViz);
  }
  const progress = byId("amp-progress");
  if (progress) {
    // Hand the scrub UI off to the shared SeekBar component. setValue
    // is a no-op while the user is dragging, so the playback loop can
    // call it every frame without fighting the cursor.
    trackSeek = createSeekBar(
      /** @type {any} */ ({
        ariaLabel: "Track position",
        onScrub: (ms) => {
          if (!player.midi || !backend) return;
          seekTo(ms * SEC_PER_MS);
        },
      }),
    );
    progress.appendChild(trackSeek.el);
  }

  const timeEl = byId("amp-time-cur");
  if (timeEl) {
    tooltip(timeEl, "Toggle remaining / elapsed");
    timeEl.addEventListener("click", toggleTimeMode);
  }

  // The transport buttons used to use inline onclick="…" because the body
  // markup lived in index.html. Now that buildControlsBody owns the markup,
  // wire play/pause/stop here too.
  const play = byId("amp-play");
  if (play) {
    tooltip(play, "Play");
    play.addEventListener("click", playerPlay);
  }
  const pause = byId("amp-pause");
  if (pause) {
    tooltip(pause, "Pause");
    pause.addEventListener("click", playerPause);
  }
  const stop = byId("amp-stop");
  if (stop) {
    tooltip(stop, "Stop");
    stop.addEventListener("click", playerStop);
  }
  const prev = byId("amp-prev");
  if (prev) {
    tooltip(prev, "Previous");
    prev.addEventListener("click", playerPrev);
  }
  const next = byId("amp-next");
  if (next) {
    tooltip(next, "Next");
    next.addEventListener("click", playerNext);
  }
  const shuffle = byId("amp-shuffle");
  if (shuffle) shuffle.addEventListener("click", toggleShuffle);
  const repeat = byId("amp-repeat");
  if (repeat) repeat.addEventListener("click", cycleRepeat);
  const catToggle = byId("amp-cat-toggle");
  if (catToggle) catToggle.addEventListener("click", toggleCatVocals);
  const eject = byId("amp-eject");
  if (eject) {
    tooltip(eject, "Open File…");
    eject.addEventListener("click", openFilePicker);
  }
  const PANEL_TOGGLE_TIPS = {
    "amp-toggle-viz": "Toggle Visualizer",
    "amp-toggle-playlist": "Toggle Playlist",
    "amp-toggle-sequencer": "Toggle Sequencer",
  };
  for (const { btnId, title } of PANEL_TOGGLES) {
    const btn = byId(btnId);
    if (btn) {
      tooltip(btn, PANEL_TOGGLE_TIPS[btnId] || title);
      btn.addEventListener("click", () => togglePanel(title));
    }
  }
  const mute = byId("amp-mute");
  if (mute) mute.addEventListener("click", toggleMute);
  const vol = byId("amp-vol");
  if (vol) {
    tooltip(/** @type {HTMLElement} */ (vol), "Volume");
    vol.addEventListener("input", (e) => {
      setMasterVolume(parseInt(/** @type {HTMLInputElement} */ (e.target).value, 10) / 100);
      if (isMuted() && getMasterVolume() > 0) setMuted(false);
      syncVolumeUI();
    });
  }

  updateModeButtons();
  refreshCatToggleButton();
  refreshPanelToggleButtons();
  // Subordinate panels can be closed via their own × — refresh the
  // panel-toggle buttons so they reflect the new visibility. queueMicrotask
  // defers until after closeWindow's hideSingleWindow has run.
  busOn(TOPIC_BEFORE_CLOSE, (closedWin) => {
    if (closedWin && closedWin.getAttribute("group") === "amp") {
      queueMicrotask(refreshPanelToggleButtons);
    }
  });
  syncVolumeUI();
  setDisplayState("stopped");
  // Amp shortcuts are scoped to the Amp window via setKeyHandler:
  // they only fire while a window in the amp group is the active one,
  // which is what every other app already does. No global hijacking.
  const lead = /** @type {any} */ (playerLead());
  if (lead) lead.setKeyHandler(onPlayerKey);
}

function onPlayerKey(e) {
  if (e.metaKey || e.ctrlKey || e.altKey) return false;
  if (isTextInput(e)) return false;

  switch (e.key) {
    case " ":
      if (player.playing) playerPause();
      else playerPlay();
      return true;
    case "ArrowLeft":
      if (e.shiftKey) playerPrev();
      else if (isAudioMode()) seekTo(player.audioEl.currentTime - 5);
      else if (backend && player.midi) seekTo(backend.getPositionSec() - 5);
      return true;
    case "ArrowRight":
      if (e.shiftKey) playerNext();
      else if (isAudioMode()) seekTo(player.audioEl.currentTime + 5);
      else if (backend && player.midi) seekTo(backend.getPositionSec() + 5);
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

// File-opener entry point. Called by the registry's openFile adapter
// after the desktop / Filer double-click resolves a music file to the
// Amp creator/type. Two paths:
//   • Native MIDI (record carries `file:` for fetch, no kind) → the
//     FluidSynth pipeline.
//   • OS-dragged audio (kind='audio') → an <audio> element driven by
//     the same transport UI. MIDI state is torn down on switch.
export async function openFile(entry) {
  if (!entry) return;
  if (entry.kind === "audio") return openAudioEntry(entry);
  if (!entry.file) return;
  const item = {
    file: entry.file,
    title: entry.artist ? entry.artist + " · " + entry.title : entry.title,
  };
  return show().then(() => openAndPlay(item));
}

// Eject — opens the VFS file picker rooted at /Home/Music, lets the user
// pick a music/audio file, then routes it through openFile so the loaded
// track replaces whatever's currently playing.
async function openFilePicker() {
  const path = await pickPath({
    title: "Open Music",
    mode: "file",
    startPath: "/Home/Music",
    okLabel: "Open",
  });
  if (!path) return;
  let entry;
  try {
    entry = await vfsStat(path);
  } catch (e) {
    console.error("[amp] stat failed for", path, e);
    return;
  }
  if (!entry) return;
  // Match what file-opener.openEntry hands to openFile: include the VFS
  // path so OS-dragged audio entries can resolve back to readURL().
  return openFile({ ...entry, path });
}

// Bring up the Amp window and start playing an audio blob entry
// (mp3/wav/flac/ogg/m4a/opus). Reuses the existing transport UI by
// flipping the player into "audio mode" — playerPlay/Pause/Stop/seekTo
// dispatch to player.audioEl instead of the MIDI backend.
async function openAudioEntry(entry) {
  await show();
  // Stop any MIDI playback before swapping pipelines. playerStop also
  // tears down the progress + viz loops.
  playerStop();
  if (backend) {
    try {
      if (backend.stop) backend.stop();
    } catch {
      /* best-effort */
    }
  }
  player.midi = null;
  player.midiBuffer = null;
  player.skipToSec = 0;
  // Clear the sequencer canvas — it's MIDI-only and would otherwise
  // keep displaying the last track's notes.
  const seqRoot = byId("amp-sequencer");
  if (seqRoot) sequencer.resetMutes(seqRoot);

  if (!player.audioEl) {
    player.audioEl = createAudioElement();
    refreshCatToggleButton();
  }
  const { readURL } = await import("../../vfs/index.js");
  let url;
  try {
    url = await readURL(entry.path);
  } catch (e) {
    console.error("[amp] readURL failed:", e);
    return;
  }
  player.audioEl.src = url;
  player.currentItem = {
    file: entry.path,
    title: entry.title || entry.name || entry.origName || "Audio",
  };
  setNowPlaying(player.currentItem.title);
  refreshTrayLabel();
  await playerPlay();
}

// Build the singleton <audio> element wired to update the transport UI.
// Kept off-DOM — its only job is to be a programmatic playback handle.
function createAudioElement() {
  const el = new Audio();
  el.preload = "metadata";
  el.addEventListener("loadedmetadata", () => {
    const dur = el.duration || 0;
    trackSeek?.setMax(secondsToMs(dur));
    trackSeek?.setValue(0);
    updateTimeReadout(0);
  });
  el.addEventListener("timeupdate", () => {
    if (!trackSeek || trackSeek.isScrubbing()) return;
    trackSeek.setValue(secondsToMs(el.currentTime));
    updateTimeReadout(el.currentTime);
  });
  el.addEventListener("ended", () => {
    player.playing = false;
    byId("amp-play").style.display = "";
    byId("amp-pause").style.display = "none";
    setDisplayState("stopped");
    refreshTrayPlayingState();
    publishActivity();
  });
  return el;
}
