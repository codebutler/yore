// egg-window.ts — the DOM-owning driver for Egg. The toolkit view (view.ts)
// builds the Window frame + one `.hostEl()` host; this file owns the whole
// skeuomorphic LCD device — the egg-shaped plastic shell, the inset bezel, the
// green screen glow, the 48×32 canvas, the three round A/B/C buttons, and the
// brand text — plus the button/key handling and the render loop. Same seam as
// pinball-window.ts / butler-window.ts: a typed `.ts` driver reached from
// index.ts. DOM-typed: checked with the real `dom` lib by tsconfig.drivers.json
// (whose `files` list also exempts it from the no-DOM gate), zero `any` — the
// `.hostEl()` element arrives as `unknown` and is cast once at entry.
//
// The sim, LCD render, menu logic, and sprites live unchanged in ./sim.js,
// ./render.js, ./menu.js, ./sprites.js, ./state.js — index.ts owns the sim +
// alerts + tray services; this driver only owns the device DOM + render loop.

import { createEl, wrapEl, type El } from "../../../sdk/platform/dom.ts";
import { asCanvas } from "../../../sdk/platform/canvas.ts";
import { drawLCD, startRenderLoop, stopRenderLoop } from "./render.ts";
import { handleButton } from "./menu.ts";
import { getState } from "./state.ts";

// The classic style.css device rules, verbatim (bare selectors — the shadow
// root is the scope, so the leading-indent `.tama-*` selectors apply directly).
// Adopted into the host's root once per root. Includes the dark-mode media
// override and the `:host([mobile])` fix.
const DEVICE_CSS = `
.tama-body {
  padding: 14px 18px 18px;
  display: flex;
  justify-content: center;
}
.tama-device {
  --device-w: 220px;
  width: var(--device-w);
  padding: 22px 18px 16px;
  border: 1px solid rgb(var(--c-accent) / 0.5);
  border-radius: 50% / 22%;
  background:
    radial-gradient(ellipse at 30% 18%, rgb(255 255 255 / 0.5) 0%, transparent 55%),
    linear-gradient(180deg, rgb(var(--c-accent) / 0.12) 0%, rgb(var(--c-accent) / 0.04) 100%);
  background-color: var(--bg-window);
  box-shadow:
    inset 0 1px 0 rgb(255 255 255 / 0.4),
    inset 0 -2px 0 rgb(0 0 0 / 0.05),
    2px 2px 0 rgb(var(--c-accent) / 0.18);
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14px;
}
.tama-screen-bezel {
  width: 168px;
  height: 112px;
  border: 2px solid rgb(var(--c-accent) / 0.65);
  border-radius: 4px;
  background: #6c7860;
  box-shadow:
    inset 0 2px 4px rgb(0 0 0 / 0.35),
    inset 0 -1px 0 rgb(255 255 255 / 0.08);
  position: relative;
  overflow: hidden;
}
.tama-screen-glow {
  position: absolute;
  inset: 0;
  background:
    radial-gradient(ellipse at 50% 40%, #c8d7a8 0%, #9eb084 75%, #889a72 100%);
}
.tama-lcd {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  image-rendering: pixelated;
  image-rendering: crisp-edges;
}
.tama-buttons {
  display: flex;
  gap: 16px;
  margin-top: 4px;
}
.tama-btn {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  border: 1px solid rgb(var(--c-accent) / 0.55);
  background:
    radial-gradient(circle at 35% 30%, rgb(255 255 255 / 0.45) 0%, transparent 55%),
    var(--bg-button);
  color: rgb(var(--c-fg) / 0.85);
  font-family: 'VT323', monospace;
  font-size: 14px;
  cursor: var(--cursor-pointer);
  box-shadow:
    0 1px 0 rgb(255 255 255 / 0.35) inset,
    0 -1px 0 rgb(0 0 0 / 0.08) inset,
    1px 1px 0 rgb(var(--c-accent) / 0.18);
  transition: transform 0.08s ease, box-shadow 0.08s ease;
}
.tama-btn:hover { background-color: rgb(var(--c-accent) / 0.1); }
.tama-btn:active {
  transform: translateY(1px);
  box-shadow:
    0 1px 1px rgb(0 0 0 / 0.15) inset,
    1px 1px 0 rgb(var(--c-accent) / 0.18);
}
.tama-brand {
  font-family: 'VT323', monospace;
  font-size: 11px;
  letter-spacing: 0.2em;
  color: rgb(var(--c-fg) / 0.55);
  text-transform: uppercase;
  margin-top: -2px;
}
@media (prefers-color-scheme: dark) {
  .tama-screen-bezel { border-color: rgb(140 195 255 / 0.6); }
  .tama-screen-glow {
    background:
      radial-gradient(ellipse at 50% 40%, #aac28a 0%, #7c9268 75%, #647a52 100%);
  }
}
:host([mobile]) .tama-body {
  align-items: flex-start;
  padding-top: 24px;
}
`;

