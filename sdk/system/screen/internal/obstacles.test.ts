import { fixturePromise } from "../../../std/testing/promise.ts";
import { expect, test } from "bun:test";
import type { Window } from "../../../gui/toolkit.ts";
import type { WidgetId } from "../../../platform/renderer/types.ts";
import type { AppWindow } from "../../scripting/apps.ts";
import { describeObstacles } from "./obstacles.ts";

const frame = (n: number) => n as WidgetId;

test("each obstacle says what it is, which one, and for an app's window the window", async () => {
  const calc = { label: "calc window" } as unknown as Window;
  const dialog = { label: "a dialog" } as unknown as Window;
  const calcWindow = { app: "calc" } as unknown as AppWindow;
  const rects = await describeObstacles(
    [
      { id: "obs1", kind: "window", frame: frame(7), left: 10, top: 20, right: 110, bottom: 220 },
      { id: "obs2", kind: "window", frame: frame(8), left: 0, top: 0, right: 50, bottom: 50 },
      { id: "obs3", kind: "taskbar", frame: null, left: 0, top: 550, right: 1280, bottom: 577 },
      { id: "obs4", kind: "icon", frame: null, left: 1080, top: 40, right: 1120, bottom: 90 },
      { id: "obs5", kind: "window", frame: frame(99), left: 5, top: 5, right: 6, bottom: 6 },
    ],
    {
      windowOf: (f) => (f === frame(7) ? calc : f === frame(8) ? dialog : null),
      appWindowOf: (win) => fixturePromise(() => (win === calc ? calcWindow : null)),
    },
  );
  expect(rects.map((r) => [r.id, r.kind, r.window])).toEqual([
    ["obs1", "window", calcWindow],
    ["obs2", "window", null],
    ["obs3", "taskbar", null],
    ["obs4", "icon", null],
    ["obs5", "window", null],
  ]);
  expect(rects[0]).toMatchObject({ left: 10, top: 20, width: 100, height: 200 });
});
