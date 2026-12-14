// A repeatable input script for measuring a standalone app's frames, one
// step per pump, through the window host's own input path (`render.input`:
// the records SDL would deliver). It knows nothing of the app: it wheels and
// moves the pointer at the lead window's centre, resizes that window, and
// types or clicks what the environment names.
//
//   YORE_NATIVE_PERF_DRIVE=1            run the default script, then quit
//   YORE_NATIVE_PERF_DRIVE=scroll,resize   chosen segments (see SEGMENTS)
//   YORE_NATIVE_PERF_SHOTS=/dir/prefix  saves the window's surface at each
//                                       segment's end (PNG)
//   YORE_NATIVE_PERF_SHOT_PUMPS=N       also before each of a segment's
//                                       first N pumps, and every 100 ms of
//                                       the settle's first 2 s
//   YORE_NATIVE_PERF_KEYS=12\n          what `keys` types (JSON escapes)
//   YORE_NATIVE_PERF_CLICKS=40,60;90,60 where `clicks` clicks (window points
//                                       of the key window); "|" waits 1 s
//   YORE_NATIVE_PERF_SIZE=1084,811      the window size `size` sets (points)
//   YORE_NATIVE_WHEEL_RECORD=/path.json records every wheel event the OS
//                                       delivers (SDL's timestamps), written
//                                       when the app ends; needs no drive
//   YORE_NATIVE_WHEEL_REPLAY=/path.json the stream `fling` replays, in place
//                                       of its built-in one
//   YORE_NATIVE_WHEEL_CLOCK=pump        `fling` advances the stream's clock
//                                       one display period (1/120 s) a pump
//                                       instead of by wall time: every build
//                                       takes the same events in the same
//                                       turns (for the oracles and shots)
//
// Pair it with YORE_NATIVE_FRAME_PROFILE=1 (frame-profile.ts): each segment
// marks the pumps it drives, so the profile splits by segment.
//
// A segment that gives input is input every turn: the run loop paces those
// turns by the display, as it would a user's continuous input. Idle
// segments give none, so the loop paces them as idle (`idle-minute`: one
// minute of wall time, for idle CPU).

import { readFileSync, writeFileSync } from "node:fs";
import type { Window } from "../../../sdk/gui/toolkit.ts";
import type { NativeSkiaAppEvent } from "../../../sdk/platform/native/skia/objects.ts";
import type { NativeWindowHost } from "../../../sdk/system/windows/internal/native-window-host.ts";
import { minimizeWindow, restoreWindow, toggleMaximize } from "../../../sdk/system/windows.ts";
import { alertDialog } from "../../../sdk/system/dialog.ts";
import { markNativeFrames } from "../../../sdk/platform/native/window-host/frame-profile.ts";
import { markFlushSegment } from "../../../sdk/platform/renderer/skia-flush-debug.ts";
import {
  layoutVerifyCounts,
  layoutVerifyMode,
} from "../../../sdk/platform/renderer/skia-layout-verify.ts";

