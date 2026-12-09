// A repeatable input script for measuring a standalone app's frames, one
// step per pump, through the window host's own input path (`render.input`:
// the records SDL would deliver). It knows nothing of the app: it wheels and
// moves the pointer at the lead window's centre and resizes that window.
//
//   YORE_NATIVE_PERF_DRIVE=1            run the default script, then quit
//   YORE_NATIVE_PERF_DRIVE=scroll,resize   chosen segments (see SEGMENTS)
//   YORE_NATIVE_PERF_SHOTS=/dir/prefix  saves the window's surface at each
//                                       segment's end (PNG)
//   YORE_NATIVE_PERF_SHOT_PUMPS=N       also before each of a segment's
//                                       first N pumps, and every 100 ms of
//                                       the settle's first 2 s
//
// Pair it with YORE_NATIVE_FRAME_PROFILE=1 (frame-profile.ts): each segment
// marks the pumps it drives, so the profile splits by segment.
//
// A segment that gives input is input every turn: the run loop paces those
// turns by the display, as it would a user's continuous input. Idle
// segments give none, so the loop paces them as idle (`idle-minute`: one
// minute of wall time, for idle CPU).

import { writeFileSync } from "node:fs";
import type { Window } from "../../../sdk/gui/toolkit.ts";
import type { NativeSkiaAppEvent } from "../../../sdk/platform/native/skia/objects.ts";
import type { NativeWindowHost } from "../../../sdk/system/windows/internal/native-window-host.ts";
import { markNativeFrames } from "../../../sdk/platform/native/window-host/frame-profile.ts";

interface DriveTarget {
  readonly host: NativeWindowHost;
  input(win: Window, event: NativeSkiaAppEvent): void;
  snapshot(win: Window): Uint8Array | null;
  quit(): void;
}

interface Segment {
  readonly label: string;
  /** Pumps the segment drives; the step gets the pump's index in it. */
  readonly pumps: number;
  /** Wall time the segment lasts instead, ms (its pumps then don't count). */
  readonly ms?: number;
  /** It gives no input. */
  readonly quiet?: boolean;
  step(win: Window, index: number, target: DriveTarget): void;
}

function record(kind: number, x: number, y: number, wheelLines = 0): Float64Array {
  const values = new Float64Array(25);
  values[0] = kind;
  values[2] = x;
  values[3] = y;
  // SDL's wheel y is positive away from the user: negative scrolls down.
  values[11] = wheelLines;
  return values;
}

function centre(win: Window) {
  const frame = win.frame();
  return { x: Math.round(frame.width / 2), y: Math.round(frame.height / 2) };
}

function wheel(lines: number, pumps: number, label: string): Segment {
  return {
    label,
    pumps,
    step(win, _index, target) {
      const { x, y } = centre(win);
      const os = target.host.nativeWindow(win);
      target.input(win, { window: os, values: record(5, x, y, lines), text: "" });
    },
  };
}

/** The pointer moves one pixel back and forth inside one spot: every pump
 *  is an input that dirties the window with nothing to change (the floor). */
const control: Segment = {
  label: "control",
  pumps: 120,
  step(win, index, target) {
    const { x, y } = centre(win);
    const os = target.host.nativeWindow(win);
    target.input(win, { window: os, values: record(2, x + (index % 2), y), text: "" });
  },
};

/** The pointer sweeps back and forth across the middle half of the window
 *  at its centre line, 12 px a pump: whatever sits there is entered and
 *  left over and over (hover), with moves inside one target in between. */
const hover: Segment = {
  label: "hover",
  pumps: 240,
  step(win, index, target) {
    const { x, y } = centre(win);
    const span = Math.max(24, Math.round(win.frame().width / 2));
    const travel = (index * 12) % (2 * span);
    const offset = travel < span ? travel : 2 * span - travel;
    const os = target.host.nativeWindow(win);
    target.input(win, { window: os, values: record(2, x - span / 2 + offset, y), text: "" });
  },
};

function resize(label: string, pumps: number, dw: number, dh: number): Segment {
  return {
    label,
    pumps,
    step(win) {
      const frame = win.frame();
      win.setGeometry({ width: frame.width + dw, height: frame.height + dh });
    },
  };
}

function setSize(label: string, scale: number): Segment {
  let base: { width: number; height: number } | null = null;
  return {
    label,
    pumps: 60,
    step(win, index) {
      base ??= { width: win.frame().width, height: win.frame().height };
      if (index === 0)
        win.setGeometry({
          width: Math.round(base.width * scale),
          height: Math.round(base.height * scale),
        });
    },
  };
}

