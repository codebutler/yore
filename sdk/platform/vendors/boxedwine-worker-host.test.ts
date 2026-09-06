import { expect, test } from "bun:test";
import { boxedWineInputPoint } from "./boxedwine-worker-host.ts";

test("boxedwine input preserves normalized canvas coordinates", () => {
  expect(boxedWineInputPoint({ fx: 0.25, fy: 0.5 }, 800, 600)).toEqual({ x: 200, y: 300 });
});

test("boxedwine input preserves raw coordinates and fallback dimensions", () => {
  expect(boxedWineInputPoint({ x: 37, y: 19 }, 800, 600)).toEqual({ x: 37, y: 19 });
  expect(boxedWineInputPoint({ fx: 0.5, fy: 0.5 }, 0, 0)).toEqual({ x: 400, y: 300 });
});
