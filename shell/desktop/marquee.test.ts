import { expect, test } from "bun:test";
import { isDesktopBackgroundTarget } from "../../sdk/platform/renderer/dom/chrome-hit.ts";
import { desktopMarqueeRect, desktopMarqueeSelection } from "./marquee.ts";

test("desktop marquee snaps in either drag direction", () => {
  expect(desktopMarqueeRect({ x: 403, y: 302 }, { x: 998, y: 647 })).toEqual({
    left: 400,
    top: 300,
    right: 1000,
    bottom: 650,
    width: 600,
    height: 350,
  });
  expect(desktopMarqueeRect({ x: 998, y: 647 }, { x: 403, y: 302 })).toEqual({
    left: 400,
    top: 300,
    right: 1000,
    bottom: 650,
    width: 600,
    height: 350,
  });
});

test("desktop marquee selects every intersecting icon", () => {
  const marquee = desktopMarqueeRect({ x: 400, y: 300 }, { x: 1000, y: 650 });
  expect(
    desktopMarqueeSelection(marquee, [
      {
        id: "inside",
        bounds: { left: 900, top: 400, right: 988, bottom: 480, width: 88, height: 80 },
      },
      {
        id: "overlap",
        bounds: { left: 995, top: 640, right: 1083, bottom: 720, width: 88, height: 80 },
      },
      {
        id: "outside",
        bounds: { left: 1000, top: 650, right: 1088, bottom: 730, width: 88, height: 80 },
      },
    ]),
  ).toEqual(new Set(["inside", "overlap"]));
});

test("desktop background includes wallpaper and screen-host hits", () => {
  const chrome = { closest: () => ({}) };
  const wallpaper = { closest: () => null };
  expect(isDesktopBackgroundTarget(chrome as EventTarget)).toBe(false);
  expect(isDesktopBackgroundTarget(wallpaper as EventTarget)).toBe(true);
  expect(isDesktopBackgroundTarget(null)).toBe(true);
});
