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

import { drawLCD, startRenderLoop, stopRenderLoop } from "./render.js";
import { handleButton } from "./menu.js";
import { getState } from "./state.js";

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
function ensureStyles(rootNode: ShadowRoot | Document | null): void {
  if (!rootNode || styledRoots.has(rootNode)) return;
  styledRoots.add(rootNode);
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(DEVICE_CSS);
  rootNode.adoptedStyleSheets = [...(rootNode.adoptedStyleSheets || []), sheet];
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
  const body = host as HTMLElement;
  ensureStyles(body.getRootNode() as ShadowRoot | Document | null);
  body.className = "tama-body";

  const device = document.createElement("div");
  device.className = "tama-device";

  const bezel = document.createElement("div");
  bezel.className = "tama-screen-bezel";
  const glow = document.createElement("div");
  glow.className = "tama-screen-glow";
  const canvas = document.createElement("canvas");
  canvas.className = "tama-lcd";
  canvas.id = "tama-lcd";
  canvas.width = 48;
  canvas.height = 32;
  bezel.appendChild(glow);
  bezel.appendChild(canvas);

  const buttons = document.createElement("div");
  buttons.className = "tama-buttons";
  for (const label of ["A", "B", "C"]) {
    const btn = document.createElement("button");
    btn.className = "tama-btn";
    btn.id = `tama-btn-${label.toLowerCase()}`;
    btn.setAttribute("data-btn", label);
    btn.setAttribute("aria-label", label);
    btn.textContent = label;
    btn.addEventListener("click", () => onButton(label));
    buttons.appendChild(btn);
  }

  const brand = document.createElement("div");
  brand.className = "tama-brand";
  brand.textContent = "tama-cb";

  device.appendChild(bezel);
  device.appendChild(buttons);
  device.appendChild(brand);
  body.appendChild(device);

  function onButton(label: string): void {
    sink.activate();
    handleButton(label);
    drawLCD(canvas, getState());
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
      startRenderLoop(canvas);
    },
    stopRender(): void {
      stopRenderLoop();
    },
    paint(): void {
      drawLCD(canvas, getState());
    },
  };
}
