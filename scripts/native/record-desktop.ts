import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
// Records the native Skia desktop straight to a video file, with no window.
// The desktop draws into a CPU raster (headless-window.ts); a scenario module
// drives it with injected input, the same events SDL would deliver; every
// presented frame, with the pointer painted on, goes to an ffmpeg subprocess
// at a fixed frame rate on the wall clock (a frame that did not change is
// repeated). Guest engines run in their own workers in real time, so a
// recording is real time too.
//
//   YORE_SKIA_FFI_LIBRARY=…/libyore-skia.dylib \
//     bun scripts/native/record-desktop.ts --scenario my-demo.ts --out demo.mp4
//
// Options: --width 1920 --height 1080 --fps 30 --user Eric --profile <dir>
// (default: a fresh temporary profile) --library <dylib> --crf 18, and
// --paused to start with recording paused (the scenario calls record(true)).
// A scenario default-exports `async (driver: RecorderDriver) => void`; the
// recording ends when it returns. `.webm` writes VP9, anything else H.264.
// Needs ffmpeg on PATH; no display.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { createCursorPainter, type HeadlessCursor } from "./headless-cursor.ts";
import type { HeadlessFrame } from "./headless-window.ts";
import type { startNativeDesktop } from "./desktop.ts";

/** What a scenario drives the desktop with. Coordinates are desktop pixels. */
export interface RecorderDriver {
  readonly width: number;
  readonly height: number;
  /** The started desktop (scripts/native/desktop.ts startNativeDesktop). */
  readonly desktop: Awaited<ReturnType<typeof startNativeDesktop>>;
  wait(ms: number): Promise<void>;
  /** Waits until `ready()` holds, polling; throws after `ms`. */
  until(what: string, ready: () => boolean | Promise<boolean>, ms?: number): Promise<void>;
  /** Glides the pointer to (x, y) over `duration` ms (0: jumps). */
  move(x: number, y: number, duration?: number): Promise<void>;
  down(button?: "left" | "right" | "middle"): Promise<void>;
  up(button?: "left" | "right" | "middle"): Promise<void>;
  /** Moves there, then holds the press long enough for guest event loops to see it. */
  click(
    x: number,
    y: number,
    options?: {
      button?: "left" | "right" | "middle";
      double?: boolean;
      duration?: number;
      hold?: number;
    },
  ): Promise<void>;
  /** Presses at one point, glides to another, releases. */
  drag(x0: number, y0: number, x1: number, y1: number, duration?: number): Promise<void>;
  /** Types text one key at a time ("\n" is Enter), `delay` ms apart. */
  type(text: string, delay?: number): Promise<void>;
  /** Presses and releases a named key: Enter, Escape, Backspace, Tab,
   *  Delete, Home, End, ArrowUp/Down/Left/Right, or one character. */
  key(
    name: string,
    modifiers?: { shift?: boolean; ctrl?: boolean; alt?: boolean; meta?: boolean },
  ): Promise<void>;
  /** Writes the current frame to a PNG file. */
  screenshot(path: string): Promise<void>;
  /** Pauses or resumes the recording (setup a video should not show); the
   *  video continues where it paused, with no gap. */
  record(on: boolean): void;
}

const BUTTONS = { left: 1, middle: 2, right: 3 } as const;
const BUTTON_MASK = { left: 1, middle: 2, right: 4 } as const;
const SHIFTED = '~!@#$%^&*()_+{}|:"<>?';
const UNSHIFTED = "`1234567890-=[]\\;',./";
const PUNCTUATION: Record<string, number> = {
  " ": 44,
  "-": 45,
  "=": 46,
  "[": 47,
  "]": 48,
  "\\": 49,
  ";": 51,
  "'": 52,
  "`": 53,
  ",": 54,
  ".": 55,
  "/": 56,
};
const NAMED: Record<string, { scancode: number; keycode: number } | undefined> = {
  Enter: { scancode: 40, keycode: 13 },
  Escape: { scancode: 41, keycode: 27 },
  Backspace: { scancode: 42, keycode: 8 },
  Tab: { scancode: 43, keycode: 9 },
  Delete: { scancode: 76, keycode: 127 },
  Home: { scancode: 74, keycode: 0x4000_0000 | 74 },
  End: { scancode: 77, keycode: 0x4000_0000 | 77 },
  ArrowRight: { scancode: 79, keycode: 0x4000_0000 | 79 },
  ArrowLeft: { scancode: 80, keycode: 0x4000_0000 | 80 },
  ArrowDown: { scancode: 81, keycode: 0x4000_0000 | 81 },
  ArrowUp: { scancode: 82, keycode: 0x4000_0000 | 82 },
};
const SHIFT_KEY = { scancode: 225, keycode: 0x4000_0000 | 225 };
const MOD = { shift: 1, alt: 2, ctrl: 4, meta: 8 } as const;

