// Flick view (sdk/gui toolkit, DOM-free) — single playback shell driving
// pluggable backends. The window owns the title bar, stage, transport
// controls, and seek bar; the active backend owns the bytes and the render.
// Two backends today — `asciimation` (Simon Jansen's frame format) and
// `video` (any HTML5 <video>-decodable file dragged in from the OS).
//
// Both backends are DOM-free. The ASCIImation path writes semantic text into
// the legacy screen widget; video playback composes the retained VideoPlayer
// capability into a retained stage without exposing a native media element.

import {
  Box,
  Button,
  Icon,
  accentColor as accent,
  buttonColor as bgButton,
  windowColor as bgWindow,
  rgbColor as rgb,
  Style,
  Text,
} from "../../sdk/gui/toolkit.ts";
import { computed, signal } from "../../sdk/std/signal.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import { onPageHide } from "../../sdk/platform/lifecycle.ts";
import { createSeekBar } from "../../sdk/gui/seek-bar.ts";
import { storage } from "../../sdk/system/prefs/app-state.ts";
import { readURL as vfsReadURL } from "../../sdk/system/files.ts";
import { isMobile } from "../../sdk/system/environment.ts";
import { FRAME_ROWS } from "./asciimation.ts";
import { createAsciimationBackend } from "./asciimation-backend.ts";
import { createVideoBackend } from "./video-backend.ts";
import type { PlaybackBackend } from "./backend-types.ts";

// Canonical ASCIImation viewport. Jansen's original player ran at a fixed
// 67×13 grid; locking the on-screen <pre> to those dimensions keeps content
// perfectly centered across frames whose lines vary in width.
const FRAME_COLS = 67;
const PROGRESS_MODE_KEY = "yore-flick-progress-mode"; // 'time' | 'frames'

const DEFAULT_TITLE = "Star Wars";
const DEFAULT_FILE = "movies/starwars";
const chrome40 = accent(0.4); // --flick-window

type Backend = PlaybackBackend;

export interface FlickEntry {
  kind?: string;
  file?: string;
  path?: string;
  title?: string;
  name?: string;
  origName?: string;
  format?: string;
}

export interface FlickView {
  openFile(entry: FlickEntry): Promise<void>;
  loadDefaultIfIdle(): void;
  pause(): void;
  dispose(): void;
}

