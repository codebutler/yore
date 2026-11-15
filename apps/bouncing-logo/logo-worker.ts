// Bouncing Logo's picture, drawn in its painter worker on the desktop
// layer: the DVD-bouncer treatment of this machine's hostname against the
// desktop black. The page posts the hostname; Update moves the logo and
// Paint draws it. Its position is rounded to whole pixels (sharp text) but
// not snapped to the 10 px blueprint grid: at 80 px/s that snap stuttered
// every few frames, and the grid is gone in saver mode anyway.

import { workerCanvas } from "../../sdk/gui/drawing-worker.ts";
import { Paint, Shadow } from "../../sdk/gui/drawing.ts";
import { Color } from "../../sdk/std/color.ts";
import { Font } from "../../sdk/std/font.ts";

// The desktop's UI face (VT323): the old scene's "display" family was VT323.
const FONT = new Font("", 64);
const SPEED = 80; // px/sec on both axes
const FLASH_S = 0.22; // the corner-hit flash
const COLORS = ["#78c8ff", "#b48cff", "#ffb478", "#78ffc8", "#ffdc78", "#ff8cc8"].map((hex) =>
  Color.hex(hex),
);
const FLASH = Color.hex("#ffffff");

// This worker is one run of the saver: its module scope is the instance.
let hostname = "Yore";
let x = 100;
let y = 100;
let vx = SPEED * (Math.random() < 0.5 ? -1 : 1);
let vy = SPEED * (Math.random() < 0.5 ? -1 : 1);
let colorIdx = 0;
let flash = 0;
// The text's size and the screen's, from the last Paint (Update has no
// painter to measure with).
let textWidth = 0;
let width = 0;
let height = 0;
const textHeight = FONT.size * 1.2;

workerCanvas()
  .onMessage((data) => {
    if (typeof data === "string" && data) hostname = data;
  })
  .onUpdate(({ elapsed: dt }) => {
    if (!width) return;
    x += vx * dt;
    y += vy * dt;
    let hitH = false;
    let hitV = false;
    if (x < 0) {
      x = 0;
      vx = Math.abs(vx);
      hitH = true;
    }
    if (x + textWidth > width) {
      x = width - textWidth;
      vx = -Math.abs(vx);
      hitH = true;
    }
    if (y < 0) {
      y = 0;
      vy = Math.abs(vy);
      hitV = true;
    }
    if (y + textHeight > height) {
      y = height - textHeight;
      vy = -Math.abs(vy);
      hitV = true;
    }
    if (hitH || hitV) colorIdx = (colorIdx + 1) % COLORS.length;
    if (hitH && hitV) flash = FLASH_S;
    else flash = Math.max(0, flash - dt);
  })
  .onPaint(({ painter: p }) => {
    width = p.width;
    height = p.height;
    textWidth = p.measureText(hostname, FONT);
    p.clear();
    const color = COLORS[colorIdx];
    if (color === undefined) return;
    // The text glows in its own colour; its top is at y.
    p.drawText(
      hostname,
      Math.round(x),
      Math.round(y) + p.textAscent(FONT),
      new Paint().color(color).imageFilter(new Shadow(0, 0, 6, color)),
      FONT,
    );
    if (flash > 0)
      p.drawRect(0, 0, width, height, new Paint().color(FLASH).alpha((flash / FLASH_S) * 0.8));
  });
