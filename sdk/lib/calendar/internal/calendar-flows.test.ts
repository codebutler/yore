import { expect, test } from "bun:test";
import { joinLocation } from "./calendar-flows.ts";

test("an existing share outside Calendar is not reported as added", () => {
  expect(joinLocation("/Calendar/Family", "/Sync/Family", "/Calendar")).toBe("already-elsewhere");
  expect(joinLocation("/Calendar/Family-2", "/Calendar/Family", "/Calendar")).toBe("already-here");
});
