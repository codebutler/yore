import { afterEach, expect, test } from "bun:test";
import { desktopWorkArea } from "../../../platform/desktop-area.ts";
import { installScreens } from "../../../platform/screens.ts";
import { recordingEnvironment } from "../../../gui/test-environment.ts";
import { bindDesktopWindowSystem, createDesktopWindowSystem } from "./desktop-window-binding.ts";
import { keepOnScreen, rememberedPlace, reserveStrut, workingArea } from "./index.ts";

const releases: (() => void)[] = [];
afterEach(() => {
  while (releases.length) releases.pop()?.();
});

test("only the primary screen makes room for the taskbar", () => {
  releases.push(
    installScreens({
      read: () => [
        { left: 1024, top: 0, width: 1440, height: 900 },
        { left: 0, top: 0, width: 1024, height: 768 },
      ],
      subscribe: () => () => {},
    }),
  );
  const system = createDesktopWindowSystem(recordingEnvironment().scheduler);
  releases.push(() => {
    system.dispose();
  }, bindDesktopWindowSystem(system));
  releases.push(reserveStrut({ edge: "bottom", size: 28 }));
  expect(workingArea()).toMatchObject({ left: 1024, right: 2464, top: 0, bottom: 872 });
  const other = { left: 100, top: 100, width: 300, height: 200 };
  expect(workingArea(other)).toMatchObject({ left: 0, right: 1024, top: 0, bottom: 768 });
  expect(desktopWorkArea(other)).toEqual({ left: 0, top: 0, width: 1024, height: 768 });
});

test("a place on a screen that is gone comes back onto one that is left", () => {
  releases.push(
    installScreens({
      read: () => [{ left: 0, top: 0, width: 1440, height: 900 }],
      subscribe: () => () => {},
    }),
  );
  // Where it was before it was maximized, on a second monitor now unplugged.
  expect(keepOnScreen({ left: 1450, top: 280, width: 700, height: 512 })).toEqual({
    left: 740,
    top: 280,
  });
  expect(keepOnScreen({ left: 120, top: 80, width: 700, height: 512 })).toEqual({
    left: 120,
    top: 80,
  });
  // A place the user left half off an edge is still theirs, and one that is
  // not in pixels is not judged; one off every screen is moved.
  const half = { left: 1300, top: 700, width: 700, height: 512 };
  expect(rememberedPlace(half)).toBe(half);
  const none = { left: null, top: null, width: null, height: null };
  expect(rememberedPlace(none)).toBe(none);
  expect(rememberedPlace({ left: 1450, top: 280, width: 700, height: 512 })).toEqual({
    left: 740,
    top: 280,
    width: 700,
    height: 512,
  });
  // One larger than the screen shows its top left corner.
  expect(keepOnScreen({ left: 50, top: 50, width: 2000, height: 1000 })).toEqual({
    left: 0,
    top: 0,
  });
});
