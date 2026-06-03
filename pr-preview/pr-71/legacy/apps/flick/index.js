// Flick — single playback shell driving pluggable backends. The window
// owns the title bar, stage, transport controls, and seek bar; the
// active backend owns the bytes and the render. Two backends today —
// `asciimation` (Simon Jansen's frame format, plus future .cast/.ttyrec/
// animated .ans) and `video` (any HTML5 <video>-decodable file dragged
// in from the OS).
//
// Backend interface (see asciimation-backend.js / video-backend.js):
//   load(spec) → resolves once metadata is known
//   play() / pause() / seek(v) / isPlaying()
//   getCurrentMs() / getDurationMs() / getSeekMax() / getSeekValue()
//   dispose()
//   Callbacks: onLoaded, onProgress, onPlayingChange — the backend
//   pings these instead of Flick polling.
//
// Single-instance window. Opening another movie retargets the existing
// window — same pattern as Player's main window.

import { importCss } from "../../css-import.js";
// Adopted into the window's shadow root by mountWindow (via the manifest's
// `styles`), not the global document — the window is isolated.
const styleSheet = importCss(import.meta.url, "./style.css");

import { showWindowGroup, hideWindowGroup, TOPIC_BEFORE_CLOSE } from "../../window-actions.js";
import { on as busOn } from "../../bus.js";
import { mountWindow } from "../../app-mount.js";
import { loadTemplate } from "../../template-loader.js";
import { FRAME_ROWS } from "./asciimation.js";
import { createAsciimationBackend } from "./asciimation-backend.js";
import { createVideoBackend } from "./video-backend.js";
import { createSeekBar } from "../../components/seek-bar.js";
import { tooltip } from "../../tooltip.js";
import { storage } from "../../app-state.js";
import { readURL as vfsReadURL } from "../../vfs/index.js";

// Canonical ASCIImation viewport. Jansen's original player ran at a
// fixed 67×13 grid; locking the on-screen <pre> to those dimensions
// keeps content perfectly centered across frames whose lines vary in
// width (the auto-sized pre would otherwise jitter left/right as
// shorter shots took the stage).
const FRAME_COLS = 67;
const PROGRESS_MODE_KEY = "cb-flick-progress-mode"; // 'time' | 'frames'

let f = null; // singleton state
let mountPromise = null;

const DEFAULT_TITLE = "Star Wars";
const DEFAULT_FILE = "movies/starwars";
const DEFAULT_FORMAT = "asciimation";

function isWinVisible(win) {
  return !win.classList.contains("minimized") && !win.dataset.closed;
}

export function isVisible() {
  return !!(f && f.win && isWinVisible(f.win));
}

export async function show() {
  await ensureWindow();
  showWindowGroup(f.win);
  if (!f.backend && !f.loading)
    loadMovie({
      file: DEFAULT_FILE,
      title: DEFAULT_TITLE,
      format: DEFAULT_FORMAT,
    });
}

export function hide() {
  if (f?.win) hideWindowGroup(f.win);
  f?.backend?.pause();
}

// File-opener entry point. Routes by kind to the matching backend:
//   • kind='video' (OS-dragged mp4/webm) → video backend.
//   • else (native asciimation in /Home/Movies) → asciimation backend.
export async function openFile(entry) {
  if (!entry) return;
  if (entry.kind === "video") {
    await ensureWindow();
    showWindowGroup(f.win);
    return openWithBackend({
      kind: "video",
      title: entry.title || entry.name || entry.origName || "Video",
      path: entry.path,
    });
  }
  if (!entry.file) return;
  await show();
  await loadMovie({
    file: entry.file,
    title: entry.title || entry.name || "Movie",
    format: entry.format || "asciimation",
  });
}

