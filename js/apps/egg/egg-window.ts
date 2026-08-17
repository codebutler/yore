// egg-window.ts — the DOM-free driver for Egg. The toolkit view (view.ts)
// builds the Window frame + one `.hostEl()` host; this file owns the whole
// skeuomorphic LCD device — the egg-shaped plastic shell, the inset bezel, the
// green screen glow, the 48×32 canvas, the three round A/B/C buttons, and the
// brand text — plus the button/key handling and the render loop. Same seam as
// pinball-window.ts / butler-window.ts: a typed `.ts` driver reached from
// index.ts. DOM-free: checked with no `dom` lib by tsconfig.nodom.json — the
// `.hostEl()` element arrives as `unknown` and is wrapped via the platform
// seam. Zero `any`.
//
// The sim, LCD render, menu logic, and sprites live unchanged in ./sim.js,
// ./render.js, ./menu.js, ./sprites.js, ./state.js — index.ts owns the sim +
// alerts + tray services; this driver only owns the device DOM + render loop.

import { type Host } from "../../../sdk/platform/dom.ts";
import { createCanvas } from "../../../sdk/platform/canvas.ts";
import { Box, Button, Label, accent, bgWindow, fg } from "../../../sdk/gui/toolkit.ts";
import { drawLCD, startRenderLoop, stopRenderLoop } from "./render.ts";
import { handleButton } from "./menu.ts";
import { getState } from "./state.ts";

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

export function createEggDriver(host: Host, sink: EggSink): EggDriver {
  const root = new Box().flexRow().justify("center").padT(14).padX(18).padB(18).mountInto(host);
  const device = new Box()
    .w(220)
    .padT(22)
    .padX(18)
    .padB(16)
    .border(accent(0.5))
    .rounded("50% / 22%")
    .bg(
      `radial-gradient(ellipse at 30% 18%, rgb(255 255 255 / 0.5) 0%, transparent 55%), linear-gradient(180deg, ${accent(0.12)} 0%, ${accent(0.04)} 100%), ${bgWindow()}`,
    )
    .shadow(
      `inset 0 1px 0 rgb(255 255 255 / 0.4), inset 0 -2px 0 rgb(0 0 0 / 0.05), 2px 2px 0 ${accent(0.18)}`,
    )
    .relative()
    .flexCol()
    .items("center")
    .gap(14);
  root.child(device);

  const bezel = new Box()
    .w(168)
    .h(112)
    .border(accent(0.65), 2)
    .rounded(4)
    .bg("#6c7860")
    .shadow("inset 0 2px 4px rgb(0 0 0 / 0.35), inset 0 -1px 0 rgb(255 255 255 / 0.08)")
    .relative()
    .clip();

  const glow = new Box()
    .absolute()
    .inset()
    .bg(
      "radial-gradient(ellipse at 50% 40%, light-dark(#c8d7a8, #aac28a) 0%, light-dark(#9eb084, #7c9268) 75%, light-dark(#889a72, #647a52) 100%)",
    );

  const canvasSurface = createCanvas();
  canvasSurface.style("position", "absolute");
  canvasSurface.style("inset", "0");
  canvasSurface.style("width", "100%");
  canvasSurface.style("height", "100%");
  canvasSurface.style("image-rendering", "pixelated");
  // 48x32 LCD backing store; CSS scales it up with image-rendering: pixelated.
  canvasSurface.setBacking(48, 32);

  bezel.child(glow);
  bezel.__deprecated_el.append(canvasSurface.el);

  const buttons = new Box().flexRow().gap(16).mT(4);

  for (const label of ["A", "B", "C"]) {
    buttons.child(
      new Button(label)
        .ariaLabel(label)
        .w(32)
        .h(32)
        .minW(0)
        .p(0)
        .rounded("50%")
        .border(accent(0.55))
        .bg(
          `radial-gradient(circle at 35% 30%, rgb(255 255 255 / 0.45) 0%, transparent 55%), var(--bg-button)`,
        )
        .color(fg(0.85))
        .font("'VT323', monospace")
        .size(14)
        .shadow(
          `0 1px 0 rgb(255 255 255 / 0.35) inset, 0 -1px 0 rgb(0 0 0 / 0.08) inset, 1px 1px 0 ${accent(0.18)}`,
        )
        .transition("transform, box-shadow", 80)
        .hover((style) => style.bg(accent(0.1)))
        .active((style) =>
          style
            .translate(0, 1)
            .shadow(`0 1px 1px rgb(0 0 0 / 0.15) inset, 1px 1px 0 ${accent(0.18)}`),
        )
        .onClick(() => onButton(label)),
    );
  }

  const brand = new Label()
    .text("tama-cb")
    .font("'VT323', monospace")
    .size(11)
    .letterSpacing(0.2)
    .color(fg(0.55))
    .upper()
    .mT(-2);

  device.child(bezel).child(buttons).child(brand);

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
