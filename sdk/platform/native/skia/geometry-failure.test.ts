import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  ACQUIRE_GEOMETRY_FAILURES,
  PRESENT_GEOMETRY_FAILURE,
  isAcquireGeometryFailure,
  isPresentGeometryFailure,
} from "./geometry-failure.ts";

const metal = readFileSync(new URL("./metal.mm", import.meta.url), "utf8");

// The body of one exported C function, up to the next top-level export.
function body(name: string): string {
  const start = metal.indexOf(`YORE_EXPORT`, metal.indexOf(` ${name}(`) - 80);
  expect(start).toBeGreaterThanOrEqual(0);
  const end = metal.indexOf("\nYORE_EXPORT", start + 1);
  return metal.slice(start, end < 0 ? undefined : end);
}

// Messages may wrap onto the line after `require(`'s condition.
const failures = (source: string) =>
  [...source.matchAll(/require\([^;]*?"([^"]+)"\s*\)/gs)].map((match) => match[1]);

test("acquire geometry failures are messages ys_frame_acquire raises", () => {
  const raised = failures(body("ys_frame_acquire"));
  for (const message of ACQUIRE_GEOMETRY_FAILURES) expect(raised).toContain(message);
});

test("the present geometry failure is a message ys_frame_present raises", () => {
  expect(failures(body("ys_frame_present"))).toContain(PRESENT_GEOMETRY_FAILURE);
});

test("only geometry messages are treated as resize races", () => {
  expect(isAcquireGeometryFailure(new Error("stale geometry"))).toBe(true);
  expect(isAcquireGeometryFailure(new Error("drawable geometry mismatch"))).toBe(true);
  expect(isAcquireGeometryFailure(new Error("drawable unavailable"))).toBe(false);
  expect(isAcquireGeometryFailure("stale geometry")).toBe(false);
  expect(isPresentGeometryFailure(new Error("stale frame identity"))).toBe(true);
  expect(isPresentGeometryFailure(new Error("invalid frame receipt"))).toBe(false);
});