async function ensureWindow() {
  if (f) return mountPromise;
  f = {
    win: null,
    stage: null,
    screen: null,
    playBtn: null,
    progressEl: null,
    seek: null,
    currentTitle: null,
    currentFile: null,
    loading: false,
    wasPlayingBeforeScrub: false,
    progressMode: storage.get(PROGRESS_MODE_KEY, "time") === "frames" ? "frames" : "time",
    backend: null,
  };
  mountPromise = build();
  return mountPromise;
}

async function build() {
  f.win = await mountWindow({
    app: "flick",
    title: "Flick",
    label: "Flick",
    minimized: true,
    isolated: true,
    styles: [styleSheet],
    body: () => loadTemplate("legacy/apps/flick/template.html", "tpl-flick"),
  });

  const win = f.win;
  const root = /** @type {any} */ (win.$root);
  f.stage = root.querySelector(".flick-stage");
  f.screen = root.querySelector(".flick-screen");
  f.playBtn = root.querySelector('[data-act="play"]');
  f.progressEl = root.querySelector(".flick-progress");

  f.seek = createSeekBar({
    ariaLabel: "Seek",
    onScrubStart() {
      f.wasPlayingBeforeScrub = !!f.backend?.isPlaying();
      if (f.backend?.isPlaying()) f.backend.pause();
    },
    onScrub(v) {
      f.backend?.seek(v);
    },
    onScrubEnd() {
      if (f.wasPlayingBeforeScrub) f.backend?.play();
    },
  });
  root.querySelector(".flick-seek-slot").appendChild(f.seek.el);

  root.querySelector(".flick-transport").addEventListener("click", (e) => {
    const b = e.target.closest(".flick-btn");
    if (!b) return;
    if (b.dataset.act === "play") togglePlay();
    if (b.dataset.act === "restart") restart();
  });

  tooltip(f.playBtn, "Play / Pause");
  tooltip(f.progressEl, "Click to toggle time / frames");
  f.progressEl.addEventListener("click", toggleProgressMode);
  win.setKeyHandler((e) => {
    if (e.type !== "keydown") return;
    if (e.key === " ") {
      togglePlay();
      e.preventDefault();
    }
    if (e.key === "Home") {
      restart();
      e.preventDefault();
    }
  });

  // Refit the font when the stage resizes (window drag, dock change).
  if ("ResizeObserver" in window) {
    new ResizeObserver(() => fitFont()).observe(f.stage);
  }

  setMessage("NO MOVIE LOADED");
}

// ── Loading ─────────────────────────────────────────────────────────

async function loadMovie({ file, title, format }) {
  if (file === f.currentFile && f.backend?.kind === "asciimation") {
    restart();
    return;
  }
  if (format !== "asciimation") {
    setMessage("LOAD FAILED — unsupported movie format: " + format);
    return;
  }
  await openWithBackend({ kind: "asciimation", title, file });
}

// Swap the active backend (disposing the previous one) and load the
// next track. Both asciimation and video paths converge here.
async function openWithBackend(opts) {
  const { kind, title, file, path } = opts;
  f.backend?.dispose();
  f.backend = null;

  // Restore the ASCII screen (a previous video backend would have
  // appended its <video> next to the <pre>; the pre stays mounted, the
  // <video> gets removed on dispose).
  if (f.screen) f.screen.style.display = "";

  f.loading = true;
  f.currentFile = file || path;
  f.currentTitle = title;
  setWindowTitle(title);
  setMessage("LOADING…");

  const callbacks = {
    onLoaded: () => {
      const max = f.backend.getSeekMax();
      f.seek.setMax(max);
      f.seek.setValue(0);
      // The <pre> only matters for ASCIImation; hide for video so the
      // <video> fills the stage without an empty pre above it.
      if (f.screen) f.screen.style.display = kind === "video" ? "none" : "";
      if (kind === "asciimation") fitFont();
      updateProgress();
    },
    onProgress: () => {
      if (!f.seek.isScrubbing()) f.seek.setValue(f.backend.getSeekValue());
      updateProgress();
    },
    onPlayingChange: (p) => setPlayIcon(p),
  };

  if (kind === "asciimation") {
    f.backend = createAsciimationBackend({ stage: f.stage, screen: f.screen, callbacks });
  } else {
    f.backend = createVideoBackend({ stage: f.stage, callbacks });
  }

  try {
    if (kind === "asciimation") await f.backend.load({ file });
    else {
      const url = await vfsReadURL(path);
      await f.backend.load({ url });
    }
    await f.backend.play();
  } catch (err) {
    console.error("[flick] load failed:", err);
    setMessage("LOAD FAILED — " + (err.message || "unknown"));
    f.backend?.dispose();
    f.backend = null;
  } finally {
    f.loading = false;
  }
}

