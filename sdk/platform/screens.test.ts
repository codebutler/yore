import { afterEach, expect, test } from "bun:test";
import {
  followScreen,
  installScreens,
  onScreensChange,
  ownScreens,
  primaryScreen,
  screenOf,
  screens,
  type ScreenInset,
} from "./screens.ts";
import { shellViewport } from "./viewport.ts";

const releases: (() => void)[] = [];
afterEach(() => {
  while (releases.length) releases.pop()?.();
});
const wide = { left: 0, top: 0, width: 1440, height: 900 };
const short = { left: 1440, top: 0, width: 1024, height: 768 };

function withViewport(width: number, height: number) {
  releases.push(
    shellViewport.install({
      read: () => ({ width, height }),
      scrollY: () => 0,
      subscribe: () => () => {},
    }),
  );
}
function withScreens(read: () => readonly (typeof wide)[]) {
  const heard = new Set<() => void>();
  releases.push(
    installScreens({
      read,
      subscribe(listener) {
        heard.add(listener);
        return () => heard.delete(listener);
      },
    }),
  );
  return () => {
    for (const listener of heard) listener();
  };
}

test("with none installed the viewport is the one screen", () => {
  withViewport(800, 600);
  expect(screens()).toEqual([{ left: 0, top: 0, width: 800, height: 600 }]);
  expect(screenOf({ left: 5000, top: 0, width: 10, height: 10 })).toEqual(primaryScreen());
});

test("a rectangle is on the screen that shows the most of it", () => {
  withScreens(() => [wide, short]);
  expect(screenOf({ left: 1300, top: 10, width: 200, height: 100 })).toBe(wide);
  expect(screenOf({ left: 1400, top: 10, width: 200, height: 100 })).toBe(short);
  // A menu's anchor may have no size.
  expect(screenOf({ left: 1500, top: 10, width: 0, height: 0 })).toBe(short);
});

test("of screens that show the same, one counts", () => {
  const part = { left: 100, top: 100, width: 800, height: 600 };
  expect(ownScreens([wide, short])).toEqual([wide, short]);
  expect(ownScreens([part, wide, { ...wide }, short])).toEqual([wide, short]);
});

test("one in the space no screen shows is on the nearest", () => {
  withScreens(() => [wide, short]);
  expect(screenOf({ left: 2000, top: 850, width: 50, height: 20 })).toBe(short);
  expect(screenOf({ left: 1450, top: 890, width: 20, height: 5 })).toBe(wide);
});

test("a change is heard until its listener stops", () => {
  const change = withScreens(() => [wide]);
  let heard = 0;
  const stop = onScreensChange(() => heard++);
  change();
  stop();
  change();
  expect(heard).toBe(1);
});

test("what belongs to a screen stays on it, and the rest is on the primary one", () => {
  withViewport(2464, 900);
  let second = short;
  const change = withScreens(() => [wide, second]);
  const told: [string, typeof wide, ScreenInset][] = [];
  const follow = (name: string, at?: () => typeof wide | null) =>
    releases.push(
      followScreen((screen, inset) => {
        told.push([name, screen, inset]);
      }, at),
    );
  follow("beside", () => ({ left: 1500, top: 50, width: 300, height: 200 }));
  follow("nowhere", () => null);
  const whole = { top: 0, right: 1024, bottom: 0, left: 0 };
  expect(told.splice(0)).toEqual([
    ["beside", short, { top: 0, right: 0, bottom: 132, left: 1440 }],
    ["nowhere", wide, whole],
  ]);
  second = { left: 1440, top: 100, width: 1024, height: 768 };
  change();
  expect(told.splice(0)).toEqual([
    ["beside", second, { top: 100, right: 0, bottom: 32, left: 1440 }],
    ["nowhere", wide, whole],
  ]);
});

test("a lone screen is not measured for, and leaves no room beside it", () => {
  withViewport(800, 600);
  const told: ScreenInset[] = [];
  releases.push(
    followScreen(
      (_, inset) => {
        told.push(inset);
      },
      () => {
        throw new Error("asked where it is");
      },
    ),
  );
  expect(told).toEqual([{ top: 0, right: 0, bottom: 0, left: 0 }]);
});
