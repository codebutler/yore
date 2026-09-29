// Clock's analog face, drawn in its painter worker (sdk/gui/drawing-worker.ts):
// the view posts the time as [hours, minutes, seconds] and asks for a Paint;
// this draws the face with the Painter on the canvas's surface, off the
// page's thread. The geometry is the classic drawFace's, in the 140×140
// backing pixels the view fixes (upscaled, pixelated, for its crunchy look).
// Ink and the second hand are theme colours, so a dark-mode or accent change
// repaints the face with no code here.

import { workerCanvas } from "../../sdk/gui/drawing-worker.ts";
import { Paint } from "../../sdk/gui/drawing.ts";
import { Color } from "../../sdk/std/color.ts";

// This worker is one face's instance state: it starts with the canvas and
// ends with it, so its module scope is the instance (not app-wide state).
let time: readonly [number, number, number] = [0, 0, 0];

const ink = (width: number) =>
  new Paint().stroke(width).cap("butt").color(Color.foreground).alpha(0.95);
const rim = ink(2);
const tick = ink(2);
const hourHand = ink(3);
const minuteHand = ink(2);
const secondHand = new Paint().stroke(1).cap("butt").color(Color.danger).alpha(0.95);
const hub = new Paint().color(Color.foreground).alpha(0.95);

workerCanvas()
  .onMessage((data) => {
    if (Array.isArray(data) && data.length === 3 && data.every((n) => typeof n === "number"))
      time = [data[0] as number, data[1] as number, data[2] as number];
  })
  .onPaint(({ painter: p }) => {
    const cx = p.width / 2;
    const cy = p.height / 2;
    const r = Math.min(cx, cy) - 3;
    const at = (a: number, d: number): [number, number] => [
      cx + Math.cos(a) * d,
      cy + Math.sin(a) * d,
    ];
    p.clear();
    p.drawCircle(cx, cy, r, rim);
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2 - Math.PI / 2;
      p.drawLine(...at(a, r - 6), ...at(a, r - 2), tick);
    }
    const [h, m, s] = time;
    const hourA = (((h % 12) + m / 60) / 12) * Math.PI * 2 - Math.PI / 2;
    const minA = ((m + s / 60) / 60) * Math.PI * 2 - Math.PI / 2;
    const secA = (s / 60) * Math.PI * 2 - Math.PI / 2;
    p.drawLine(cx, cy, ...at(hourA, r * 0.5), hourHand);
    p.drawLine(cx, cy, ...at(minA, r * 0.78), minuteHand);
    p.drawLine(cx, cy, ...at(secA, r * 0.85), secondHand);
    p.drawCircle(cx, cy, 2, hub);
  });
