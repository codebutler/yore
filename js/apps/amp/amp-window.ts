// amp-window.ts — Amp's DOM-free driver. The toolkit views (view.ts) build the
// chrome as widgets (transport buttons, sliders, toggles, the display grid)
// and hand this file the empty host boxes for the surfaces that are
// irreducibly imperative: the now-playing marquee, the shared seek-bar
// component, the spectrum visualizer canvas + its rAF feedback loop, the
// Winamp-style drag-to-reorder playlist, and the two-pane sequencer
// (delegated to sequencer.ts's mountSequencer). #807 DOM-free port: every DOM
// write here uses native DOM/`CanvasEl` inside this existing driver — no
// `document`/`window` reads, no `.raw`, no DOM type names. Registered in
// tsconfig.nodom.json (es2022+webworker lib). Also owns the two CSS
// adoptions the toolkit can't express: the cluster CHROME (light-DOM host
// selectors, adopted GLOBALLY) and the surface BODY styles + keyframes
// (adopted into each window's shadow root).

import {
  mountToDocumentBody,
  fontsReady,
  setBodyCursor,
  type Host,
  adoptMicroSheet,
  onElementDelegated,
  onElementDrag,
  childUnderPoint,
} from "../../../sdk/platform/dom.ts";
import { createCanvas, type CanvasEl } from "../../../sdk/platform/canvas.ts";
import { ditherPattern } from "../../../sdk/gui/dither.ts";
import { prefersDark } from "../../../sdk/gui/toolkit.ts";
import { hasAnalysers, readFrequencyData, readWaveData } from "../../../sdk/platform/audio.ts";
import { createSeekBar } from "../../components/seek-bar.ts";
import { mountSequencer, type SequencerHandle, type SequencerMidi } from "./sequencer.ts";
import type { AmpStore, VizMode } from "./store.ts";
import type { Track } from "./amp-model.ts";

// MIDI payload from js/midi-playback.js (checkJs:false — opaque here); cast
// once to sequencer.ts's SequencerMidi at the one call site that reaches in.
type MidiData = unknown;

// ── CSS: cluster CHROME (global) ─────────────────────────────────────────────
// Light-DOM host selectors on the window frame — outside every shadow root, so
// they MUST be adopted into the document (a shadow-adopted sheet can't reach a
// sibling of its host). The classic compact-titlebar block that used to live
// here (14px bar / 8px buttons / 11px title on every cluster member) is GONE:
// WindowSurface resolves titlebar metrics INLINE at construction, so a
// stylesheet override of any specificity can never shrink them — the cluster
// windows now mount with `compact: true` instead (index.ts), which yields the
// exact same metrics through the surface's own compact mode. What remains is
// what a mount opt can't express: subordinate windows regain their × (the
// generic cluster chrome in window-surface.ts's FRAME_CSS hides all
// subordinate window buttons — the cluster minimizes as a unit through the
// lead — but each Amp panel dismisses individually; same specificity as the
// hide rule, this sheet is adopted later so it wins), and the mobile Viz
// separator tint (overrides window-surface.ts's generic `[group="amp"]`
// mobile border).
const CLUSTER_CHROME_CSS = `
.yore-window[group="amp"]:not([group-lead]) yore-close {
  display: block;
}
html.mobile .yore-window[app="amp"][name="Viz"] {
  border-top-color: rgb(var(--c-accent) / 0.55) !important;
}
`;

