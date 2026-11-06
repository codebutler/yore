import { expect, test } from "bun:test";
import { SurfaceManager, type ManagedSurface } from "./surface-manager.ts";
import { drawingBackend } from "./surfaces.ts";
function resource(dispose: () => void): ManagedSurface {
  return {
    begin() {
      throw new Error("test surface begin");
    },
    resize() {},
    appearance() {},
    flush() {
      return false;
    },
    dispose,
  };
}
test("replacing a surface retires the previous owner and preserves same-owner updates", () => {
  const manager = new SurfaceManager();
  let firstReleased = 0,
    secondReleased = 0;
  const first = resource(() => {
    firstReleased++;
  });
  const second = resource(() => {
    secondReleased++;
  });
  manager.attach(8501, first, () => null);
  manager.attach(8501, first, () => null);
  expect(firstReleased).toBe(0);
  manager.attach(8501, second, () => null);
  expect(firstReleased).toBe(1);
  expect(secondReleased).toBe(0);
  manager.dispose();
  manager.dispose();
  expect(secondReleased).toBe(1);
  expect(() => drawingBackend(8501, 1)).toThrow("not drawn here");
});
test("failed replacement releases incoming ownership and aggregates both disposal errors", () => {
  const manager = new SurfaceManager();
  let firstReleased = 0,
    secondReleased = 0;
  manager.attach(
    8502,
    resource(() => {
      firstReleased++;
      throw new Error("first disposal");
    }),
    () => null,
  );
  let caught: unknown;
  try {
    manager.attach(
      8502,
      resource(() => {
        secondReleased++;
        throw new Error("second disposal");
      }),
      () => null,
    );
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(AggregateError);
  if (!(caught instanceof AggregateError)) throw new Error("Missing aggregate");
  expect(caught.errors.map((error: Error) => error.message)).toEqual([
    "first disposal",
    "second disposal",
  ]);
  expect(firstReleased).toBe(1);
  expect(secondReleased).toBe(1);
  expect(() => drawingBackend(8502, 1)).toThrow("not drawn here");
  manager.dispose();
  expect(secondReleased).toBe(1);
});
