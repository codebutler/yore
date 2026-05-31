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

import { createMutable, onCleanup } from "solid-js";
import { defineApp, VStack, Box, Button, Icon } from "pc-ui";
import { resolveIconUrl } from "../../lib/pc-ui-recipes/icon.js";
import { activeWin } from "../../lib/pc-ui-dom/active-win.js";

import { on as busOn } from "../../bus.js";
import { TOPIC_BEFORE_CLOSE } from "../../window-actions.js";
import { FRAME_ROWS } from "./asciimation.js";
import { createAsciimationBackend } from "./asciimation-backend.js";
import { createVideoBackend } from "./video-backend.js";
import { SeekBar } from "../../lib/pc-ui-dom/widgets/seek-bar.js";
import { tooltip } from "../../tooltip.js";
import { storage } from "../../app-state.js";
import { readURL as vfsReadURL } from "../../vfs/index.js";

// Was `.flick-body`. The grid + min sizes drive the whole window's layout.
const FLICK_CHROME = "rgb(var(--c-accent) / 0.4)";
const FLICK_CHROME_SOFT = "rgb(var(--c-accent) / 0.18)";
const bodyStyle = {
  display: "grid",
  gridTemplateRows: "1fr auto",
  width: "100%",
  height: "100%",
  minWidth: 520,
  minHeight: 280,
  background: "var(--bg-window)",
  boxSizing: "border-box",
};
const stageStyle = {
  background: "#000",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  overflow: "hidden",
};
const screenStyle = {
  margin: 0,
  color: "#b6ffb6",
  // Courier is what Simon Jansen built ASCIImation in.
  fontFamily: "'Courier', 'Courier New', monospace",
  lineHeight: 1.0,
  letterSpacing: 0,
  whiteSpace: "pre",
  textAlign: "left",
  // width + font-size are set inline from JS to lock the screen at the
  // canonical 67-col × 13-row frame box.
};
const transportStyle = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  padding: "6px 8px",
  borderTop: `1px solid ${FLICK_CHROME}`,
  background: "var(--bg-button)",
};
// Was `.flick-btn`. Playing-state branch toggles via inline mutation below
// (no nested `&.is-playing` rule — we drive bg/color imperatively to avoid
// adding another class to the button host).
const btnStyle = {
  height: 22,
  padding: "0 10px",
  border: `1px solid ${FLICK_CHROME}`,
  background: "var(--bg-window)",
  color: "rgb(var(--c-accent))",
  fontFamily: "'VT323', monospace",
  fontSize: 14,
  letterSpacing: "0.04em",
  lineHeight: 1,
  cursor: "var(--cursor-pointer)",
  display: "inline-flex",
  alignItems: "center",
  gap: 6,
  "&:hover": { background: FLICK_CHROME_SOFT },
  "&:active": { background: FLICK_CHROME, color: "var(--bg-window)" },
};
const seekSlotStyle = {
  flex: 1,
  display: "flex",
  alignItems: "center",
  "& .cb-seek": { flex: 1 },
};
const progressStyle = {
  fontFamily: "'VT323', monospace",
  fontSize: 14,
  color: "rgb(var(--c-accent) / 0.85)",
  letterSpacing: "0.04em",
  minWidth: 96,
  textAlign: "right",
};

// Canonical ASCIImation viewport. Jansen's original player ran at a
// fixed 67×13 grid; locking the on-screen <pre> to those dimensions
// keeps content perfectly centered across frames whose lines vary in
// width (the auto-sized pre would otherwise jitter left/right as
// shorter shots took the stage).
const FRAME_COLS = 67;
const PROGRESS_MODE_KEY = "cb-flick-progress-mode";
const DEFAULT_TITLE = "Star Wars";
const DEFAULT_FILE = "movies/starwars";
const DEFAULT_FORMAT = "asciimation";

// Module-level api handle. defineApp owns the show/hide cycle but its
// create() instance doesn't surface openFile/openUrl natively — the
// component fills these on mount so the wrapped create() below can
// forward through to the live backend.
/** @type {any} */
let _exposedApi = {};