interface DriveTarget {
  readonly host: NativeWindowHost;
  input(win: Window, event: NativeSkiaAppEvent): void;
  /** Queues `event` as the OS would: the host's next pump reads it with its
   *  batch of events. */
  post(event: NativeSkiaAppEvent): void;
  /** A key pressed through the OS (the app's test hook), when it has one. */
  press?(win: Window, key: { scancode: number; keyCode: number; characters: string }): void;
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
  /** It ends when this says so (its pumps and time then don't count). */
  over?(): boolean;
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

/** One wheel event of a stream: `t` ms from the stream's start (SDL's event
 *  clock), at window point (x, y), with SDL's wheel amounts (lines; a precise
 *  trackpad's are a tenth of its pixels). */
export interface WheelStreamEvent {
  readonly t: number;
  readonly x: number;
  readonly y: number;
  readonly dx: number;
  readonly dy: number;
}

/** A trackpad fling as macOS delivers one at 120 Hz: the fingers speed up
 *  over 80 ms, lift, and the momentum decays 2.5% an event until it is under
 *  half a pixel. `peak` is the fastest event, in trackpad pixels (SDL
 *  reports a tenth of that as lines). Downwards (`sign` -1) or back up. */
export function syntheticFling(peak: number, sign: 1 | -1): WheelStreamEvent[] {
  const events: WheelStreamEvent[] = [];
  const period = 1000 / 120;
  let t = 0;
  const add = (pixels: number) => {
    events.push({ t, x: -1, y: -1, dx: 0, dy: (sign * pixels) / 10 });
    t += period;
  };
  for (let i = 1; i <= 10; i++) add((peak * i) / 10);
  for (let speed = peak * 0.975; speed >= 0.5; speed *= 0.975) add(speed);
  return events;
}

function wheelStream(): WheelStreamEvent[] {
  const path = process.env["YORE_NATIVE_WHEEL_REPLAY"];
  if (!path) {
    // Down hard, a pause, back up hard, a pause, and a gentler pair.
    const parts = [syntheticFling(240, -1), syntheticFling(240, 1), syntheticFling(90, -1)];
    let start = 0;
    return parts.flatMap((part) => {
      const shifted = part.map((event) => ({ ...event, t: event.t + start }));
      start = (shifted[shifted.length - 1]?.t ?? start) + 600;
      return shifted;
    });
  }
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!Array.isArray(parsed)) throw new Error("wheel replay: expected an array of events");
  return parsed.map((value: unknown) => {
    const event = value as Partial<WheelStreamEvent>;
    for (const key of ["t", "x", "y", "dx", "dy"] as const)
      if (!Number.isFinite(event[key])) throw new Error(`wheel replay: an event has no ${key}`);
    return event as WheelStreamEvent;
  });
}

/** Replays a wheel stream at its own timing: each pump posts the events due
 *  by then, so a slow turn finds several waiting, as with a real trackpad.
 *  An event with no place (x < 0) goes to the window's centre. */
function replay(label: string): Segment {
  const events = wheelStream();
  const byPump = process.env["YORE_NATIVE_WHEEL_CLOCK"] === "pump";
  const origin = events[0]?.t ?? 0;
  const last = (events[events.length - 1]?.t ?? origin) - origin;
  let next = 0;
  let started = 0;
  let clock = 0;
  return {
    label,
    pumps: 0,
    over: () => next >= events.length && clock >= last + 400,
    step(win, index, target) {
      if (index === 0) {
        next = 0;
        started = performance.now();
        log(
          "replay",
          events.length,
          "events over",
          Math.round(last),
          "ms;",
          byPump ? "pump clock" : "wall clock",
        );
      }
      clock = byPump ? index * (1000 / 120) : performance.now() - started;
      const os = target.host.nativeWindow(win);
      const mid = centre(win);
      for (; next < events.length; next++) {
        const event = events[next];
        if (!event || event.t - origin > clock) break;
        const values = record(
          5,
          event.x < 0 ? mid.x : event.x,
          event.y < 0 ? mid.y : event.y,
          event.dy,
        );
        values[1] = event.t;
        values[10] = event.dx;
        target.post({ window: os, values, text: "" });
      }
    },
  };
}

/** Sets the window's size once (`YORE_NATIVE_PERF_SIZE`, "width,height" in
 *  points), then lets it settle. */
function sized(): Segment {
  const [width, height] = (process.env["YORE_NATIVE_PERF_SIZE"] ?? "").split(",").map(Number);
  if (!width || !height || !Number.isFinite(width) || !Number.isFinite(height))
    throw new Error("perf size: YORE_NATIVE_PERF_SIZE=width,height");
  return {
    label: "size",
    pumps: 90,
    step(win, index) {
      if (index === 0) win.setGeometry({ width, height });
    },
  };
}

function log(...values: unknown[]): void {
  console.log("[native-perf-drive]", ...values);
}

