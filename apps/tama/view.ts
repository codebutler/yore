// Tama's UI — the device face as widgets. One fixed-backing Canvas draws
// the whole LCD assembly (top/bottom bezel icon bands + the 32×16 matrix,
// pixel-art icons included) reactively off the store's frame signal; three
// round A/B/C buttons deliver real press/release (draggable's down/up seam)
// plus keyboard taps via the keymap. All logic lives in store.ts.

import {
  Box,
  Button,
  Canvas,
  EmptyState,
  Spacer,
  StatusBar,
  StatusToggle,
  accentColor as accent,
  rgbColor as rgb,
  type DragSample,
  Text,
} from "../../sdk/gui/toolkit.ts";
import { computed, effect } from "../../sdk/std/signal.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import { TamaStore, type TamaFrame } from "./store.ts";
import { blitCanvasPixels } from "../../sdk/gui/canvas-surface.ts";
import { rasterizeRects, type PixelRect } from "../../sdk/std/pixel.ts";

// ── LCD geometry (backing pixels; CSS shows it at 2×) ─────────────
const CELL = 5; // LCD pixel pitch (4px pixel + 1px gap)
const PX = 4;
const LCD_W = 32 * CELL - 1; // 159
const LCD_H = 16 * CELL - 1; // 79
const ICON_STEP = 8; // icon bitmaps are 8×8, drawn at 2×
const BAND_H = ICON_STEP * 2 + 6; // 22
const MARGIN = 6;
const BW = LCD_W + MARGIN * 2; // 171
const BH = BAND_H * 2 + LCD_H + MARGIN * 4; // 147

// The P1's screen colors are the device's, not the OS theme's — a deliberate
// single look, like DOOM's canvas (CLAUDE.md's theme rule is for UI window).
const LCD_BG = rgb(170, 184, 148);
const LCD_GHOST = rgb(30, 42, 24, 0.08);
const LCD_ON = rgb(30, 42, 24);
const ICON_DIM = rgb(30, 42, 24, 0.16);

// 8×8 pixel-art bezel icons, hw.c order — top: feed, light, play, medicine;
// bottom: bathroom, meter, discipline, attention. One byte per row, bit 7 =
// leftmost pixel.
const ICONS: number[][] = [
  [0b00000000, 0b00100100, 0b00011000, 0b01111110, 0b11111111, 0b01111110, 0b00111100, 0b00000000], // feed (rice bowl)
  [0b00111100, 0b01000010, 0b01000010, 0b01000010, 0b00111100, 0b00011000, 0b00011000, 0b00111100], // light (bulb)
  [0b00111100, 0b01011010, 0b10111101, 0b11111111, 0b11111111, 0b10111101, 0b01011010, 0b00111100], // play (ball)
  [0b00011000, 0b00011000, 0b01111110, 0b01111110, 0b00011000, 0b00011000, 0b00011000, 0b00110000], // medicine (syringe)
  [0b00000110, 0b00000110, 0b00111000, 0b01111100, 0b11111110, 0b11111110, 0b01111100, 0b00000000], // bathroom (duck)
  [0b00000000, 0b00000010, 0b00001010, 0b00101010, 0b10101010, 0b10101010, 0b10101010, 0b00000000], // meter (bars)
  [0b00111100, 0b01000010, 0b10011001, 0b10100101, 0b10000001, 0b01000010, 0b00010000, 0b00100000], // discipline (speech)
  [0b00011000, 0b00011000, 0b00011000, 0b00011000, 0b00011000, 0b00000000, 0b00011000, 0b00000000], // attention (!)
];

function addIcon(
  rects: PixelRect[],
  bitmap: number[],
  x0: number,
  y0: number,
  scale: number,
  color: ReturnType<typeof rgb>,
): void {
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      if (bitmap[y] & (0x80 >> x)) {
        rects.push({ x: x0 + x * scale, y: y0 + y * scale, width: scale, height: scale, color });
      }
    }
  }
}

function lcdScene(frame: TamaFrame | null): readonly PixelRect[] {
  const rects: PixelRect[] = [{ x: 0, y: 0, width: BW, height: BH, color: LCD_BG }];

  // Bezel icons — 2× bitmaps, 4 per band, centered in each cell.
  const iconScale = 2;
  const cellW = LCD_W / 4;
  for (let i = 0; i < 8; i++) {
    const color = frame?.icons[i] === 1 ? LCD_ON : ICON_DIM;
    const x = MARGIN + (i % 4) * cellW + (cellW - 8 * iconScale) / 2;
    const y = i < 4 ? MARGIN : BH - MARGIN - BAND_H + 4;
    addIcon(rects, ICONS[i], Math.round(x), Math.round(y + 3), iconScale, color);
  }

  // The 32×16 matrix: ghost cells always visible (real LCDs show the
  // unlit segments faintly), lit cells solid.
  const top = MARGIN * 2 + BAND_H;
  for (let y = 0; y < 16; y++) {
    const row = frame?.rows[y] ?? 0;
    for (let x = 0; x < 32; x++) {
      rects.push({
        x: MARGIN + x * CELL,
        y: top + y * CELL,
        width: PX,
        height: PX,
        color: row & (1 << (31 - x)) ? LCD_ON : LCD_GHOST,
      });
    }
  }
  return rects;
}

