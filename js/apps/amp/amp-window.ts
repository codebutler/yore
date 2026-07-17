// amp-window.ts — the DOM-owning driver for Amp. The toolkit views (view.ts)
// build the chrome as widgets (transport buttons, sliders, toggles, the display
// grid) and hand this file the empty host boxes for the surfaces that are
// irreducibly imperative DOM: the now-playing marquee, the shared seek-bar
// component, the spectrum visualizer canvas + its rAF feedback loop, the
// Winamp-style drag-to-reorder playlist, and the two-pane sequencer (delegated
// to the untouched sequencer.js). Same seam as cam/butler/machines: a
// DOM-typed .ts driver reached from index.ts — checked with the real `dom` lib
// by tsconfig.drivers.json (whose `files` list also exempts it from the no-DOM
// gate), zero `any`. Also owns the two CSS adoptions the toolkit can't
// express: the cluster CHROME (light-DOM host selectors, adopted GLOBALLY) and
// the surface BODY styles + keyframes (adopted into each window's shadow root).

import { ditherPattern } from "../../../sdk/gui/dither.ts";
import { getAnalyserFFT, getAnalyserWave } from "../../audio.ts";
import { createSeekBar } from "../../components/seek-bar.ts";
import * as sequencer from "./sequencer.ts";
import type { AmpStore, VizMode } from "./store.ts";
import type { Track } from "./amp-model.ts";
import type { SequencerMidi } from "./sequencer.ts";

// MIDI payload from js/midi-playback.js (checkJs:false — opaque here); cast
// once to sequencer.ts's SequencerMidi at the one call site that reaches in.
type MidiData = unknown;

