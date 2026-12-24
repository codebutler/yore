import { expect, test } from "bun:test";
import type { CastPixels, CastState } from "../../../sdk/platform/native/linux/cast.ts";
import type { WidgetId } from "../../../sdk/platform/renderer/widget-id-contract.ts";
import type { Offered } from "./capture-view.ts";
import { createCapture, pictureName, type CaptureOptions } from "./capture.ts";
import type { PictureSource } from "./screen-pixels.ts";

const PICTURE: CastPixels = { width: 2, height: 2, data: new Uint8Array(16) };
const later = (ms = 130) => new Promise((resolve) => setTimeout(resolve, ms));

test("pictures are named after when they were taken", () => {
  expect(pictureName(new Date(2026, 11, 2, 7, 4, 9))).toBe("Screenshot 2026-12-02 at 07.04.09.png");
});

function setUp(answer: string | null) {
  const now = {
    locked: false,
    open: true,
    state: "waiting" as CastState,
    offered: [] as readonly Offered[],
    following: null as PictureSource | null,
    pushed: 0,
    marked: "",
    closed: 0,
    ended: 0,
  };
  let heard: (pixels: CastPixels) => void = () => {};
  const options: CaptureOptions = {
    pixels: {
      still: () => Promise.resolve(PICTURE),
      next(_source, _options, then) {
        then(PICTURE);
        return () => {};
      },
      follow(source, _options, listener) {
        now.following = source;
        heard = listener;
        return {
          again() {},
          stop() {
            now.following = null;
          },
        };
      },
    },
    folder: "/nowhere",
    screens: () => [
      { name: "A", label: "A", area: () => ({ left: 0, top: 0, width: 10, height: 10 }) },
    ],
    windows: () => [
      {
        root: 7 as WidgetId,
        title: "Notes",
        place: () => ({ left: 1, top: 1, width: 2, height: 2 }),
        open: () => now.open,
      },
    ],
    activeWindow: () => null,
    locked: () => now.locked,
    openCast: () =>
      Promise.resolve({
        node: 42,
        state: () => now.state,
        push() {
          now.pushed++;
          return true;
        },
        close() {
          now.closed++;
        },
      }),
    ask({ offered }) {
      now.offered = offered;
      return Promise.resolve(answer);
    },
    askWhere: () => Promise.resolve(null),
    questions: { ask: (_program, _signal, question) => question() },
    openFile() {},
    tray: {
      add({ label }) {
        now.marked = label;
      },
      remove() {
        now.marked = "";
      },
    },
  };
  const capture = createCapture(options);
  const share = (signal = new AbortController().signal) =>
    capture.share({
      program: { app: "meet", name: "Meet" },
      screens: false,
      windows: true,
      pointer: false,
      signal,
      ended: () => now.ended++,
    });
  return {
    now,
    capture,
    share,
    frame: () => {
      heard(PICTURE);
    },
  };
}

test("a window is shared only while someone reads it, and stands in the tray", async () => {
  const { now, share, frame } = setUp("window:7");
  const shared = await share();
  expect(now.offered.map((each) => each.label)).toEqual(["Notes"]);
  expect(shared).toMatchObject({ node: 42, kind: "window" });
  expect(now.marked).toBe("A window is shared with Meet");
  await later();
  expect(now.following).toBeNull();
  now.state = "read";
  await later();
  expect(now.following).toMatchObject({ kind: "window", root: 7 });
  frame();
  expect(now.pushed).toBe(1);

  // Behind the lock screen nobody sees it.
  now.locked = true;
  frame();
  expect(now.pushed).toBe(1);
  await later();
  expect(now.following).toBeNull();

  now.locked = false;
  now.open = false;
  await later();
  expect(now).toMatchObject({ closed: 1, ended: 1 });
  expect(now.marked).toBe("");
});

test("nothing is shared that was not picked, nor while the screen is locked", async () => {
  const refused = setUp(null);
  expect(await refused.share()).toBeNull();
  const locked = setUp("window:7");
  locked.now.locked = true;
  expect(await locked.share()).toBeNull();
  expect(locked.now.offered).toEqual([]);
  const by = { program: { app: "x", name: "X" }, signal: new AbortController().signal };
  expect(await locked.capture.picture({ choose: false, ...by })).toBeNull();
  expect(await locked.capture.color(by)).toBeNull();
  const heard: (CastPixels | null)[] = [];
  const area = { left: 0, top: 0, width: 2, height: 2 };
  for (const changed of [true, false])
    locked.capture.grab({ area, pointer: false, changed }, (pixels) => heard.push(pixels));
  expect(heard).toEqual([null, null]);
});

test("a caller that gives up ends its share", async () => {
  const { now, share } = setUp("window:7");
  const caller = new AbortController();
  await share(caller.signal);
  caller.abort();
  expect(now.closed).toBe(1);
  expect(now.marked).toBe("");
});