function setWindowTitle(title) {
  if (!f.win) return;
  f.win.setTitle(title || "Flick");
}

// ── Playback ────────────────────────────────────────────────────────

function togglePlay() {
  if (!f.backend) return;
  if (f.backend.isPlaying()) f.backend.pause();
  else f.backend.play();
}

function restart() {
  if (!f.backend) return;
  f.backend.seek(0);
  f.seek.setValue(0);
  updateProgress();
  f.backend.play();
}

// ── Render ──────────────────────────────────────────────────────────

function setMessage(msg) {
  if (f.screen) f.screen.textContent = msg;
}

function setPlayIcon(playing) {
  if (!f.playBtn) return;
  f.playBtn.classList.toggle("is-playing", playing);
  const icon = f.playBtn.querySelector(".flick-play-icon");
  if (icon) icon.className = "flick-play-icon px-icon " + (playing ? "px-pause" : "px-play");
}

function updateProgress() {
  if (!f.progressEl || !f.backend) return;
  // Frame-counter readout is asciimation-only — the backend exposes
  // frame helpers only for that kind.
  if (f.progressMode === "frames" && f.backend.kind === "asciimation") {
    f.progressEl.textContent = `${f.backend.getFrameIdx() + 1} / ${f.backend.getFrameCount()}`;
  } else {
    const cur = f.backend.getCurrentMs();
    const tot = f.backend.getDurationMs();
    f.progressEl.textContent = `${formatTime(cur)} / ${formatTime(tot)}`;
  }
}

function toggleProgressMode() {
  f.progressMode = f.progressMode === "time" ? "frames" : "time";
  storage.set(PROGRESS_MODE_KEY, f.progressMode);
  updateProgress();
}

function formatTime(ms) {
  if (!Number.isFinite(ms) || ms < 0) ms = 0;
  const total = Math.round(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

// Pick the largest font size that fits the canonical 67 × 13 frame box
// into the stage, and lock the <pre>'s width to that box. Without the
// explicit width, the pre would shrink to its widest per-frame line and
// "centered" content would jitter horizontally between shots.
function fitFont() {
  // The ResizeObserver keeps firing after the window's been torn down
  // (f reset to null by quit()), so guard the singleton too.
  if (!f || !f.stage || !f.screen) return;
  if (f.backend && f.backend.kind !== "asciimation") return;
  const box = f.stage.getBoundingClientRect();
  if (!box.width || !box.height) return;
  // Monospace cell is roughly 0.6em × 1.0em. Reserve a small margin.
  const sizeByW = (box.width - 16) / (FRAME_COLS * 0.6);
  const sizeByH = (box.height - 16) / (FRAME_ROWS * 1.0);
  const px = Math.max(6, Math.min(28, Math.floor(Math.min(sizeByW, sizeByH))));
  f.screen.style.fontSize = px + "px";
  f.screen.style.width = Math.round(FRAME_COLS * px * 0.6) + "px";
}

// ── Lifecycle ──────────────────────────────────────────────────────

busOn(TOPIC_BEFORE_CLOSE, (win) => {
  if (f?.win === win) f.backend?.pause();
});

window.addEventListener("pagehide", () => {
  f?.backend?.pause();
});

export function onQuit() {
  f?.backend?.dispose();
  f = null;
  mountPromise = null;
}
