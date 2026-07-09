// Flick view (sdk/gui toolkit, DOM-free) — single playback shell driving
// pluggable backends. The window owns the title bar, stage, transport
// controls, and seek bar; the active backend owns the bytes and the render.
// Two backends today — `asciimation` (Simon Jansen's frame format) and
// `video` (any HTML5 <video>-decodable file dragged in from the OS).
//
// The backends are DOM-owning .js modules: they receive the stage/screen
// elements through the toolkit's hostEl escape hatch as opaque handles —
// the view itself never touches a DOM type.

import {
  Window,
  Box,
  Label,
  Button,
  Icon,
  CodeBlock,
  signal,
  computed,
  effect,
  accent,
  bgButton,
  bgWindow,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { createSeekBar } from "../../components/seek-bar.js";
import { storage } from "../../app-state.js";
import { readURL as vfsReadURL } from "../../vfs/index.js";
import { isMobile } from "../../mobile.js";
import { FRAME_ROWS } from "./asciimation.js";
import { createAsciimationBackend } from "./asciimation-backend.js";
import { createVideoBackend } from "./video-backend.js";

// Canonical ASCIImation viewport. Jansen's original player ran at a fixed
// 67×13 grid; locking the on-screen <pre> to those dimensions keeps content
// perfectly centered across frames whose lines vary in width.
const FRAME_COLS = 67;
const PROGRESS_MODE_KEY = "cb-flick-progress-mode"; // 'time' | 'frames'

const DEFAULT_TITLE = "Star Wars";
const DEFAULT_FILE = "movies/starwars";
const chrome40 = accent(0.4); // --flick-chrome
const ACCENT = "rgb(var(--c-accent))";

interface Backend {
  kind: string;
  load(spec: { file?: string; url?: string }): Promise<void>;
  play(): Promise<void> | void;
  pause(): void;
  seek(v: number): void;
  isPlaying(): boolean;
  getCurrentMs(): number;
  getDurationMs(): number;
  getSeekMax(): number;
  getSeekValue(): number;
  getFrameIdx?(): number;
  getFrameCount?(): number;
  dispose(): void;
}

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
  // Opaque element handles for the DOM-owning backends (hostEl escape hatch).
  let stageEl: unknown = null;
  let screenEl: unknown = null;

  // ── Stage ───────────────────────────────────────────────────────────
  const screen = new CodeBlock()
    .m(0)
    .color("#b6ffb6")
    // Courier is what Simon Jansen built ASCIImation in — Courier New (the
    // Windows-only fallback) renders a touch too stretched vertically per
    // his own FAQ, but it's closer than the system `monospace` default.
    .font("'Courier', 'Courier New', monospace")
    .lineHeight(1.0)
    .letterSpacing(0)
    .whiteSpace("pre")
    .align("left")
    .hostEl((el) => (screenEl = el));
  screen.bindHidden(computed(() => !screenShown.get()));

  const stage = new Box()
    .bg("#000")
    .flexRow()
    .items("center")
    .justify("center")
    .clip()
    .child(screen)
    .hostEl((el) => (stageEl = el));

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
  stage.onResize((w, h) => {
    stageW = w;
    stageH = h;
    fitFont(w, h);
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

  const playBtn = new Button()
    .minW(0)
    .h(22)
    .padY(0)
    .padX(10)
    .border(chrome40)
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
    .hover((s) => s.bg(accent(0.18)))
    .active((s) => s.bg(chrome40).color(bgWindow()))
    .onClick(() => cx.dispatch("toggle-play"));
  // is-playing face on the BASE layer so hover keeps winning (classic
  // specificity — same shape as groove's play button).
  playBtn.own(
    effect(() => {
      if (playing.get()) playBtn.bg(chrome40).color(bgWindow());
      else playBtn.bg(bgWindow()).color(ACCENT);
    }),
  );

  const transport = new Box()
    .flexRow()
    .items("center")
    .gap(8)
    .padY(6)
    .padX(8)
    .borderTop(chrome40)
    .bg(bgButton())
    .child(playBtn)
    .child(new Box().grow().flexRow().items("center").adoptEl(seek.el, { flex: "1" }))
    .child(
      new Label()
        .size(14)
        .color(accent(0.85))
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
    cx.chrome.setTitle(title || "Flick");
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

    // The opaque hostEl handles satisfy the backends' HTMLElement params via
    // `never` — the one cast shape that type-checks under BOTH configs (the
    // no-DOM gate has no HTMLElement to name; the strict dom config would
    // reject `unknown`).
    backend =
      kind === "asciimation"
        ? createAsciimationBackend({
            stage: stageEl as never,
            screen: screenEl as never,
            callbacks,
          })
        : createVideoBackend({ stage: stageEl as never, callbacks });

    try {
      if (kind === "asciimation") await backend.load({ file });
      else {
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
  const onPagehide = () => backend?.pause();
  globalThis.addEventListener("pagehide", onPagehide);

  setMessage("NO MOVIE LOADED");

  // ── Assembly ────────────────────────────────────────────────────────
  const root = new Window(cx.chrome)
    .fill()
    .bg(bgWindow())
    .minH(280)
    .child(stage.grow().minH(0))
    .child(transport.flexNone());
  // Mobile: drop the desktop min-width so the transport/seek chrome fits
  // the viewport (the ASCII frame stays centered+clipped in the stage).
  if (!isMobile()) root.minW(520);

  return {
    root,
    openFile,
    loadDefaultIfIdle,
    pause: () => backend?.pause(),
    cleanup: () => {
      globalThis.removeEventListener("pagehide", onPagehide);
      backend?.dispose();
      backend = null;
    },
  };
}

export function buildFlickView(chrome: WindowChrome): FlickView {
  const { openFile, loadDefaultIfIdle, pause, cleanup, dispose } = mountView(chrome, flickView);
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
