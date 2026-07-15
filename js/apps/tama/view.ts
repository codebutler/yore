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
  GhostButton,
  Label,
  Spacer,
  StatusBar,
  StatusToggle,
  Window,
  accent,
  computed,
  effect,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { TamaStore } from "./store.ts";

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
// single look, like DOOM's canvas (CLAUDE.md's theme rule is for UI chrome).
const LCD_BG = "#aab894";
const LCD_GHOST = "rgba(30, 42, 24, 0.08)";
const LCD_ON = "#1e2a18";
const ICON_DIM = "rgba(30, 42, 24, 0.16)";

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

function drawIcon(
  ctx: OffscreenCanvasRenderingContext2D,
  bitmap: number[],
  x0: number,
  y0: number,
  scale: number,
): void {
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      if (bitmap[y] & (0x80 >> x)) ctx.fillRect(x0 + x * scale, y0 + y * scale, scale, scale);
    }
  }
}

function lcdView(store: TamaStore): Canvas {
  return new Canvas()
    .backing(BW, BH)
    .pixelated()
    .w(BW * 2)
    .h(BH * 2)
    .rounded(6)
    .paint((ctx) => {
      const frame = store.frame.get(); // reactive: repaints per worker frame
      ctx.fillStyle = LCD_BG;
      ctx.fillRect(0, 0, BW, BH);

      // Bezel icons — 2× bitmaps, 4 per band, centered in each cell.
      const iconScale = 2;
      const cellW = LCD_W / 4;
      for (let i = 0; i < 8; i++) {
        const on = frame?.icons[i] === 1;
        ctx.fillStyle = on ? LCD_ON : ICON_DIM;
        const x = MARGIN + (i % 4) * cellW + (cellW - 8 * iconScale) / 2;
        const y = i < 4 ? MARGIN : BH - MARGIN - BAND_H + 4;
        drawIcon(ctx, ICONS[i], Math.round(x), Math.round(y + 3), iconScale);
      }

      // The 32×16 matrix: ghost cells always visible (real LCDs show the
      // unlit segments faintly), lit cells solid.
      const top = MARGIN * 2 + BAND_H;
      for (let y = 0; y < 16; y++) {
        const row = frame?.rows[y] ?? 0;
        for (let x = 0; x < 32; x++) {
          ctx.fillStyle = row & (1 << (31 - x)) ? LCD_ON : LCD_GHOST;
          ctx.fillRect(MARGIN + x * CELL, top + y * CELL, PX, PX);
        }
      }
    });
}

function deviceButton(store: TamaStore, label: string, btn: 0 | 1 | 2): Button {
  return new Button(label)
    .minW(0)
    .w(40)
    .h(40)
    .rounded(999)
    .size(15)
    .weight(600)
    .draggable({
      // Not a drag — draggable is the toolkit's pointer down/up seam, and a
      // real Tamagotchi cares about press duration (hold to set the clock).
      onMove: () => {},
      onStart: () => store.button(btn, true),
      onEnd: () => store.button(btn, false),
    });
}

export interface TamaView {
  root: Window;
  store: TamaStore;
  dispose(): void;
}

function tamaView(cx: ViewCx): TamaView {
  const store = new TamaStore();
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
      case "empty":
        return "No ROM installed";
      case "booting":
        return "Booting…";
      case "running":
        return "Running";
      case "error":
        return store.error.get() || "Error";
    }
  });
  const empty = computed(() => store.status.get() === "empty");
  const running = computed(() => store.status.get() === "running");

  // The screen area: LCD canvas + the no-ROM overlay (message + call to
  // action — the P1 program is copyrighted, so the user brings their own).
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
        .gap(8)
        .p(14)
        .bindVisible(empty)
        .child(
          new EmptyState(
            "The Tamagotchi P1 program is a copyrighted ROM and isn't bundled — point Tama at your own tama.b dump.",
          ),
        )
        .child(new Button("Locate ROM…").onClick(() => void store.locateRom())),
    );

  const shell = new Box()
    .flexCol()
    .items("center")
    .gap(12)
    .p(16)
    .rounded(18)
    .bg(accent(0.08))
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

  const root = new Window(cx.chrome)
    .title("Tama")
    .child(new Box().grow(1).flexCol().items("center").justify("center").p(12).child(shell))
    .child(
      new StatusBar()
        .gap(6)
        .child(new Label().bindText(statusText))
        .child(new Spacer())
        .child(
          new GhostButton("Reset")
            .size(12)
            .bindVisible(running)
            .tooltip("Start a new egg")
            .onClick(() => void store.reset()),
        )
        .child(
          new StatusToggle(store.muted, {
            icon: (muted) => (muted ? "volume-x" : "volume-2"),
            tipOn: "Unmute",
            tipOff: "Mute",
          }),
        ),
    );

  // StatusToggle flips the muted signal directly; mirror it into the buzzer
  // gain (owned by the view's root so it disposes with the window).
  root.own(effect(() => store.syncSound()));

  return { root, store, dispose: () => store.dispose() };
}

export function buildTamaView(chrome: WindowChrome): TamaView {
  const view = mountView(chrome, tamaView);
  return view;
}
