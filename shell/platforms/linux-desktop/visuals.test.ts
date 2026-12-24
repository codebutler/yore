import { afterEach, expect, test } from "bun:test";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import type { DesktopRect } from "../../../sdk/platform/desktop-area.ts";
import type { DesktopObstacleRect } from "../../../sdk/platform/desktop-obstacles.ts";
import type { DesktopPointerSample } from "../../../sdk/platform/input-contract.ts";
import type { RawInputSample } from "../../../sdk/platform/input.ts";
import type { DesktopFeed } from "../linux-programs/wallpaper/feed.ts";
import { createVisual } from "./visuals.ts";

const wide = { left: 0, top: 0, width: 1440, height: 900 };
const short = { left: 1440, top: 100, width: 1024, height: 768 };

const stops: (() => void)[] = [];
afterEach(() => {
  while (stops.length) stops.pop()?.();
});

class Program extends EventEmitter {
  readonly told: DesktopFeed[] = [];
  readonly stdin = Object.assign(new EventEmitter(), {
    writableLength: 0,
    write: (line: string) => this.told.push(JSON.parse(line) as DesktopFeed) > 0,
    end: () => {},
  });
  killed = false;
  constructor(readonly pid: number) {
    super();
  }
  kill() {
    this.killed = true;
  }
}

function rig(layer: "wallpaper" | "saver", first: readonly DesktopRect[]) {
  let screens = first;
  let changed = () => {};
  let heard: (sample: RawInputSample) => void = () => {};
  const programs: Program[] = [];
  const shown = new Map<number, () => DesktopRect>();
  const standing: DesktopObstacleRect[] = [
    { id: "bar", kind: "taskbar", frame: null, left: 0, top: 870, right: 1440, bottom: 900 },
    { id: "win", kind: "window", frame: null, left: 1400, top: 150, right: 1500, bottom: 250 },
  ];
  const visual = createVisual(
    {
      showAs(pid, _layer, screen) {
        shown.set(pid, screen);
        return () => shown.delete(pid);
      },
      screens: () => screens,
      onScreensChange(listener) {
        changed = listener;
        return () => {
          changed = () => {};
        };
      },
      obstacles: () => standing,
      isSeen: () => true,
      taken: () => [{ edge: "bottom", size: 30 }],
      onInput(listener) {
        heard = listener;
        return () => {};
      },
    },
    layer,
    () => {
      const program = new Program(programs.length + 1);
      programs.push(program);
      return Promise.resolve(program as unknown as ChildProcess);
    },
  );
  stops.push(() => {
    visual.stop();
  });
  return {
    visual,
    programs,
    places: () => Array.from(shown, ([pid, screen]) => [pid, screen()]),
    async setScreens(next: readonly DesktopRect[]) {
      screens = next;
      changed();
      await Bun.sleep(0);
    },
    point(phase: DesktopPointerSample["phase"], x: number, y: number, buttons = 0) {
      const sample = {
        ...{ phase, x, y, buttons, button: buttons ? 0 : -1, overChrome: false },
        ...{ shift: false, ctrl: false, alt: false, meta: false },
      };
      heard({ type: "pointer", sample, movementX: 1, movementY: 2 });
    },
    pointers: (program: number) =>
      (programs[program]?.told ?? []).flatMap((feed) =>
        feed.type === "pointer" ? [[feed.sample.phase, feed.sample.x, feed.sample.y]] : [],
      ),
  };
}

test("each monitor has a wallpaper of its own, told what stands on it", async () => {
  const { visual, programs, places } = rig("wallpaper", [wide, short]);
  await visual.start();
  expect(places()).toEqual([
    [1, wide],
    [2, short],
  ]);
  expect(programs.map(({ told }) => told[0])).toEqual([
    {
      type: "desktop",
      standing: [
        ["bar", "taskbar", 0, 870, 1440, 900],
        ["win", "window", 1400, 150, 1500, 250],
      ],
      taken: [{ edge: "bottom", size: 30 }],
    },
    { type: "desktop", standing: [["win", "window", -40, 50, 60, 150]], taken: [] },
  ]);
});

test("monitors that show the same have one", async () => {
  const { visual, places } = rig("saver", [wide, wide, { ...wide, width: 800 }]);
  await visual.start();
  expect(places()).toEqual([[1, wide]]);
});

test("a monitor that comes gets one, and one that goes takes its own along", async () => {
  const { visual, programs, places, setScreens } = rig("wallpaper", [wide]);
  await visual.start();
  await setScreens([short, wide]);
  expect(places()).toEqual([
    [1, short],
    [2, wide],
  ]);
  await setScreens([wide]);
  expect(places()).toEqual([[1, wide]]);
  expect(programs.map(({ killed }) => killed)).toEqual([false, true]);
  // That was no end of the wallpaper.
  programs[1]?.emit("exit");
  expect(visual.isActive()).toBe(true);
});

test("the pointer is the monitor's it is on, or was pressed on", async () => {
  const { visual, point, pointers } = rig("wallpaper", [wide, short]);
  await visual.start();
  point("move", 1430, 200);
  point("move", 1450, 200);
  expect(pointers(0)).toEqual([
    ["move", 1430, 200],
    ["leave", 1450, 200],
  ]);
  point("down", 1450, 200, 1);
  point("move", 1400, 200, 1);
  point("up", 1400, 200);
  expect(pointers(1)).toEqual([
    ["move", 10, 100],
    ["down", 10, 100],
    ["move", -40, 100],
    ["up", -40, 100],
  ]);
  point("move", 1399, 200);
  expect(pointers(1).at(-1)).toEqual(["leave", -41, 100]);
  expect(pointers(0).at(-1)).toEqual(["move", 1399, 200]);
});

test("one that ends on its own ends on every monitor", async () => {
  const { visual, programs, places } = rig("saver", [wide, short]);
  await visual.start();
  programs[1]?.emit("exit");
  expect(visual.isActive()).toBe(false);
  expect(places()).toEqual([]);
  expect(programs[0]?.killed).toBe(true);
  // A saver hears nothing.
  expect(programs.flatMap(({ told }) => told)).toEqual([]);
});
