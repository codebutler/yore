import { expect, test } from "bun:test";
import { routeEngineFailure } from "./engine-failure.ts";

test("boot failure keeps the cause for EngineSurface's start rejection", () => {
  const errors: Error[] = [];
  const stops: string[] = [];
  routeEngineFailure(
    false,
    "wasm instantiate failed",
    (error) => errors.push(error),
    (detail) => stops.push(detail),
  );
  expect(errors.map((error) => error.message)).toEqual(["wasm instantiate failed"]);
  expect(stops).toEqual([]);
});

test("a running engine failure uses the fail-fast path", () => {
  const errors: Error[] = [];
  const stops: string[] = [];
  routeEngineFailure(
    true,
    "pthread died",
    (error) => errors.push(error),
    (detail) => stops.push(detail),
  );
  expect(errors).toEqual([]);
  expect(stops).toEqual(["pthread died"]);
});