// ── CSS: surface BODY styles (per shadow root) ───────────────────────────────
// The driver-owned surfaces (viz canvas, sequencer two-pane, playlist rows, the
// now-playing marquee) with their keyframes. Bare selectors — adopted into the
// window's shadow root, which IS the scope. Ported from the classic style.css
// body rules; hardcoded per-app dark overrides dropped (the tokens flip).
const BODY_CSS = `
.amp-viz {
  display: block; width: 100%; height: 100%; border: none;
  background: rgb(var(--c-accent) / 0.05); image-rendering: pixelated;
}
:host([mobile]) .amp-viz { background: rgb(var(--c-accent) / 0.18); }

.amp-now-playing {
  font-family: "Bitcount Single Ink", "VT323", monospace;
  font-size: 16px; line-height: 1.1; text-align: left;
  color: rgb(var(--c-fg) / 0.9);
  overflow: hidden; white-space: nowrap; width: 100%;
}
.amp-now-playing-text { display: inline-block; will-change: transform; }
.amp-now-playing.is-overflowing .amp-now-playing-text {
  animation: amp-now-playing-ticker var(--scroll-duration, 12s)
    steps(var(--scroll-steps, 30)) infinite;
}
@keyframes amp-now-playing-ticker {
  from { transform: translateX(0); }
  to { transform: translateX(calc(-1 * var(--scroll-distance, 0px))); }
}

.amp-sequencer {
  display: flex; flex-direction: row; position: relative;
  height: 100%; width: 100%; overflow: hidden;
  color: rgb(var(--c-fg) / 0.85);
}
.amp-sequencer-labels {
  flex: 0 0 auto; width: 90px; overflow: hidden;
  border-right: 1px solid rgb(var(--c-accent) / 0.25);
  background: rgb(var(--c-accent) / 0.06);
  font-family: "VT323", monospace; font-size: 12px;
}
.seq-track-label {
  display: flex; align-items: center; gap: 6px; padding: 0 6px;
  box-sizing: border-box; color: rgb(var(--c-fg) / 0.85);
}
.seq-track-label.is-muted { color: rgb(var(--c-fg) / 0.45); }
.seq-track-dot {
  flex: 0 0 auto; width: 10px; height: 10px; border-radius: 50%;
  background: var(--seq-track-color, rgb(var(--c-accent)));
  border: 1px solid transparent; cursor: var(--cursor-pointer);
}
.seq-track-label.is-muted .seq-track-dot {
  background: transparent; border-color: var(--seq-track-color, rgb(var(--c-accent)));
}
.seq-track-name {
  flex: 1 1 auto; min-width: 0; white-space: nowrap;
  overflow: hidden; text-overflow: ellipsis;
}
.seq-track-cat { display: none; }
.seq-track-label.has-cat .seq-track-cat { display: inline-block; }
.amp-sequencer-scroll {
  flex: 1 1 auto; min-width: 0; overflow: auto;
  background: rgb(var(--c-accent) / 0.03); scrollbar-width: none;
}
.amp-sequencer-scroll::-webkit-scrollbar { display: none; }
.amp-sequencer-canvas { display: block; }
.amp-sequencer-playhead {
  position: absolute; top: 0; bottom: 0; width: 1px;
  background: rgba(220, 60, 60, 0.95); pointer-events: none;
}

.amp-playlist {
  list-style: none; margin: 0; padding: 0; border: none;
  background: rgb(var(--c-accent) / 0.04);
  font-family: "VT323", monospace; font-size: 14px;
  overflow-y: auto; height: 100%; min-height: 0;
}
.amp-playlist-item {
  display: flex; align-items: center; gap: 8px; padding: 3px 8px;
  cursor: var(--cursor-pointer); color: rgb(var(--c-fg) / 0.75);
  border-bottom: 1px dashed rgb(var(--c-accent) / 0.15);
}
.amp-playlist-item:last-child { border-bottom: none; }
.amp-playlist-item:hover { background: rgb(var(--c-accent) / 0.08); }
.amp-playlist-item.is-current {
  background: rgb(var(--c-accent) / 0.18); color: rgb(var(--c-fg) / 1);
}
.amp-playlist-item.is-dragging {
  pointer-events: none; background: rgb(var(--c-accent) / 0.28);
  outline: 1px solid rgb(var(--c-accent) / 0.7); outline-offset: -1px;
}
.amp-playlist-num { color: rgb(var(--c-fg) / 0.45); min-width: 22px; text-align: right; }
.amp-playlist-title {
  flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.amp-playlist-status {
  flex: 0 0 auto; min-width: 12px; text-align: right;
  color: rgb(var(--c-fg) / 0.55); font-size: 12px;
}
.amp-playlist-item.is-loading .amp-playlist-status::before {
  content: ""; display: inline-block; width: 1em; height: 1em;
  vertical-align: -0.125em; background-color: currentColor;
  mask: url(img/icons/pixelarticons/more-horizontal.svg) center/contain no-repeat;
  -webkit-mask: url(img/icons/pixelarticons/more-horizontal.svg) center/contain no-repeat;
  animation: amp-loading-pulse 0.9s ease-in-out infinite;
}
@keyframes amp-loading-pulse {
  0%, 100% { opacity: 0.25; } 50% { opacity: 1; }
}

/* Compact scrollbars across the cluster. A light-DOM host selector like
   \`.yore-window[group]:not([group-lead]) ::-webkit-scrollbar\` can't reach our
   shadow-rooted bodies (the body lives in yore-body's shadow root), so the
   panels regress to the default 16px scrollbar without this. Restate it
   scoped to :host — the yore-body shadow host — so it applies inside every
   Amp window's shadow root this sheet is adopted into. */
:host ::-webkit-scrollbar {
  width: 10px;
  height: 10px;
}
:host ::-webkit-scrollbar-button:vertical:start:decrement,
:host ::-webkit-scrollbar-button:vertical:end:increment {
  height: 10px;
}
:host ::-webkit-scrollbar-button:horizontal:start:decrement,
:host ::-webkit-scrollbar-button:horizontal:end:increment {
  width: 10px;
}
`;

