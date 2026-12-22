import { afterEach, expect, test } from "bun:test";
import { installScreens, onScreensChange, primaryScreen, screenOf, screens } from "./screens.ts";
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
