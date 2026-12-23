// The toolbar's globe: a sphere of lines on whole pixels, turned a step at a
// time while a page loads. The far side shows through, dimmer.

import { every } from "../../sdk/std/timers.ts";
import { computed, effect, onCleanup, type ReadSignal } from "../../sdk/std/signal.ts";
import { canvasPicture, recordPicture, type PictureCommand } from "../../sdk/gui/canvas-surface.ts";
import { Paint } from "../../sdk/gui/drawing.ts";
import { mountedEnvironmentOf } from "../../sdk/gui/environment.ts";
import { Canvas, Color, prefersReducedMotion, type Window } from "../../sdk/gui/toolkit.ts";

export const GLOBE_SIZE = 20;
const MERIDIANS = 6;
const TILT = 0.4;
/** The steps from one meridian to the next, where the picture is itself again. */
export const GLOBE_STEPS = 10;
const STEP_MS = 90;

const RADIUS = GLOBE_SIZE / 2 - 0.5;

/** Each pixel of the globe, row by row: 0 is empty, 1 a line on the far side,
 *  2 one on the near side. */
export function globePixels(step: number): Uint8Array {
  const pixels = new Uint8Array(GLOBE_SIZE * GLOBE_SIZE);
  const put = (x: number, y: number, value: number) => {
    const at = Math.round(RADIUS - y * RADIUS) * GLOBE_SIZE + Math.round(RADIUS + x * RADIUS);
    pixels[at] = Math.max(pixels[at] ?? 0, value);
  };
  const point = (latitude: number, longitude: number) => {
    const x = Math.cos(latitude) * Math.sin(longitude);
    const up = Math.sin(latitude);
    const near = Math.cos(latitude) * Math.cos(longitude);
    const y = up * Math.cos(TILT) - near * Math.sin(TILT);
    // Lines that meet the rim would thicken it.
    if (Math.hypot(x, y) * RADIUS > RADIUS - 1.3) return;
    put(x, y, up * Math.sin(TILT) + near * Math.cos(TILT) >= 0 ? 2 : 1);
  };
  const dots = GLOBE_SIZE * 16;
  for (let i = 0; i < dots; i++) {
    const angle = (i / dots) * 2 * Math.PI;
    put(Math.cos(angle), Math.sin(angle), 2);
    point(0, angle);
    for (let line = 0; line < MERIDIANS; line++)
      point(
        (i / dots - 0.5) * Math.PI,
        ((line + (step % GLOBE_STEPS) / GLOBE_STEPS) / MERIDIANS) * 2 * Math.PI,
      );
  }
  return pixels;
}

function globePicture(step: number): PictureCommand[] {
  const pixels = globePixels(step);
  const near = new Paint().color(Color.accent).alpha(0.85).antialias(false);
  const far = near.alpha(0.3);
  return recordPicture(GLOBE_SIZE, GLOBE_SIZE, (painter) => {
    for (let y = 0; y < GLOBE_SIZE; y++)
      for (let x = 0, end = 0; x < GLOBE_SIZE; x = end) {
        const value = pixels[y * GLOBE_SIZE + x];
        for (end = x + 1; end < GLOBE_SIZE && pixels[y * GLOBE_SIZE + end] === value; ) end++;
        if (value) painter.drawRect(x, y, end - x, 1, value === 2 ? near : far);
      }
  });
}

/** What the globe says in words: its tooltip and its accessible name. */
export const activityText = (loading: ReadSignal<boolean>): ReadSignal<string> =>
  computed(() => (loading.get() ? "Loading…" : "Idle"));

/** The globe, turning while `loading` in a `window` somebody can see. */
export function createGlobe(
  loading: ReadSignal<boolean>,
  window: Pick<Window, "isSuspended">,
): Canvas {
  const pictures = Array.from({ length: GLOBE_STEPS }, (_, step) => globePicture(step));
  const canvas = new Canvas()
    .w(GLOBE_SIZE)
    .h(GLOBE_SIZE)
    .flexNone()
    .role("status")
    .bindAriaLabel(activityText(loading));
  let step = 0;
  const show = () => {
    canvasPicture(canvas, pictures[step % GLOBE_STEPS] ?? []);
  };
  show();
  canvas.own(
    effect(() => {
      if (!loading.get() || window.isSuspended()) return;
      const timer = every(STEP_MS, () => {
        const environment = mountedEnvironmentOf(canvas);
        if (!environment || prefersReducedMotion(environment)) return;
        step++;
        show();
      });
      onCleanup(() => {
        timer.cancel();
      });
    }),
  );
  return canvas;
}
