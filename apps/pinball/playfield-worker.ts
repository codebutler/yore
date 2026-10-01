// Pinball's playfield, drawn in its painter worker (sdk/gui/drawing-worker.ts).
// The driver (pinball-window.ts) keeps the physics and posts the table once
// and each frame's flippers, ball, flashes and plunger (playfield-frame.ts),
// then asks for a Paint; this draws them with the Painter off the page's
// thread. Every colour is a theme token, so a dark-mode or accent change
// repaints with no code here.

import { workerCanvas } from "../../sdk/gui/drawing-worker.ts";
import { Paint } from "../../sdk/gui/drawing.ts";
import { Color } from "../../sdk/std/color.ts";
import { isPlayfieldMessage, type PlayfieldFrame, type PlayfieldTable } from "./playfield-frame.ts";

// This worker is one playfield's instance state: it starts with the canvas
// and ends with it, so its module scope is the instance (not app-wide state).
let table: PlayfieldTable | null = null;
let frame: PlayfieldFrame | null = null;

const accent = (a: number) => Color.accent.withOpacity(a);
const fg = (a: number) => Color.foreground.withOpacity(a);
const fill = (c: Color) => new Paint().color(c);
const line = (c: Color, width: number) => new Paint().stroke(width).cap("round").color(c);

workerCanvas()
  .onMessage((data) => {
    if (!isPlayfieldMessage(data)) return;
    if (data.kind === "table") table = data;
    else frame = data;
  })
  .onPaint(({ painter: p }) => {
    p.clear();
    const t = table;
    const f = frame;
    if (!t || !f) return;
    p.drawRect(t.lane[0], 0, t.lane[1], t.height, fill(accent(0.18)));
    for (const [x0, y0, x1, y1] of t.walls) p.drawLine(x0, y0, x1, y1, line(accent(1), 3));
    for (const [x0, y0, x1, y1] of t.slings) p.drawLine(x0, y0, x1, y1, line(fg(1), 6));
    for (const [x, y, r] of t.bumpers) {
      p.drawCircle(x, y, r, fill(accent(0.18)));
      p.drawCircle(x, y, r, new Paint().stroke(2).color(accent(1)));
    }
    for (const [x, y, r, strength] of f.flashes)
      p.drawCircle(x, y, r + (1 - strength) * 10, new Paint().stroke(2).color(fg(strength)));
    for (const [x0, y0, x1, y1] of f.flippers) {
      p.drawLine(x0, y0, x1, y1, line(fg(1), f.flipperWidth));
      p.drawCircle(x0, y0, 3, fill(accent(1)));
    }
    const [bx, by, br] = f.ball;
    p.drawCircle(bx, by, br, fill(fg(1)));
    p.drawCircle(bx - 2, by - 2, br * 0.45, fill(accent(0.18)));
    if (f.charge !== null) {
      const x = t.lane[0] + t.lane[1] / 2;
      p.drawLine(x, t.height - 6, x, t.height - 6 - 30 * (1 - f.charge), line(fg(0.55), 6));
    }
  });
