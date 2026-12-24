import { expect, test } from "bun:test";
import { lastSaves } from "./last-saves.ts";
import { LAST_SAVES_MS, SHUTDOWN_GRACE_MS } from "./worker/protocol.ts";

test("a program that says nothing while it is closed is ended after the grace time", () => {
  expect(lastSaves(1000 + SHUTDOWN_GRACE_MS - 1, 1000, 0, 0)).toBe("wait");
  expect(lastSaves(1000 + SHUTDOWN_GRACE_MS, 1000, 0, 0)).toBe("end");
});

test("a program that is still saving gets longer, but not for ever", () => {
  const later = 1000 + 4 * SHUTDOWN_GRACE_MS;
  expect(lastSaves(later, 1000, later - 10, 0)).toBe("wait"); // between two rounds
  expect(lastSaves(later, 1000, 0, 1)).toBe("wait"); // one long round
  expect(lastSaves(1000 + LAST_SAVES_MS, 1000, 0, 1)).toBe("cut-off");
});