let chromeAdopted = false;
export function adoptClusterChrome(): void {
  if (chromeAdopted) return;
  chromeAdopted = true;
  // CLUSTER_CHROME_CSS targets OTHER windows' light-DOM chrome (sibling
  // .yore-window frames), so it must land in `document.adoptedStyleSheets`,
  // not any one shadow root. Mount a throwaway marker into document.body
  // (adoptMicroSheet resolves an element's root to `document` once it's
  // actually connected there), adopt, then unmount it — the sheet stays
  // adopted regardless of the marker's own lifetime.
  const marker = document.createElement("div");
  const unmount = mountToDocumentBody(marker);
  adoptMicroSheet(marker, CLUSTER_CHROME_CSS);
  unmount();
}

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
  attachNowPlaying(host: Host): void;
  attachSeek(host: Host): void;
  attachViz(host: Host): void;
  attachPlaylist(host: Host): void;
  attachSequencer(host: Host): void;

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

  seqInit(midi: MidiData): void;
  seqTick(sec: number): void;
  seqReset(): void;
  seqSetCatChannels(channels: number[]): void;
  seqRelayout(): void;

  teardown(): void;
}

export function createAmpDriver(store: AmpStore, cb: AmpDriverCallbacks): AmpDriver {
  // Hosts / built surfaces. `nowPlayingHost` is the OPAQUE `.hostEl()` handout
  // (the marquee box itself is the styled/measured surface, so the driver marks
  // it up through the platform's host helpers rather than unwrapping it);
  // `nowPlayingText` is the one child span it owns.
  let nowPlayingHost: Host | null = null;
  let nowPlayingText: HTMLElement | null = null;
  let vizCanvas: CanvasEl | null = null;
  let playlistEl: HTMLElement | null = null;
  let seqHandle: SequencerHandle | null = null;
  let seek: ReturnType<typeof createSeekBar> | null = null;

  // Viz feedback buffer (device-px backing size tracked ourselves — CanvasEl
  // doesn't expose the current backing width/height, only writes) + bar peaks.
  let vizBuffer: CanvasEl | null = null;
  let vizBackingW = 0;
  let vizBackingH = 0;
  let rafId = 0;
  let barPeaks: Float32Array | null = null;
  let barPeakVel: Float32Array | null = null;
  let barPeakHold: Uint8Array | null = null;

  // Right-click anywhere over a driven surface opens the backend menu. Takes
  // the OPAQUE host handle — all four surfaces wire it identically.
  function wireContextMenu(hostEl: Host): void {
    hostEl.onDelegated("contextmenu", (_target, e) => {
      if (store.audioMode.get()) return;
      e.preventDefault();
      cb.onBackendMenu(e.x, e.y);
    });
  }

  // ── now-playing marquee ─────────────────────────────────────────────────
  function attachNowPlaying(hostEl: Host): void {
    hostEl.adoptSheet(BODY_CSS);
    hostEl.addClass("amp-now-playing");
    nowPlayingHost = hostEl;
    wireContextMenu(hostEl);
  }

  function setNowPlaying(text: string): void {
    const host = nowPlayingHost;
    if (!host) return;
    // Replace the single text span (rather than mutating it) so the marquee
    // keyframe animation restarts from the top on every track change — the
    // pre-port clearChildren()+fresh-span behavior.
    nowPlayingText?.remove();
    const span = document.createElement("span");
    span.classList.add("amp-now-playing-text");
    span.textContent = text;
    host.mount(span);
    nowPlayingText = span;
    const measure = (): void => {
      const singleW = span.scrollWidth;
      if (singleW <= host.clientWidth() + 2) {
        host.toggleClass("is-overflowing", false);
        return;
      }
      span.textContent = text + NOW_PLAYING_SEPARATOR;
      const unitW = span.scrollWidth;
      span.textContent = text + NOW_PLAYING_SEPARATOR + text + NOW_PLAYING_SEPARATOR;
      host.toggleClass("is-overflowing", true);
      const charCount = (text + NOW_PLAYING_SEPARATOR).length;
      host.style("--scroll-distance", unitW + "px");
      host.style("--scroll-steps", String(charCount));
      host.style("--scroll-duration", (charCount * STEP_MS) / 1000 + "s");
    };
    fontsReady().then(() => requestAnimationFrame(measure));
  }

  // ── seek bar ────────────────────────────────────────────────────────────
  function attachSeek(hostEl: Host): void {
    seek = createSeekBar({
      ariaLabel: "Track position",
      onScrub: (ms: number) => cb.onSeek(ms * 0.001),
    });
    seek.mountInto(hostEl);
  }

  // ── playlist ────────────────────────────────────────────────────────────
  function attachPlaylist(hostEl: Host): void {
    hostEl.adoptSheet(BODY_CSS);
    hostEl.addClass("amp-body--playlist");
    hostEl.style("height", "100%");
    hostEl.style("min-height", "0");
    const ol = document.createElement("ol");
    ol.classList.add("amp-playlist");
    hostEl.mount(ol);
    playlistEl = ol;
    wireContextMenu(hostEl);
    renderPlaylist();
  }

  function renderPlaylist(): void {
    const list = playlistEl;
    if (!list) return;
    list.replaceChildren();
    store.library.forEach((item, i) => {
      const li = document.createElement("li");
      li.classList.add("amp-playlist-item");
      li.dataset["file"] = item.file;
      let suppressClick = false;
      onElementDelegated(li, "click", () => {
        if (suppressClick) {
          suppressClick = false;
          return;
        }
        cb.onPlayTrack(item);
      });
      attachReorderHandlers(li, list, (v) => {
        suppressClick = v;
      });

      const num = document.createElement("span");
      num.classList.add("amp-playlist-num");
      num.textContent = String(i + 1).padStart(2, "0");
      li.append(num);

      const title = document.createElement("span");
      title.classList.add("amp-playlist-title");
      title.textContent = item.title;
      li.append(title);

      const status = document.createElement("span");
      status.classList.add("amp-playlist-status");
      li.append(status);

      list.append(li);
    });
    const cur = store.currentItem.get();
    if (cur) highlightPlaylist(cur.file);
  }

  // Winamp drag-to-reorder: the row stays put while neighbours swap past it.
  // WINDOW-scoped onDrag (`scope: "window"`), matching the pre-port window
  // listeners — and required here: the gesture REPARENTS its own drag surface
  // on every swap, and Chromium implicitly releases pointer capture when the
  // capturing element leaves the document, so a captured drag would go deaf
  // after the first swap (never firing onEnd, leaving the row stuck with
  // `is-dragging`'s `pointer-events: none` and the body cursor grabbing).
  // childUnderPoint does the coordinate hit-test — the dragged row is
  // `pointer-events: none` while dragging, so the hit resolves to the sibling
  // underneath, same as the classic code's elementFromPoint.
  function attachReorderHandlers(
    li: HTMLElement,
    list: HTMLElement,
    setSuppressClick: (v: boolean) => void,
  ): void {
    let dragging = false;
    let startY = 0;
    onElementDrag(li, {
      scope: "window",
      onStart(p) {
        startY = p.clientY;
        dragging = false;
      },
      onMove(p) {
        if (!dragging) {
          if (Math.abs(p.clientY - startY) < 4) return;
          dragging = true;
          li.classList.add("is-dragging");
          setBodyCursor("var(--cursor-grabbing)");
        }
        const under = childUnderPoint(list, p.clientX, p.clientY, ".amp-playlist-item");
        if (!under || under === li) return;
        const liIdx = Array.prototype.indexOf.call(list.children, li);
        const underIdx = Array.prototype.indexOf.call(list.children, under);
        if (liIdx < underIdx) list.insertBefore(li, under.nextSibling);
        else list.insertBefore(li, under);
        syncOrderFromDom(list);
      },
      onEnd() {
        if (!dragging) return;
        li.classList.remove("is-dragging");
        setBodyCursor("");
        setSuppressClick(true);
      },
    });
  }

  function syncOrderFromDom(list: HTMLElement): void {
    store.reorderLibrary(
      Array.from(
        list.querySelectorAll<HTMLElement>(".amp-playlist-item"),
        (element) => element.dataset["file"] ?? "",
      ),
    );
    list.querySelectorAll(".amp-playlist-item").forEach((el, i) => {
      const num = el.querySelector(".amp-playlist-num");
      if (num) num.textContent = String(i + 1).padStart(2, "0");
    });
    cb.onReorder();
  }

  function highlightPlaylist(file: string | null): void {
    if (!playlistEl) return;
    playlistEl.querySelectorAll<HTMLElement>(".amp-playlist-item").forEach((el) => {
      el.classList.toggle("is-current", el.dataset["file"] === file);
    });
  }

  function setPlaylistLoading(file: string | null, on: boolean): void {
    if (!playlistEl) return;
    playlistEl.querySelectorAll<HTMLElement>(".amp-playlist-item").forEach((el) => {
      el.classList.toggle("is-loading", on && el.dataset["file"] === file);
    });
  }

  // ── sequencer (delegated to sequencer.ts) ───────────────────────────────
  function attachSequencer(hostEl: Host): void {
    hostEl.adoptSheet(BODY_CSS);
    seqHandle = mountSequencer(hostEl);
    wireContextMenu(hostEl);
  }

  function seqInit(midi: MidiData): void {
    if (!seqHandle || !midi) return;
    seqHandle.resetMutes();
    seqHandle.init(midi as SequencerMidi, { onMuteToggle: cb.onMuteToggle });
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
  function attachViz(hostEl: Host): void {
    hostEl.adoptSheet(BODY_CSS);
    const canvas = hostEl.canvas();
    canvas.addClass("amp-viz");
    canvas.style("cursor", "var(--cursor-pointer)");
    vizCanvas = canvas;
    canvas.onClick(() => cycleVizMode());
    wireContextMenu(hostEl);
  }

  function cycleVizMode(): void {
    const cycle: VizMode[] = ["wave", "circle", "bars"];
    const idx = cycle.indexOf(store.vizMode.get());
    store.vizMode.set(cycle[(idx + 1) % cycle.length]);
    clearVizForModeSwitch();
  }

  function clearVizForModeSwitch(): void {
    if (vizCanvas) {
      const box = vizCanvas.clientBox();
      vizCanvas.ctx().clearRect(0, 0, box.width, box.height);
    }
    if (vizBuffer) {
      vizBuffer.ctx().clearRect(0, 0, vizBackingW, vizBackingH);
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
    const box = canvas.clientBox();
    if (box.width === 0) return;
    const wantW = Math.round(box.width * box.dpr);
    const wantH = Math.round(box.height * box.dpr);
    if (wantW === vizBackingW && wantH === vizBackingH && vizBuffer) return;
    canvas.setBacking(wantW, wantH);
    vizBackingW = wantW;
    vizBackingH = wantH;
    const ctx = canvas.ctx();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.scale(box.dpr, box.dpr);
    if (!vizBuffer) vizBuffer = createCanvas();
    vizBuffer.setBacking(wantW, wantH);
  }

  function vizDraw(): void {
    const canvas = vizCanvas;
    if (!canvas || !hasAnalysers()) return;
    ensureVizCanvas();
    const ctx = canvas.ctx();
    const box = canvas.clientBox();
    const W = box.width;
    const H = box.height;
    const isDark = prefersDark();
    const fg = isDark ? "rgba(140, 195, 255, 0.9)" : "rgba(40, 70, 140, 0.85)";
    const mode = store.vizMode.get();

    if (mode === "bars") {
      ctx.clearRect(0, 0, W, H);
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
      // Bayer-dithered bar fills (sdk/gui/dither.ts, cached pattern — cheap
      // at 60fps); the peak caps below stay solid fg for a crisp edge.
      const barFill = ditherPattern(ctx, fg, 0.5) ?? fg;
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
        ctx.fillStyle = barFill;
        ctx.fillRect(x0, H - barH, w, barH);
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
          ctx.fillStyle = fg;
          ctx.fillRect(x0, peakY, w, 2);
        }
      }
      if (vizBuffer) {
        vizBuffer.ctx().clearRect(0, 0, vizBackingW, vizBackingH);
      }
    } else if (mode === "circle") {
      ctx.clearRect(0, 0, W, H);
      if (vizBuffer) {
        ctx.save();
        ctx.globalAlpha = VIZ_FADE;
        ctx.translate(W / 2, H / 2);
        ctx.rotate(VIZ_ROTATE);
        ctx.scale(VIZ_ZOOM, VIZ_ZOOM);
        ctx.drawImage(vizBuffer.ctx().canvas, 0, 0, vizBackingW, vizBackingH, -W / 2, -H / 2, W, H);
        ctx.restore();
      }
      const data = readWaveData();
      if (!data) return;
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
      const dx = (W * (VIZ_ZOOM - 1)) / 2;
      const dy = (H * (VIZ_ZOOM - 1)) / 2;
      ctx.clearRect(0, 0, W, H);
      if (vizBuffer) {
        ctx.save();
        ctx.globalAlpha = VIZ_FADE;
        ctx.drawImage(
          vizBuffer.ctx().canvas,
          0,
          0,
          vizBackingW,
          vizBackingH,
          -dx,
          -dy,
          W + 2 * dx,
          H + 2 * dy,
        );
        ctx.restore();
      }
      const data = readWaveData();
      if (!data) return;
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

    if ((mode === "wave" || mode === "circle") && vizBuffer) {
      const bctx = vizBuffer.ctx();
      bctx.clearRect(0, 0, vizBackingW, vizBackingH);
      bctx.drawImage(canvas.ctx().canvas, 0, 0);
    }
  }

  function startViz(): void {
    ensureVizCanvas();
    if (rafId) return;
    const tick = (): void => {
      vizDraw();
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  }
  function pauseViz(): void {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
  }
  function stopViz(): void {
    pauseViz();
    if (vizCanvas) {
      const box = vizCanvas.clientBox();
      vizCanvas.ctx().clearRect(0, 0, box.width, box.height);
    }
    if (vizBuffer) {
      vizBuffer.ctx().clearRect(0, 0, vizBackingW, vizBackingH);
    }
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