const styledRoots = new WeakSet<Node>();
function ensureStyles(host: El): void {
  const rootNode = host.raw.getRootNode();
  if (!rootNode || styledRoots.has(rootNode)) return;
  styledRoots.add(rootNode);
  host.adopt(DEVICE_CSS);
}

export interface EggKey {
  key: string;
  ctrl: boolean;
  meta: boolean;
  alt: boolean;
  inText: boolean;
}

export interface EggSink {
  /** Bring the window to front on a button press (matches the classic). */
  activate(): void;
}

export interface EggDriver {
  onKey(e: EggKey): boolean;
  startRender(): void;
  stopRender(): void;
  /** Repaint immediately from current state (after a background tick). */
  paint(): void;
}

export function createEggDriver(host: unknown, sink: EggSink): EggDriver {
  const body = wrapEl(host as HTMLElement);
  ensureStyles(body);
  body.attr("class", "tama-body");

  const device = createEl("div");
  device.addClass("tama-device");

  const bezel = createEl("div");
  bezel.addClass("tama-screen-bezel");

  const glow = createEl("div");
  glow.addClass("tama-screen-glow");

  const canvas = createEl("canvas");
  canvas.addClass("tama-lcd");
  canvas.attr("id", "tama-lcd");

  // Set canvas dimensions as attributes (before wrapping as CanvasEl)
  (canvas.raw as HTMLCanvasElement).width = 48;
  (canvas.raw as HTMLCanvasElement).height = 32;

  // Wrap the canvas El as a CanvasSurface for DOM-free rendering
  const canvasSurface = asCanvas(canvas);

  bezel.append(glow);
  bezel.append(canvas);

  const buttons = createEl("div");
  buttons.addClass("tama-buttons");

  for (const label of ["A", "B", "C"]) {
    const btn = createEl("button");
    btn.addClass("tama-btn");
    btn.attr("id", `tama-btn-${label.toLowerCase()}`);
    btn.attr("data-btn", label);
    btn.attr("aria-label", label);
    btn.text(label);
    btn.on("click", () => onButton(label));
    buttons.append(btn);
  }

  const brand = createEl("div");
  brand.addClass("tama-brand");
  brand.text("tama-cb");

  device.append(bezel);
  device.append(buttons);
  device.append(brand);
  body.append(device);

  function onButton(label: string): void {
    sink.activate();
    handleButton(label);
    drawLCD(canvasSurface, getState());
  }

  function onKey(e: EggKey): boolean {
    if (e.inText) return false;
    if (e.meta || e.ctrl || e.alt) return false;
    const k = e.key;
    if (k === "a" || k === "A" || k === "ArrowLeft") {
      onButton("A");
      return true;
    }
    if (k === "b" || k === "B" || k === "Enter") {
      onButton("B");
      return true;
    }
    if (k === "c" || k === "C" || k === "Escape" || k === "ArrowRight") {
      onButton("C");
      return true;
    }
    return false;
  }

  return {
    onKey,
    startRender(): void {
      startRenderLoop(canvasSurface);
    },
    stopRender(): void {
      stopRenderLoop();
    },
    paint(): void {
      drawLCD(canvasSurface, getState());
    },
  };
}