const idle = (label: string, pumps: number): Segment => ({
  label,
  pumps,
  quiet: true,
  step() {},
});

/** 3 lines (48 px) a pump: a brisk two-finger scroll, through ~7,500 px of
 *  tiles in ~160 pumps. */
const SEGMENTS: Record<string, Segment[]> = {
  control: [control, idle("idle", 30)],
  hover: [hover, idle("idle", 30)],
  "idle-minute": [{ label: "idle-minute", pumps: 0, ms: 60_000, quiet: true, step() {} }],
  scroll: [
    wheel(-3, 180, "scroll-cold-down"),
    wheel(3, 180, "scroll-up"),
    wheel(-3, 180, "scroll-warm-down"),
    wheel(3, 180, "scroll-warm-up"),
    idle("idle", 30),
  ],
  resize: [
    resize("resize-grow", 40, 16, 12),
    resize("resize-shrink", 40, -16, -12),
    idle("idle", 30),
  ],
  // A fling: 8 lines (128 px) a pump, cold then back up through ~11,500 px.
  fast: [wheel(-8, 90, "fast-cold-down"), wheel(8, 90, "fast-up"), idle("idle", 30)],
  // The same warm scroll at ~2x the window area: does it scale with pixels?
  large: [
    setSize("large-set", Math.SQRT2),
    wheel(-3, 120, "large-scroll-down"),
    wheel(3, 120, "large-scroll-up"),
    setSize("large-back", Math.SQRT1_2),
    idle("idle", 30),
  ],
};

const DEFAULT = ["control", "scroll", "control", "resize", "large"];

/** The driver, when `YORE_NATIVE_PERF_DRIVE` asks for one; null otherwise.
 *  `step` runs before each pump; it says whether it gave input. */
export function nativePerfDrive(target: DriveTarget): { step(): boolean } | null {
  const flag = process.env["YORE_NATIVE_PERF_DRIVE"];
  if (!flag) return null;
  const names = flag === "1" ? DEFAULT : flag.split(",");
  const segments = names.flatMap((name) => {
    const segment = SEGMENTS[name];
    if (!segment) throw new Error(`Unknown perf segment: ${name}`);
    return segment;
  });
  const shots = process.env["YORE_NATIVE_PERF_SHOTS"];
  const settleMs = Number(process.env["YORE_NATIVE_PERF_SETTLE_MS"] ?? 6000);
  const shotPumps = Number(process.env["YORE_NATIVE_PERF_SHOT_PUMPS"] ?? 0);
  let settleShot = 0;
  let shown: number | null = null;
  let at = 0;
  let index = 0;
  let done = false;
  const log = (...values: unknown[]) => {
    console.log("[native-perf-drive]", ...values);
  };
  const shoot = (win: Window, label: string) => {
    if (!shots) return;
    const png = target.snapshot(win);
    if (png) writeFileSync(`${shots}-${String(at)}-${label}.png`, png);
  };
  let started = 0;
  return {
    step() {
      if (done) return false;
      const win = target.host.windows()[0];
      if (!win) return false;
      if (shown === null) {
        shown = performance.now();
        markNativeFrames("settle");
        log("window shown; settling", settleMs, "ms");
      }
      const settled = performance.now() - shown;
      if (shotPumps && settled < 2000 && settled >= settleShot * 100) {
        try {
          shoot(win, `settle-${String(settleShot * 100).padStart(4, "0")}`);
          settleShot = Math.floor(settled / 100) + 1;
        } catch {
          // Nothing presented yet: try again next check.
        }
      }
      if (settled < settleMs) return false;
      const segment = segments[at];
      if (!segment) {
        done = true;
        markNativeFrames("end");
        shoot(win, "end");
        log("done", "epochMs", Date.now());
        target.quit();
        return false;
      }
      if (index === 0) {
        started = performance.now();
        markNativeFrames(segment.label);
        shoot(win, `before-${segment.label}`);
        log("segment", segment.label, segment.pumps, "pumps", "epochMs", Date.now());
      }
      const first = index === 0;
      if (index > 0 && index < shotPumps)
        shoot(win, `${segment.label}-p${String(index).padStart(3, "0")}`);
      segment.step(win, index, target);
      index++;
      const over =
        segment.ms === undefined
          ? index >= segment.pumps
          : performance.now() - started >= segment.ms;
      if (over) {
        index = 0;
        at++;
      }
      // A segment's first step counts as input even when quiet, so the
      // loop takes its next turn at once and that turn's sample is the
      // segment's first: an idle loop would otherwise leave the previous
      // segment's last sample open across its wait.
      return first || !segment.quiet;
    },
  };
}
