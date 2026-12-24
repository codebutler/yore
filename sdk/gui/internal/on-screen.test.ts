import { expect, test } from "bun:test";
import { installScreens } from "../../platform/screens.ts";
import { shellViewport } from "../../platform/viewport.ts";
import { holdOnScreen } from "./on-screen.ts";
import { widgetKernel } from "./widget-kernel-access.ts";
import { Overlay } from "./widgets/overlay.ts";

test("a layer over every screen lays out what it holds on one, while it lasts", () => {
  const first = { left: 0, top: 0, width: 1440, height: 900 };
  let second = { left: 1440, top: 0, width: 1024, height: 768 };
  const heard = new Set<() => void>();
  const releases = [
    shellViewport.install({
      read: () => ({ width: second.left + second.width, height: 900 }),
      scrollY: () => 0,
      subscribe: () => () => {},
    }),
    installScreens({
      read: () => [first, second],
      subscribe(listener) {
        heard.add(listener);
        return () => heard.delete(listener);
      },
    }),
  ];
  try {
    const layer = new Overlay();
    const heights: number[] = [];
    holdOnScreen(
      layer,
      () => ({ left: 1600, top: 100, width: 300, height: 200 }),
      ({ height }) => {
        heights.push(height);
      },
    );
    const { layout } = widgetKernel(layer).state;
    expect(layout.inset).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
    expect([layer.getPadT(), layer.getPadR(), layer.getPadB(), layer.getPadL()]).toEqual([
      0, 0, 132, 1440,
    ]);
    second = { left: 1440, top: 0, width: 1280, height: 720 };
    for (const listener of heard) listener();
    expect(layer.getPadB()).toBe(180);
    layer.dispose();
    second = first;
    for (const listener of heard) listener();
    expect(heights).toEqual([768, 720]);
  } finally {
    for (const release of releases.reverse()) release();
  }
});