function formatTime(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) ms = 0;
  const total = Math.round(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

function flickView(
  cx: ViewCx,
): { root: Window } & Omit<FlickView, "dispose"> & { cleanup(): void } {
  let backend: Backend | null = null;
  let loading = false;
  let currentFile: string | undefined;
  let wasPlayingBeforeScrub = false;
  let progressMode = storage.get(PROGRESS_MODE_KEY) === "frames" ? "frames" : "time";
  const playing = signal(false);
  const progressText = signal("— / —");
  const screenShown = signal(true); // hidden while the video backend owns the stage
  // ── Stage ───────────────────────────────────────────────────────────
  const screen = new Text()
    .style("codeBlock")
    .m(0)
    .foreground(rgb(182, 255, 182))
    // Courier is what Simon Jansen built ASCIImation in — Courier New (the
    // Windows-only fallback) renders a touch too stretched vertically per
    // his own FAQ, but it's closer than the system `monospace` default.
    .classicMono()
    .lineHeight(1.0)
    .letterSpacing(0)
    .align("left");
  screen.bindHidden(computed(() => !screenShown.get()));

  const videoStage = new Box().fill();
  const videoMount = new Box().fill();
  videoMount.bindHidden(screenShown).child(videoStage);

  const stage = new Box()
    .background(rgb(0, 0, 0))
    .flexRow()
    .items("center")
    .justify("center")
    .clip()
    .children([screen, videoMount]);

  // Pick the largest font size that fits the canonical 67 × 13 frame box
  // into the stage, and lock the <pre>'s width to that box. Without the
  // explicit width, the pre would shrink to its widest per-frame line and
  // "centered" content would jitter horizontally between shots.
  function fitFont(w: number, h: number): void {
    if (backend && backend.kind !== "asciimation") return;
    if (!w || !h) return;
    // Monospace cell is roughly 0.6em × 1.0em. Reserve a small margin.
    const sizeByW = (w - 16) / (FRAME_COLS * 0.6);
    const sizeByH = (h - 16) / (FRAME_ROWS * 1.0);
    const px = Math.max(6, Math.min(28, Math.floor(Math.min(sizeByW, sizeByH))));
    screen.size(px).w(Math.round(FRAME_COLS * px * 0.6));
  }
  let stageW = 0;
  let stageH = 0;
  stage.onResize(({ width, height }) => {
    stageW = width;
    stageH = height;
    fitFont(width, height);
  });

  function setMessage(msg: string): void {
    screen.text(msg);
  }

  // ── Transport ───────────────────────────────────────────────────────
  const seek = createSeekBar({
    ariaLabel: "Seek",
    onScrubStart() {
      wasPlayingBeforeScrub = !!backend?.isPlaying();
      if (backend?.isPlaying()) backend.pause();
    },
    onScrub(v: number) {
      backend?.seek(v);
    },
    onScrubEnd() {
      if (wasPlayingBeforeScrub) void backend?.play();
    },
  });

  function updateProgress(): void {
    if (!backend) return;
    // Frame-counter readout is asciimation-only — the backend exposes
    // frame helpers only for that kind.
    if (progressMode === "frames" && backend.kind === "asciimation") {
      progressText.set(`${(backend.getFrameIdx?.() ?? 0) + 1} / ${backend.getFrameCount?.() ?? 0}`);
    } else {
      progressText.set(
        `${formatTime(backend.getCurrentMs())} / ${formatTime(backend.getDurationMs())}`,
      );
    }
  }

  function togglePlay(): void {
    if (!backend) return;
    if (backend.isPlaying()) backend.pause();
    else void backend.play();
  }

  function restart(): void {
    if (!backend) return;
    backend.seek(0);
    seek.setValue(0);
    updateProgress();
    void backend.play();
  }

  function toggleProgressMode(): void {
    progressMode = progressMode === "time" ? "frames" : "time";
    storage.set(PROGRESS_MODE_KEY, progressMode);
    updateProgress();
  }

  cx.action("toggle-play", togglePlay);
  cx.action("restart", restart);
  cx.bindKeys({ " ": "toggle-play", home: "restart" });

  // Standard button face (default hover/press wash); the is-playing
  // indicator uses the shared toolstate convention (Sheet/Write's
  // Bold/Italic pressed-down look), not a hand-rolled recipe — same
  // shape as groove's play button.
  const playBtn = new Button()
    .minW(0)
    .h(22)
    .padY(0)
    .padX(10)
    .size(14)
    .letterSpacing(0.04)
    .lineHeight(1)
    .flexRow()
    .gap(6)
    .tooltip("Play / Pause")
    .child(
      new Icon("play")
        .size(11)
        .lineHeight(1)
        .bindName(computed(() => (playing.get() ? "pause" : "play"))),
    )
    .bindSelected(playing)
    .selectedStyle(new Style().background(accent(0.22)).border(accent(0.7)))
    .onClick(() => {
      cx.dispatch("toggle-play");
    });

  const seekWrap = new Box().grow().flexRow().items("center").child(seek.grow());

  const transport = new Box()
    .flexRow()
    .items("center")
    .gap(8)
    .padY(6)
    .padX(8)
    .borderTop(chrome40)
    .background(bgButton())
    .child(playBtn)
    .child(seekWrap)
    .child(
      new Text()
        .size(14)
        .foreground(accent(0.85))
        .letterSpacing(0.04)
        .minW(96)
        .align("right")
        .tooltip("Click to toggle time / frames")
        .bindText(progressText)
        .onClick(toggleProgressMode),
    );

  // ── Loading ─────────────────────────────────────────────────────────

  // Swap the active backend (disposing the previous one) and load the next
  // track. Both asciimation and video paths converge here.
  async function openWithBackend(opts: {
    kind: string;
    title: string;
    file?: string;
    path?: string;
  }): Promise<void> {
    const { kind, title, file, path } = opts;
    backend?.dispose();
    backend = null;

    // Restore the ASCII screen (a previous video backend would have appended
    // its <video> next to the <pre>; the pre stays mounted, the <video> gets
    // removed on dispose).
    screenShown.set(true);

    loading = true;
    currentFile = file || path;
    cx.window.title(title || "Flick");
    setMessage("LOADING…");

    const callbacks = {
      onLoaded: () => {
        if (!backend) return;
        seek.setMax(backend.getSeekMax());
        seek.setValue(0);
        // The <pre> only matters for ASCIImation; hide for video so the
        // <video> fills the stage without an empty pre above it.
        screenShown.set(kind !== "video");
        if (kind === "asciimation") fitFont(stageW, stageH);
        updateProgress();
      },
      onProgress: () => {
        if (backend && !seek.isScrubbing()) seek.setValue(backend.getSeekValue());
        updateProgress();
      },
      onPlayingChange: (p: boolean) => playing.set(p),
    };

    backend =
      kind === "asciimation"
        ? createAsciimationBackend({ screen, callbacks })
        : createVideoBackend({ stage: videoStage, callbacks });

    try {
      if (kind === "asciimation") await backend.load({ file });
      else if (path != null) {
        const url = await vfsReadURL(path);
        await backend.load({ url });
      }
      await backend.play();
    } catch (err) {
      console.error("[flick] load failed:", err);
      setMessage("LOAD FAILED — " + ((err as Error).message || "unknown"));
      backend?.dispose();
      backend = null;
    } finally {
      loading = false;
    }
  }

  async function loadMovie(opts: { file: string; title: string; format: string }): Promise<void> {
    if (opts.file === currentFile && backend?.kind === "asciimation") {
      restart();
      return;
    }
    if (opts.format !== "asciimation") {
      setMessage("LOAD FAILED — unsupported movie format: " + opts.format);
      return;
    }
    await openWithBackend({ kind: "asciimation", title: opts.title, file: opts.file });
  }

  // File-opener entry point. Routes by kind to the matching backend:
  //   • kind='video' (OS-dragged mp4/webm) → video backend.
  //   • else (native asciimation in /Home/Movies) → asciimation backend.
  async function openFile(entry: FlickEntry): Promise<void> {
    if (!entry) return;
    if (entry.kind === "video") {
      await openWithBackend({
        kind: "video",
        title: entry.title || entry.name || entry.origName || "Video",
        path: entry.path,
      });
      return;
    }
    if (!entry.file) return;
    await loadMovie({
      file: entry.file,
      title: entry.title || entry.name || "Movie",
      format: entry.format || "asciimation",
    });
  }

  function loadDefaultIfIdle(): void {
    if (!backend && !loading) {
      void loadMovie({ file: DEFAULT_FILE, title: DEFAULT_TITLE, format: "asciimation" });
    }
  }

  // Pause when the page goes away (bfcache restore must not keep playing).
  const stopPageHide = onPageHide(() => backend?.pause());

  setMessage("NO MOVIE LOADED");

  // ── Assembly ────────────────────────────────────────────────────────
  const root = cx.window;
  root
    .fill()
    .background(bgWindow())
    .minH(280)
    .child(stage.grow().minH(0))
    .child(transport.flexNone());
  // Mobile: drop the desktop min-width so the transport/seek window fits
  // the viewport (the ASCII frame stays centered+clipped in the stage).
  if (!isMobile()) root.minW(520);

  return {
    root,
    openFile,
    loadDefaultIfIdle,
    pause: () => backend?.pause(),
    cleanup: () => {
      stopPageHide();
      backend?.dispose();
      backend = null;
    },
  };
}

export function buildFlickView(window: Window): FlickView {
  const { openFile, loadDefaultIfIdle, pause, cleanup, dispose } = mountView(window, flickView);
  return {
    openFile,
    loadDefaultIfIdle,
    pause,
    dispose: () => {
      cleanup();
      dispose();
    },
  };
}