function Flick() {
  const win = activeWin.current;

  const state = createMutable({
    currentTitle: /** @type {string | null} */ (null),
    currentFile: /** @type {string | null} */ (null),
    loading: false,
    playing: false,
    progressMode: storage.get(PROGRESS_MODE_KEY, "time") === "frames" ? "frames" : "time",
  });

  /** @type {HTMLElement | null} */
  let stageEl = null;
  /** @type {HTMLElement | null} */
  let screenEl = null;
  /** @type {HTMLButtonElement | null} */
  let playBtnEl = null;
  /** @type {HTMLElement | null} */
  let playIconEl = null;
  /** @type {HTMLElement | null} */
  let progressEl = null;
  /** @type {ReturnType<typeof SeekBar> | null} */
  let seek = null;
  /** @type {any} */
  let backend = null;
  let wasPlayingBeforeScrub = false;

  function setMessage(msg) {
    if (screenEl) screenEl.textContent = msg;
  }

  function setPlayIcon(playing) {
    state.playing = playing;
    if (!playBtnEl) return;
    // Was `.flick-play.is-playing { background, color }` — apply inline
    // since the button doesn't have a per-state class anymore.
    if (playing) {
      playBtnEl.style.background = FLICK_CHROME;
      playBtnEl.style.color = "var(--bg-window)";
    } else {
      playBtnEl.style.background = "var(--bg-window)";
      playBtnEl.style.color = "rgb(var(--c-accent))";
    }
    // Captured at render time below — `playIconEl` is the Icon's <span>.
    const icon = playIconEl;
    if (!icon) return;
    const url = resolveIconUrl(playing ? "pixelarticons/v1:pause" : "play");
    icon.style.maskImage = `url(${url})`;
    icon.style.webkitMaskImage = `url(${url})`;
  }

  function updateProgress() {
    if (!progressEl || !backend) return;
    if (state.progressMode === "frames" && backend.kind === "asciimation") {
      progressEl.textContent = `${backend.getFrameIdx() + 1} / ${backend.getFrameCount()}`;
    } else {
      const cur = backend.getCurrentMs();
      const tot = backend.getDurationMs();
      progressEl.textContent = `${formatTime(cur)} / ${formatTime(tot)}`;
    }
  }

  function toggleProgressMode() {
    state.progressMode = state.progressMode === "time" ? "frames" : "time";
    storage.set(PROGRESS_MODE_KEY, state.progressMode);
    updateProgress();
  }

  function togglePlay() {
    if (!backend) return;
    if (backend.isPlaying()) backend.pause();
    else backend.play();
  }

  function restart() {
    if (!backend) return;
    backend.seek(0);
    seek?.setValue(0);
    updateProgress();
    backend.play();
  }

  // Pick the largest font size that fits the canonical 67 × 13 frame box
  // into the stage, and lock the <pre>'s width to that box. Without the
  // explicit width, the pre would shrink to its widest per-frame line and
  // "centered" content would jitter horizontally between shots.
  function fitFont() {
    if (!stageEl || !screenEl) return;
    if (backend && backend.kind !== "asciimation") return;
    const box = stageEl.getBoundingClientRect();
    if (!box.width || !box.height) return;
    const sizeByW = (box.width - 16) / (FRAME_COLS * 0.6);
    const sizeByH = (box.height - 16) / (FRAME_ROWS * 1.0);
    const px = Math.max(6, Math.min(28, Math.floor(Math.min(sizeByW, sizeByH))));
    screenEl.style.fontSize = px + "px";
    screenEl.style.width = Math.round(FRAME_COLS * px * 0.6) + "px";
  }

  // Swap the active backend (disposing the previous one) and load the
  // next track. Both asciimation and video paths converge here.
  async function openWithBackend(opts) {
    const { kind, title, file, path } = opts;
    backend?.dispose();
    backend = null;

    // Restore the ASCII screen (a previous video backend would have
    // appended its <video> next to the <pre>; the pre stays mounted, the
    // <video> gets removed on dispose).
    if (screenEl) screenEl.style.display = "";

    state.loading = true;
    state.currentFile = file || path || null;
    state.currentTitle = title || null;
    if (win) /** @type {any} */ (win).setTitle?.(title || "Flick");
    setMessage("LOADING…");

    const callbacks = {
      onLoaded: () => {
        if (!seek || !backend) return;
        const max = backend.getSeekMax();
        seek.setMax(max);
        seek.setValue(0);
        if (screenEl) screenEl.style.display = kind === "video" ? "none" : "";
        if (kind === "asciimation") fitFont();
        updateProgress();
      },
      onProgress: () => {
        if (!seek || !backend) return;
        if (!seek.isScrubbing()) seek.setValue(backend.getSeekValue());
        updateProgress();
      },
      onPlayingChange: (p) => setPlayIcon(p),
    };

    if (kind === "asciimation") {
      backend = createAsciimationBackend({ stage: stageEl, screen: screenEl, callbacks });
    } else {
      backend = createVideoBackend({ stage: stageEl, callbacks });
    }

    try {
      if (kind === "asciimation") await backend.load({ file });
      else {
        const url = await vfsReadURL(path);
        await backend.load({ url });
      }
      await backend.play();
    } catch (err) {
      console.error("[flick] load failed:", err);
      setMessage("LOAD FAILED — " + (/** @type {any} */ (err).message || "unknown"));
      backend?.dispose();
      backend = null;
    } finally {
      state.loading = false;
    }
  }

  async function loadMovie({ file, title, format }) {
    if (file === state.currentFile && backend?.kind === "asciimation") {
      restart();
      return;
    }
    if (format !== "asciimation") {
      setMessage("LOAD FAILED — unsupported movie format: " + format);
      return;
    }
    await openWithBackend({ kind: "asciimation", title, file });
  }

  async function loadDefault() {
    if (!backend && !state.loading) {
      await loadMovie({ file: DEFAULT_FILE, title: DEFAULT_TITLE, format: DEFAULT_FORMAT });
    }
  }

  // Expose to the wrapped create() for openFile/openUrl/show-defaults.
  _exposedApi = { loadMovie, openWithBackend, loadDefault, pauseBackend: () => backend?.pause() };
  onCleanup(() => {
    backend?.dispose();
    backend = null;
    _exposedApi = {};
  });

  const unsubClose = busOn(TOPIC_BEFORE_CLOSE, (closingWin) => {
    if (closingWin === win) backend?.pause();
  });
  const onPageHide = () => backend?.pause();
  window.addEventListener("pagehide", onPageHide);
  onCleanup(() => {
    unsubClose?.();
    window.removeEventListener("pagehide", onPageHide);
  });

  // After the seek-bar mount: install ResizeObserver so the font refits
  // when the stage geometry changes (window drag / dock toggle).
  function installResizeObserver() {
    if (!("ResizeObserver" in window) || !stageEl) return;
    const ro = new ResizeObserver(() => fitFont());
    ro.observe(stageEl);
    onCleanup(() => ro.disconnect());
  }

  if (win) {
    /** @type {any} */ (win).setKeyHandler((e) => {
      if (e.type !== "keydown") return false;
      if (e.key === " ") {
        togglePlay();
        e.preventDefault();
        return true;
      }
      if (e.key === "Home") {
        restart();
        e.preventDefault();
        return true;
      }
      return false;
    });
    onCleanup(() => /** @type {any} */ (win).setKeyHandler?.(null));
  }

  // Icon node captured by ref so setPlayIcon can swap its mask-image.
  // Per-icon styling — was `.flick-play-icon { font-size: 11px }` — is
  // applied via the ref since Icon's API doesn't surface `style:`.
  const playIcon = Icon({
    name: "play",
    size: 11,
    ref: (el) => {
      playIconEl = el;
      el.style.fontSize = "11px";
      el.style.lineHeight = "1";
    },
  });
  return VStack(
    { style: bodyStyle },
    Box(
      {
        style: stageStyle,
        ref: (el) => {
          stageEl = el;
          installResizeObserver();
        },
      },
      Box({
        style: screenStyle,
        "aria-hidden": "true",
        ref: (el) => {
          screenEl = /** @type {any} */ (el);
          setMessage("NO MOVIE LOADED");
        },
      }),
    ),
    Box(
      { style: transportStyle },
      Button({
        style: btnStyle,
        onClick: () => togglePlay(),
        ariaLabel: "Play / Pause",
        ref: (el) => {
          playBtnEl = /** @type {any} */ (el);
          tooltip(playBtnEl, "Play / Pause");
        },
        label: playIcon,
      }),
      Box({
        style: seekSlotStyle,
        ref: (slot) => {
          seek = SeekBar({
            ariaLabel: "Seek",
            onScrubStart() {
              wasPlayingBeforeScrub = !!backend?.isPlaying();
              if (backend?.isPlaying()) backend.pause();
            },
            onScrub(v) {
              backend?.seek(v);
            },
            onScrubEnd() {
              if (wasPlayingBeforeScrub) backend?.play();
            },
          });
          slot.appendChild(seek.el);
        },
      }),
      Box({
        style: progressStyle,
        "aria-live": "off",
        ref: (el) => {
          progressEl = el;
          tooltip(el, "Click to toggle time / frames");
          el.addEventListener("click", toggleProgressMode);
          el.textContent = "— / —";
        },
      }),
    ),
  );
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

const factory = defineApp({
  id: "flick",
  title: "Flick",
  component: Flick,
});

// Wrap defineApp's create() to add openFile (file-opener.js dispatches
// here for movies / videos) and to load the default ASCIImation on the
// first show().
export function create() {
  const inst = factory.create();
  const origShow = inst.show;
  const wrapped = {
    ...inst,
    show: async () => {
      await origShow();
      await _exposedApi.loadDefault?.();
    },
    openFile: async (entry) => {
      if (!entry) return;
      if (entry.kind === "video") {
        await origShow();
        return _exposedApi.openWithBackend?.({
          kind: "video",
          title: entry.title || entry.name || entry.origName || "Video",
          path: entry.path,
        });
      }
      if (!entry.file) return;
      await origShow();
      await _exposedApi.loadMovie?.({
        file: entry.file,
        title: entry.title || entry.name || "Movie",
        format: entry.format || "asciimation",
      });
    },
    hide: () => {
      _exposedApi.pauseBackend?.();
      inst.hide();
    },
  };
  return wrapped;
}