/** The physical key (US layout) and modifier state that type `char`. */
export function keyForCharacter(char: string): {
  scancode: number;
  keycode: number;
  shift: boolean;
} {
  if (NAMED[char]) return { ...NAMED[char], shift: false };
  const code = requiredFixtureValue(
    char.codePointAt(0),
    "Expected fixture value: char.codePointAt(0)",
  );
  if (/^[a-z]$/.test(char)) return { scancode: 4 + code - 97, keycode: code, shift: false };
  if (/^[A-Z]$/.test(char)) return { scancode: 4 + code - 65, keycode: code, shift: true };
  if (/^[1-9]$/.test(char)) return { scancode: 29 + code - 48, keycode: code, shift: false };
  if (char === "0") return { scancode: 39, keycode: code, shift: false };
  if (char in PUNCTUATION) return { scancode: PUNCTUATION[char], keycode: code, shift: false };
  const at = SHIFTED.indexOf(char);
  if (at >= 0) {
    const base = keyForCharacter(UNSHIFTED[at]);
    return { scancode: base.scancode, keycode: code, shift: true };
  }
  throw new Error(`No US-layout key types ${JSON.stringify(char)}`);
}

function argument(name: string): string | undefined {
  const at = process.argv.indexOf(name);
  return at < 0 ? undefined : process.argv[at + 1];
}

/** Spawns the encoder; frames are written as raw RGBA. */
function startEncoder(out: string, width: number, height: number, fps: number, crf: number) {
  const codec = out.endsWith(".webm")
    ? [
        "-c:v",
        "libvpx-vp9",
        "-b:v",
        "0",
        "-crf",
        String(crf + 13),
        "-row-mt",
        "1",
        "-deadline",
        "realtime",
        "-cpu-used",
        "8",
      ]
    : [
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        String(crf),
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
      ];
  // node:child_process, not Bun.spawn: a frame is 8 MB, and the stream's
  // write()/"drain" contract is the backpressure that keeps every one of
  // them (Bun's FileSink lost a few hundred in a two-minute take).
  const ffmpeg = spawn(
    "ffmpeg",
    [
      "-y",
      "-loglevel",
      "error",
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgba",
      "-s",
      `${String(width)}x${String(height)}`,
      "-r",
      String(fps),
      "-i",
      "-",
      ...codec,
      out,
    ],
    { stdio: ["pipe", "inherit", "inherit"] },
  );
  const exited = new Promise<number>((resolve, reject) => {
    ffmpeg.once("error", reject);
    ffmpeg.once("exit", (code) => {
      resolve(code ?? 1);
    });
  });
  return {
    /** Resolves once the encoder has taken `frame` (waits out backpressure). */
    async write(frame: Uint8Array) {
      if (!ffmpeg.stdin.write(frame)) await once(ffmpeg.stdin, "drain");
    },
    /** Ends the stream; resolves with the encoder's exit code. */
    finish() {
      ffmpeg.stdin.end();
      return exited;
    },
  };
}

