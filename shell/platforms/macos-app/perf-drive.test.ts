import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { NativeSkiaAppEvent } from "../../../sdk/platform/native/skia/objects.ts";
import type { Window } from "../../../sdk/gui/toolkit.ts";
import type { NativeWindowHost } from "../../../sdk/system/windows/internal/native-window-host.ts";
import { nativePerfDrive, nativeWheelRecorder } from "./perf-drive.ts";

const saved = { ...process.env };
afterEach(() => {
  for (const key of Object.keys(process.env))
    if (!(key in saved)) Reflect.deleteProperty(process.env, key);
  Object.assign(process.env, saved);
});

function target() {
  const win = { frame: () => ({ width: 200, height: 100 }) } as unknown as Window;
  const host = {
    windows: () => [win],
    nativeWindow: () => null,
    keyWindow: () => null,
  } as unknown as NativeWindowHost;
  const inputs: number[] = [];
  return {
    inputs,
    drive: {
      host,
      input: (_win: Window, event: { values: Float64Array }) => {
        inputs.push(event.values[0] ?? -1);
      },
      snapshot: () => null,
      quit: () => {},
    },
  };
}

test("a segment that is not asked for never reads its environment", () => {
  // Untypable keys only fail a drive that types them.
  process.env["YORE_NATIVE_PERF_KEYS"] = "É";
  process.env["YORE_NATIVE_PERF_DRIVE"] = "control";
  process.env["YORE_NATIVE_PERF_SETTLE_MS"] = "0";
  expect(nativePerfDrive(target().drive)).not.toBeNull();
  process.env["YORE_NATIVE_PERF_DRIVE"] = "keys";
  expect(() => nativePerfDrive(target().drive)).toThrow("cannot type");
});

test("input an idle check gave is the next turn's: one step per turn", () => {
  process.env["YORE_NATIVE_PERF_DRIVE"] = "control";
  process.env["YORE_NATIVE_PERF_SETTLE_MS"] = "0";
  const t = target();
  const drive = nativePerfDrive(t.drive);
  if (!drive) throw new Error("no drive");
  // The first look marks the settle; the next gives the segment's first move.
  drive.check();
  expect(drive.check()).toBe(true);
  expect(t.inputs).toHaveLength(1);
  // Checking again while that turn has not come gives nothing more.
  expect(drive.check()).toBe(true);
  expect(t.inputs).toHaveLength(1);
  // The turn takes it without stepping again; the next turn steps.
  expect(drive.step()).toBe(true);
  expect(t.inputs).toHaveLength(1);
  expect(drive.step()).toBe(true);
  expect(t.inputs).toHaveLength(2);
});

test("a wheel recording keeps the OS's wheels, as a stream a fling replays", () => {
  const dir = mkdtempSync(join(tmpdir(), "wheel-record-"));
  const path = join(dir, "wheels.json");
  process.env["YORE_NATIVE_WHEEL_RECORD"] = path;
  const recorder = nativeWheelRecorder();
  if (!recorder) throw new Error("no recorder");
  const event = (kind: number, pinch: number) => {
    const values = new Float64Array(16);
    values.set([kind, 1234.5, 40, 50], 0);
    values[10] = 0.25;
    values[11] = -1.6;
    values[14] = pinch;
    return { window: null, values, text: "" } as unknown as NativeSkiaAppEvent;
  };
  // A pointer move and a pinch are not a scroll.
  recorder.note([event(1, 0), event(5, 0), event(5, 1)]);
  recorder.write();
  try {
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual([
      { t: 1234.5, x: 40, y: 50, dx: 0.25, dy: -1.6 },
    ]);
  } finally {
    rmSync(dir, { recursive: true });
  }
});