/** The wheel events the OS delivered, kept for `YORE_NATIVE_WHEEL_RECORD`. */
export function nativeWheelRecorder(): {
  note(events: readonly NativeSkiaAppEvent[]): void;
  write(): void;
} | null {
  const path = process.env["YORE_NATIVE_WHEEL_RECORD"];
  if (!path) return null;
  const kept: WheelStreamEvent[] = [];
  return {
    note(events) {
      for (const { values: v } of events)
        if (v[0] === 5 && v[14] !== 1)
          kept.push({ t: v[1] ?? 0, x: v[2] ?? 0, y: v[3] ?? 0, dx: v[10] ?? 0, dy: v[11] ?? 0 });
    },
    write() {
      writeFileSync(path, JSON.stringify(kept));
      log("wheel record:", kept.length, "events to", path);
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

/** A US-layout key typed without modifiers: SDL's scancode and macOS's
 *  virtual key code. */
const KEYS: Record<string, readonly [scancode: number, keyCode: number]> = {
  a: [4, 0],
  b: [5, 11],
  c: [6, 8],
  d: [7, 2],
  e: [8, 14],
  f: [9, 3],
  g: [10, 5],
  h: [11, 4],
  i: [12, 34],
  j: [13, 38],
  k: [14, 40],
  l: [15, 37],
  m: [16, 46],
  n: [17, 45],
  o: [18, 31],
  p: [19, 35],
  q: [20, 12],
  r: [21, 15],
  s: [22, 1],
  t: [23, 17],
  u: [24, 32],
  v: [25, 9],
  w: [26, 13],
  x: [27, 7],
  y: [28, 16],
  z: [29, 6],
  "1": [30, 18],
  "2": [31, 19],
  "3": [32, 20],
  "4": [33, 21],
  "5": [34, 23],
  "6": [35, 22],
  "7": [36, 26],
  "8": [37, 28],
  "9": [38, 25],
  "0": [39, 29],
  "\n": [40, 36],
  "\u001b": [41, 53],
  "\b": [42, 51],
  " ": [44, 49],
  "-": [45, 27],
  "=": [46, 24],
  ".": [55, 47],
  "/": [56, 44],
};

/** Types `text` through the OS (`YORE_NATIVE_PERF_KEYS`; "\n" is Return,
 *  "\u001b" Escape, "\b" Backspace; unshifted US-layout keys only): per
 *  character the app's test hook pushes SDL's key-down and sends macOS the
 *  key's event, whose text the system's input path makes, as a keyboard's;
 *  the key's release follows a pump later. Keys go to the key window. */
function typing(text: string): Segment {
  const chars = Array.from(text);
  if (!chars.length) throw new Error("perf keys: nothing to type");
  for (const char of chars)
    if (!KEYS[char]) throw new Error(`perf keys: cannot type ${JSON.stringify(char)}`);
  return {
    label: "keys",
    pumps: chars.length * 2,
    step(lead, index, target) {
      if (!target.press) throw new Error("perf keys: the app has no key test hook");
      // A dialog the clicks opened, or the lead window. With no key window
      // (the app is not frontmost) the lead window, which the OS keeps.
      const win = target.host.keyWindow() ?? lead;
      if (index === 0 && win !== lead) console.log("[native-perf-drive] keys: into the key window");
      const char = chars[Math.floor(index / 2)] ?? "";
      const [scancode, keyCode] = KEYS[char] ?? [0, 0];
      const characters = char === "\n" ? "\r" : char;
      if (index % 2 === 0) {
        target.press(win, { scancode, keyCode, characters });
        return;
      }
      const values = record(7, 0, 0);
      values[6] = characters === "\b" ? 8 : characters.charCodeAt(0); // SDL's keycode
      values[7] = scancode;
      target.input(win, { window: target.host.nativeWindow(win), values, text: "" });
    },
  };
}

/** Clicks the left button at each point (`YORE_NATIVE_PERF_CLICKS`:
 *  "x,y;x,y" in window points; the centre by default): a move and press,
 *  then the release a pump later. Each click goes to the window that holds
 *  the keyboard (a dialog an earlier click opened), else the lead window. */
function clicking(points: string): Segment {
  const at = points
    .split(";")
    .filter(Boolean)
    .map((pair) => {
      const [x, y] = pair.split(",").map(Number);
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error(`perf clicks: ${pair}`);
      return { x: x ?? 0, y: y ?? 0 };
    });
  // The window a click pressed in, which its release goes to.
  let pressed: Window | null = null;
  return {
    label: "clicks",
    pumps: Math.max(1, at.length) * 2,
    step(lead, index, target) {
      if (index % 2 === 0) pressed = target.host.keyWindow() ?? lead;
      const win = pressed ?? lead;
      const point = at[Math.floor(index / 2)] ?? centre(win);
      const os = target.host.nativeWindow(win);
      if (index % 2 === 0)
        target.input(win, { window: os, values: record(2, point.x, point.y), text: "" });
      const values = record(index % 2 === 0 ? 3 : 4, point.x, point.y);
      values[4] = 1; // the left button
      target.input(win, { window: os, values, text: "" });
    },
  };
}

/** A window command as its titlebar button gives it, then a second and a
 *  half for the OS's animation of it (a minimize's is about 0.6 s). */
function windowCommand(label: string, command: (win: Window) => void): Segment {
  return {
    label,
    pumps: 0,
    ms: 1500,
    quiet: true,
    step(win, index) {
      if (index === 0) command(win);
    },
  };
}

/** A second with no input: what the clicks opened settles first. */
const wait: Segment = { label: "wait", pumps: 0, ms: 1000, quiet: true, step() {} };

/** `YORE_NATIVE_PERF_CLICKS` groups split by "|" ("19,36|170,55"): each
 *  group's clicks, then a wait, so a later group can click in a dialog an
 *  earlier one opened. */
function clickGroups(spec: string | undefined): Segment[] {
  return (spec ?? "")
    .split("|")
    .flatMap((group, i) => (i === 0 ? [clicking(group)] : [wait, clicking(group)]));
}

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

/** Each segment list, built only when a drive names it: `keys` and `clicks`
 *  read (and check) their environment then, never at import. 3 lines
 *  (48 px) a pump: a brisk two-finger scroll, through ~7,500 px of tiles in
 *  ~160 pumps. */
const SEGMENTS: Record<string, () => Segment[]> = {
  control: () => [control, idle("idle", 30)],
  hover: () => [hover, idle("idle", 30)],
  // JSON string escapes, so a shell can say "12\\n".
  keys: () => [
    typing(
      JSON.parse(
        `"${(process.env["YORE_NATIVE_PERF_KEYS"] ?? "12").replace(/"/g, '\\"')}"`,
      ) as string,
    ),
    idle("idle", 30),
  ],
  clicks: () => [...clickGroups(process.env["YORE_NATIVE_PERF_CLICKS"]), idle("idle", 30)],
  "idle-minute": () => [{ label: "idle-minute", pumps: 0, ms: 60_000, quiet: true, step() {} }],
  wait: () => [wait],
  minimize: () => [windowCommand("minimize", minimizeWindow)],
  restore: () => [windowCommand("restore", restoreWindow)],
  zoom: () => [windowCommand("zoom", toggleMaximize)],
  dialog: () => [
    windowCommand("dialog", () => void alertDialog("A second window.", { title: "Second" })),
  ],
  scroll: () => [
    wheel(-3, 180, "scroll-cold-down"),
    wheel(3, 180, "scroll-up"),
    wheel(-3, 180, "scroll-warm-down"),
    wheel(3, 180, "scroll-warm-up"),
    idle("idle", 30),
  ],
  resize: () => [
    resize("resize-grow", 40, 16, 12),
    resize("resize-shrink", 40, -16, -12),
    idle("idle", 30),
  ],
  // A trackpad: one wheel event a display frame, as macOS delivers a
  // precise scroll. 0.75 lines (12 px) a frame is a steady read-along
  // scroll; 2 lines (32 px) a brisk flick. Each covers ~2,900 / ~3,800 px.
  pad: () => [
    wheel(-0.75, 240, "pad-cold-down"),
    wheel(0.75, 240, "pad-up"),
    wheel(-0.75, 240, "pad-warm-down"),
    wheel(-2, 120, "flick-down"),
    wheel(2, 120, "flick-up"),
    idle("idle", 30),
  ],
  // The window at `YORE_NATIVE_PERF_SIZE`.
  size: () => [sized()],
  // A recorded (or built-in) trackpad fling, at its own timing.
  fling: () => [replay("fling"), idle("idle", 30)],
  // A fling: 8 lines (128 px) a pump, cold then back up through ~11,500 px.
  fast: () => [wheel(-8, 90, "fast-cold-down"), wheel(8, 90, "fast-up"), idle("idle", 30)],
  // The same warm scroll at ~2x the window area: does it scale with pixels?
  large: () => [
    setSize("large-set", Math.SQRT2),
    wheel(-3, 120, "large-scroll-down"),
    wheel(3, 120, "large-scroll-up"),
    setSize("large-back", Math.SQRT1_2),
    idle("idle", 30),
  ],
};

const DEFAULT = ["control", "scroll", "control", "resize", "large"];

/** Whether the drive types keys, which needs the app's key test hook (it
 *  costs a readback a frame, so a measuring run leaves it off). */
export function nativePerfDriveTypes(): boolean {
  const flag = process.env["YORE_NATIVE_PERF_DRIVE"];
  return !!flag && flag.split(",").includes("keys");
}

/** The driver, when `YORE_NATIVE_PERF_DRIVE` asks for one; null otherwise.
 *  `step` runs once a turn, before its pump; `check` is an idle loop's
 *  look between turns. Each says whether the drive gave input, and the
 *  drive advances once per turn either way: input `check` gave is the next
 *  turn's, whose `step` then reports it without stepping again (two
 *  inputs before one pump skewed a segment's per-pump samples). */
export function nativePerfDrive(target: DriveTarget): { step(): boolean; check(): boolean } | null {
  const flag = process.env["YORE_NATIVE_PERF_DRIVE"];
  if (!flag) return null;
  const names = flag === "1" ? DEFAULT : flag.split(",");
  const segments = names.flatMap((name) => {
    const build = SEGMENTS[name];
    if (!build) throw new Error(`Unknown perf segment: ${name}`);
    return build();
  });
  const shots = process.env["YORE_NATIVE_PERF_SHOTS"];
  const settleMs = Number(process.env["YORE_NATIVE_PERF_SETTLE_MS"] ?? 6000);
  const shotPumps = Number(process.env["YORE_NATIVE_PERF_SHOT_PUMPS"] ?? 0);
  let settleShot = 0;
  let shown: number | null = null;
  let at = 0;
  let index = 0;
  let done = false;
  // With yore.skia.damageVerify (or damageDebug) on, the renderer keeps running
  // counts of the frames it checked; the totals at each segment boundary split
  // them by segment.
  const logVerify = () => {
    const counts = (globalThis as { yoreSkiaDamageVerify?: object }).yoreSkiaDamageVerify;
    if (counts) log("damage-verify", JSON.stringify(counts));
    // The layout oracle's counts, the same way (skia-layout-verify.ts).
    if (layoutVerifyMode() !== "off") log("layout-verify", JSON.stringify(layoutVerifyCounts()));
  };
  const shoot = (win: Window, label: string) => {
    if (!shots) return;
    const png = target.snapshot(win);
    if (png) writeFileSync(`${shots}-${String(at)}-${label}.png`, png);
    // A dialog holding the keyboard is a window of its own: shoot it too,
    // once it has presented a frame.
    const key = target.host.keyWindow();
    if (!key || key === win) return;
    try {
      const keyPng = target.snapshot(key);
      if (keyPng) writeFileSync(`${shots}-${String(at)}-${label}-key.png`, keyPng);
    } catch {
      // Not presented yet.
    }
  };
  let started = 0;
  /** `check` gave input the turn it wakes has not taken yet. */
  let owed = false;
  const advance = (): boolean => {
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
      logVerify();
      shoot(win, "end");
      log("done", "epochMs", Date.now());
      target.quit();
      return false;
    }
    if (index === 0) {
      started = performance.now();
      markNativeFrames(segment.label);
      markFlushSegment(segment.label);
      logVerify();
      shoot(win, `before-${segment.label}`);
      log("segment", segment.label, segment.pumps, "pumps", "epochMs", Date.now());
    }
    const first = index === 0;
    if (index > 0 && index < shotPumps)
      shoot(win, `${segment.label}-p${String(index).padStart(3, "0")}`);
    segment.step(win, index, target);
    index++;
    const over = segment.over
      ? segment.over()
      : segment.ms === undefined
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
  };
  return {
    step() {
      if (owed) {
        owed = false;
        return true;
      }
      return advance();
    },
    check() {
      if (!owed) owed = advance();
      return owed;
    },
  };
}