function lcdView(store: TamaStore): Canvas {
  const canvas = new Canvas()
    .backing(BW, BH)
    .pixelated()
    .w(BW * 2)
    .h(BH * 2)
    .rounded(6)
    .ariaLabel("Tama LCD");
  let mounted = false;
  let lastFrame: TamaFrame | null = null;
  const paint = () => {
    if (!mounted) return;
    blitCanvasPixels(canvas, rasterizeRects(BW, BH, lcdScene(lastFrame)), 0, 0);
  };
  // A blit needs a mounted surface; onResize fires once laid out, which
  // only happens after mount, so this is the first safe moment.
  canvas.onResize(() => {
    mounted = true;
    paint();
  });
  canvas.own(
    effect(() => {
      lastFrame = store.frame.get();
      paint();
    }),
  );
  return canvas;
}

function deviceButton(store: TamaStore, label: string, btn: 0 | 1 | 2): Button {
  let held = false;
  const button = new Button()
    .text(label)
    .minW(0)
    .w(40)
    .h(40)
    .rounded(999)
    .size(15)
    .weight(600)
    .onDrag((event: DragSample) => {
      // This is a captured hold stream, not reordering: a real Tamagotchi
      // distinguishes a long press from a keyboard-style tap.
      if (event.phase === "start") {
        held = true;
        store.button(btn, true);
      } else if (event.phase === "end" || event.phase === "cancel") {
        held = false;
        store.button(btn, false);
      }
      return { type: "prevent-default" };
    });
  button.own(() => {
    if (held) store.button(btn, false);
  });
  return button;
}

export interface TamaView {
  root: Window;
  store: TamaStore;
  dispose(): void;
}

function tamaView(cx: ViewCx): TamaView {
  const store = new TamaStore(cx.window);
  void store.boot();

  cx.action("btn-a", () => store.tap(0));
  cx.action("btn-b", () => store.tap(1));
  cx.action("btn-c", () => store.tap(2));
  cx.bindKeys({
    a: "btn-a",
    s: "btn-b",
    d: "btn-c",
    arrowleft: "btn-a",
    arrowdown: "btn-b",
    arrowright: "btn-c",
  });

  const statusText = computed(() => {
    switch (store.status.get()) {
      case "booting":
        return "Booting…";
      case "running":
        return "Running";
      case "error":
        return store.error.get() || "Error";
    }
  });
  const running = computed(() => store.status.get() === "running");
  const errored = computed(() => store.status.get() === "error");

  // The screen area: LCD canvas + an error overlay (only if the ROM is
  // missing from the build — normally the bundled ROM boots straight in).
  const screen = new Box()
    .relative()
    .child(lcdView(store))
    .child(
      new Box()
        .absolute()
        .inset(0)
        .flexCol()
        .items("center")
        .justify("center")
        .p(14)
        .bindVisible(errored)
        .child(new EmptyState().bindText(store.error)),
    );

  const shell = new Box()
    .flexCol()
    .items("center")
    .gap(12)
    .p(16)
    .rounded(18)
    .background(accent(0.08))
    .border(accent(0.35))
    .child(screen)
    .child(
      new Box()
        .flexRow()
        .gap(24)
        .child(deviceButton(store, "A", 0))
        .child(deviceButton(store, "B", 1))
        .child(deviceButton(store, "C", 2)),
    );

  const root = cx.window
    .title("Tama")
    .child(new Box().grow(1).flexCol().items("center").justify("center").p(12).child(shell))
    .child(
      new StatusBar()
        .gap(6)
        .child(new Text().bindText(statusText))
        .child(new Spacer())
        .child(
          new Button()
            .look("ghost")
            .text("Reset")
            .size(12)
            .bindVisible(running)
            .tooltip("Start a new egg")
            .onClick(() => void store.reset()),
        )
        .child(
          new StatusToggle({
            icon: "volume-x",
            offIcon: "volume-2",
            tipOn: "Unmute",
            tipOff: "Mute",
          })
            .bindPressed(store.muted)
            .onToggle((on) => store.muted.set(on)),
        ),
    );

  // StatusToggle flips the muted signal directly; mirror it into the buzzer
  // gain (owned by the view's root so it disposes with the window).
  root.own(effect(() => store.syncSound()));

  return { root, store, dispose: () => store.dispose() };
}

export function buildTamaView(window: Window): TamaView {
  const { root, store, dispose } = mountView(window, tamaView);
  let disposed = false;
  return {
    root,
    store,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      store.dispose();
      dispose();
    },
  };
}
