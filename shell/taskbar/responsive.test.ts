import { expect, test } from "bun:test";
import { shellViewport } from "../../sdk/platform/viewport.ts";
import { isNarrowViewport, onNarrowViewportChange } from "./responsive.ts";

test("narrow desktop policy follows host geometry and retires its observer", () => {
  let width = 800;
  let changed = () => {};
  const stopViewport = shellViewport.install({
    read: () => ({ width, height: 600 }),
    scrollY: () => 0,
    subscribe: (listener) => {
      changed = listener;
      return () => {};
    },
  });
  const values: boolean[] = [];
  const stop = onNarrowViewportChange((value) => values.push(value));
  try {
    expect(isNarrowViewport()).toBe(false);
    for (width of [640, 639, 641, 800, 400]) changed();
    expect(values).toEqual([true, false, true]);
    stop();
    width = 1000;
    changed();
    expect(values).toEqual([true, false, true]);
  } finally {
    stop();
    stopViewport();
  }
});