// ── CSS: cluster CHROME (global) ─────────────────────────────────────────────
// Light-DOM host selectors on cb-window — outside every shadow root, so they
// MUST be adopted into the document (a shadow-adopted sheet can't reach a
// sibling of its host). Ported verbatim from the classic style.css chrome
// block: subordinate windows regain their × (the cluster minimizes as a unit
// but each panel dismisses individually), and the lead gets the same compact
// titlebar as its subordinates so the cluster reads as one unit.
// Root selectors are the tag-agnostic `.tk-window` union
// (Phase 3c's mountWindow cutover — js/window-manager/window-el.js's
// WINDOW_SEL) so this chrome still matches once Amp's cluster windows mount
// as WindowSurface `.tk-window` divs instead of `<cb-window>` custom
// elements. Descendant tags (cb-close/cb-titlebar/cb-minimize/cb-collapse)
// keep matching unchanged — WindowSurface stamps the same classic tag names.
const CLUSTER_CHROME_CSS = `
.tk-window[group="amp"]:not([group-lead]) cb-close {
  display: block; width: 8px; height: 8px;
}
.tk-window[group="amp"]:not([group-lead]) cb-close::before,
.tk-window[group="amp"]:not([group-lead]) cb-close::after { width: 8px; }
.tk-window[app="amp"][group-lead] cb-titlebar { height: 14px; font-size: 11px; }
.tk-window[app="amp"][group-lead] .cb-title {
  font-size: 11px; height: 12px; line-height: 12px; padding: 0 6px;
}
.tk-window[app="amp"][group-lead] cb-close,
.tk-window[app="amp"][group-lead] cb-minimize,
.tk-window[app="amp"][group-lead] cb-collapse { width: 8px; height: 8px; }
html.mobile .tk-window[app="amp"][name="Viz"] {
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
   \`.tk-window[group]:not([group-lead]) ::-webkit-scrollbar\` can't reach our
   shadow-rooted bodies (the body lives in cb-body's shadow root), so the
   panels regress to the default 16px scrollbar without this. Restate it
   scoped to :host — the cb-body shadow host — so it applies inside every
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
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(CLUSTER_CHROME_CSS);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
}

const bodyRoots = new WeakSet<Node>();
function adoptBodyCss(rootNode: ShadowRoot | Document | null): void {
  if (!rootNode || bodyRoots.has(rootNode)) return;
  bodyRoots.add(rootNode);
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(BODY_CSS);
  rootNode.adoptedStyleSheets = [...rootNode.adoptedStyleSheets, sheet];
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
  attachNowPlaying(host: unknown): void;
  attachSeek(host: unknown): void;
  attachViz(host: unknown): void;
  attachPlaylist(host: unknown): void;
  attachSequencer(host: unknown): void;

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
  const doc = document;

  // Hosts / built surfaces.
  let nowPlayingEl: HTMLElement | null = null;
  let vizCanvas: HTMLCanvasElement | null = null;
  let playlistEl: HTMLElement | null = null;
  let seqRoot: HTMLElement | null = null;
  let seek: ReturnType<typeof createSeekBar> | null = null;

  // Viz feedback buffers + bar peaks.
  let vizBuffer: HTMLCanvasElement | null = null;
  let rafId = 0;
  let barPeaks: Float32Array | null = null;
  let barPeakVel: Float32Array | null = null;
  let barPeakHold: Uint8Array | null = null;

  // Right-click anywhere over a driven surface opens the backend menu.
  function wireContextMenu(el: HTMLElement): void {
    el.addEventListener("contextmenu", (e: MouseEvent) => {
      if (store.audioMode.get()) return;
      e.preventDefault();
      cb.onBackendMenu(e.clientX, e.clientY);
    });
  }

  // ── now-playing marquee ─────────────────────────────────────────────────
  function attachNowPlaying(hostEl: unknown): void {
    const host = hostEl as HTMLElement;
    adoptBodyCss(host.getRootNode() as ShadowRoot | Document | null);
    host.className = "amp-now-playing";
    nowPlayingEl = host;
    wireContextMenu(host);
  }

  function setNowPlaying(text: string): void {
    const el = nowPlayingEl;
    if (!el) return;
    while (el.firstChild) el.removeChild(el.firstChild);
    const span = doc.createElement("span");
    span.className = "amp-now-playing-text";
    span.textContent = text;
    el.appendChild(span);
    const measure = (): void => {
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
    if (doc.fonts?.ready) doc.fonts.ready.then(() => requestAnimationFrame(measure));
    else requestAnimationFrame(measure);
  }

  // ── seek bar ────────────────────────────────────────────────────────────
  function attachSeek(hostEl: unknown): void {
    seek = createSeekBar({
      ariaLabel: "Track position",
      onScrub: (ms: number) => cb.onSeek(ms * 0.001),
    });
    (hostEl as HTMLElement).appendChild(seek.el);
  }

  // ── playlist ────────────────────────────────────────────────────────────
  function attachPlaylist(hostEl: unknown): void {
    const host = hostEl as HTMLElement;
    adoptBodyCss(host.getRootNode() as ShadowRoot | Document | null);
    host.className = "amp-body--playlist";
    host.style.height = "100%";
    host.style.minHeight = "0";
    const ol = doc.createElement("ol");
    ol.className = "amp-playlist";
    host.appendChild(ol);
    playlistEl = ol;
    wireContextMenu(host);
    renderPlaylist();
  }

  function renderPlaylist(): void {
    const list = playlistEl;
    if (!list) return;
    while (list.firstChild) list.removeChild(list.firstChild);
    store.library.forEach((item, i) => {
      const li: HTMLLIElement & { _suppressClick?: boolean } = doc.createElement("li");
      li.className = "amp-playlist-item";
      li.dataset.file = item.file;
      li.addEventListener("click", () => {
        if (li._suppressClick) {
          li._suppressClick = false;
          return;
        }
        cb.onPlayTrack(item);
      });
      attachReorderHandlers(li, list);

      const num = doc.createElement("span");
      num.className = "amp-playlist-num";
      num.textContent = String(i + 1).padStart(2, "0");
      li.appendChild(num);

      const title = doc.createElement("span");
      title.className = "amp-playlist-title";
      title.textContent = item.title;
      li.appendChild(title);

      const status = doc.createElement("span");
      status.className = "amp-playlist-status";
      li.appendChild(status);

      list.appendChild(li);
    });
    const cur = store.currentItem.get();
    if (cur) highlightPlaylist(cur.file);
  }

  // Winamp drag-to-reorder: the row stays put while neighbours swap past it.
  function attachReorderHandlers(
    li: HTMLLIElement & { _suppressClick?: boolean },
    list: HTMLElement,
  ): void {
    li.addEventListener("pointerdown", (e: PointerEvent) => {
      if (e.button !== 0) return;
      const startY = e.clientY;
      let dragging = false;
      const onMove = (ev: PointerEvent): void => {
        if (!dragging) {
          if (Math.abs(ev.clientY - startY) < 4) return;
          dragging = true;
          li.classList.add("is-dragging");
          doc.body.style.cursor = "var(--cursor-grabbing)";
        }
        const hitRoot = list.getRootNode() as ShadowRoot | Document;
        const under = (hitRoot.elementFromPoint(ev.clientX, ev.clientY) || null)?.closest(
          ".amp-playlist-item",
        );
        if (!under || under === li || under.parentNode !== list) return;
        const liIdx = [...list.children].indexOf(li);
        const underIdx = [...list.children].indexOf(under);
        if (liIdx < underIdx) list.insertBefore(li, under.nextSibling);
        else list.insertBefore(li, under);
        syncOrderFromDom(list);
      };
      const onUp = (): void => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        if (!dragging) return;
        li.classList.remove("is-dragging");
        doc.body.style.cursor = "";
        li._suppressClick = true;
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    });
  }

  function syncOrderFromDom(list: HTMLElement): void {
    store.reorderLibrary([...list.children].map((el) => (el as HTMLElement).dataset.file!));
    list.querySelectorAll<HTMLElement>(".amp-playlist-item").forEach((el, i) => {
      const num = el.querySelector(".amp-playlist-num");
      if (num) num.textContent = String(i + 1).padStart(2, "0");
    });
    cb.onReorder();
  }

  function highlightPlaylist(file: string | null): void {
    if (!playlistEl) return;
    playlistEl.querySelectorAll<HTMLElement>(".amp-playlist-item").forEach((el) => {
      el.classList.toggle("is-current", el.dataset.file === file);
    });
  }

  function setPlaylistLoading(file: string | null, on: boolean): void {
    if (!playlistEl) return;
    playlistEl.querySelectorAll<HTMLElement>(".amp-playlist-item").forEach((el) => {
      el.classList.toggle("is-loading", on && el.dataset.file === file);
    });
  }

  // ── sequencer (delegated to sequencer.js) ───────────────────────────────
  function attachSequencer(hostEl: unknown): void {
    const host = hostEl as HTMLElement;
    adoptBodyCss(host.getRootNode() as ShadowRoot | Document | null);
    host.className = "amp-sequencer";
    const labels = doc.createElement("div");
    labels.className = "amp-sequencer-labels";
    const scroll = doc.createElement("div");
    scroll.className = "amp-sequencer-scroll";
    const canvas = doc.createElement("canvas");
    canvas.className = "amp-sequencer-canvas";
    scroll.appendChild(canvas);
    const playhead = doc.createElement("div");
    playhead.className = "amp-sequencer-playhead";
    host.append(labels, scroll, playhead);
    seqRoot = host;
    wireContextMenu(host);
  }

  function seqInit(midi: MidiData): void {
    if (!seqRoot || !midi) return;
    sequencer.resetMutes(seqRoot);
    sequencer.init(seqRoot, midi as SequencerMidi, { onMuteToggle: cb.onMuteToggle });
  }
  function seqTick(sec: number): void {
    if (seqRoot) sequencer.tick(seqRoot, sec);
  }
  function seqReset(): void {
    if (seqRoot) sequencer.resetMutes(seqRoot);
  }
  function seqSetCatChannels(channels: number[]): void {
    if (seqRoot) sequencer.setCatChannels(seqRoot, channels);
  }
  function seqRelayout(): void {
    if (seqRoot) sequencer.relayout(seqRoot);
  }

  // ── visualizer ──────────────────────────────────────────────────────────
  function attachViz(hostEl: unknown): void {
    const host = hostEl as HTMLElement;
    adoptBodyCss(host.getRootNode() as ShadowRoot | Document | null);
    const canvas = doc.createElement("canvas");
    canvas.className = "amp-viz";
    canvas.style.cursor = "var(--cursor-pointer)";
    host.appendChild(canvas);
    vizCanvas = canvas;
    canvas.addEventListener("click", cycleVizMode);
    wireContextMenu(host);
  }

  function cycleVizMode(): void {
    const cycle: VizMode[] = ["wave", "circle", "bars"];
    const idx = cycle.indexOf(store.vizMode.get());
    store.vizMode.set(cycle[(idx + 1) % cycle.length]);
    clearVizForModeSwitch();
  }

  function clearVizForModeSwitch(): void {
    if (vizCanvas) {
      vizCanvas.getContext("2d")!.clearRect(0, 0, vizCanvas.clientWidth, vizCanvas.clientHeight);
    }
    if (vizBuffer) {
      vizBuffer.getContext("2d")!.clearRect(0, 0, vizBuffer.width, vizBuffer.height);
    }
    if (barPeaks && barPeakVel && barPeakHold) {
      barPeaks.fill(0);
      barPeakVel.fill(0);
      barPeakHold.fill(0);
    }
  }

  function ensureVizCanvas(): void {
    const canvas = vizCanvas;
    if (!canvas || canvas.clientWidth === 0) return;
    const dpr = devicePixelRatio || 1;
    const wantW = canvas.clientWidth * dpr;
    const wantH = canvas.clientHeight * dpr;
    if (canvas.width === wantW && canvas.height === wantH && vizBuffer) return;
    canvas.width = wantW;
    canvas.height = wantH;
    const ctx = canvas.getContext("2d")!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.scale(dpr, dpr);
    if (!vizBuffer) vizBuffer = doc.createElement("canvas");
    vizBuffer.width = canvas.width;
    vizBuffer.height = canvas.height;
  }

  function vizDraw(): void {
    const canvas = vizCanvas;
    const analyserFFT = getAnalyserFFT();
    const analyserWave = getAnalyserWave();
    if (!canvas || !analyserFFT || !analyserWave) return;
    ensureVizCanvas();
    const ctx = canvas.getContext("2d")!;
    const W = canvas.clientWidth;
    const H = canvas.clientHeight;
    const isDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    const fg = isDark ? "rgba(140, 195, 255, 0.9)" : "rgba(40, 70, 140, 0.85)";
    const mode = store.vizMode.get();

    if (mode === "bars") {
      ctx.clearRect(0, 0, W, H);
      const raw = new Uint8Array(analyserFFT.frequencyBinCount);
      analyserFFT.getByteFrequencyData(raw);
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
        vizBuffer.getContext("2d")!.clearRect(0, 0, vizBuffer.width, vizBuffer.height);
      }
    } else if (mode === "circle") {
      ctx.clearRect(0, 0, W, H);
      if (vizBuffer) {
        ctx.save();
        ctx.globalAlpha = VIZ_FADE;
        ctx.translate(W / 2, H / 2);
        ctx.rotate(VIZ_ROTATE);
        ctx.scale(VIZ_ZOOM, VIZ_ZOOM);
        ctx.drawImage(vizBuffer, 0, 0, vizBuffer.width, vizBuffer.height, -W / 2, -H / 2, W, H);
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
      const dx = (W * (VIZ_ZOOM - 1)) / 2;
      const dy = (H * (VIZ_ZOOM - 1)) / 2;
      ctx.clearRect(0, 0, W, H);
      if (vizBuffer) {
        ctx.save();
        ctx.globalAlpha = VIZ_FADE;
        ctx.drawImage(
          vizBuffer,
          0,
          0,
          vizBuffer.width,
          vizBuffer.height,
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

    if ((mode === "wave" || mode === "circle") && vizBuffer) {
      const bctx = vizBuffer.getContext("2d")!;
      bctx.clearRect(0, 0, vizBuffer.width, vizBuffer.height);
      bctx.drawImage(canvas, 0, 0);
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
      vizCanvas.getContext("2d")!.clearRect(0, 0, vizCanvas.clientWidth, vizCanvas.clientHeight);
    }
    if (vizBuffer) {
      vizBuffer.getContext("2d")!.clearRect(0, 0, vizBuffer.width, vizBuffer.height);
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