async function main() {
  const scenarioPath = argument("--scenario");
  const out = argument("--out");
  const library = argument("--library") ?? process.env.YORE_SKIA_FFI_LIBRARY;
  if (!scenarioPath || !out || !library)
    throw new Error(
      "Usage: YORE_SKIA_FFI_LIBRARY=… bun scripts/native/record-desktop.ts --scenario <file.ts> --out <video.mp4|webm> [--width 1920 --height 1080 --fps 30 --user Eric --profile <dir> --crf 18]",
    );
  const width = Number(argument("--width") ?? 1920);
  const height = Number(argument("--height") ?? 1080);
  const fps = Number(argument("--fps") ?? 30);
  const crf = Number(argument("--crf") ?? 18);
  const user = argument("--user") ?? "Eric";
  const scenarioModule: unknown = await import(
    isAbsolute(scenarioPath) ? scenarioPath : resolve(scenarioPath)
  );
  if (scenarioModule === null || typeof scenarioModule !== "object")
    throw new TypeError("Recorder scenario module is absent");
  const scenario: unknown = Reflect.get(scenarioModule, "default");
  if (typeof scenario !== "function")
    throw new TypeError("Recorder scenario has no default function");

  const { startNativeDesktop, createNativeStorage } = await import("./desktop.ts");
  const profile = argument("--profile") ?? (await mkdtemp(join(tmpdir(), "yore-record-")));
  const storage = createNativeStorage(profile);
  storage.local.set("yore.saver.disabled", "1");
  storage.local.set("yore.welcome.disabled", "1");
  storage.dispose();
  const desktop = await startNativeDesktop({
    library,
    profile,
    bootUser: user,
    width,
    height,
    headless: {},
    osPreferences: { dark: false, reducedMotion: false },
  });
  const headless = desktop.renderer.headless;
  if (!headless) throw new Error("The desktop did not start headless");
  await desktop.ready;

  // The pointer, painted on every frame the desktop presents.
  const paintCursor = createCursorPainter({
    kit: desktop.renderer.native.kit,
    makeSvg: desktop.renderer.makeSvg,
  });
  headless.setOverlay((canvas) => {
    const at = headless.pointer();
    paintCursor(canvas, desktop.cursor() as HeadlessCursor, at.x, at.y);
  });
  let latest: HeadlessFrame | null = null;
  headless.onFrame((frame) => {
    latest = frame;
  });
  // A moved pointer changes the picture even when the desktop has nothing
  // to redraw; present one more frame so the recording shows it.
  let pointerDrawn = { ...headless.pointer() };
  const redrawPointer = () => {
    const at = headless.pointer();
    if (at.x === pointerDrawn.x && at.y === pointerDrawn.y) return;
    pointerDrawn = { ...at };
    desktop.renderer.host.drawNow();
  };
  desktop.renderer.host.drawNow();

  // The encoder takes frames on the wall clock: frame n is whatever was
  // presented last at start + n / fps.
  const ffmpeg = startEncoder(out, width, height, fps, crf);
  let started = performance.now();
  let written = 0;
  let writing = false;
  let stopped = false;
  let recording = !process.argv.includes("--paused");
  const writeDue = async () => {
    if (writing || stopped || !recording) return;
    writing = true;
    try {
      redrawPointer();
      const due = Math.floor(((performance.now() - started) * fps) / 1000);
      while (written <= due && latest) {
        if (latest.width !== width || latest.height !== height)
          throw new Error(
            `Frame is ${String(latest.width)}×${String(latest.height)}, recording ${String(width)}×${String(height)}`,
          );
        await ffmpeg.write(latest.pixels);
        written++;
      }
    } finally {
      writing = false;
    }
  };
  const ticker = setInterval(() => void writeDue().catch(fail), 1000 / fps / 2);
  let failure: unknown;
  let failed = false;
  function fail(error: unknown) {
    if (failed) return;
    failed = true;
    failure = error;
  }

  let buttons = 0;
  let modifiers = 0;
  const inject = (values: number[], text = "") => {
    headless.inject(values, text);
  };
  const pump = () => Bun.sleep(1000 / fps);
  const at = () => headless.pointer();
  const keyEvent = (down: boolean, scancode: number, keycode: number, mods: number) => {
    const values = Array.from({ length: 16 }, () => 0);
    values[0] = down ? 6 : 7;
    values[6] = keycode;
    values[7] = scancode;
    values[8] = mods;
    values[15] = scancode >= 224 ? (scancode >= 228 ? 2 : 1) : 0;
    inject(values);
  };
  const driver: RecorderDriver = {
    width,
    height,
    desktop,
    wait: (ms) => Bun.sleep(ms),
    async until(what, ready, ms = 30_000) {
      const end = performance.now() + ms;
      while (!(await ready())) {
        if (performance.now() > end) throw new Error(`Timed out waiting for ${what}`);
        await Bun.sleep(50);
      }
    },
    async move(x, y, duration = 250) {
      const from = at();
      const steps = Math.max(1, Math.round(duration / (1000 / 60)));
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const ease = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
        const nx = from.x + (x - from.x) * ease;
        const ny = from.y + (y - from.y) * ease;
        const prev = at();
        const values = Array.from({ length: 16 }, () => 0);
        values[0] = 2;
        values[2] = nx;
        values[3] = ny;
        values[5] = buttons;
        values[6] = nx - prev.x;
        values[7] = ny - prev.y;
        values[8] = modifiers;
        inject(values);
        if (steps > 1) await Bun.sleep(duration / steps);
      }
    },
    async down(button = "left") {
      buttons |= BUTTON_MASK[button];
      const { x, y } = at();
      inject([3, 0, x, y, BUTTONS[button], 0, 0, 0, modifiers]);
      await pump();
    },
    async up(button = "left") {
      buttons &= ~BUTTON_MASK[button];
      const { x, y } = at();
      inject([4, 0, x, y, BUTTONS[button], 0, 0, 0, modifiers]);
      await pump();
    },
    async click(x, y, options = {}) {
      await driver.move(x, y, options.duration ?? 300);
      await Bun.sleep(80);
      for (let i = 0; i < (options.double ? 2 : 1); i++) {
        await driver.down(options.button);
        await Bun.sleep(options.hold ?? 60);
        await driver.up(options.button);
        if (options.double && i === 0) await Bun.sleep(60);
      }
    },
    async drag(x0, y0, x1, y1, duration = 600) {
      await driver.move(x0, y0);
      await driver.down();
      await driver.move(x1, y1, duration);
      await driver.up();
    },
    async type(text, delay = 55) {
      for (const char of text) {
        await driver.key(char === "\n" ? "Enter" : char);
        await Bun.sleep(delay);
      }
    },
    async key(name, mods = {}) {
      const key = keyForCharacter(name);
      const shift = key.shift || !!mods.shift;
      const held =
        (shift ? MOD.shift : 0) |
        (mods.alt ? MOD.alt : 0) |
        (mods.ctrl ? MOD.ctrl : 0) |
        (mods.meta ? MOD.meta : 0);
      if (shift) keyEvent(true, SHIFT_KEY.scancode, SHIFT_KEY.keycode, MOD.shift);
      modifiers = held;
      keyEvent(true, key.scancode, key.keycode, held);
      // SDL follows a printable key with its text, which text fields take.
      if (name.length === 1 && !mods.ctrl && !mods.alt && !mods.meta) inject([8], name);
      keyEvent(false, key.scancode, key.keycode, held);
      modifiers = 0;
      if (shift) keyEvent(false, SHIFT_KEY.scancode, SHIFT_KEY.keycode, 0);
      await pump();
    },
    record(on) {
      if (on === recording) return;
      recording = on;
      // Frame n is due at started + n / fps: resume from the frame written last.
      if (on) started = performance.now() - (written * 1000) / fps;
    },
    async screenshot(path) {
      desktop.renderer.host.drawNow();
      const frame = latest;
      if (!frame) throw new Error("No frame has been presented");
      const kit = desktop.renderer.native.kit;
      const image = kit.MakeImage(
        {
          width: frame.width,
          height: frame.height,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        },
        frame.pixels,
        frame.width * 4,
      );
      if (!image) throw new Error("Screenshot image failed");
      try {
        const png = image.encodeToBytes();
        if (!png) throw new Error("Screenshot encoding failed");
        await Bun.write(path, png);
      } finally {
        image.delete();
      }
    },
  };

  try {
    // The window is focused: text goes to whatever field has focus.
    inject([11]);
    await Reflect.apply(scenario, undefined, [driver]);
  } catch (error) {
    fail(error);
  }
  clearInterval(ticker);
  if (recording) await writeDue().catch(fail);
  stopped = true;
  const code = await ffmpeg.finish();
  await desktop.dispose().catch(fail);
  console.log(`[record] ${String(written)} frames (${(written / fps).toFixed(1)} s) → ${out}`);
  const readFailure = () => ({ failed, failure });
  const outcome = readFailure();
  if (outcome.failed) throw outcome.failure;
  if (code !== 0) throw new Error(`ffmpeg exited ${String(code)}`);
}

if (import.meta.main) {
  main().then(
    () => process.exit(0),
    (error: unknown) => {
      console.error("[record] failed:", error);
      process.exit(1);
    },
  );
}
